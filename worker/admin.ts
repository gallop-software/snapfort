import { WorkerEntrypoint } from "cloudflare:workers";
import { cleanKey } from "../src/net/keys";
import { BUILD_ID } from "../src/net/protocol";
import { WORLDS } from "../src/worlds";
import type { KeyRecord } from "./ledger";
import type { Ban, Report } from "./moderation";
import { cleanPlaceId } from "../src/net/places";
import { cleanUid } from "../src/net/moderation";
import { looksLikeEmail, sendKeyEmail } from "./mail";
import { cleanSeats } from "./seats";
import { stripeLive } from "./stripe";
import type { Env } from "./world";

/** Someone in a world right now, as the owner's admin panel sees them. */
export interface AdminPlayer {
  id: string;
  name: string;
  color: string;
  /** Their device's public id (null: an old page that sent none): what a ban is made on. */
  uid: string | null;
  /** When they joined (ms). */
  joined: number | null;
  /**
   * When they last did something there (moved, looked around, built, chatted), ms: long ago, they are away
   * (the page is open, nobody is at it). On joining, as long ago as their page was last touched.
   * null: a page too old to say (it is outdated: it cannot play until it reloads).
   */
  active: number | null;
  /** "paid": on a seat of a Full Game key; "waiting": has a good key, every seat of it in use; "free": no key. */
  status: "paid" | "waiting" | "free";
  /** Their key (paid or waiting), with its buyer's email and its seats. The email is the buyer's: everyone sharing the key shows the same one. */
  key: string | null;
  email: string | null;
  seats: number | null;
  /** May build here (a visitor to a paid world may not). */
  builder: boolean;
  /** Their page is an older version, waiting to restart. */
  outdated: boolean;
}

/** One world's room, right now. */
export interface AdminWorld {
  /** The room's name (what the Ledger and the Worker call it). */
  room: string;
  /** The build of the code the world is running (missing: code from before worlds said, so not restarted since). */
  code?: string;
  /** Which world it is (its id and its name on the menu), and whether building there needs the Full Game. */
  id: string;
  name: string;
  paid: boolean;
  /** Pieces standing, and how many times anyone has ever joined. */
  pieces: number;
  joins: number;
  players: AdminPlayer[];
}

/** Someone on the home page now, picking a world. */
export interface AdminHomePlayer {
  name: string;
  color: string;
}

/** Everything the admin panel's first page shows, in one call. */
export interface AdminOverview {
  /** When this was worked out (ms), the site's build, and whether it takes real money (false: Stripe's test mode). */
  at: number;
  build: string;
  live: boolean;
  /** Paid keys and the seats on them (in this mode); and of everyone in a world now, how many are paid (on a seat), waiting for one, or free; and how many are on the home page, picking a world. */
  totals: { keys: number; seats: number; players: number; paid: number; waiting: number; free: number; home: number };
  worlds: AdminWorld[];
  /** Everyone on the home page now (heard from in the last 30 s), newest first; name "" is a page too old to say. */
  home: AdminHomePlayer[];
  /** The newest paid keys, newest first. */
  recent: KeyRecord[];
  /** Reports from players waiting to be looked at. */
  openReports: number;
}

const ledger = (env: Env) => env.LEDGER.get(env.LEDGER.idFromName("keys"));
const moderation = (env: Env) => env.MODERATION.get(env.MODERATION.idFromName("moderation"));

const atlas = (env: Env) => env.ATLAS.get(env.ATLAS.idFromName("atlas"));

/** Every world's own room, and any other with someone in it (private worlds, a dev server's test worlds). */
async function allRooms(env: Env): Promise<string[]> {
  return [...new Set([...WORLDS.map((w) => w.room), ...(await atlas(env).rooms())])];
}

/** Lifts a ban: the device can join again, and the private worlds its ban closed are open again. */
export async function unban(env: Env, uid: string): Promise<{ ok: boolean; reopened: number }> {
  const ok = await moderation(env).unban(uid);
  const reopened = await atlas(env).unbanned(uid).catch(() => [] as string[]);
  return { ok, reopened: reopened.length };
}

/**
 * Bans a device by its public id, and lets go of whoever is playing from it
 * now, in every world. `name` is only for the list of bans (the name it last
 * had in a report when not given).
 */
export async function ban(env: Env, rawUid: string, why: string, name = ""): Promise<{ ban: Ban; kicked: number; closed: number } | { error: string }> {
  const uid = cleanUid(rawUid);
  if (!uid) return { error: "That is not a player id (12 letters and digits, from a report or the list of who is here)." };
  const book = moderation(env);
  const done = await book.ban(uid, name || (await book.nameOf(uid)), why || "");
  // Every private world of every key this device has used: off the list, and everyone in them sent home.
  const closed = await atlas(env).banned(uid).catch(() => [] as string[]);
  const kicked = await Promise.all(
    (await allRooms(env)).map(async (room) => {
      try {
        return await env.WORLD.get(env.WORLD.idFromName(room)).kick(uid);
      } catch {
        return 0;
      }
    }),
  );
  return { ban: done, kicked: kicked.reduce((a, b) => a + b, 0), closed: closed.length };
}

/** Who is where, who is paid, and the totals. Light on every world: one short question each. */
export async function overview(env: Env): Promise<AdminOverview> {
  const live = stripeLive(env);
  const book = ledger(env);
  const rooms = await allRooms(env);
  const rosters = await Promise.all(
    rooms.map(async (room) => {
      try {
        return { room, ...(await env.WORLD.get(env.WORLD.idFromName(room)).roster()) };
      } catch {
        return null;
      }
    }),
  );
  const found = rosters.filter((r) => r !== null);
  const keys = [...new Set(found.flatMap((r) => r.players.flatMap((p) => p.key ?? p.spare ?? [])))];
  const [owners, summary, openReports, home] = await Promise.all([
    book.owners(keys),
    book.summary(live, 25),
    moderation(env).openCount().catch(() => 0),
    atlas(env).homePages().catch(() => [] as AdminHomePlayer[]),
  ]);
  const worlds = found.map((r): AdminWorld => {
    const known = WORLDS.find((w) => w.room === r.room) ?? WORLDS.find((w) => w.id === r.env);
    return {
      room: r.room,
      id: known?.id ?? r.env,
      name: r.room.startsWith("place-") ? `${known?.name ?? r.env} · private (${r.room.slice("place-".length)})` : (known?.name ?? r.env),
      paid: known?.paid ?? false,
      pieces: r.pieces,
      joins: r.joins,
      ...(r.code ? { code: r.code } : {}),
      players: r.players.map((p): AdminPlayer => {
        const key = p.key ?? p.spare;
        const owner = key ? owners[key] : undefined;
        return { id: p.id, name: p.name, color: p.color, uid: p.uid ?? null, joined: p.joined, active: p.active, status: p.key ? "paid" : p.spare ? "waiting" : "free", key, email: owner?.email ?? null, seats: owner?.seats ?? null, builder: p.builder, outdated: p.outdated };
      }),
    };
  });
  const everyone = worlds.flatMap((w) => w.players);
  const count = (status: AdminPlayer["status"]) => everyone.filter((p) => p.status === status).length;
  return {
    at: Date.now(),
    build: BUILD_ID,
    live,
    totals: { keys: summary.keys, seats: summary.seats, players: everyone.length, paid: count("paid"), waiting: count("waiting"), free: count("free"), home: home.length },
    worlds,
    home,
    recent: summary.recent,
    openReports,
  };
}

/**
 * The owner's admin panel talks to the game through this, and nothing else
 * can: it has no address. Only a Worker bound to it by name (a service binding
 * with `entrypoint: "AdminApi"`, on the same Cloudflare account) can call it,
 * so who may use the panel is the panel's own business (its login). Everything
 * here answers from what the worlds and the Ledger already hold.
 */
export class AdminApi extends WorkerEntrypoint<Env> {
  /** Who is in each world now, who is paid (and the buyer's email), and the totals. */
  overview(): Promise<AdminOverview> {
    return overview(this.env);
  }

  /** The keys bought with (or given to) an email, newest first. */
  async keysOf(email: string): Promise<KeyRecord[]> {
    return looksLikeEmail(email?.trim().toLowerCase()) ? ledger(this.env).findByEmail(email.trim()) : [];
  }

  /** One key, however it is typed; null when there is none. */
  async key(key: string): Promise<KeyRecord | null> {
    const clean = cleanKey(key);
    return clean ? ledger(this.env).get(clean) : null;
  }

  /** Gives `email` a paid key with so many seats, with no purchase; `send`: emails it to them too. */
  async grant(email: string, seats = 1, send = false): Promise<{ key: string; email: string; seats: number; emailed: boolean } | { error: string }> {
    const to = email?.trim().toLowerCase();
    if (!looksLikeEmail(to)) return { error: "That does not look like an email address." };
    const n = cleanSeats(seats);
    if (!n) return { error: "seats must be a number from 1 to 10." };
    const key = await ledger(this.env).grant(to, stripeLive(this.env), n);
    const emailed = send && (await sendKeyEmail(this.env.EMAIL, to, [{ key, seats: n }], "given", "https://snapfort.io"));
    return { key, email: to, seats: n, emailed };
  }

  /** Reports from players, newest first: the ones waiting to be looked at ("open"), or all of them. */
  reports(which: "open" | "all" = "open", limit = 100): Promise<Report[]> {
    return moderation(this.env).reports(which === "all" ? "all" : "open", limit);
  }

  /** Closes a report without doing anything about it. */
  async dismiss(id: number): Promise<{ ok: boolean }> {
    return { ok: Number.isInteger(id) && (await moderation(this.env).dismiss(id)) };
  }

  /** Bans a device by its public id (from a report, or the list of who is here): it is let go now, and can no longer join. */
  ban(uid: string, why = "", name = ""): Promise<{ ban: Ban; kicked: number; closed: number } | { error: string }> {
    return ban(this.env, uid, why, name);
  }

  /** Lifts a ban. */
  async unban(uid: string): Promise<{ ok: boolean; reopened?: number }> {
    const clean = cleanUid(uid);
    return clean ? unban(this.env, clean) : { ok: false };
  }

  /** Every private world, newest first, with its owner's key (and whether a ban closed it). */
  places(limit = 200) {
    return atlas(this.env).all(limit);
  }

  /** Renames a private world (a name that should not have got past the filter). */
  async renamePlace(id: string, name: string): Promise<{ ok: boolean }> {
    const clean = cleanPlaceId(id);
    return { ok: !!clean && (await atlas(this.env).setName(clean, name)) };
  }

  /** Every banned device, newest first. */
  bans(): Promise<Ban[]> {
    return moderation(this.env).bans();
  }

  /** Sets a key's seats (after a refund, or as a gift). Fewer: whoever has played longest loses their seat. */
  async setSeats(key: string, seats: number): Promise<KeyRecord | { error: string }> {
    const clean = cleanKey(key);
    const n = cleanSeats(seats);
    if (!clean || !n) return { error: "Give a key and seats from 1 to 10." };
    return (await ledger(this.env).setSeats(clean, n)) ?? { error: "No such key." };
  }
}
