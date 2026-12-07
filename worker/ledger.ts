import { DurableObject } from "cloudflare:workers";
import { newKey } from "../src/net/keys";
import { cleanColor } from "../src/net/protocol";
import { freshName, nameKey, randomColor, usableName } from "../src/net/names";
import { seating, type Seat } from "./seats";
import type { World } from "./world";

interface LedgerEnv {
  WORLD: DurableObjectNamespace<World>;
}

/** How long a "replace my key" link works, ms. */
const TOKEN_MS = 60 * 60_000;

/** One SnapFort key, as kept by the Ledger. */
export interface KeyRecord {
  key: string;
  /** The Stripe Checkout session it was bought in. */
  session: string | null;
  /** The buyer's email, kept only to find a lost key. */
  email: string | null;
  /** Bought with real money (false: Stripe's test mode). */
  live: boolean;
  /** "retired": replaced by a new key (it was leaked); it no longer works. */
  status: "pending" | "paid" | "retired";
  /** How many people can build with it at once. */
  seats: number;
  created: number;
}

/** One seat of a key: one player, with a username nobody else has. `id` is hidden and never changes (worlds belong to it). */
export interface SeatRecord {
  id: string;
  key: string;
  /** Its place among the key's seats, from 0; a key with fewer seats than it has rows keeps the rest unused. */
  slot: number;
  name: string;
  color: string;
}

/** A seat for "Who's playing?": `busy`, someone is playing on it right now; `locked`, it belongs to another device. */
export interface SeatChoice {
  id: string;
  name: string;
  color: string;
  busy: boolean;
  locked?: boolean;
}

interface SeatRow extends Record<string, SqlStorageValue> {
  id: string;
  key: string;
  slot: number;
  name: string;
  name_key: string;
  color: string;
  used: number;
  created: number;
  device: string;
}

/** What paying for a checkout did: a new key, more seats on one, or nothing (it was already counted). */
export interface Paid {
  key: string;
  /** The seats the key has now. */
  seats: number;
  /** The seats this purchase was for. */
  bought: number;
  kind: "new" | "added" | "again";
  /** The purchase was seats for a key already owned (true also when counted "again"). */
  adds: boolean;
  /** The key's email (the buyer's, or for added seats whoever first bought the key). */
  email: string | null;
}

interface Row extends Record<string, SqlStorageValue> {
  key: string;
  session: string | null;
  email: string | null;
  live: number;
  status: string;
  seats: number;
  created: number;
}

/** A guest's name stays theirs this long after their world last said they are online (it says so every half minute). */
const GUEST_HOLD_MS = 2 * 60_000;

/**
 * Who owns the Full Game: a list of keys, each made just before a purchase
 * and marked paid once Stripe says so (by the page coming back from checkout,
 * or by Stripe's webhook, whichever is first; both are safe to repeat). One
 * instance for the whole site. A key bought in Stripe's test mode only works
 * while the site is in test mode, so trying the purchase out never gives away
 * the real thing.
 *
 * A key has seats: as many people can build with it at once as it has seats
 * (one, unless more were bought with it or added later). The Ledger knows
 * where each key is being played. Each seat is one player, with a username
 * nobody else has; a device picks a seat nobody is on ("Who's playing?").
 * When every seat is in use, one more device stays a visitor until a seat
 * frees up or one is added: nobody is ever sent off a seat. And it holds the one-time
 * links that replace a leaked key, sent to the buyer's email.
 */
export class Ledger extends DurableObject<LedgerEnv> {
  constructor(ctx: DurableObjectState, env: LedgerEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      key TEXT PRIMARY KEY, session TEXT, email TEXT, live INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL)`);
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS keys_email ON keys (email)");
    // When keys were emailed, to whom (an address, or "ip:" and where a request came from): against floods.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS mail (who TEXT NOT NULL, at INTEGER NOT NULL)");
    // Keys made before seats have one.
    if (!ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(keys)").toArray().some((c) => c.name === "seats")) {
      ctx.storage.sql.exec("ALTER TABLE keys ADD COLUMN seats INTEGER NOT NULL DEFAULT 1");
    }
    // What each checkout is for (a new key with so many seats, or seats added to a key), and
    // whether it has been counted: payment is reported twice (the page coming back, and Stripe).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS purchases (session TEXT PRIMARY KEY, key TEXT NOT NULL, seats INTEGER NOT NULL, adds INTEGER NOT NULL, done INTEGER NOT NULL, created INTEGER NOT NULL)");
    // Where each key is being played: a row for every seat in use. (Before seats, one row a key, in "active".)
    ctx.storage.sql.exec("DROP TABLE IF EXISTS active");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS playing (key TEXT NOT NULL, world TEXT NOT NULL, player TEXT NOT NULL, tab TEXT, since INTEGER NOT NULL, PRIMARY KEY (world, player))");
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS playing_key ON playing (key)");
    // How many builders are in each world's room right now (each room says so whenever that changes).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS present (room TEXT PRIMARY KEY, builders INTEGER NOT NULL, at INTEGER NOT NULL)");
    // One-time links (replacing a key), sent to the buyer's email.
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, key TEXT NOT NULL, expires INTEGER NOT NULL)");
    // Every seat of every key: one player each, with a username nobody else has (`name_key`, see
    // names.ts). `used`: someone has played on it (until then it takes the name its first device had, if free).
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS seats (id TEXT PRIMARY KEY, key TEXT NOT NULL, slot INTEGER NOT NULL, name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE, color TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`);
    ctx.storage.sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS seats_key ON seats (key, slot)");
    // Guest names, each held while its guest is online (see holdGuest).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS guest_names (name_key TEXT PRIMARY KEY, name TEXT NOT NULL, holder TEXT NOT NULL, until INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS guest_names_holder ON guest_names (holder);");
    // Which seat each connection is on. (Before seats had names: none. Those connections all ended
    // when the server was updated, so their rows are cleared.)
    if (!ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(playing)").toArray().some((c) => c.name === "seat")) {
      ctx.storage.sql.exec("DELETE FROM playing");
      ctx.storage.sql.exec("ALTER TABLE playing ADD COLUMN seat TEXT NOT NULL DEFAULT ''");
      ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS playing_seat ON playing (seat)");
    }
    // The device each username belongs to (user, 2026-12-05): the first that plays as it claims it (its uid,
    // see moderation.ts, never the device id itself), and no other device on the key can play as it until that
    // device lets it go, or the buyer frees it from an emailed link. "": nobody's yet.
    if (!ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(seats)").toArray().some((c) => c.name === "device")) {
      ctx.storage.sql.exec("ALTER TABLE seats ADD COLUMN device TEXT NOT NULL DEFAULT ''");
    }
    // Every paid key has a seat row for each of its seats (keys bought before usernames get theirs here).
    for (const k of ctx.storage.sql.exec<{ key: string }>("SELECT key FROM keys WHERE status = 'paid'").toArray()) this.giveSeats(k.key);
  }

  /** A room says how many builders are in it now. */
  present(room: string, builders: number): void {
    if (builders > 0) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO present (room, builders, at) VALUES (?, ?, ?)", room, builders, Date.now());
    else this.ctx.storage.sql.exec("DELETE FROM present WHERE room = ?", room);
  }

  /** How many builders are in each of these rooms (0 for one that has said nothing). */
  builders(rooms: readonly string[]): number[] {
    const counts = new Map(this.ctx.storage.sql.exec<{ room: string; builders: number }>("SELECT room, builders FROM present").toArray().map((r) => [r.room, r.builders]));
    return rooms.map((room) => counts.get(room) ?? 0);
  }

  /** For the owner's admin panel: the rooms with anyone in them now. */
  rooms(): string[] {
    return this.ctx.storage.sql.exec<{ room: string }>("SELECT room FROM present ORDER BY room").toArray().map((r) => r.room);
  }

  /** For the owner's admin panel: the buyer's email and the seats of each of these keys. */
  owners(keys: readonly string[]): Record<string, { email: string | null; seats: number }> {
    const found: Record<string, { email: string | null; seats: number }> = {};
    for (const key of keys.slice(0, 500)) {
      const row = this.get(key);
      if (row) found[key] = { email: row.email, seats: row.seats };
    }
    return found;
  }

  /** For the owner's admin panel: paid keys and their seats in this mode (test or live), and the newest paid keys. */
  summary(live: boolean, recent: number): { keys: number; seats: number; recent: KeyRecord[] } {
    const sql = this.ctx.storage.sql;
    const mode = live ? 1 : 0;
    const sold = sql.exec<{ keys: number; seats: number | null }>("SELECT COUNT(*) AS keys, SUM(seats) AS seats FROM keys WHERE status = 'paid' AND live = ?", mode).one();
    const latest = sql.exec<Row>("SELECT * FROM keys WHERE status = 'paid' AND live = ? ORDER BY created DESC LIMIT ?", mode, Math.min(200, Math.max(0, recent))).toArray().map(toRecord);
    return { keys: sold.keys, seats: sold.seats ?? 0, recent: latest };
  }

  /** A new key with so many seats, not yet paid for. */
  create(live: boolean, seats = 1): string {
    const key = newKey();
    this.ctx.storage.sql.exec("INSERT INTO keys (key, live, status, seats, created) VALUES (?, ?, 'pending', ?, ?)", key, live ? 1 : 0, seats, Date.now());
    return key;
  }

  /**
   * A paid key made by the owner for `email`, with no purchase (no checkout
   * session). The address can get it again with "Lost your key?" and replace it.
   */
  grant(email: string, live: boolean, seats = 1): string {
    const key = newKey();
    this.ctx.storage.sql.exec("INSERT INTO keys (key, email, live, status, seats, created) VALUES (?, ?, ?, 'paid', ?, ?)", key, email.toLowerCase(), live ? 1 : 0, seats, Date.now());
    this.giveSeats(key);
    return key;
  }

  /**
   * Notes what a checkout session is for: a new key (`adds` false; `seats` is
   * how many it comes with) or `seats` more seats on a key already paid for.
   */
  order(session: string, key: string, seats: number, adds: boolean): void {
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT OR IGNORE INTO purchases (session, key, seats, adds, done, created) VALUES (?, ?, ?, ?, 0, ?)", session, key, seats, adds ? 1 : 0, Date.now());
    if (!adds) sql.exec("UPDATE keys SET session = ? WHERE key = ?", session, key);
  }

  /**
   * A checkout session was paid: its key becomes paid, or its seats are added
   * to the key, once however often this is called ("again" after the first
   * time, so its email goes out once). Null when the session is not one of ours.
   * `reference` is the key Stripe holds for the session: a checkout begun
   * before purchases were written down (a buyer on Stripe's page while the
   * site was updated) is known only by it, and is for that key, new.
   */
  paid(session: string, email: string | null, live: boolean, reference: string | null = null): Paid | null {
    const sql = this.ctx.storage.sql;
    const find = () => sql.exec<{ key: string; seats: number; adds: number; done: number }>("SELECT key, seats, adds, done FROM purchases WHERE session = ?", session).toArray()[0];
    let order = find();
    if (!order && reference) {
      const old = this.get(reference);
      if (old && old.session === session) {
        sql.exec("INSERT INTO purchases (session, key, seats, adds, done, created) VALUES (?, ?, ?, 0, ?, ?)", session, old.key, old.seats, old.status === "pending" ? 0 : 1, Date.now());
        order = find();
      }
    }
    if (!order) return null;
    const before = this.get(order.key);
    if (!before) return null;
    const kind = order.done ? "again" : order.adds ? "added" : "new";
    if (kind === "new") {
      sql.exec("UPDATE keys SET status = 'paid', session = ?, email = COALESCE(?, email), live = ? WHERE key = ?", session, email ? email.toLowerCase() : null, live ? 1 : 0, order.key);
    } else if (kind === "added") {
      // (A key replaced while its seats were being paid for: they go to the key that took its place.)
      sql.exec("UPDATE keys SET seats = seats + ? WHERE key = ?", order.seats, order.key);
    }
    sql.exec("UPDATE purchases SET done = 1 WHERE session = ?", session);
    this.giveSeats(order.key);
    const now = this.get(order.key)!;
    return { key: now.key, seats: now.seats, bought: order.seats, kind, adds: order.adds === 1, email: now.email };
  }

  /** The paid keys bought with this email, in the site's mode (test or live). */
  paidKeys(email: string, live: boolean): KeyRecord[] {
    return this.findByEmail(email).filter((k) => k.status === "paid" && k.live === live);
  }

  /**
   * True (and noted) when an email may go to `who` now: at most one every
   * `gap` ms and `perDay` a day. Stops anyone using "Lost your key?" to flood
   * an inbox, or flooding the Email Service from one place.
   */
  mayMail(who: string, gap: number, perDay: number): boolean {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM mail WHERE at < ?", now - 86_400_000);
    const sent = sql.exec<{ at: number }>("SELECT at FROM mail WHERE who = ? ORDER BY at DESC", who).toArray();
    if (sent.length >= perDay || (sent[0] && now - sent[0].at < gap)) return false;
    sql.exec("INSERT INTO mail (who, at) VALUES (?, ?)", who, now);
    return true;
  }

  /** The seats of a key that is paid for, in the same mode (test or live) as the site now; 0 when it is not. */
  seatsOf(key: string, live: boolean): number {
    const row = this.get(key);
    return row && row.status === "paid" && row.live === live ? row.seats : 0;
  }

  /** The owner sets a key's seats (after a refund, or as a gift). Fewer: whoever has played longest goes back to visiting. */
  async setSeats(key: string, seats: number): Promise<KeyRecord | null> {
    if (!this.get(key)) return null;
    this.ctx.storage.sql.exec("UPDATE keys SET seats = ? WHERE key = ?", seats, key);
    this.giveSeats(key);
    // Fewer: whoever plays on a seat the key no longer has goes back to visiting (the seat and its worlds are kept).
    const kept = new Set(this.seatIds(key));
    await this.unseat(this.seated(key).filter((s) => !kept.has(s.seat)));
    return this.get(key);
  }

  // ── A player on every seat ──────────────────────────────────────────────

  /**
   * Player `player` in world `world` starts building with `key` (see `seating`),
   * on the seat `want` if it is free. Returns the key's seats and the seat they
   * are on, "full" when every seat is in use, or 0 when the key is no good.
   * `offered`: the name and colour their device had, taken by a seat nobody
   * has played on yet when the name is free.
   */
  async claim(key: string, live: boolean, world: string, player: string, tab: string | null, want: string | null, offered: { name: unknown; color: unknown } | null = null, device: string | null = null): Promise<{ seats: number; seat: SeatRecord } | "full" | 0> {
    const seats = this.seatsOf(key, live);
    if (seats === 0) return 0;
    const who = { world, player, tab };
    // Only the usernames this device may play as: its own, and those nobody's device has claimed yet.
    const ids = this.seatRows(key).filter((r) => mayUse(r, device)).map((r) => r.id);
    let outcome = seating(this.seated(key), ids, who, want);
    // Before turning anyone away, make sure the seats are really in use: a world that restarted may never have said its builders left.
    if (outcome === "full" || (want && outcome.seat !== want)) {
      await this.sweep(key);
      outcome = seating(this.seated(key), ids, who, want);
    }
    if (outcome === "full") return "full";
    // (The seat changes hands in one go, before anything is waited for, so two devices asking at
    // once can never both get the last seat.)
    this.free(outcome.leaves);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO playing (key, world, player, tab, since, seat) VALUES (?, ?, ?, ?, ?, ?)", key, world, player, tab, Date.now(), outcome.seat);
    const row = this.seatRow(outcome.seat)!;
    if (row.used === 0) this.firstUse(row, offered, tab);
    // The first device to play as a username claims it.
    if (!row.device && device) this.ctx.storage.sql.exec("UPDATE seats SET device = ? WHERE id = ?", device, row.id);
    // (Its own old connection, from the same tab, is replaced, not sent back to visiting.)
    await this.tell(outcome.leaves.filter((s) => !(s.world === world && s.player === player) && (!tab || s.tab !== tab)));
    return { seats, seat: toSeat(this.seatRow(outcome.seat)!) };
  }

  /** That player stopped (left, or went back to visiting): their seat is free. */
  release(key: string, world: string, player: string): void {
    this.ctx.storage.sql.exec("DELETE FROM playing WHERE key = ? AND world = ? AND player = ?", key, world, player);
  }

  /** Who plays with a key now, longest seated first. */
  private seated(key: string): Seat[] {
    return this.ctx.storage.sql.exec<Seat & Record<string, SqlStorageValue>>("SELECT world, player, tab, since, seat FROM playing WHERE key = ? ORDER BY since, rowid", key).toArray();
  }

  // ── Seats and their usernames ───────────────────────────────────────────

  /** The key's seats for "Who's playing?", and whether someone is on each now. Empty for a key that is no good. */
  async seatList(key: string, live: boolean, device: string | null = null): Promise<SeatChoice[]> {
    if (this.seatsOf(key, live) === 0) return [];
    await this.sweep(key);
    const busy = new Set(this.seated(key).map((s) => s.seat));
    return this.seatRows(key).map((r) => ({ id: r.id, name: r.name, color: r.color, busy: busy.has(r.id), ...(mayUse(r, device) ? {} : { locked: true }) }));
  }

  /** The device a username belongs to lets it go: from now the next device to play as it claims it. False when it is not this device's. */
  letGo(key: string, live: boolean, id: string, device: string): boolean {
    const row = this.seatRow(id);
    if (!row || row.key !== key || this.seatsOf(key, live) === 0 || row.device !== device) return false;
    this.ctx.storage.sql.exec("UPDATE seats SET device = '' WHERE id = ?", id);
    return true;
  }

  /**
   * A username on a lost (or wiped) device: a one-time link, for the buyer's
   * email, that frees it for any device. Null when it is not the key's, is
   * nobody's device's anyway, or the key has no email.
   */
  freeToken(key: string, live: boolean, id: string): { token: string; email: string; name: string } | null {
    const row = this.seatRow(id);
    const owner = this.get(key);
    if (!row || row.key !== key || !row.device || !owner || owner.status !== "paid" || owner.live !== live || !owner.email) return null;
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    this.ctx.storage.sql.exec("DELETE FROM tokens WHERE expires < ?", Date.now());
    // (Kept with the replace links: its "key" is the seat's, marked, so it is never taken for a key.)
    this.ctx.storage.sql.exec("INSERT INTO tokens (token, key, expires) VALUES (?, ?, ?)", token, `seat:${id}`, Date.now() + FREE_TOKEN_MS);
    return { token, email: owner.email, name: row.name };
  }

  /** Uses a free link: the username is nobody's device's now. Its name, or null for a used, expired or unknown link. */
  freeSeat(token: string): string | null {
    const sql = this.ctx.storage.sql;
    const t = sql.exec<{ key: string; expires: number }>("SELECT key, expires FROM tokens WHERE token = ?", token).toArray()[0];
    if (!t || !t.key.startsWith("seat:")) return null;
    sql.exec("DELETE FROM tokens WHERE token = ?", token);
    if (t.expires < Date.now()) return null;
    const row = this.seatRow(t.key.slice("seat:".length));
    if (!row) return null;
    sql.exec("UPDATE seats SET device = '' WHERE id = ?", row.id);
    return row.name;
  }

  /** The owner frees a username from its device (support). */
  adminFreeSeat(id: string): boolean {
    if (!this.seatRow(id)) return false;
    this.ctx.storage.sql.exec("UPDATE seats SET device = '' WHERE id = ?", id);
    return true;
  }

  /** The seats of a key it has now (not ones it lost), in order. */
  seatsFor(key: string): SeatRecord[] {
    return this.seatRows(key).map(toSeat);
  }

  /**
   * Which player of a paid key is asking, away from any world (the home page:
   * whose worlds are "yours", and whose a new one is): the one this device
   * would play as. `want` (the player the page remembers) if this device may
   * play as it; else a username that is this device's; else the first that is
   * nobody's device's yet (a page that has never played). Null when the key is
   * no good, or every username on it belongs to another device. A world made
   * is then its maker's when they walk into it: joining goes by the device too
   * (see claim).
   * (`device` undefined, a page from before devices were sent: `want` if it is
   * one of the key's, else its first.)
   */
  playerOf(key: string, live: boolean, want: string | null, device?: string | null): string | null {
    if (this.seatsOf(key, live) === 0) return null;
    const rows = this.seatRows(key);
    if (device === undefined) return want && rows.some((r) => r.id === want) ? want : (rows[0]?.id ?? null);
    const usable = rows.filter((r) => mayUse(r, device));
    if (want && usable.some((r) => r.id === want)) return want;
    return (usable.find((r) => !!r.device) ?? usable[0])?.id ?? null;
  }

  /** Each of these keys' first player (moving worlds made before they belonged to players). */
  firstSeats(keys: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of keys) {
      const row = this.ctx.storage.sql.exec<SeatRow>("SELECT * FROM seats WHERE key = ? ORDER BY slot LIMIT 1", key).toArray()[0];
      if (row) out[key] = row.id;
    }
    return out;
  }

  /** The player with this username (capitals and spaces aside), for the owner's admin; null when nobody has it. */
  seatByName(rawName: string): SeatRecord | null {
    const row = this.ctx.storage.sql.exec<SeatRow>("SELECT * FROM seats WHERE name_key = ?", nameKey(rawName)).toArray()[0];
    return row ? toSeat(row) : null;
  }

  seat(id: string): SeatRecord | null {
    const row = this.seatRow(id);
    return row ? toSeat(row) : null;
  }

  /**
   * A seat of `key` changes its username (and colour). A name nobody else has is
   * theirs at once, and the old one is free for anyone. "taken": someone has it;
   * "bad": nothing usable was left of it (or it is not the key's seat).
   */
  renameSeat(key: string, live: boolean, id: string, rawName: unknown, rawColor?: unknown, device?: string | null): { name: string; color: string } | { error: "taken" | "bad" } {
    const row = this.seatRow(id);
    if (!row || row.key !== key || this.seatsOf(key, live) === 0) return { error: "bad" };
    // (From the home page, only the device the username belongs to renames it. In a world, the player is on it already.)
    if (device !== undefined && !mayUse(row, device)) return { error: "bad" };
    return this.setSeatName(row, rawName, rawColor);
  }

  /** The owner renames a seat (a rude username), whoever's it is. */
  adminRenameSeat(id: string, rawName: unknown): { name: string; color: string } | { error: "taken" | "bad" } {
    const row = this.seatRow(id);
    return row ? this.setSeatName(row, rawName) : { error: "bad" };
  }

  /** Whether a username is free (for a guest choosing one, or anyone renaming). */
  nameFree(rawName: unknown): boolean {
    const name = usableName(rawName);
    return !!name && !this.nameTaken(nameKey(name));
  }

  private setSeatName(row: SeatRow, rawName: unknown, rawColor?: unknown): { name: string; color: string } | { error: "taken" | "bad" } {
    const name = usableName(rawName);
    if (!name) return { error: "bad" };
    const k = nameKey(name);
    if (k !== row.name_key && this.nameTaken(k)) return { error: "taken" };
    const color = rawColor === undefined ? row.color : cleanColor(rawColor);
    this.ctx.storage.sql.exec("UPDATE seats SET name = ?, name_key = ?, color = ?, used = 1 WHERE id = ?", name, k, color, row.id);
    return { name, color };
  }

  /** A seat nobody has played on takes the name and colour its first device had, when the name is free (or that device's own, as a guest: `holder`). */
  private firstUse(row: SeatRow, offered: { name: unknown; color: unknown } | null, holder: string | null): void {
    const name = offered ? usableName(offered.name) : "";
    if (name && (nameKey(name) === row.name_key || !this.nameTaken(nameKey(name), holder))) {
      this.ctx.storage.sql.exec("UPDATE seats SET name = ?, name_key = ?, color = ?, used = 1 WHERE id = ?", name, nameKey(name), cleanColor(offered!.color), row.id);
    } else {
      this.ctx.storage.sql.exec("UPDATE seats SET used = 1 WHERE id = ?", row.id);
    }
  }

  /** Whether a name (its nameKey) is someone's: a seat's, or a guest's online now (not `holder`'s own). */
  private nameTaken(k: string, holder: string | null = null): boolean {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM seats WHERE name_key = ?", k).toArray().length > 0) return true;
    return sql.exec("SELECT 1 FROM guest_names WHERE name_key = ? AND until > ? AND holder != ?", k, Date.now(), holder ?? "").toArray().length > 0;
  }

  // ── Guests' names ───────────────────────────────────────────────────────

  /**
   * A guest (no player of a key) takes a name for as long as they are online
   * (`holder`: their browser tab, the same across reloads and worlds). A name
   * a seat has, or another guest online now, is "taken"; their old name is
   * free at once.
   */
  holdGuest(rawName: unknown, holder: string): { name: string } | { error: "taken" | "bad" } {
    const name = usableName(rawName);
    if (!name) return { error: "bad" };
    const k = nameKey(name);
    if (this.nameTaken(k, holder)) return { error: "taken" };
    this.hold(name, k, holder);
    return { name };
  }

  /**
   * A guest joining: the name they asked for if nobody has it, else a new one
   * nobody has (`taken`: they asked for one that is someone's, and must pick
   * another). Nothing usable asked for: a new one, and nothing to pick.
   */
  guestName(rawName: unknown, holder: string): { name: string; taken: boolean } {
    const asked = this.holdGuest(rawName, holder);
    if ("name" in asked) return { name: asked.name, taken: false };
    const name = freshName((k) => this.nameTaken(k, holder));
    this.hold(name, nameKey(name), holder);
    return { name, taken: asked.error === "taken" };
  }

  /** These guests are still online: their names stay theirs a while longer. */
  keepGuests(holders: readonly string[]): void {
    const sql = this.ctx.storage.sql;
    const until = Date.now() + GUEST_HOLD_MS;
    for (let i = 0; i < holders.length; i += 90) {
      const some = holders.slice(i, i + 90);
      sql.exec(`UPDATE guest_names SET until = ? WHERE holder IN (${some.map(() => "?").join(",")})`, until, ...some);
    }
    sql.exec("DELETE FROM guest_names WHERE until < ?", Date.now() - GUEST_HOLD_MS);
  }

  private hold(name: string, k: string, holder: string): void {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM guest_names WHERE holder = ? AND name_key != ?", holder, k);
    sql.exec("INSERT OR REPLACE INTO guest_names (name_key, name, holder, until) VALUES (?, ?, ?, ?)", k, name, holder, Date.now() + GUEST_HOLD_MS);
  }

  /** Makes the seat rows a key is missing (one a seat), each with a fresh username. */
  private giveSeats(key: string): void {
    const row = this.get(key);
    if (!row || row.status !== "paid") return;
    const sql = this.ctx.storage.sql;
    const have = new Set(sql.exec<{ slot: number }>("SELECT slot FROM seats WHERE key = ?", key).toArray().map((r) => r.slot));
    for (let slot = 0; slot < row.seats; slot++) {
      if (have.has(slot)) continue;
      const name = freshName((k) => this.nameTaken(k));
      const id = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, "0")).join("");
      sql.exec("INSERT INTO seats (id, key, slot, name, name_key, color, used, created) VALUES (?, ?, ?, ?, ?, ?, 0, ?)", id, key, slot, name, nameKey(name), randomColor(), Date.now());
    }
  }

  private seatRows(key: string): SeatRow[] {
    const seats = this.get(key)?.seats ?? 0;
    return this.ctx.storage.sql.exec<SeatRow>("SELECT * FROM seats WHERE key = ? AND slot < ? ORDER BY slot", key, seats).toArray();
  }

  private seatIds(key: string): string[] {
    return this.seatRows(key).map((r) => r.id);
  }

  private seatRow(id: string): SeatRow | undefined {
    return this.ctx.storage.sql.exec<SeatRow>("SELECT * FROM seats WHERE id = ?", id).toArray()[0];
  }

  /** Frees the seats of builders their world no longer has. */
  private async sweep(key: string): Promise<void> {
    await Promise.all(
      this.seated(key).map(async (seat) => {
        let there = true;
        try {
          there = await this.env.WORLD.get(this.env.WORLD.idFromName(seat.world)).builds(seat.player, key);
        } catch {
          // That world cannot be asked just now: leave the seat as it is.
        }
        if (!there) this.release(key, seat.world, seat.player);
      }),
    );
  }

  /** Frees seats and sends whoever sat on them back to visiting. */
  private async unseat(seats: readonly Seat[]): Promise<void> {
    this.free(seats);
    await this.tell(seats);
  }

  private free(seats: readonly Seat[]): void {
    for (const seat of seats) this.ctx.storage.sql.exec("DELETE FROM playing WHERE world = ? AND player = ?", seat.world, seat.player);
  }

  /** Sends sessions back to visiting (their world tells the page why). */
  private async tell(seats: readonly Seat[]): Promise<void> {
    await Promise.all(
      seats.map(async (seat) => {
        try {
          await this.env.WORLD.get(this.env.WORLD.idFromName(seat.world)).demote(seat.player);
        } catch {
          // That world is gone or asleep without it: nothing to send back.
        }
      }),
    );
  }

  // ── Replacing a leaked key ──────────────────────────────────────────────

  /** A one-time link for replacing `key`, or null when it is not a paid key with an email. */
  replaceToken(key: string, live: boolean): { token: string; email: string } | null {
    const row = this.get(key);
    if (!row || row.status !== "paid" || row.live !== live || !row.email) return null;
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    this.ctx.storage.sql.exec("DELETE FROM tokens WHERE expires < ?", Date.now());
    this.ctx.storage.sql.exec("INSERT INTO tokens (token, key, expires) VALUES (?, ?, ?)", token, key, Date.now() + TOKEN_MS);
    return { token, email: row.email };
  }

  /**
   * Uses a replace link: the old key is retired (everyone playing with it goes
   * back to visiting) and a new paid key takes its place, with the same buyer
   * and the same seats.
   * Returns the new key and the email to send it to, or null for a used,
   * expired or unknown link.
   */
  async replace(token: string, live: boolean): Promise<{ key: string; old: string; email: string; seats: number } | null> {
    const sql = this.ctx.storage.sql;
    const t = sql.exec<{ key: string; expires: number }>("SELECT key, expires FROM tokens WHERE token = ?", token).toArray()[0];
    sql.exec("DELETE FROM tokens WHERE token = ?", token);
    if (!t || t.expires < Date.now()) return null;
    const old = this.get(t.key);
    if (!old || old.status !== "paid" || old.live !== live || !old.email) return null;
    const key = newKey();
    sql.exec("INSERT INTO keys (key, session, email, live, status, seats, created) VALUES (?, ?, ?, ?, 'paid', ?, ?)", key, old.session, old.email, live ? 1 : 0, old.seats, Date.now());
    // Seats being paid for on the old key right now go to the new one.
    sql.exec("UPDATE purchases SET key = ? WHERE key = ? AND done = 0", key, old.key);
    sql.exec("UPDATE keys SET status = 'retired' WHERE key = ?", old.key);
    // The same players, with the same usernames (and worlds), on the new key.
    // (Its usernames go with it, belonging to no device now: a leaked key's taker may have claimed some, and
    // only the buyer has the new key, so whichever of their devices plays as one first gets it.)
    sql.exec("UPDATE seats SET key = ?, device = '' WHERE key = ?", key, old.key);
    sql.exec("DELETE FROM tokens WHERE key = ?", old.key);
    await this.unseat(this.seated(old.key));
    return { key, old: old.key, email: old.email, seats: old.seats };
  }

  /** Keys bought with this email, newest first (to help someone who lost theirs). */
  findByEmail(email: string): KeyRecord[] {
    return this.ctx.storage.sql
      .exec<Row>("SELECT * FROM keys WHERE email = ? ORDER BY created DESC", email.toLowerCase())
      .toArray()
      .map(toRecord);
  }

  get(key: string): KeyRecord | null {
    const row = this.ctx.storage.sql.exec<Row>("SELECT * FROM keys WHERE key = ?", key).toArray()[0];
    return row ? toRecord(row) : null;
  }
}

/** Whether a device may play as a username: it is that device's, or nobody's yet. (No device known: only nobody's.) */
const mayUse = (r: { device: string }, device: string | null): boolean => !r.device || r.device === device;

/** How long a link that frees a username works, ms. */
const FREE_TOKEN_MS = 24 * 3600_000;

const toSeat = (r: SeatRow): SeatRecord => ({ id: r.id, key: r.key, slot: r.slot, name: r.name, color: r.color });

const toRecord = (r: Row): KeyRecord => ({
  key: r.key,
  session: r.session,
  email: r.email,
  live: r.live === 1,
  status: r.status === "paid" || r.status === "retired" ? r.status : "pending",
  seats: r.seats,
  created: r.created,
});
