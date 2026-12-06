import { DurableObject } from "cloudflare:workers";
import { cleanPlaceAbout, cleanPlaceName, MOST_PLACES, type Online, type OnlinePlayer, type WarMode, PICTURE_EVERY_MS, picturePath, placeRoom, RENAME_EVERY_MS, type PlaceCard, type PlaceKind } from "../src/net/places";
import type { Env } from "./world";

/** A private world as the Atlas keeps it. */
export interface PlaceRecord {
  id: string;
  kind: PlaceKind;
  name: string;
  /** What its owner says about it ("" for nothing). */
  about: string;
  /** The key of the player who made it (everyone on that key builds there too: families build together). */
  owner: string;
  /** The player who made it: its owner (a seat's hidden id; "" for a world made before players had seats, owned by its key). */
  seat: string;
  /** Who else may build there: a player (their seat; "" for a whole key let in), their key (never shown to anyone), and name. */
  builders: { bid: string; key: string; seat: string; name: string }[];
  /** Taken off the list and closed: its owner was banned. */
  hidden: boolean;
  /** A SnapWars room a player made (nobody owns it; everyone plays): how its colours side. */
  mode?: WarMode;
}

/** A public world, as the list needs it. */
export interface PublicWorld {
  id: string;
  name: string;
  room: string;
}

/** Who is asking: a key, and the player on it (a seat's hidden id), when known. */
export interface Who {
  key: string;
  seat?: string | null;
}

interface PlaceRow extends Record<string, SqlStorageValue> {
  id: string;
  kind: string;
  name: string;
  owner: string;
  seat: string;
  created: number;
  renamed: number;
  about: string;
  pic: number;
  hidden: number;
  last: number;
  mode: string;
}

/** A room's count is believed this long after it last said it (a world says it at least every half minute while anyone is there). */
const FRESH_MS = 3 * 60_000;
/** A home page not heard from for this long is not counted as on the site, ms (it asks every 12 s while on screen). */
const LOBBY_MS = 30_000;
/** Most worlds a player can make in a day (deleted ones count). */
const MADE_PER_DAY = 10;
/** A SnapWars room made but nobody in it this long is taken away (made, and the tab closed before it opened). (A room someone was in goes itself, a minute after the last one left.) */
const WAR_UNUSED_MS = 10 * 60_000;
/** Most builders an owner can let in to one world. */
const MOST_BUILDERS = 50;

/**
 * Every private world there is, who owns each and who else may build in it,
 * and how many are in every world now (public ones too), so the list of
 * worlds can put the busiest first. One instance for the whole site.
 *
 * It holds only the small facts: each world's build is in its own World
 * object. When something about a world changes here (its name, who may build,
 * closed), that world is told at once and tells whoever is in it.
 *
 * Bans: a world's owner is a key, but a ban is made on a device. So every
 * device a key is used on is noted here (`seen`): banning a device closes
 * every world of every key it used, and lifting the ban opens them again.
 */
export class Atlas extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, owner TEXT NOT NULL, created INTEGER NOT NULL, renamed INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS places_owner ON places (owner);
      CREATE INDEX IF NOT EXISTS places_last ON places (hidden, last);
      CREATE TABLE IF NOT EXISTS made (key TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS made_key ON made (key, at);
      CREATE TABLE IF NOT EXISTS builders (place TEXT NOT NULL, bid TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (place, key));
      CREATE TABLE IF NOT EXISTS present (room TEXT PRIMARY KEY, players INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lobby (tab TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS seen (uid TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, key));
      CREATE INDEX IF NOT EXISTS seen_key ON seen (key);
      CREATE TABLE IF NOT EXISTS banned (key TEXT PRIMARY KEY, uid TEXT NOT NULL, at INTEGER NOT NULL);`);
    // (Worlds made before they had descriptions.)
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(places)").toArray().map((c) => c.name);
    if (!columns.includes("about")) sql.exec("ALTER TABLE places ADD COLUMN about TEXT NOT NULL DEFAULT ''");
    // (And before they had pictures: when the last was taken, 0 for none.)
    if (!columns.includes("pic")) sql.exec("ALTER TABLE places ADD COLUMN pic INTEGER NOT NULL DEFAULT 0");
    // (And before worlds belonged to a player of a key rather than the key: "", owned by the key until moved over; see ownerSeats.)
    if (!columns.includes("seat")) sql.exec("ALTER TABLE places ADD COLUMN seat TEXT NOT NULL DEFAULT ''");
    sql.exec("CREATE INDEX IF NOT EXISTS places_seat ON places (seat)");
    // (And before players could make SnapWars rooms: "" for a world, else the room's mode.)
    if (!columns.includes("mode")) sql.exec("ALTER TABLE places ADD COLUMN mode TEXT NOT NULL DEFAULT ''");
    if (!sql.exec<{ name: string }>("PRAGMA table_info(builders)").toArray().some((c) => c.name === "seat")) sql.exec("ALTER TABLE builders ADD COLUMN seat TEXT NOT NULL DEFAULT ''");
    // Who is in each room (names and colours, for "Who's online"), and who is on each home page.
    if (!sql.exec<{ name: string }>("PRAGMA table_info(present)").toArray().some((c) => c.name === "who")) sql.exec("ALTER TABLE present ADD COLUMN who TEXT NOT NULL DEFAULT '[]'");
    if (!sql.exec<{ name: string }>("PRAGMA table_info(lobby)").toArray().some((c) => c.name === "name")) {
      sql.exec("ALTER TABLE lobby ADD COLUMN name TEXT NOT NULL DEFAULT ''");
      sql.exec("ALTER TABLE lobby ADD COLUMN color TEXT NOT NULL DEFAULT ''");
    }
  }

  // ── How many are where ─────────────────────────────────────────────────

  /** A room says how many are in it now, and who (their names and colours). */
  present(room: string, players: number, who: { name: string; color: string }[] = []): void {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    if (players > 0) sql.exec("INSERT OR REPLACE INTO present (room, players, at, who) VALUES (?, ?, ?, ?)", room, players, now, JSON.stringify(who.slice(0, 200)));
    else sql.exec("DELETE FROM present WHERE room = ?", room);
    if (room.startsWith("place-")) sql.exec("UPDATE places SET last = ? WHERE id = ?", now, room.slice("place-".length));
  }

  /** How many are in each of these rooms now. */
  counts(rooms: readonly string[]): number[] {
    const fresh = this.fresh();
    return rooms.map((room) => fresh.get(room) ?? 0);
  }

  /** Every room with anyone in it now (for the owner's admin panel, and to find a banned device wherever it is). */
  rooms(): string[] {
    return [...this.fresh().keys()].sort();
  }

  private fresh(): Map<string, number> {
    const since = Date.now() - FRESH_MS;
    return new Map(this.ctx.storage.sql.exec<{ room: string; players: number }>("SELECT room, players FROM present WHERE at >= ?", since).toArray().map((r) => [r.room, r.players]));
  }

  // ── The list of worlds ─────────────────────────────────────────────────

  /**
   * One page of every world there is: the public worlds always first, in
   * their order (Earth, Moon, Mars, SnapWars), then the private ones, the
   * busiest first, then those last visited most recently. `who`: worlds that
   * player made are marked as yours, and come first among equals.
   */
  list(publics: readonly PublicWorld[], offset: number, limit: number, who: Who | null, tab: { tab: string; name: string; color: string } | null = null): { places: PlaceCard[]; more: boolean; online: Online } {
    this.sweepWars();
    // A home page on screen asks every few seconds: that is how it counts as there (with its player's name, for "Who's online").
    if (tab) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO lobby (tab, at, name, color) VALUES (?, ?, ?, ?)", tab.tab, Date.now(), tab.name, tab.color);
    const yours = (r: PlaceRow) => !!who && ownedBy(r, who);
    const fresh = this.fresh();
    const count = (room: string) => fresh.get(room) ?? 0;
    const want = Math.max(0, offset) + Math.max(1, limit);
    // Every private world with anyone in it now is in the page or before it, by count; then the rest, by when last visited.
    const busy = [...fresh.keys()].filter((r) => r.startsWith("place-")).map((r) => r.slice("place-".length));
    const rows = new Map<string, PlaceRow>();
    const sql = this.ctx.storage.sql;
    for (let i = 0; i < busy.length; i += 90) {
      const some = busy.slice(i, i + 90);
      for (const row of sql.exec<PlaceRow>(`SELECT * FROM places WHERE hidden = 0 AND id IN (${some.map(() => "?").join(",")})`, ...some)) rows.set(row.id, row);
    }
    for (const row of sql.exec<PlaceRow>("SELECT * FROM places WHERE hidden = 0 ORDER BY last DESC LIMIT ?", want + 1)) rows.set(row.id, row);
    const all: (PlaceCard & { at: number; rank: number })[] = [
      ...publics.map((w, i) => ({ id: w.id, kind: w.id, name: w.name, players: count(w.room), at: Infinity, rank: -publics.length + i })),
      ...[...rows.values()].map((r) => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        players: count(placeRoom(r.id)),
        private: true,
        ...(r.about ? { about: r.about } : {}),
        ...(r.pic ? { pic: r.pic } : {}),
        ...(r.mode ? { mode: r.mode as WarMode } : yours(r) ? { mine: true } : {}),
        at: r.last,
        rank: !r.mode && yours(r) ? -publics.length - 1 : 0,
      })),
    ];
    all.sort((a, b) => Number(!!a.private) - Number(!!b.private) || (a.private ? b.players - a.players || a.rank - b.rank || b.at - a.at : a.rank - b.rank));
    const total = publics.length + (sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM places WHERE hidden = 0").one().n);
    const page = all.slice(offset, want).map(({ at: _at, rank: _rank, ...card }) => card);
    return { places: page, more: want < total, online: this.online(fresh) };
  }

  /**
   * How many are on the site now: everyone in a world (as the worlds last
   * said), and the home pages on screen (heard from within LOBBY_MS: a page
   * hidden, or closed without saying, drops out by then).
   */
  private online(fresh: Map<string, number>): Online {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM lobby WHERE at < ?", Date.now() - LOBBY_MS);
    const home = sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM lobby").one().n;
    return { worlds: [...fresh.values()].reduce((a, b) => a + b, 0), home };
  }

  /**
   * "Who's online": everyone in a world (as each world last said), with the
   * world (public, or a private one on the list; one taken off it is not
   * named), then everyone on a home page. The busiest worlds first.
   */
  whoOnline(publics: readonly PublicWorld[]): OnlinePlayer[] {
    const sql = this.ctx.storage.sql;
    const since = Date.now() - FRESH_MS;
    const rooms = sql.exec<{ room: string; players: number; who: string }>("SELECT room, players, who FROM present WHERE at >= ? ORDER BY players DESC", since).toArray();
    const out: OnlinePlayer[] = [];
    for (const r of rooms) {
      let world: OnlinePlayer["world"] | undefined;
      const pub = publics.find((w) => w.room === r.room);
      if (pub) world = { id: pub.id, kind: pub.id, name: pub.name };
      else if (r.room.startsWith("place-")) {
        const row = sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ? AND hidden = 0", r.room.slice("place-".length)).toArray()[0];
        if (row) world = { id: row.id, kind: row.kind, name: row.name, private: true, ...(row.mode ? { mode: row.mode as WarMode } : {}), ...(row.pic ? { pic: row.pic } : {}) };
      }
      if (!world) continue;
      let who: { name: string; color: string }[] = [];
      try {
        who = JSON.parse(r.who) as { name: string; color: string }[];
      } catch {
        // (Said before rooms told their names: counted, not named.)
      }
      for (const p of who) out.push({ name: p.name, color: p.color, world });
    }
    sql.exec("DELETE FROM lobby WHERE at < ?", Date.now() - LOBBY_MS);
    for (const p of sql.exec<{ name: string; color: string }>("SELECT name, color FROM lobby WHERE name != '' ORDER BY at DESC LIMIT 200")) out.push({ name: p.name, color: p.color });
    return out;
  }

  /** The home pages on screen now, newest first: each one's player (a page too old to say has no name). For the admin panel. */
  homePages(): { name: string; color: string }[] {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM lobby WHERE at < ?", Date.now() - LOBBY_MS);
    return sql.exec<{ name: string; color: string }>("SELECT name, color FROM lobby ORDER BY at DESC LIMIT 500").toArray().map((p) => ({ name: p.name, color: p.color }));
  }

  /** A home page is gone (closed, or a world opened in it). */
  leftHome(tab: string): void {
    this.ctx.storage.sql.exec("DELETE FROM lobby WHERE tab = ?", tab);
  }

  /** The worlds a player made. */
  mine(who: Who): PlaceCard[] {
    const fresh = this.fresh();
    return this.ctx.storage.sql
      .exec<PlaceRow>("SELECT * FROM places WHERE mode = '' AND (owner = ? OR (seat != '' AND seat = ?)) ORDER BY created", who.key, who.seat ?? "")
      .toArray()
      .filter((r) => ownedBy(r, who))
      .map((r) => ({ id: r.id, kind: r.kind, name: r.name, players: fresh.get(placeRoom(r.id)) ?? 0, private: true, mine: true, ...(r.about ? { about: r.about } : {}), ...(r.pic ? { pic: r.pic } : {}) }));
  }

  // ── Making and changing a world ────────────────────────────────────────

  /**
   * A new private world, made by a player (`seat`) of a paid key (the Worker
   * has checked both). Each player can have MOST_PLACES worlds of their own.
   * `from`: the private world it is a copy of (anyone's; the Worker then has
   * the new World take its build). It says so until its owner writes something else.
   */
  create(key: string, seat: string, kind: PlaceKind, rawName: unknown, from?: string): { id: string } | { error: string } {
    const clean = cleanPlaceName(rawName);
    if ("error" in clean) return clean;
    const sql = this.ctx.storage.sql;
    let about = "";
    if (from) {
      const source = sql.exec<{ name: string; kind: string }>("SELECT name, kind FROM places WHERE id = ? AND hidden = 0 AND mode = ''", from).toArray()[0];
      if (!source || source.kind !== kind) return { error: "That world cannot be copied." };
      const said = cleanPlaceAbout(`A copy of ${source.name}`);
      about = "about" in said ? said.about : "";
    }
    if (sql.exec("SELECT 1 FROM banned WHERE key = ?", key).toArray().length > 0) return { error: "This key cannot make worlds." };
    const have = this.mine({ key, seat }).length;
    if (have >= MOST_PLACES) return { error: `You have ${MOST_PLACES} worlds already. Delete one to make another.` };
    // (Deleting and making again, over and over, would fill everyone's list.)
    const day = Date.now() - 24 * 3600_000;
    sql.exec("DELETE FROM made WHERE at < ?", day);
    if (sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM made WHERE key = ?", seat).one().n >= MADE_PER_DAY) return { error: "You have made a lot of worlds today. Try again tomorrow." };
    let id = "";
    do id = `${kind}-${randomId(8)}`;
    while (sql.exec("SELECT 1 FROM places WHERE id = ?", id).toArray().length > 0);
    const now = Date.now();
    sql.exec("INSERT INTO places (id, kind, name, owner, seat, created, renamed, hidden, last, about) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)", id, kind, clean.name, key, seat, now, now, about);
    sql.exec("INSERT INTO made (key, at) VALUES (?, ?)", seat, now);
    return { id };
  }

  /**
   * A new SnapWars room, made by a player of a paid key (the Worker has
   * checked both), named for them. As many as anyone likes: each goes once
   * nobody is in it (see sweepWars, and World.alarm).
   */
  createWar(key: string, seat: string, kind: PlaceKind, mode: WarMode, name: string): { id: string } | { error: string } {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM banned WHERE key = ?", key).toArray().length > 0) return { error: "This key cannot make worlds." };
    this.sweepWars();
    let id = "";
    do id = `${kind}-${randomId(8)}`;
    while (sql.exec("SELECT 1 FROM places WHERE id = ?", id).toArray().length > 0);
    const now = Date.now();
    sql.exec("INSERT INTO places (id, kind, name, owner, seat, created, renamed, hidden, last, mode) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)", id, kind, name.slice(0, 40), key, seat, now, now, mode);
    return { id };
  }

  /** A SnapWars room's last player left a minute ago: it is gone from the list (its World wipes itself). */
  endWar(id: string): void {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM places WHERE id = ? AND mode != ''", id).toArray().length === 0) return;
    sql.exec("DELETE FROM places WHERE id = ?", id);
    sql.exec("DELETE FROM present WHERE room = ?", placeRoom(id));
  }

  /** SnapWars rooms nobody has been in for a while (made, and never opened): gone, and their Worlds wiped. */
  private sweepWars(): void {
    const sql = this.ctx.storage.sql;
    const fresh = this.fresh();
    const old = sql.exec<{ id: string }>("SELECT id FROM places WHERE mode != '' AND last < ?", Date.now() - WAR_UNUSED_MS).toArray().map((r) => r.id).filter((id) => !fresh.get(placeRoom(id)));
    for (const id of old) {
      this.endWar(id);
      this.world(id).placeGone(true).catch(() => {});
    }
  }

  /** A private world, as its World object needs it; null when there is no such world. */
  place(id: string): PlaceRecord | null {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ?", id).toArray()[0];
    if (!row) return null;
    const builders = sql.exec<{ bid: string; key: string; seat: string; name: string }>("SELECT bid, key, seat, name FROM builders WHERE place = ? ORDER BY at", id).toArray().map((b) => ({ bid: b.bid, key: b.key, seat: b.seat, name: b.name }));
    return { id: row.id, kind: row.kind as PlaceKind, name: row.name, about: row.about ?? "", owner: row.owner, seat: row.seat, builders, hidden: row.hidden === 1, ...(row.mode ? { mode: row.mode as WarMode } : {}) };
  }

  /** Its owner renames a world, and (`rawAbout` given) says what it is. A change waits a minute after the last one. */
  async rename(id: string, owner: Who, rawName: unknown, rawAbout?: unknown): Promise<{ name: string; about: string } | { error: string }> {
    const row = this.owned(id, owner);
    if (!row) return { error: "Only the owner can rename this world." };
    const clean = cleanPlaceName(rawName);
    if ("error" in clean) return clean;
    const said = rawAbout === undefined ? { about: row.about ?? "" } : cleanPlaceAbout(rawAbout);
    if ("error" in said) return said;
    if (clean.name === row.name && said.about === (row.about ?? "")) return { ...clean, ...said };
    const now = Date.now();
    if (now - row.renamed < RENAME_EVERY_MS) return { error: "Wait a minute before changing it again." };
    this.ctx.storage.sql.exec("UPDATE places SET name = ?, about = ?, renamed = ? WHERE id = ?", clean.name, said.about, now, id);
    await this.tell(id);
    return { ...clean, ...said };
  }

  /** The site's owner sets a world's name (one that got past the filter but should not have). */
  async setName(id: string, name: string): Promise<boolean> {
    const clean = cleanPlaceName(name);
    if ("error" in clean || this.ctx.storage.sql.exec("SELECT 1 FROM places WHERE id = ?", id).toArray().length === 0) return false;
    this.ctx.storage.sql.exec("UPDATE places SET name = ? WHERE id = ?", clean.name, id);
    await this.tell(id);
    return true;
  }

  /**
   * Its owner lets a paid player build in a world: that player (`seat`), or
   * with no seat a whole key (support). Other players on the owner's own key
   * are let in like anyone else: a world is its player's, not its key's.
   */
  async letIn(id: string, owner: Who, key: string, seat: string, name: string): Promise<boolean> {
    const row = this.owned(id, owner);
    if (!row || ownedBy(row, { key, seat })) return false;
    const sql = this.ctx.storage.sql;
    // (The same player again: their name is brought up to date. A whole key is one row; a player of it is another.)
    if (sql.exec("SELECT 1 FROM builders WHERE place = ? AND key = ? AND seat = ?", id, key, seat).toArray().length > 0) {
      sql.exec("UPDATE builders SET name = ? WHERE place = ? AND key = ? AND seat = ?", name.slice(0, 40), id, key, seat);
      await this.tell(id);
      return true;
    }
    if (sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM builders WHERE place = ?", id).one().n >= MOST_BUILDERS) return false;
    sql.exec("INSERT INTO builders (place, bid, key, seat, name, at) VALUES (?, ?, ?, ?, ?, ?)", id, randomId(10), key, seat, name.slice(0, 40), Date.now());
    await this.tell(id);
    return true;
  }

  /** The site's owner lets a key build in a world (support): every player on it. */
  async adminLetIn(id: string, key: string): Promise<boolean> {
    const row = this.ctx.storage.sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ?", id).toArray()[0];
    return row ? this.letIn(id, { key: row.owner, seat: row.seat }, key, "", "Let in by SnapFort") : false;
  }

  /** The site's owner gives a world to another player (their key and seat): it is theirs, counted among their worlds. */
  async give(id: string, key: string, seat: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM places WHERE id = ?", id).toArray().length === 0) return false;
    sql.exec("UPDATE places SET owner = ?, seat = ? WHERE id = ?", key, seat, id);
    // (Its new owner needs no letting in.)
    sql.exec("DELETE FROM builders WHERE place = ? AND key = ? AND seat = ?", id, key, seat);
    await this.tell(id);
    return true;
  }

  /** A player's name changed: wherever they were let build, the list says the new one. */
  async builderRenamed(seat: string, name: string): Promise<void> {
    const sql = this.ctx.storage.sql;
    const places = sql.exec<{ place: string }>("SELECT place FROM builders WHERE seat = ?", seat).toArray().map((r) => r.place);
    if (places.length === 0) return;
    sql.exec("UPDATE builders SET name = ? WHERE seat = ?", name.slice(0, 40), seat);
    await Promise.all(places.map((id) => this.tell(id)));
  }

  /** Worlds made before they belonged to a player: the keys that own them (see ownerSeats). */
  unseated(): string[] {
    return this.ctx.storage.sql.exec<{ owner: string }>("SELECT DISTINCT owner FROM places WHERE seat = ''").toArray().map((r) => r.owner);
  }

  /** Those worlds now belong to a player of their key (its first): `seats` maps each key to that player. */
  async ownerSeats(seats: Record<string, string>): Promise<number> {
    const sql = this.ctx.storage.sql;
    let moved = 0;
    for (const [key, seat] of Object.entries(seats)) {
      const ids = sql.exec<{ id: string }>("SELECT id FROM places WHERE owner = ? AND seat = ''", key).toArray().map((r) => r.id);
      sql.exec("UPDATE places SET seat = ? WHERE owner = ? AND seat = ''", seat, key);
      moved += ids.length;
      await Promise.all(ids.map((id) => this.tell(id)));
    }
    return moved;
  }

  /**
   * A key was replaced (it leaked): the new one owns what the old one owned,
   * may build wherever the old one could, and is closed with it if it was.
   */
  async rekey(old: string, key: string): Promise<void> {
    const sql = this.ctx.storage.sql;
    const touched = new Set([
      ...sql.exec<{ id: string }>("SELECT id FROM places WHERE owner = ?", old).toArray().map((r) => r.id),
      ...sql.exec<{ place: string }>("SELECT place FROM builders WHERE key = ?", old).toArray().map((r) => r.place),
    ]);
    sql.exec("UPDATE places SET owner = ? WHERE owner = ?", key, old);
    sql.exec("UPDATE OR IGNORE builders SET key = ? WHERE key = ?", key, old);
    sql.exec("DELETE FROM builders WHERE key = ?", old);
    sql.exec("UPDATE OR IGNORE seen SET key = ? WHERE key = ?", key, old);
    sql.exec("INSERT OR IGNORE INTO banned (key, uid, at) SELECT ?, uid, at FROM banned WHERE key = ?", key, old);
    await Promise.all([...touched].map((id) => this.tell(id)));
  }

  /** Its owner stops someone building in a world: a player who is there (their seat, and their key: a whole key let in stops too), or by `bid` (from the list). */
  async letOut(id: string, owner: Who, who: { key?: string; seat?: string; bid?: string }): Promise<boolean> {
    if (!this.owned(id, owner)) return false;
    const sql = this.ctx.storage.sql;
    if (who.key) sql.exec("DELETE FROM builders WHERE place = ? AND key = ? AND (seat = '' OR seat = ?)", id, who.key, who.seat ?? "");
    else if (who.bid) sql.exec("DELETE FROM builders WHERE place = ? AND bid = ?", id, who.bid);
    else return false;
    await this.tell(id);
    return true;
  }

  /** Its owner deletes a world: it is gone from the list, and whoever is in it is sent home. */
  async remove(id: string, owner: Who): Promise<boolean> {
    if (!this.owned(id, owner)) return false;
    return this.removeAny(id);
  }

  /** The site's owner deletes a world, whoever's it is: gone the same way. */
  async removeAny(id: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM places WHERE id = ?", id).toArray().length === 0) return false;
    sql.exec("DELETE FROM places WHERE id = ?", id);
    sql.exec("DELETE FROM builders WHERE place = ?", id);
    sql.exec("DELETE FROM present WHERE room = ?", placeRoom(id));
    await this.env.MEDIA?.delete(picturePath(id)).catch(() => {});
    await this.world(id).placeGone(true).catch(() => {});
    return true;
  }

  // ── Pictures ───────────────────────────────────────────────────────────

  /**
   * May this player give this world a new picture now: its owner, or a
   * builder let in, the world open, and its last picture taken long enough ago (one
   * every PICTURE_EVERY_MS, whoever takes it; a little early is let through).
   */
  mayPicture(id: string, who: Who): "yes" | "no" | "soon" {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ?", id).toArray()[0];
    if (!row || row.hidden === 1) return "no";
    if (!ownedBy(row, who) && sql.exec("SELECT 1 FROM builders WHERE place = ? AND key = ? AND (seat = '' OR seat = ?)", id, who.key, who.seat ?? "").toArray().length === 0) return "no";
    return Date.now() - row.pic >= PICTURE_EVERY_MS - 60_000 ? "yes" : "soon";
  }

  /** A new picture of this world is in the bucket. */
  pictured(id: string): number {
    const now = Date.now();
    this.ctx.storage.sql.exec("UPDATE places SET pic = ? WHERE id = ?", now, id);
    return now;
  }

  /** The site's owner takes a world's picture down (back to the plain one of what it is made from). */
  async unpicture(id: string): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE places SET pic = 0 WHERE id = ?", id);
    await this.env.MEDIA?.delete(picturePath(id)).catch(() => {});
  }

  private owned(id: string, owner: Who): PlaceRow | null {
    const row = this.ctx.storage.sql.exec<PlaceRow>("SELECT * FROM places WHERE id = ?", id).toArray()[0];
    // (Nobody owns a SnapWars room: nobody renames it, lets anyone in, or deletes it.)
    return row && !row.mode && ownedBy(row, owner) && row.hidden === 0 ? row : null;
  }

  // ── Bans ───────────────────────────────────────────────────────────────

  /** A key was used on a device (its public id). */
  saw(uid: string, key: string): void {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO seen (uid, key, at) VALUES (?, ?, ?)", uid, key, Date.now());
  }

  /** A device was banned: every world of every key it used is closed and taken off the list. Returns their ids. */
  async banned(uid: string): Promise<string[]> {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const keys = sql.exec<{ key: string }>("SELECT key FROM seen WHERE uid = ?", uid).toArray().map((r) => r.key);
    const ids: string[] = [];
    for (const key of keys) {
      sql.exec("INSERT OR IGNORE INTO banned (key, uid, at) VALUES (?, ?, ?)", key, uid, now);
      for (const row of sql.exec<{ id: string }>("SELECT id FROM places WHERE owner = ? AND hidden = 0", key).toArray()) ids.push(row.id);
    }
    for (const id of ids) sql.exec("UPDATE places SET hidden = 1 WHERE id = ?", id);
    await Promise.all(ids.map((id) => this.world(id).placeGone(false).catch(() => {})));
    return ids;
  }

  /** A ban was lifted: the worlds it closed are open again. Returns their ids. */
  async unbanned(uid: string): Promise<string[]> {
    const sql = this.ctx.storage.sql;
    const keys = sql.exec<{ key: string }>("SELECT key FROM banned WHERE uid = ?", uid).toArray().map((r) => r.key);
    sql.exec("DELETE FROM banned WHERE uid = ?", uid);
    const ids: string[] = [];
    for (const key of keys) {
      // (Still closed when another banned device used the same key.)
      if (sql.exec("SELECT 1 FROM banned WHERE key = ?", key).toArray().length > 0) continue;
      for (const row of sql.exec<{ id: string }>("SELECT id FROM places WHERE owner = ? AND hidden = 1", key).toArray()) ids.push(row.id);
    }
    for (const id of ids) sql.exec("UPDATE places SET hidden = 0 WHERE id = ?", id);
    await Promise.all(ids.map((id) => this.tell(id)));
    return ids;
  }

  /** For the owner's admin panel: every private world, newest first, with its owner's key. */
  all(limit: number): (PlaceCard & { owner: string; hidden: boolean; created: number })[] {
    const fresh = this.fresh();
    return this.ctx.storage.sql
      .exec<PlaceRow>("SELECT * FROM places ORDER BY created DESC LIMIT ?", Math.min(1000, Math.max(1, limit)))
      .toArray()
      .map((r) => ({ id: r.id, kind: r.kind, name: r.name, players: fresh.get(placeRoom(r.id)) ?? 0, private: true, owner: r.owner, hidden: r.hidden === 1, created: r.created }));
  }

  // ── Telling a world ────────────────────────────────────────────────────

  private world(id: string) {
    return this.env.WORLD.get(this.env.WORLD.idFromName(placeRoom(id)));
  }

  /** A world's facts changed: it hears them now (and tells whoever is there). */
  private async tell(id: string): Promise<void> {
    const record = this.place(id);
    if (record) await this.world(id).placeChanged(record).catch(() => {});
  }
}

/**
 * Whether `who` owns a world: the player who made it. A world from before
 * worlds belonged to players is owned by any player of its key.
 */
function ownedBy(row: { owner: string; seat: string }, who: Who): boolean {
  return row.seat ? row.seat === who.seat : row.owner === who.key;
}

function randomId(length: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
}
