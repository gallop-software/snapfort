import { DurableObject } from "cloudflare:workers";
import { BuildState, type BuildOp } from "../src/game/buildState";
import { LEVEL, MAX_LEVEL } from "../src/game/constants";
import { findLooseAfterRemoval, findUnsupported } from "../src/game/structure";
import { fallEnd, flightFrom, planFall, wayCrossed, type Fall } from "../src/game/fall";
import type { Room } from "../src/worlds/serverDoors";
import { cutsIntoBody, type Box } from "../src/game/solids";
import { findImpact, hitPoints, launchPoint, pieceBounds, planFlight, strike, throwVelocity, trebuchetBase, type Flight, type Vec } from "../src/game/trebuchet";
import { materialAllowed, type Piece } from "../src/game/pieces";
import { halfCellsOf, saidName, type Environment } from "../src/game/environments";
import { DEFAULT_WORLD, OWNABLE, serverOf, worldOf, WORLDS } from "../src/worlds";
import { cleanKey } from "../src/net/keys";
import type { Ledger } from "./ledger";
import type { Atlas, PlaceRecord, Who } from "./atlas";
import { cleanPlaceId, cleanWarMode, kindOf, placeRoom, type PlaceInfo, type WarMode } from "../src/net/places";
import type { Moderation, SaidLine } from "./moderation";
import { stripeLive, type StripeEnv } from "./stripe";
import type { MailBinding } from "./mail";
import { applyAction } from "../src/net/authority";
import { engineInTheWay } from "../src/game/keepOut";
import { cleanChat, cleanEnoughName, FEED_LINES, FLOOD_MS, flooding, NEAR_RANGE, PIN_RANGE, RECENT_MS } from "../src/net/chat";
import { cleanDevice, cleanReason, SAID_KEPT, SAID_KEPT_MS, uidOf } from "../src/net/moderation";
import {
  chunkOf,
  cleanColor,
  cleanName,
  cleanSeatId,
  decodeOp,
  decodePieces,
  encodeOp,
  encodePiece,
  BUILD_ID,
  olderBuild,
  PROTOCOL_VERSION,
  type ServerMessage,
  type WireMove,
  type WireOp,
  type WirePiece,
  type WirePlayer,
  type WireSaid,
  type WireSeat,
} from "../src/net/protocol";

export interface Env extends StripeEnv {
  WORLD: DurableObjectNamespace<World>;
  LEDGER: DurableObjectNamespace<Ledger>;
  /** Every private world, and how many are in each world (see worker/atlas.ts). */
  ATLAS: DurableObjectNamespace<Atlas>;
  /** Reports and bans (see worker/moderation.ts). */
  MODERATION: DurableObjectNamespace<Moderation>;
  ASSETS: Fetcher;
  ADMIN_SECRET?: string;
  /** Cloudflare Email Service: sends buyers their keys. */
  EMAIL?: MailBinding;
  /** The Studio bucket behind cdn.snapfort.io: private worlds' pictures. */
  MEDIA?: R2Bucket;
}

/** Kept with each socket, so it survives the object hibernating. */
interface Attachment extends WirePlayer {
  move?: WireMove;
  /** The trebuchet they are on, and when it can throw again (ms): kept here so they survive the object sleeping. */
  crew?: string;
  readyAt?: number;
  /** May build and work trebuchets here (in a paid world: has a seat on a Full Game key; else a visitor). */
  builder?: boolean;
  /** The Full Game key they have a seat on (in any world, free ones too): freed when they leave. Without one they play free. */
  key?: string;
  /** A good key they hold with no seat (every seat of it was in use, or theirs was taken). */
  spare?: string;
  /** The browser tab (the same across reloads): joining again from it replaces this connection. */
  tab?: string;
  /** Their device's public id (see moderation.ts), when their page sent a device id. */
  uid?: string;
  /** The page's build; when it is not this server's, the page is "outdated": it can watch, not move or build. */
  build?: string;
  outdated?: boolean;
  /** Playing (not only on the menu): their coming was told, and their going will be. */
  here?: boolean;
  /** When they joined (ms): until their first heartbeat, that counts as heard from. */
  joined?: number;
  /**
   * When they last did something here (moved, looked around, built, chatted), ms; on joining, as long
   * ago as their page says it was last touched. Missing: a page too old to say (it is outdated, so cannot play).
   */
  active?: number;
  /** In a private world: builds there because its owner let their key in. */
  letIn?: boolean;
  /** The seat of `key` they play on (its username is their name). */
  seat?: string;
}

/** How often silent connections are looked for, and how long silence lasts before one is dropped, ms. */
const SWEEP_MS = 30_000;
const STALE_MS = 90_000;
/** What a player does (not what their page sends by itself): it says they are at the screen. */
const DOINGS = new Set(["act", "move", "say", "fire", "board", "leave", "w", "let", "rename", "unmake", "name", "report"]);
/** Just after joining, a page sends some of those by itself (where it stands, again): not counted as doing. */
const SETTLING_MS = 5_000;
/** How stale the kept `active` may get before it is written to the socket again (it survives hibernation there), ms. */
const ACTIVE_KEEP_MS = 30_000;
/** The longest idle a page is believed about (a week), ms. */
const IDLE_CAP_MS = 7 * 24 * 3_600_000;
/** Most builders connected at once. */
const MAX_PLAYERS = 120;
/** Most pieces in the world. */
const MAX_PIECES = 60_000;
/** Most pieces in one chunk, so a chunk's row stays well under SQLite's 2 MB limit. */
const MAX_CHUNK_PIECES = 8_000;
/** Log entries per saved row, for the same reason. */
const LOG_ROW_ENTRIES = 4_000;
/** Largest message accepted, in characters. */
const MAX_MESSAGE = 64 * 1024;
/** Most operations in one action (a big collapse is a single action). */
const MAX_OPS = 5_000;
/**
 * Pieces a builder may place or edit per second, with room for a burst. Removing costs
 * little: knocking down a base brings the rest down anyway, and vandalism is
 * undone with the admin rollback.
 */
const OPS_PER_SECOND = 40;
const OPS_BURST = 2_000;
const REMOVE_COST = 0.1;
/** Messages a builder may send per second (positions included). */
const MESSAGES_PER_SECOND = 60;
/** Changes are saved this long after the first unsaved one. */
const FLUSH_MS = 5_000;
/** Builder positions go out this often while anyone is moving. */
const TICK_MS = 100;
/** The position broadcast stops after this many quiet ticks. */
const IDLE_TICKS = 20;
/** A private world's facts (owner, who may build) are asked for again when someone joins this long after they were last had, ms. */
const PLACE_FRESH_MS = 60_000;
/** A SnapWars room a player made goes this long after the last person in it left (not at once: a reload, or a dropped connection, is not the war's end). */
const WAR_EMPTY_MS = 60_000;
/** How long the change log is kept, for rolling back vandalism. */
const LOG_MS = 7 * 24 * 3600_000;
/** Positions accepted, in centimetres: the building area plus a margin, and as high as a world's own flying can take a builder. */
const MAX_COORD = 60_000;
const MAX_HEIGHT = 150_000;

/** One logged change: time, who, the operation and what undoes it. */
type LogEntry = [number, string, WireOp, WireOp];

/** Whether a player may build here, and the key they have a seat on (paid: in any world); `full`: their key is good but every seat is in use. */
interface Access {
  builder: boolean;
  key?: string;
  full?: boolean;
  seats?: number;
  /** The good key that has no seat for them (`full`). */
  spare?: string;
  /** The seat of `key` they are on: its username and colour are theirs. */
  seat?: WireSeat;
}

/** Who is in a world now and how big its build is, for the owner's admin panel. */
export interface Roster {
  env: string;
  pieces: number;
  /** How many times anyone has ever joined. */
  joins: number;
  /** The build of the code this world is running (an old one: it has not restarted since a deploy). */
  code?: string;
  players: { id: string; name: string; color: string; uid: string | null; joined: number | null; active: number | null; builder: boolean; key: string | null; spare: string | null; outdated: boolean }[];
}

/**
 * The one shared world. Holds the build in memory with the same rules the game
 * uses, saves it to this object's SQLite database in chunks a few seconds after
 * it changes, and relays every change and every builder's position to everyone
 * connected.
 *
 * Uses the WebSocket Hibernation API: with nobody moving and nothing left to
 * save, there are no timers, so the object can sleep. On waking, the
 * constructor reloads the build from the database (everything was saved
 * before it could sleep) and the builders from their sockets.
 */
export class World extends DurableObject<Env> {
  private readonly build = new BuildState();
  /** Piece ids by chunk, so a changed chunk can be saved as one row. */
  private readonly chunks = new Map<string, Set<string>>();
  private readonly dirty = new Set<string>();
  private unsavedLog: LogEntry[] = [];
  private loading = true;

  private readonly players = new Map<WebSocket, Attachment>();
  /** Latest position of each builder that moved since the last broadcast. */
  private readonly moves = new Map<string, WireMove>();
  private readonly budgets = new Map<WebSocket, { tokens: number; at: number }>();
  private readonly messageCounts = new Map<WebSocket, { count: number; second: number }>();

  /** Trebuchet id → id of the builder on it, and the reverse. */
  private readonly crews = new Map<string, string>();
  private readonly crewOf = new Map<string, string>();
  /** When each trebuchet may throw again (ms). */
  private readonly readyAt = new Map<string, number>();
  /** Hits taken by pieces that have not broken yet. */
  private readonly damage = new Map<string, number>();
  private damageDirty = false;
  private nextShot = 1;
  /** Builders in the air or getting up, until when (ms). */
  private readonly downUntil = new Map<string, number>();
  /** Builders in the air on a planned flight: the flight, and when it began (ms). */
  private readonly flights = new Map<string, { fall: Fall; start: number; planned: Fall }>();

  /**
   * Chat, in memory only (nothing said is ever saved): when each builder sent
   * their last few messages (against floods), and the last few world-wide
   * lines for builders who just arrived.
   */
  private readonly talk = new Map<string, number[]>();
  private recentLines: { at: number; said: WireSaid }[] = [];
  /**
   * The last few things each builder here said (SAID_KEPT, for SAID_KEPT_MS),
   * in memory only and forgotten when they leave: when someone reports them,
   * the report shows the owner what was said.
   */
  private readonly saidBy = new Map<string, SaidLine[]>();

  /** Which world this is: set once, by the Worker, and saved. Until then, the first world. */
  private environment: Environment = DEFAULT_WORLD;
  /** Whether that has been settled (saved, or told by the Worker). */
  private environmentKnown = false;
  /** This world's name ("main", "moon", a test world's): set once, by the Worker, and saved. */
  private name = "";
  /**
   * A private world (see worker/atlas.ts): its id, set once by the Worker and
   * saved; and its facts (name, owner, who may build) as the Atlas last said,
   * null when it has none (no such world, or deleted). Null id: a public world.
   */
  private place: string | null = null;
  private placeRecord: PlaceRecord | null = null;
  private placeAt = 0;
  /**
   * A SnapWars room a player made (see WarMode): how its colours side, set
   * once (from the Atlas) and saved. Nobody owns it and everyone plays; it
   * lasts while anyone at all is in it, whoever made it, and goes a minute
   * after the last one leaves (`emptySince`). Null: any other world.
   */
  private warMode: WarMode | null = null;
  private emptySince = 0;
  /** Deleted by its owner: everything of it is gone, and nobody gets in. */
  private gone = false;
  /** When each socket last sent anything (heartbeats aside, which Cloudflare answers and times itself). */
  private readonly heard = new Map<WebSocket, number>();
  /** Sockets whose hello is being answered (their key is being checked). */
  private readonly greeting = new Set<WebSocket>();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private quietTicks = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.build.subscribe((op, piece) => this.track(op, piece));
    // Heartbeats are answered by Cloudflare without waking (or billing) the world.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    void ctx.blockConcurrencyWhile(async () => {
      this.load();
      for (const ws of ctx.getWebSockets()) {
        const player = ws.deserializeAttachment() as Attachment | null;
        if (!player) continue;
        this.players.set(ws, player);
        // A new version went live while they stayed connected: they should restart.
        if (player.build && olderBuild(player.build, BUILD_ID) && !player.outdated) {
          player.outdated = true;
          ws.serializeAttachment(player);
          send(ws, { t: "update" });
        }
        // Back from sleep: who was on which trebuchet, and its reload.
        if (player.crew && this.build.get(player.crew)?.type === "trebuchet") {
          this.crews.set(player.crew, player.id);
          this.crewOf.set(player.id, player.crew);
          if (player.readyAt) this.readyAt.set(player.crew, player.readyAt);
        } else if (player.crew) {
          delete player.crew;
          ws.serializeAttachment(player);
        }
      }
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      this.learnEnvironment(request.headers.get("x-snapfort-env"));
      this.learnName(request.headers.get("x-snapfort-world"));
      this.learnPlace(request.headers.get("x-snapfort-place"));
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      this.ctx.acceptWebSocket(server);
      if (this.players.size >= MAX_PLAYERS) {
        server.send(JSON.stringify({ t: "error", reason: "full" } satisfies ServerMessage));
        server.close(1013, "The world is full");
      }
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/admin/reset" && request.method === "POST") {
      const ops = [...this.build.all()].map((p): BuildOp => ({ kind: "remove", id: p.id }));
      const count = this.applyAsAdmin(ops);
      return Response.json({ removed: count });
    }
    if (url.pathname === "/admin/rollback" && request.method === "POST") {
      const minutes = Number(url.searchParams.get("minutes"));
      if (!(minutes > 0 && minutes <= LOG_MS / 60_000)) return new Response("minutes must be between 1 and 10080", { status: 400 });
      return Response.json({ undone: this.rollback(Date.now() - minutes * 60_000) });
    }
    if (url.pathname === "/admin/stats") {
      return Response.json({ pieces: this.build.size, players: this.players.size, chunks: this.chunks.size });
    }
    return new Response("Not found", { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE) return ws.close(1009, "Message too big");
    this.heard.set(ws, Date.now());
    if (this.flooding(ws)) return this.tooFast(ws, raw);
    let msg: { t?: unknown; [key: string]: unknown };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    const player = this.players.get(ws);
    if (msg.t === "hello") return this.hello(ws, msg);
    if (!player) return;
    if (typeof msg.t === "string" && DOINGS.has(msg.t)) this.doing(ws, player);
    switch (msg.t) {
      case "act":
        if (player.outdated) return this.refuseAll(ws, msg.seq, msg.ops);
        if (!player.builder) return this.locked(ws, msg.seq, msg.ops);
        return this.act(ws, player, msg.seq, msg.ops);
      case "key": {
        // A key bought, typed in, or taken back ("Use it here") while here: building opens without
        // joining again (and, one player at a time, moves here from wherever the key was). No key:
        // it was removed from this device, so its seat is free and they play free from here on.
        const before = player.key;
        const access = await this.mayBuild(msg.key, player.id, player.tab, cleanSeatId(msg.seat) ?? player.seat, { name: player.name, color: player.color }, player.uid);
        if (this.place && !this.warMode) this.placeAccess(player, access);
        // Switched to another key (their own, after sharing one): the old one is free for whoever
        // else plays with it, and taking it over there no longer sends this player back to visiting.
        if (before && before !== access.key) this.ledger().release(before, this.name, player.id).catch(() => {});
        player.builder = access.builder;
        if (access.key) player.key = access.key;
        else delete player.key;
        if (access.spare) player.spare = access.spare;
        else delete player.spare;
        const renamed = this.takeSeat(player, access.seat);
        ws.serializeAttachment(player);
        if (!player.builder) this.release(player.id);
        send(ws, { t: "access", builder: player.builder, ...(access.full ? { reason: "full" as const } : {}), ...(access.seats ? { seats: access.seats } : {}), ...(access.seat ? { seat: access.seat } : {}) });
        if (renamed) this.broadcast({ t: "join", player: publicPlayer(player) }, ws);
        serverOf(this.environment).access?.(this.room(), player.id);
        if (player.uid && (access.key ?? access.spare)) this.atlas().saw(player.uid, (access.key ?? access.spare)!).catch(() => {});
        if (this.place) this.tellPlace();
        return;
      }
      case "let":
        return this.letIn(ws, player, msg.who, msg.bid, msg.on === true);
      case "rename":
        return this.rename(ws, player, msg.name, msg.about);
      case "unmake":
        return this.unmake(ws, player);
      case "move":
        // An outdated page stands still where it is, until it restarts.
        if (player.outdated) return;
        return this.move(player, msg.m);
      case "name": {
        if (player.seat && player.key) {
          // A seat's username is theirs everywhere: the Ledger gives it only if nobody else has it.
          let named: Awaited<ReturnType<Ledger["renameSeat"]>>;
          try {
            named = await this.ledger().renameSeat(player.key, stripeLive(this.env), player.seat, msg.name, msg.color);
          } catch {
            named = { error: "bad" };
          }
          if ("error" in named) return send(ws, { t: "named", error: named.error });
          player.name = named.name;
          player.color = named.color;
          // (Wherever they were let build, the owner's list says the new name.)
          this.atlas().builderRenamed(player.seat, named.name).catch(() => {});
        } else {
          // A guest's name is theirs while they are online: only one nobody else has (a seat's, or another guest's).
          let named: Awaited<ReturnType<Ledger["holdGuest"]>>;
          try {
            named = await this.ledger().holdGuest(msg.name, this.holderOf(player));
          } catch {
            named = { error: "bad" };
          }
          player.color = cleanColor(msg.color);
          if ("error" in named) {
            ws.serializeAttachment(player);
            this.broadcast({ t: "join", player: publicPlayer(player) }, ws);
            return send(ws, { t: "named", error: named.error });
          }
          player.name = named.name;
        }
        ws.serializeAttachment(player);
        send(ws, { t: "named", name: player.name });
        // (Who's online says the new name.)
        this.tellCount();
        return this.broadcast({ t: "join", player: publicPlayer(player) }, ws);
      }
      case "here":
        return this.begins(ws, player);
      case "sync":
        return send(ws, { t: "snap", pieces: this.allPieces() });
      case "board":
        if (player.outdated) return send(ws, { t: "update" });
        if (!player.builder) return send(ws, { t: "denied", reason: "locked" });
        return this.board(ws, player, msg.id, msg.at);
      case "leave":
        return this.release(player.id);
      case "fire":
        if (player.outdated) return send(ws, { t: "update" });
        if (!player.builder) return send(ws, { t: "denied", reason: "locked" });
        return this.fire(ws, player, msg.id, msg.to);
      case "say":
        return this.say(ws, player, msg.text, msg.to, msg.at);
      case "report":
        return this.report(ws, player, msg.who, msg.why);
      case "w":
        // A message of the world's own: its server half deals with it.
        if (player.outdated) return;
        return serverOf(this.environment).message?.(this.room(), player.id, msg.d);
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.drop(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.drop(ws);
  }

  // ── Joining and leaving ────────────────────────────────────────────────

  private async hello(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    if (msg.v !== PROTOCOL_VERSION) {
      send(ws, { t: "error", reason: "version", v: PROTOCOL_VERSION });
      return ws.close(1008, "Another version: reload the page");
    }
    if (this.players.has(ws) || this.greeting.has(ws)) return;
    // A private world that is not there (never was, deleted, or closed with its owner's ban): back home.
    if (this.place && !(await this.placeOpen())) return closed(ws);
    this.greeting.add(ws);
    // A fresh id on every join, never used before, so piece ids made with it never clash.
    const n = this.ctx.storage.sql.exec<{ value: number }>(
      "INSERT INTO meta (key, value) VALUES ('players', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1 RETURNING value",
    ).one().value;
    // (A copy of another world counts on from that world's, whose pieces it has: see copyFrom.)
    const id = `p${(n + this.idsFrom()).toString(36)}`;
    const tab = typeof msg.tab === "string" && /^[a-z0-9]{8,32}$/.test(msg.tab) ? msg.tab : undefined;
    const device = cleanDevice(msg.device);
    const uid = device ? await uidOf(device) : undefined;
    let access: Access;
    let banned = false;
    try {
      [access, banned] = await Promise.all([this.mayBuild(msg.key, id, tab, cleanSeatId(msg.seat), { name: msg.name, color: msg.color }, uid), uid ? this.isBanned(uid) : false]);
    } finally {
      this.greeting.delete(ws);
    }
    if (banned) {
      if (access.key) this.ledger().release(access.key, this.name, id).catch(() => {});
      send(ws, { t: "error", reason: "banned" });
      return ws.close(4003, "Removed by the owner");
    }
    if (this.place && !this.warMode) this.placeAccess(null, access);
    const builder = access.builder;
    // A guest (no player of a key): a name nobody else has, held while they are online. Asked for one that is
    // someone's: they get a new one, and (with no key at all, and a name they typed themselves) must pick another before they play.
    const guest = access.seat ? { name: access.seat.name, taken: false } : await this.guestName(msg.name, this.holderOf({ tab, uid, id }));
    const taken = guest.taken && !access.key && msg.chosen === true ? cleanName(msg.name) : "";
    if (this.players.has(ws) || ws.readyState !== WebSocket.OPEN) {
      if (access.key) this.ledger().release(access.key, this.name, id).catch(() => {});
      return;
    }
    // The same tab joining again (a reload, a dropped connection, a world switch and back):
    // its old connection goes first, so nobody is ever seen twice.
    if (tab) {
      for (const [other, p] of this.players) {
        if (other === ws || p.tab !== tab) continue;
        try {
          other.close(4000, "Replaced by a new connection from the same tab");
        } catch {
          // Already closing.
        }
        this.drop(other);
      }
    }
    const build = typeof msg.build === "string" ? msg.build.slice(0, 40) : undefined;
    const outdated = !!build && olderBuild(build, BUILD_ID);
    const player: Attachment = { id, name: guest.name, color: cleanColor(msg.color), builder, tab, build, outdated, joined: Date.now() };
    if (typeof msg.idle === "number" && Number.isFinite(msg.idle) && msg.idle >= 0) player.active = player.joined! - Math.min(msg.idle, IDLE_CAP_MS);
    if (uid) player.uid = uid;
    if (access.key) player.key = access.key;
    if (access.spare) player.spare = access.spare;
    this.takeSeat(player, access.seat);
    if (this.place && !this.warMode && builder && access.key && !this.ownsPlace(player)) player.letIn = true;
    if (this.place && player.letIn && player.seat) this.builderName(player);
    ws.serializeAttachment(player);
    this.players.set(ws, player);
    // (Back in a SnapWars room before its minute was up: it goes on.)
    if (this.emptySince) {
      this.emptySince = 0;
      this.ctx.storage.sql.exec("DELETE FROM state WHERE key = 'empty'");
    }
    // The device a key is used on, so that banning the device closes the key's worlds.
    if (uid && (access.key ?? access.spare)) this.atlas().saw(uid, (access.key ?? access.spare)!).catch(() => {});
    const others = [...this.players.values()].filter((p) => p !== player);
    send(ws, {
      t: "welcome",
      you: player.id,
      pieces: this.allPieces(),
      players: others.map(publicPlayer),
      moves: others.map((p) => this.moves.get(p.id) ?? p.move).filter((m): m is WireMove => m !== undefined),
      crews: [...this.crews],
      damage: [...this.damage],
      chat: this.recent(),
      env: this.environment.id,
      builder,
      ...(access.full ? { full: true } : {}),
      ...(access.seats ? { seats: access.seats } : {}),
      ...(access.seat ? { seat: access.seat } : { name: player.name }),
      ...(taken ? { taken } : {}),
    });
    if (outdated) send(ws, { t: "update" });
    void this.keepWatch();
    this.broadcast({ t: "join", player: publicPlayer(player) }, ws);
    this.tellCount();
    if (this.place) this.tellPlace();
    serverOf(this.environment).joined?.(this.room(), player.id);
  }

  /** A builder plays now: everyone is told they joined (not when they are only back after a moment). */
  /** They did something: they are at the screen (for the admin panel's "away"). */
  private doing(ws: WebSocket, player: Attachment): void {
    const now = Date.now();
    if (now - (player.joined ?? 0) < SETTLING_MS) return;
    const before = player.active ?? 0;
    player.active = now;
    if (now - before > ACTIVE_KEEP_MS) ws.serializeAttachment(player);
  }

  private begins(ws: WebSocket, player: Attachment): void {
    if (player.here) return;
    player.here = true;
    ws.serializeAttachment(player);
    const going = this.going.get(player.tab ?? player.id);
    if (going !== undefined) {
      clearTimeout(going);
      this.going.delete(player.tab ?? player.id);
    }
    const own = serverOf(this.environment);
    if (going === undefined && !own.ownNews) this.tell("joined", player, ws);
    own.played?.(this.room(), player.id, going !== undefined);
  }

  /** Builders gone this very moment, by tab: told of only if they are not back soon (a dropped connection, a reload). */
  private readonly going = new Map<string, ReturnType<typeof setTimeout>>();

  /** Who joined and who left, gathered for a moment: told one by one, or, a crowd of them at once, as a number. */
  private coming: { what: "joined" | "left"; name: string; color: string; uid?: string; except?: WebSocket }[] = [];
  private tell(what: "joined" | "left", p: { name: string; color: string; uid?: string }, except?: WebSocket): void {
    if (this.coming.push({ what, name: p.name, color: p.color, ...(p.uid ? { uid: p.uid } : {}), ...(except ? { except } : {}) }) > 1) return;
    setTimeout(() => {
      const all = this.coming;
      this.coming = [];
      for (const what of ["joined", "left"] as const) {
        const some = all.filter((c) => c.what === what);
        if (some.length > NEWS_EACH) this.broadcast({ t: "news", text: `${some.length} players ${what}` });
        else for (const c of some) this.broadcast({ t: "news", text: what, who: c.name, color: c.color, ...(c.uid ? { uid: c.uid } : {}) }, c.except);
      }
    }, NEWS_MS);
  }

  private drop(ws: WebSocket): void {
    const player = this.players.get(ws);
    this.players.delete(ws);
    this.heard.delete(ws);
    this.budgets.delete(ws);
    this.messageCounts.delete(ws);
    if (!player) return;
    this.moves.delete(player.id);
    this.downUntil.delete(player.id);
    this.flights.delete(player.id);
    this.talk.delete(player.id);
    this.saidBy.delete(player.id);
    // Their key is free for their other devices.
    if (player.key) this.ledger().release(player.key, this.name, player.id).catch(() => {});
    this.release(player.id);
    serverOf(this.environment).left?.(this.room(), player.id);
    this.broadcast({ t: "leave", id: player.id });
    if (player.here && this.players.size > 0) {
      const key = player.tab ?? player.id;
      clearTimeout(this.going.get(key) ?? null);
      this.going.set(key, setTimeout(() => {
        this.going.delete(key);
        this.tell("left", player);
      }, BACK_WITHIN_MS));
    }
    this.tellCount();
    if (this.place) this.tellPlace();
    if (this.players.size === 0) {
      this.flush();
      // The last one out of a SnapWars room: it goes in a minute, unless someone comes back by then.
      if (this.warMode && !this.gone) this.markEmpty(Date.now());
    }
  }

  // ── Building ───────────────────────────────────────────────────────────

  private act(ws: WebSocket, player: Attachment, seq: unknown, list: unknown): void {
    if (!Number.isInteger(seq) || !Array.isArray(list)) return;
    const wire = list.slice(0, MAX_OPS) as unknown[];
    const cost = wire.reduce<number>((sum, w) => sum + (Array.isArray(w) && w[0] === "r" ? REMOVE_COST : 1), 0);
    if (!this.spend(ws, cost)) {
      return send(ws, { t: "ack", seq: seq as number, rejected: wire.map((_, i) => i), extra: [] });
    }

    const now = Date.now();
    const own = serverOf(this.environment);
    let asked = false;
    const { done, rejected, extra } = applyAction(
      this.build,
      wire.map(decodeOp),
      (piece) => {
        if (this.isFull(piece) || !materialAllowed(piece.type, piece.material, piece.y, this.environment) || this.keptOut(piece) || this.onSomeone(piece)) return false;
        if (!own.mayPlace) return true;
        asked = true;
        return own.mayPlace(this.room(), player.id, piece);
      },
      (piece, kind) => own.mayChange?.(this.room(), player.id, piece, kind) !== false,
    );
    if (asked) own.placed?.(this.room(), player.id, done.flatMap((d) => (d.op.kind === "place" ? [d.op.piece] : [])));

    for (const d of [...done, ...extra]) this.unsavedLog.push([now, player.id, encodeOp(d.op), encodeOp(d.inverse)]);
    const extraWire = extra.map((e) => encodeOp(e.op));
    send(ws, { t: "ack", seq: seq as number, rejected, extra: extraWire });
    if (done.length + extra.length > 0) {
      this.broadcast({ t: "ops", by: player.id, ops: [...done.map((d) => encodeOp(d.op)), ...extraWire] }, ws);
      this.scheduleFlush();
      const gone = [...done, ...extra].flatMap((d) => (d.inverse.kind === "place" ? [d.inverse.piece] : []));
      if (gone.length > 0) this.knock(null, gone);
      const put = done.flatMap((d) => (d.op.kind === "place" ? [d.op.piece] : []));
      if (put.length > 0) this.replanFlights(put);
    }
  }

  /** True when a new piece would be built into somebody standing there (where they last said they were). */
  private onSomeone(piece: Piece): boolean {
    const own = serverOf(this.environment);
    for (const player of this.players.values()) {
      const m = this.moves.get(player.id) ?? player.move;
      if (m && own.inNobodysWay?.(this.room(), player.id)) continue;
      if (m && cutsIntoBody(piece, this.environment, [m[1] / 100, m[2] / 100, m[3] / 100])) return true;
    }
    return false;
  }

  /** True when a new piece would cut into a siege engine (or a new engine into what is built), or into something of this world's own. */
  private keptOut(piece: Piece): boolean {
    return engineInTheWay(this.build, piece, this.environment) || serverOf(this.environment).blocks?.(this.room(), piece) === true;
  }

  /** True when this socket has sent more than MESSAGES_PER_SECOND this second; those messages are dropped. */
  private flooding(ws: WebSocket): boolean {
    const second = Math.floor(Date.now() / 1000);
    const entry = this.messageCounts.get(ws);
    if (!entry || entry.second !== second) {
      this.messageCounts.set(ws, { count: 1, second });
      return false;
    }
    return ++entry.count > MESSAGES_PER_SECOND;
  }

  /** A message over the limit is not acted on; but a change to the build is answered all the same (refused), or the page that made it would show it for good. */
  private tooFast(ws: WebSocket, raw: string): void {
    if (!raw.startsWith('{"t":"act"') || !this.players.has(ws)) return;
    try {
      const msg = JSON.parse(raw) as { seq?: unknown; ops?: unknown };
      if (Number.isInteger(msg.seq) && Array.isArray(msg.ops)) send(ws, { t: "ack", seq: msg.seq as number, rejected: msg.ops.map((_, i) => i), extra: [] });
    } catch {
      // Nonsense: nothing to answer.
    }
  }

  /** True when the world, or the chunk the piece would go in, has no room for another piece. */
  private isFull(piece: Piece): boolean {
    return this.build.size >= MAX_PIECES || (this.chunks.get(chunkOf(piece.x, piece.z))?.size ?? 0) >= MAX_CHUNK_PIECES;
  }

  /** Takes `cost` operations from the builder's allowance; false when they are sending too fast. */
  private spend(ws: WebSocket, cost: number): boolean {
    const now = Date.now();
    const budget = this.budgets.get(ws) ?? { tokens: OPS_BURST, at: now };
    budget.tokens = Math.min(OPS_BURST, budget.tokens + ((now - budget.at) / 1000) * OPS_PER_SECOND);
    budget.at = now;
    this.budgets.set(ws, budget);
    if (budget.tokens < cost) return false;
    budget.tokens -= cost;
    return true;
  }

  /** Applies operations for the admin (reset, rollback), saves at once and sends everyone the new world. */
  private applyAsAdmin(ops: readonly BuildOp[]): number {
    const now = Date.now();
    let count = 0;
    const removed: Piece[] = [];
    for (const op of ops) {
      const inverse = this.build.apply(op);
      if (!inverse) continue;
      count++;
      if (inverse.kind === "place") removed.push(inverse.piece);
      this.unsavedLog.push([now, "admin", encodeOp(op), encodeOp(inverse)]);
    }
    this.flush();
    this.broadcast({ t: "snap", pieces: this.allPieces() });
    this.knock(null, removed);
    return count;
  }

  /** Undoes every change made since `since` (newest first). */
  private rollback(since: number): number {
    this.flush();
    const rows = this.ctx.storage.sql.exec<{ ops: string }>("SELECT ops FROM log WHERE at >= ? ORDER BY seq DESC", since).toArray();
    const undo: BuildOp[] = [];
    for (const row of rows) {
      const entries = JSON.parse(row.ops) as LogEntry[];
      for (let i = entries.length - 1; i >= 0; i--) {
        const [at, , , inverse] = entries[i]!;
        const op = at >= since ? decodeOp(inverse) : null;
        if (op) undo.push(op);
      }
    }
    return this.applyAsAdmin(undo);
  }

  // ── Which world, and who may build in it ──────────────────────────────

  /** Takes this world's name (as the Worker knows it), the first time, and saves it. */
  private learnName(name: string | null): void {
    if (this.name || !name || !/^[a-z0-9-]{1,60}$/.test(name)) return;
    this.name = name;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('name', ?)", name);
  }

  /**
   * Takes the world the Worker says this is, the first time, and saves it (it
   * never changes). Rooms saved before every world wrote this down have nothing
   * saved: they take it from the Worker the next time someone joins.
   */
  private learnEnvironment(id: string | null): void {
    if (this.environmentKnown || !id) return;
    this.environment = worldOf(id);
    this.environmentKnown = true;
    this.build.halfCells = halfCellsOf(this.environment);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('environment', ?)", this.environment.id);
  }

  /** Tells the Atlas how many are here now, for the list of worlds on everyone's menu. */
  private tellCount(): void {
    if (this.name && !this.gone) this.atlas().present(this.name, this.players.size, [...this.players.values()].map((p) => ({ name: p.name, color: p.color }))).catch(() => {});
  }

  private atlas() {
    return this.env.ATLAS.get(this.env.ATLAS.idFromName("atlas"));
  }

  private ledger() {
    return this.env.LEDGER.get(this.env.LEDGER.idFromName("keys"));
  }

  /**
   * Who is paid is worked out the same way in every world: a key that is paid
   * for, with a seat free, seats the player (a key has as many seats as were
   * bought for it), wherever they are. With every seat in use they have none
   * (`full`), unless they `take` one: then whoever has played longest loses
   * theirs. What a seat is for is the world's own: a paid world lets only the
   * seated build (the rest visit); a free one lets everyone, and just knows
   * who is paid (`key`) and who plays free.
   */
  private async mayBuild(rawKey: unknown, playerId: string, tab: string | undefined, want: string | null | undefined, offered: { name: unknown; color: unknown }, uid: string | undefined): Promise<Access> {
    // (In a private world, who builds is then decided by placeAccess.)
    const free = !this.environment.paid && (!this.place || !!this.warMode);
    const key = cleanKey(rawKey);
    if (!key) return { builder: free };
    try {
      const live = stripeLive(this.env);
      // (Only a username this device may play as: its own, or nobody's yet. See Ledger.claim.)
      const seated = await this.ledger().claim(key, live, this.name, playerId, tab ?? null, cleanSeatId(want), offered, uid ?? null);
      if (seated === "full") return { builder: free, full: true, spare: key, seats: await this.ledger().seatsOf(key, live) };
      if (seated === 0) return { builder: free };
      const { id, name, color } = seated.seat;
      return { builder: true, key, seats: seated.seats, seat: { id, name, color } };
    } catch {
      return { builder: free };
    }
  }

  /** A player on a seat goes by its username and colour. True when that changed their name or colour. */
  private takeSeat(player: Attachment, seat: WireSeat | undefined): boolean {
    if (!seat) {
      delete player.seat;
      return false;
    }
    const changed = player.name !== seat.name || player.color !== seat.color;
    player.seat = seat.id;
    player.name = seat.name;
    player.color = seat.color;
    return changed;
  }

  /** The owner's admin panel asks who is here. Short: nothing is searched or loaded for it. */
  roster(): Roster {
    const joins = this.ctx.storage.sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'players'").toArray()[0]?.value ?? 0;
    return {
      env: this.environment.id,
      pieces: this.build.size,
      joins,
      code: BUILD_ID,
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, uid: p.uid ?? null, joined: p.joined ?? null, active: p.active ?? null, builder: p.builder === true, key: p.key ?? null, spare: p.spare ?? null, outdated: p.outdated === true })),
    };
  }

  /** The key ledger asks: is this player still here, on a seat of this key? (A seat nobody sits on is freed.) */
  builds(playerId: string, key: string): boolean {
    for (const player of this.players.values()) if (player.id === playerId) return player.builder === true && player.key === key;
    return false;
  }

  /**
   * The key ledger takes a player's seat away: it was taken by another device
   * (or the key was replaced). In a paid world they go back to visiting, and
   * their page shows why, with a way to take it back; in a free one they play
   * on, free.
   */
  async demote(playerId: string): Promise<void> {
    for (const [ws, player] of this.players) {
      if (player.id !== playerId) continue;
      player.builder = !this.environment.paid && !this.place;
      delete player.letIn;
      // (Still theirs, without a seat. If the key was replaced instead, their page asks again in a moment and this is put right.)
      if (player.key) player.spare = player.key;
      delete player.key;
      delete player.seat;
      ws.serializeAttachment(player);
      if (!player.builder) this.release(player.id);
      send(ws, { t: "access", builder: player.builder, reason: "elsewhere" });
      serverOf(this.environment).access?.(this.room(), player.id);
    }
    if (this.place) this.tellPlace();
  }

  /** An outdated page tried to build: everything in the action is refused (it is told to restart). */
  private refuseAll(ws: WebSocket, seq: unknown, list: unknown): void {
    if (!Number.isInteger(seq) || !Array.isArray(list)) return;
    send(ws, { t: "ack", seq: seq as number, rejected: list.map((_, i) => i), extra: [] });
    send(ws, { t: "update" });
  }

  /** Who holds a guest's name: their browser tab (the same across reloads and worlds), or else their device, or this connection. */
  private holderOf(p: { tab?: string; uid?: string; id: string }): string {
    return p.tab ? `t:${p.tab}` : p.uid ? `u:${p.uid}` : `c:${this.name}/${p.id}`;
  }

  /** A guest's name (see Ledger.guestName); with the Ledger out of reach, the one they asked for, as before. */
  private async guestName(raw: unknown, holder: string): Promise<{ name: string; taken: boolean }> {
    try {
      return await this.ledger().guestName(raw, holder);
    } catch {
      return { name: cleanEnoughName(cleanName(raw)) || "Builder", taken: false };
    }
  }

  // ── A private world ────────────────────────────────────────────────────

  /** Takes the private world the Worker says this is, the first time, and saves it. */
  private learnPlace(id: string | null): void {
    const clean = cleanPlaceId(id);
    if (this.place || !clean) return;
    this.place = clean;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('place', ?)", clean);
  }

  /** Whether this private world is there to join: its facts asked of the Atlas when they are old. */
  private async placeOpen(): Promise<boolean> {
    if (this.gone || !this.place) return false;
    if (Date.now() - this.placeAt > PLACE_FRESH_MS || !this.placeRecord) {
      try {
        this.placeRecord = await this.atlas().place(this.place);
        this.placeAt = Date.now();
      } catch {
        // The Atlas could not be asked: what was known before stands (nothing, the first time: not open).
      }
    }
    if (this.placeRecord?.mode && !this.warMode) {
      this.warMode = this.placeRecord.mode;
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('war', ?)", this.warMode);
    }
    return !!this.placeRecord && !this.placeRecord.hidden && kindOf(this.place) === this.environment.id;
  }

  /**
   * Whether a player may build (and remove) in this private world: the player
   * who made it, or one the owner let in (or every player of a key let in
   * whole, by support). Other players on the owner's key only visit: a world
   * is a player's, not a key's (user, 2026-12-05).
   */
  private mayBuildHere(key: string | undefined, seat: string | undefined): boolean {
    const record = this.placeRecord;
    if (!key || !record || record.hidden) return false;
    return this.ownsPlace({ key, seat }) || record.builders.some((b) => b.key === key && (!b.seat || b.seat === seat));
  }

  /** Whether this player owns this private world: the one who made it (a world from before players had seats: anyone on its key). */
  private ownsPlace(player: { key?: string; seat?: string }): boolean {
    const record = this.placeRecord;
    if (!record || !player.key) return false;
    return record.seat ? player.seat === record.seat : player.key === record.owner;
  }

  /** Who is asking the Atlas: this player's key and seat. */
  private who(player: Attachment): Who {
    return { key: player.key!, seat: player.seat ?? null };
  }

  /** A player let build here, by their name now (they may have renamed since). */
  private builderName(player: Attachment): void {
    const listed = this.placeRecord?.builders.find((b) => b.seat === player.seat);
    if (listed && listed.name !== player.name) this.atlas().builderRenamed(player.seat!, player.name).catch(() => {});
  }

  /** In a private world, a player's access is the owner's say: seated on a key the owner let in (or the owner's own), or visiting. */
  private placeAccess(player: Attachment | null, access: Access): void {
    access.builder = this.mayBuildHere(access.key, access.seat?.id);
    if (!player) return;
    if (access.builder && !this.ownsPlace({ key: access.key, seat: access.seat?.id })) player.letIn = true;
    else delete player.letIn;
  }

  /** What a page here is told about this private world: the owner hears who builds, and who could. */
  private placeInfoFor(player: Attachment): PlaceInfo | null {
    const record = this.placeRecord;
    if (!record || !this.place) return null;
    // (A SnapWars room is nobody's: only its name, with nothing to rename, nobody to let in, and no picture.)
    if (this.warMode) return { id: record.id, name: record.name, about: "", owner: false };
    const owner = this.ownsPlace(player);
    // The one here who takes the world's picture now and then: its owner if here, or else whoever has been building here longest.
    const camera = this.cameraHere() === player;
    if (!owner) return { id: record.id, name: record.name, about: record.about, owner: false, ...(camera ? { camera } : {}) };
    const here = [...this.players.values()].filter((p) => p !== player);
    return {
      id: record.id,
      name: record.name,
      about: record.about,
      owner: true,
      ...(camera ? { camera } : {}),
      builders: record.builders.map((b) => ({ bid: b.bid, name: b.name })),
      paid: here.filter((p) => p.key && !this.ownsPlace(p)).map((p) => p.id),
      letIn: here.filter((p) => p.letIn).map((p) => p.id),
    };
  }

  /** Who takes this private world's picture: its owner if here, or else the builder let in who came first. */
  private cameraHere(): Attachment | null {
    if (!this.placeRecord || this.warMode) return null;
    const here = [...this.players.values()];
    return here.find((p) => this.ownsPlace(p)) ?? here.find((p) => p.letIn && p.builder) ?? null;
  }

  /** Tells everyone here about this private world (each as they may hear it). */
  private tellPlace(): void {
    for (const [ws, player] of this.players) {
      const place = this.placeInfoFor(player);
      if (place) send(ws, { t: "place", place });
    }
  }

  /**
   * The Atlas says this private world's facts changed (its name, who may
   * build): everyone's access is worked out again, those it changed for are
   * told, and everyone hears the new facts.
   */
  async placeChanged(record: PlaceRecord): Promise<void> {
    if (this.gone || !this.place || record.id !== this.place) return;
    this.placeRecord = record;
    this.placeAt = Date.now();
    if (record.hidden) return this.placeGone(false);
    if (this.warMode) return;
    for (const [ws, player] of this.players) {
      const was = player.builder === true;
      const now = this.mayBuildHere(player.key, player.seat);
      if (now && !this.ownsPlace(player)) player.letIn = true;
      else delete player.letIn;
      if (now === was) continue;
      player.builder = now;
      ws.serializeAttachment(player);
      if (!now) this.release(player.id);
      send(ws, { t: "access", builder: now });
      serverOf(this.environment).access?.(this.room(), player.id);
    }
    this.tellPlace();
  }

  /**
   * This private world is closed (its owner was banned) or deleted: everyone
   * in it is told, and sent home. Deleted, everything of it is wiped.
   */
  async placeGone(deleted: boolean): Promise<void> {
    if (this.placeRecord) this.placeRecord = { ...this.placeRecord, hidden: true };
    for (const [ws] of [...this.players]) {
      closed(ws);
      this.drop(ws);
    }
    if (!deleted) return;
    this.gone = true;
    this.placeRecord = null;
    this.dirty.clear();
    this.unsavedLog = [];
    this.damageDirty = false;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** The owner lets a player here build (or stops them), or stops someone who is not here (`bid`). */
  private async letIn(ws: WebSocket, player: Attachment, who: unknown, bid: unknown, on: boolean): Promise<void> {
    const record = this.placeRecord;
    if (!this.place || !record || !this.ownsPlace(player)) return send(ws, { t: "owned", what: "let", error: "Only the owner can do that." });
    const target = typeof who === "string" ? [...this.players.values()].find((p) => p.id === who) : undefined;
    let ok = false;
    try {
      if (target) {
        if (!target.key || !target.seat) return send(ws, { t: "owned", what: "let", error: `${target.name} needs the Full Game to build.` });
        if (this.ownsPlace(target)) return send(ws, { t: "owned", what: "let", error: "This is your own world." });
        ok = on ? await this.atlas().letIn(this.place, this.who(player), target.key, target.seat, target.name) : await this.atlas().letOut(this.place, this.who(player), { key: target.key, seat: target.seat });
      } else if (!on && typeof bid === "string" && /^[a-z0-9]{10}$/.test(bid)) {
        ok = await this.atlas().letOut(this.place, this.who(player), { bid });
      }
    } catch {
      ok = false;
    }
    send(ws, { t: "owned", what: "let", ...(ok ? {} : { error: "That did not work. Try again." }) });
  }

  /** The owner renames this world. */
  private async rename(ws: WebSocket, player: Attachment, name: unknown, about?: unknown): Promise<void> {
    const record = this.placeRecord;
    if (!this.place || !record || !this.ownsPlace(player)) return send(ws, { t: "owned", what: "rename", error: "Only the owner can rename this world." });
    try {
      const done = await this.atlas().rename(this.place, this.who(player), name, about);
      send(ws, { t: "owned", what: "rename", ...("error" in done ? { error: done.error } : {}) });
    } catch {
      send(ws, { t: "owned", what: "rename", error: "That did not work. Try again." });
    }
  }

  /** The owner deletes this world: everyone is sent home, and it is gone. */
  private async unmake(ws: WebSocket, player: Attachment): Promise<void> {
    const record = this.placeRecord;
    if (!this.place || !record || !this.ownsPlace(player)) return send(ws, { t: "owned", what: "unmake", error: "Only the owner can delete this world." });
    let ok = false;
    try {
      ok = await this.atlas().remove(this.place, this.who(player));
    } catch {
      ok = false;
    }
    if (!ok) send(ws, { t: "owned", what: "unmake", error: "That did not work. Try again." });
  }

  // ── Who is really here ─────────────────────────────────────────────────

  /** Makes sure the sweep for silent connections is scheduled while anyone is connected. */
  private async keepWatch(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
  }

  /**
   * Every SWEEP_MS while anyone is connected: a connection not heard from for
   * STALE_MS (no heartbeat: the tab crashed, the laptop slept, the network
   * went) is closed and its builder leaves, so the count is right and nobody
   * lingers as a ghost. Heartbeats are answered by Cloudflare without waking
   * the world; it keeps when it last answered each socket.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    if (this.warMode && this.players.size === 0 && !this.gone) return this.warEmpty(now);
    for (const [ws, player] of [...this.players]) {
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      if (now - Math.max(pinged, player.joined ?? 0, this.heard.get(ws) ?? 0) <= STALE_MS) continue;
      try {
        ws.close(4001, "No heartbeat");
      } catch {
        // Already gone.
      }
      this.drop(ws);
    }
    // (Said again now and then, so the list of worlds knows this one is still busy.)
    this.tellCount();
    // Guests here keep their names a while longer.
    const guests = [...this.players.values()].filter((p) => !p.seat).map((p) => this.holderOf(p));
    if (guests.length > 0) await this.ledger().keepGuests(guests).catch(() => {});
    if (this.players.size > 0 && !this.gone) await this.ctx.storage.setAlarm(now + SWEEP_MS);
  }

  /**
   * A SnapWars room with nobody in it: a minute after the last one left it is
   * gone, from the list and from here (the war, the build, everything). (Woken
   * empty with no time noted, after the object was put away: the minute starts now.)
   */
  private async warEmpty(now: number): Promise<void> {
    if (!this.emptySince) return this.markEmpty(now);
    if (now - this.emptySince < WAR_EMPTY_MS - 1000) return this.ctx.storage.setAlarm(this.emptySince + WAR_EMPTY_MS);
    try {
      await this.atlas().endWar(this.place!);
    } catch {
      // The Atlas could not be asked: try again in a minute (the room is not wiped while the list still has it).
      return this.ctx.storage.setAlarm(now + WAR_EMPTY_MS);
    }
    await this.placeGone(true);
  }

  /** A SnapWars room is empty from now: noted (kept, since an empty object is soon put away and woken again by its alarm), and the alarm set for its end. */
  private markEmpty(now: number): void {
    this.emptySince = now;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('empty', ?)", String(now));
    void this.ctx.storage.setAlarm(now + WAR_EMPTY_MS);
  }

  /** A visitor tried to build: everything in the action is refused. */
  private locked(ws: WebSocket, seq: unknown, list: unknown): void {
    if (!Number.isInteger(seq) || !Array.isArray(list)) return;
    send(ws, { t: "ack", seq: seq as number, rejected: list.map((_, i) => i), extra: [] });
    send(ws, { t: "denied", reason: "locked" });
  }

  // ── Chat ───────────────────────────────────────────────────────────────

  /**
   * Passes a message on, filtered: to builders within NEAR_RANGE of the
   * speaker, or to everyone. The speaker gets it back too, as others see it.
   * An empty text with a spot is a ping. Nothing is saved.
   */
  private say(ws: WebSocket, player: Attachment, rawText: unknown, rawTo: unknown, rawAt: unknown): void {
    const to = rawTo === "all" ? "all" : "near";
    const text = cleanChat(rawText);
    const from = player.move ? ([player.move[1] / 100, player.move[2] / 100, player.move[3] / 100] as Vec) : null;
    // A spot only for nearby messages, and not too far from the speaker.
    let at = to === "near" ? readVec(rawAt) : null;
    if (at && (!from || Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]) > PIN_RANGE)) at = null;
    if (!text && !at) return;

    const now = Date.now();
    const times = this.talk.get(player.id) ?? [];
    this.talk.set(player.id, times);
    if (flooding(times, now)) return send(ws, { t: "hush", reason: "flood", wait: Math.ceil((times[0]! + FLOOD_MS - now) / 1000) });
    times.push(now);

    const said: WireSaid = { by: player.id, name: player.name, color: player.color, text, to };
    if (player.uid) said.uid = player.uid;
    if (at) said.at = round(at);
    if (text) {
      const kept = (this.saidBy.get(player.id) ?? []).filter((l) => now - l.at < SAID_KEPT_MS);
      kept.push({ at: now, text, to });
      this.saidBy.set(player.id, kept.slice(-SAID_KEPT));
    }
    const message = JSON.stringify({ t: "said", ...said } satisfies ServerMessage);
    if (to === "all") {
      this.recentLines = [...this.recentLines.filter((l) => now - l.at < RECENT_MS), { at: now, said }].slice(-FEED_LINES);
    }
    for (const [other, p] of this.players) {
      if (to === "near" && other !== ws) {
        const m = p.move;
        if (!from || !m || Math.hypot(m[1] / 100 - from[0], m[2] / 100 - from[1], m[3] / 100 - from[2]) > NEAR_RANGE) continue;
      }
      this.pass(other, message);
    }
  }

  // ── Reports and bans ───────────────────────────────────────────────────

  private moderation() {
    return this.env.MODERATION.get(this.env.MODERATION.idFromName("moderation"));
  }

  /** Whether a device is banned. If the answer cannot be had, it is not: a hiccup never keeps anyone out. */
  private async isBanned(uid: string): Promise<boolean> {
    try {
      return await this.moderation().banned(uid);
    } catch {
      return false;
    }
  }

  /**
   * A builder reports another who is here: the report goes to the owner with
   * both public ids and names, the reason, and what the reported builder said
   * in the last few minutes. The reporter is told whether it went.
   */
  private async report(ws: WebSocket, player: Attachment, rawWho: unknown, rawWhy: unknown): Promise<void> {
    const why = cleanReason(rawWhy);
    const who = typeof rawWho === "string" ? rawWho : "";
    const target = [...this.players.values()].find((p) => p.id === who);
    if (!why || !target || target === player || !target.uid || !player.uid) return send(ws, { t: "reported", who, ok: false });
    const now = Date.now();
    const said = (this.saidBy.get(target.id) ?? []).filter((l) => now - l.at < SAID_KEPT_MS);
    let ok = false;
    try {
      ok = await this.moderation().report({ at: now, room: this.name, byUid: player.uid, byName: player.name, uid: target.uid, name: target.name, player: target.id, why, said });
    } catch {
      ok = false;
    }
    send(ws, { t: "reported", who, ok });
  }

  /** The owner banned a device: whoever is here from it is shown why and let go. Returns how many were. */
  kick(uid: string): number {
    let n = 0;
    for (const [ws, player] of [...this.players]) {
      if (player.uid !== uid) continue;
      send(ws, { t: "error", reason: "banned" });
      try {
        ws.close(4003, "Removed by the owner");
      } catch {
        // Already closing.
      }
      this.drop(ws);
      n++;
    }
    return n;
  }

  /** World-wide lines from the last RECENT_MS, oldest first. */
  private recent(): WireSaid[] {
    const now = Date.now();
    return this.recentLines.filter((l) => now - l.at < RECENT_MS).map((l) => l.said);
  }

  // ── Trebuchets ─────────────────────────────────────────────────────────

  /** Puts a builder on a trebuchet, if it is free and they are standing by it. */
  private board(ws: WebSocket, player: Attachment, id: unknown, at: unknown): void {
    const t = typeof id === "string" ? this.build.get(id) : undefined;
    if (!t || t.type !== "trebuchet") return send(ws, { t: "denied", reason: "gone" });
    const crew = this.crews.get(t.id);
    if (crew && crew !== player.id) return send(ws, { t: "denied", reason: "busy" });
    // Thrown or getting up: no climbing aboard until back on their feet.
    if (Date.now() < (this.downUntil.get(player.id) ?? 0)) return send(ws, { t: "denied", reason: "far" });
    const pos = readVec(at);
    const base = trebuchetBase(t);
    if (!pos || Math.hypot(pos[0] - base[0], pos[2] - base[2]) > this.environment.siege.boardReach + 1 || Math.abs(pos[1] - base[1]) > 4) {
      return send(ws, { t: "denied", reason: "far" });
    }
    if (crew === player.id) return;
    this.release(player.id);
    this.crews.set(t.id, player.id);
    this.crewOf.set(player.id, t.id);
    player.crew = t.id;
    player.readyAt = this.readyAt.get(t.id);
    ws.serializeAttachment(player);
    this.broadcast({ t: "crew", id: t.id, by: player.id });
  }

  /** Takes a builder off whatever trebuchet they are on. */
  private release(playerId: string): void {
    const id = this.crewOf.get(playerId);
    if (id === undefined) return;
    this.crewOf.delete(playerId);
    this.crews.delete(id);
    for (const [ws, player] of this.players) {
      if (player.id !== playerId) continue;
      delete player.crew;
      delete player.readyAt;
      ws.serializeAttachment(player);
    }
    this.broadcast({ t: "crew", id, by: null });
  }

  /** Throws a stone from the trebuchet the builder is on at point `to`. */
  private fire(ws: WebSocket, player: Attachment, id: unknown, to: unknown): void {
    const t = typeof id === "string" ? this.build.get(id) : undefined;
    if (!t || t.type !== "trebuchet" || this.crews.get(t.id) !== player.id) return send(ws, { t: "denied", reason: "gone" });
    const target = readVec(to);
    if (!target) return;
    const now = Date.now();
    if (now < (this.readyAt.get(t.id) ?? 0) - 150) return send(ws, { t: "denied", reason: "reload" });
    this.readyAt.set(t.id, now + this.environment.siege.reload * 1000);
    player.readyAt = now + this.environment.siege.reload * 1000;
    ws.serializeAttachment(player);
    const from = launchPoint(t, this.environment);
    const flight = planFlight(from, target, this.environment);
    const shot = this.nextShot++;
    this.broadcast({ t: "shot", shot, id: t.id, by: player.id, from: round(from), to: round(target) });
    this.followStone(shot, flight, t.id, player.id, this.whereItLands(flight, t.id).time, now);
  }

  /**
   * Waits for the stone to arrive, then checks again (the build may have
   * changed in flight): if what it was heading for has gone, it flies on.
   */
  private followStone(shot: number, flight: Flight, ignore: string, by: string, at: number, launched: number): void {
    const wait = Math.max(0, launched + at * 1000 - Date.now());
    setTimeout(() => {
      const impact = this.whereItLands(flight, ignore);
      if (impact.time > at + 0.02) return this.followStone(shot, flight, ignore, by, impact.time, launched);
      this.land(shot, impact.point, by);
    }, wait);
  }

  /** This world's own solid things just now (see WorldServer.solids). */
  private solidThings(): readonly Box[] {
    try {
      return serverOf(this.environment).solids?.(this.room()) ?? [];
    } catch (error) {
      console.error(error);
      return [];
    }
  }

  /** Where a shot comes down: the first piece or the ground (the shared rules), or something of the world's own before that. */
  private whereItLands(flight: Flight, ignore: string): { time: number; point: Vec } {
    const impact = findImpact(this.build, flight, ignore, this.environment, 0, () => this.solidThings());
    const own = serverOf(this.environment).shotHits?.(this.room(), flight);
    return own && own.time < impact.time ? own : impact;
  }

  /** A stone lands: everything in the blast takes a hit, what breaks goes, and what that strands falls. */
  private land(shot: number, point: Vec, by: string): void {
    const now = Date.now();
    const { broken, damaged } = strike(this.build, point, this.damage, this.environment);
    if (damaged.length > 0 || broken.length > 0) {
      this.damageDirty = true;
      this.scheduleFlush();
    }
    const { ops, gone, fallen } = this.bringDown(broken, by, now);
    this.broadcast({ t: "impact", shot, point: round(point), ops, fallen: fallen.map((p) => p.id), damage: damaged });
    this.knock(point, [...gone, ...fallen]);
    serverOf(this.environment).struck?.(this.room(), point);
    if (ops.length > 0) this.scheduleFlush();
  }

  /** Takes these pieces out of the build, and then whatever that leaves unsupported: what went, and the operations that did it. */
  private bringDown(pieces: readonly Piece[], by: string, now: number): { ops: WireOp[]; gone: Piece[]; fallen: Piece[] } {
    const ops: WireOp[] = [];
    const remove = (piece: Piece) => {
      const op: BuildOp = { kind: "remove", id: piece.id };
      const inverse = this.build.apply(op);
      if (!inverse) return false;
      ops.push(encodeOp(op));
      this.unsavedLog.push([now, by, encodeOp(op), encodeOp(inverse)]);
      return true;
    };
    const gone = pieces.filter(remove);
    const fallen = gone.length > 0 ? findLooseAfterRemoval(this.build, gone).filter(remove) : [];
    return { ops, gone, fallen };
  }

  /** A world's own weapons wear pieces down (see Room.wear): hits may be fractions. */
  private wear(point: Vec, hits: readonly (readonly [string, number])[], by: string): void {
    const now = Date.now();
    const broken: Piece[] = [];
    const damaged: [string, number][] = [];
    for (const [id, amount] of hits) {
      const piece = this.build.get(id);
      if (!piece || !(amount > 0) || broken.includes(piece)) continue;
      const total = Math.round(((this.damage.get(id) ?? 0) + amount) * 1000) / 1000;
      if (total >= hitPoints(piece, this.environment)) {
        broken.push(piece);
        this.damage.delete(id);
      } else {
        this.damage.set(id, total);
        damaged.push([id, total]);
      }
    }
    if (broken.length === 0 && damaged.length === 0) return;
    this.damageDirty = true;
    const { ops, gone, fallen } = this.bringDown(broken, by, now);
    this.broadcast({ t: "worn", point: round(point), ops, fallen: fallen.map((p) => p.id), damage: damaged });
    if (gone.length > 0) this.knock(null, [...gone, ...fallen]);
    this.scheduleFlush();
  }

  /** A world takes pieces out by its own rules (see Room.remove). */
  private takeOut(ids: readonly string[], by: string): void {
    const pieces = ids.flatMap((id) => this.build.get(id) ?? []);
    if (pieces.length === 0) return;
    const { ops, gone, fallen } = this.bringDown(pieces, by, Date.now());
    if (ops.length === 0) return;
    // In lots: one message stays well under what a page will take.
    for (let i = 0; i < ops.length; i += 2000) this.broadcast({ t: "ops", by, ops: ops.slice(i, i + 2000) });
    this.knock(null, [...gone, ...fallen]);
    this.scheduleFlush();
  }

  /** Puts pieces in by this world's own doing (see Room.place): the checks a builder's pieces get, but no asking whose they are. */
  private putIn(pieces: readonly Piece[], by: string): string[] {
    if (pieces.length === 0) return [];
    const now = Date.now();
    const { done } = applyAction(
      this.build,
      pieces.map((piece) => ({ kind: "place", piece }) as BuildOp),
      (piece) => !this.isFull(piece) && materialAllowed(piece.type, piece.material, piece.y, this.environment) && !this.keptOut(piece) && !this.onSomeone(piece),
    );
    if (done.length === 0) return [];
    for (const d of done) this.unsavedLog.push([now, by, encodeOp(d.op), encodeOp(d.inverse)]);
    this.broadcast({ t: "ops", by, ops: done.map((d) => encodeOp(d.op)) });
    this.scheduleFlush();
    const put = done.flatMap((d) => (d.op.kind === "place" ? [d.op.piece] : []));
    this.replanFlights(put);
    return put.map((p) => p.id);
  }

  /**
   * Builders near an impact at `point` are thrown; builders left standing on
   * nothing (what held them was removed) fall. Each flight is planned here,
   * from where the server last knew them to be, and sent to everyone.
   */
  private knock(point: Vec | null, gone: readonly Piece[]): void {
    const now = Date.now();
    if (gone.length > 0) serverOf(this.environment).removed?.(this.room(), gone);
    for (const player of this.players.values()) {
      const m = this.moves.get(player.id) ?? player.move;
      if (!m || now < (this.downUntil.get(player.id) ?? 0)) continue;
      const centre: Vec = [m[1] / 100, m[2] / 100, m[3] / 100];
      const v = point ? throwVelocity(point, centre, this.environment) : null;
      // Not thrown: only someone who was standing on (or right by) a piece that went can fall.
      // (Anyone else, mid-jump say, is left alone.)
      if (!v && !gone.some((p) => wasStandingOn(p, centre, this.environment))) continue;
      let fall = planFall(this.build, centre, v ?? [0, 0, 0], this.environment, () => this.solidThings());
      // Still standing on something: no fall.
      // A small drop (a step, a trebuchet's base) is left to the builder's own physics:
      // only a real fall knocks them down.
      if (!v && centre[1] - fall.land[1] < this.environment.knockdownDrop) continue;
      // Thrown: the world may have a flight of its own for that (out into space and back, say).
      if (v) fall = serverOf(this.environment).thrown?.({ build: this.build, env: this.environment, playerId: player.id, from: centre, v, fall }, this.room()) ?? fall;
      this.fly(player, fall);
    }
  }

  /**
   * New pieces built across the way of builders already in the air: each such
   * flight is planned again from where they are now, as they are going, so
   * nobody is drawn flying through a wall put up after they were thrown.
   * (A world's own flights, gliding down or ending aloft, are left alone.)
   */
  private replanFlights(pieces: readonly Piece[]): void {
    const now = Date.now();
    for (const [id, f] of this.flights) {
      const t = (now - f.start) / 1000;
      const player = [...this.players.values()].find((p) => p.id === id);
      if (!player || t >= f.fall.time) {
        if (t >= f.fall.time) this.flights.delete(id);
        continue;
      }
      if (f.fall.glideFrom !== undefined || f.planned.aloft) continue;
      if (!wayCrossed(f.fall, t, pieces, this.environment)) continue;
      const { at, v } = flightFrom(f.fall, t);
      this.fly(player, planFall(this.build, at, v, this.environment, () => this.solidThings()));
    }
  }

  /** Sends a builder along a flight: every page plays it, and where it ends is where they are. */
  private fly(player: Attachment, planned: Fall): void {
    const fall = { ...planned, path: planned.path.map(round), land: round(planned.land) };
    const yaw = (this.moves.get(player.id) ?? player.move)?.[4] ?? 0;
    this.release(player.id);
    this.downUntil.set(player.id, Date.now() + fallEnd(fall) * 1000);
    this.flights.set(player.id, { fall, start: Date.now(), planned });
    this.broadcast({ t: "thrown", id: player.id, path: fall.path, time: Math.round(fall.time * 1000) / 1000, land: fall.land, ...(fall.glideFrom === undefined ? {} : { glide: fall.glideFrom }) });
    // Where they come to rest is where they are (for anyone joining, and if their tab is asleep).
    setTimeout(() => {
      const move: WireMove = [player.id, Math.round(fall.land[0] * 100), Math.round(fall.land[1] * 100), Math.round(fall.land[2] * 100), yaw, 1];
      player.move = move;
      this.moves.set(player.id, move);
      this.quietTicks = 0;
      this.tickTimer ??= setInterval(() => this.tick(), TICK_MS);
      // The flight was planned when it began. If what they were to land on has gone since (shot
      // away while they were in the air), they are not left standing on nothing: on down they
      // go, to whatever is under them now, the same way they were coming down.
      if (![...this.players.values()].includes(player)) return;
      // (A flight that ends in the air on purpose leaves them there: from then on they fly themselves.)
      const on = planFall(this.build, fall.land, [0, 0, 0], this.environment, () => this.solidThings());
      if (!planned.aloft && fall.land[1] - on.land[1] > 0.3) this.fly(player, fall.glideFrom === undefined ? on : { ...on, glideFrom: 0 });
    }, fall.time * 1000);
  }

  // ── The world's own rules ──────────────────────────────────────────────

  private theRoom: Room | null = null;

  /**
   * This room as its world's own server code sees it (see WorldServer): made
   * the first time it is needed, once the Worker has said which world this is.
   */
  private room(): Room {
    if (this.theRoom) return this.theRoom;
    const find = (id: string) => {
      for (const [ws, player] of this.players) if (player.id === id) return { ws, player };
      return null;
    };
    const room: Room = {
      env: this.environment,
      build: this.build,
      memory: undefined,
      players: () => [...this.players.values()].map((p) => p.id),
      positionOf: (id) => {
        const m = this.moves.get(id) ?? find(id)?.player.move;
        return m ? [m[1] / 100, m[2] / 100, m[3] / 100] : null;
      },
      isDown: (id) => Date.now() < (this.downUntil.get(id) ?? 0),
      send: (id, data) => {
        const to = find(id);
        if (to) send(to.ws, { t: "w", d: data });
      },
      broadcast: (data, exceptId) => this.broadcast({ t: "w", d: data }, exceptId === undefined ? undefined : find(exceptId)?.ws),
      fly: (id, fall) => {
        const who = find(id);
        if (who) this.fly(who.player, fall);
      },
      later: (ms, fn) => void setTimeout(fn, ms),
      mayBuild: (id) => find(id)?.player.builder === true,
      save: (name, value) => {
        if (!this.gone && /^[a-z0-9-]{1,40}$/.test(name)) this.ctx.storage.sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)", `world:${name}`, JSON.stringify(value));
      },
      load: (name) => {
        const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM state WHERE key = ?", `world:${name}`).toArray()[0];
        try {
          return row ? JSON.parse(row.value) : undefined;
        } catch {
          return undefined;
        }
      },
      // (From a private world, the public world it was made from is somewhere else to go.)
      worlds: () => WORLDS.filter((w) => (w !== this.environment || this.place) && !w.apart).map((w) => ({ id: w.id, name: w.name, said: saidName(w) })),
      canGo: (id) => {
        if (id === this.place || this.environment.apart) return false;
        const place = cleanPlaceId(id);
        if (place) return OWNABLE.some((w) => w.id === kindOf(place));
        return WORLDS.some((w) => w.id === id && !w.apart && (w !== this.environment || !!this.place));
      },
      who: (id) => {
        const p = find(id)?.player;
        return p ? { name: p.name, color: p.color } : null;
      },
      tabOf: (id) => find(id)?.player.tab ?? null,
      isPlaying: (id) => find(id)?.player.here === true,
      news: (about, text, color, exceptId) => {
        const p = about === null ? null : find(about)?.player;
        this.broadcast({ t: "news", text, ...(p ? { who: p.name, color: p.color, ...(p.uid ? { uid: p.uid } : {}) } : color ? { color } : {}) }, exceptId === undefined ? undefined : find(exceptId)?.ws);
      },
      remove: (ids, by) => this.takeOut(ids, by),
      place: (pieces, by) => this.putIn(pieces, by),
      wear: (point, hits, by) => this.wear(point, hits, by),
      test: () => this.name.startsWith("test-"),
      match: () => this.warMode,
      solidThings: () => this.solidThings(),
      toWorld: async (worldId, data) => {
        // A private world: only one the Atlas has, and open (nothing is woken for a world that is not there).
        const place = cleanPlaceId(worldId);
        if (place) {
          if (place === this.place) return undefined;
          try {
            const record = await this.atlas().place(place);
            if (!record || record.hidden) return undefined;
            const name = placeRoom(place);
            return await this.env.WORLD.get(this.env.WORLD.idFromName(name)).fromWorld(record.kind, name, this.environment.id, data, place);
          } catch (error) {
            console.error(error);
            return undefined;
          }
        }
        const to = WORLDS.find((w) => w.id === worldId);
        if (!to || (to === this.environment && !this.place)) return undefined;
        try {
          const name = this.roomNameOf(to);
          return await this.env.WORLD.get(this.env.WORLD.idFromName(name)).fromWorld(to.id, name, this.environment.id, data);
        } catch (error) {
          console.error(error);
          return undefined;
        }
      },
    };
    this.theRoom = room;
    room.memory = serverOf(this.environment).open?.(room);
    return room;
  }

  /**
   * The name of another world's room, as seen from this one: its own, or, from
   * a dev server's test world ("test-<name>", with "-<world id>" on the end for
   * any world but the first), that test world's.
   */
  private roomNameOf(to: Environment): string {
    if (!this.name.startsWith("test-")) return to.room;
    const own = this.environment === DEFAULT_WORLD ? "" : `-${this.environment.id}`;
    const base = own && this.name.endsWith(own) ? this.name.slice(0, -own.length) : this.name;
    return to === DEFAULT_WORLD ? base : `${base}-${to.id}`;
  }

  /**
   * Another world's server half sends this one something (see Room.toWorld).
   * It says which world this is and what it is called, as the Worker does when
   * someone joins, in case nobody has been here yet.
   */
  fromWorld(envId: string, name: string, fromId: string, data: unknown, place?: string): unknown {
    this.learnEnvironment(envId);
    this.learnName(name);
    if (place) this.learnPlace(place);
    const answer = serverOf(this.environment).fromWorld?.(this.room(), fromId, data);
    return answer === undefined ? undefined : JSON.parse(JSON.stringify(answer));
  }

  // ── Copies ─────────────────────────────────────────────────────────────

  /** How many player ids were given out in the worlds this one is a copy of: its own start after them. */
  private idsFrom(): number {
    return this.ctx.storage.sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'ids'").toArray()[0]?.value ?? 0;
  }

  /**
   * Everything built here, for a new world that is a copy of this one (see
   * copyFrom), and how many player ids have been given out here: piece ids are
   * made from them, so the copy gives out later ones.
   */
  copyOut(): { pieces: WirePiece[]; ids: number } {
    if (this.gone) return { pieces: [], ids: 0 };
    const joins = this.ctx.storage.sql.exec<{ value: number }>("SELECT value FROM meta WHERE key = 'players'").toArray()[0]?.value ?? 0;
    return { pieces: this.allPieces(), ids: joins + this.idsFrom() };
  }

  /**
   * This new private world starts as a copy of another (`from`, a place id):
   * every piece built there, and nothing else of it. It says which world this
   * is, as the Worker does when someone joins, since nobody has been here yet.
   * Answers with how many pieces came, or -1 when this world is not new.
   */
  async copyFrom(envId: string, name: string, place: string, from: string): Promise<number> {
    this.learnEnvironment(envId);
    this.learnName(name);
    this.learnPlace(place);
    if (this.gone || this.place !== place || this.build.size > 0 || this.players.size > 0) return -1;
    const { pieces, ids } = await this.env.WORLD.get(this.env.WORLD.idFromName(placeRoom(from))).copyOut();
    if (this.build.size > 0 || this.players.size > 0) return -1;
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('ids', ?)", ids);
    // As when a world loads: placed as they were, with no history of it.
    for (const piece of decodePieces(pieces as unknown as WirePiece[])) this.build.apply({ kind: "place", piece });
    this.flush();
    return this.build.size;
  }

  // ── Movement ───────────────────────────────────────────────────────────

  private move(player: Attachment, m: unknown): void {
    if (!Array.isArray(m) || m.length !== 5 || !m.every((v) => Number.isInteger(v))) return;
    const [x, y, z, yaw, flags] = m as number[];
    if (Math.abs(x!) > MAX_COORD || Math.abs(z!) > MAX_COORD || y! < -5_000 || y! > MAX_HEIGHT) return;
    const move: WireMove = [player.id, x!, y!, z!, yaw! % 6284, flags! & 7];
    player.move = move;
    this.moves.set(player.id, move);
    this.quietTicks = 0;
    this.tickTimer ??= setInterval(() => this.tick(), TICK_MS);
  }

  /** Sends everyone the builders who moved since the last tick; stops when nobody has moved for a while. */
  private tick(): void {
    if (this.moves.size > 0) {
      this.broadcast({ t: "moves", m: [...this.moves.values()] });
      this.moves.clear();
      return;
    }
    if (++this.quietTicks < IDLE_TICKS) return;
    clearInterval(this.tickTimer!);
    this.tickTimer = null;
    // Keep where everyone stopped with their socket, so it survives hibernation.
    for (const [ws, player] of this.players) ws.serializeAttachment(player);
  }

  // ── Saving ─────────────────────────────────────────────────────────────

  private load(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS chunks (key TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, ops TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const env = sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'environment'").toArray()[0];
    if (env) {
      this.environment = worldOf(env.value);
      this.environmentKnown = true;
      this.build.halfCells = halfCellsOf(this.environment);
    }
    this.name = sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'name'").toArray()[0]?.value ?? "";
    this.place = cleanPlaceId(sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'place'").toArray()[0]?.value);
    this.warMode = cleanWarMode(sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'war'").toArray()[0]?.value);
    this.emptySince = Number(sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'empty'").toArray()[0]?.value ?? 0) || 0;
    // Hits taken by pieces that have not broken yet.
    const saved = sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'damage'").toArray()[0];
    if (saved) for (const [id, hits] of JSON.parse(saved.value) as [string, number][]) this.damage.set(id, hits);
    for (const row of sql.exec<{ data: string }>("SELECT data FROM chunks").toArray()) {
      for (const piece of decodePieces(JSON.parse(row.data) as WirePiece[])) this.build.apply({ kind: "place", piece });
    }
    this.loading = false;
    // Building rules change now and then: whatever no longer stands under the
    // current ones comes down when the world loads (and is saved that way).
    const now = Date.now();
    for (const piece of findUnsupported(this.build)) {
      const op: BuildOp = { kind: "remove", id: piece.id };
      const inverse = this.build.apply(op);
      if (!inverse) continue;
      this.unsavedLog.push([now, "rules", encodeOp(op), encodeOp(inverse)]);
    }
    this.flush();
    // Left from when the tallest structure was measured and flew a flag.
    sql.exec("DELETE FROM state WHERE key = 'towers'");
  }

  /** Keeps the chunk index up to date and marks the chunk as needing a save. */
  private track(op: BuildOp, piece: Piece): void {
    const key = chunkOf(piece.x, piece.z);
    let ids = this.chunks.get(key);
    if (op.kind === "place") {
      if (!ids) this.chunks.set(key, (ids = new Set()));
      ids.add(piece.id);
    } else if (op.kind === "remove" && ids) {
      ids.delete(piece.id);
      if (ids.size === 0) this.chunks.delete(key);
    }
    if (op.kind === "remove") {
      if (this.damage.delete(piece.id)) this.damageDirty = true;
      // A trebuchet taken away (removed, broken or fallen) drops whoever was on it.
      const crew = this.crews.get(piece.id);
      if (crew !== undefined) this.release(crew);
      this.readyAt.delete(piece.id);
    }
    if (!this.loading) this.dirty.add(key);
  }

  /** A pending timer also keeps the object from hibernating before the save. */
  private scheduleFlush(): void {
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  /** Writes every changed chunk as one row each, and the log since the last save as one row. */
  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.gone) return;
    if (this.dirty.size === 0 && this.unsavedLog.length === 0 && !this.damageDirty) return;
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      for (const key of this.dirty) {
        const ids = this.chunks.get(key);
        if (!ids || ids.size === 0) sql.exec("DELETE FROM chunks WHERE key = ?", key);
        else {
          const data = [...ids].map((id) => encodePiece(this.build.get(id)!));
          sql.exec("INSERT OR REPLACE INTO chunks (key, data) VALUES (?, ?)", key, JSON.stringify(data));
        }
      }
      for (let i = 0; i < this.unsavedLog.length; i += LOG_ROW_ENTRIES) {
        sql.exec("INSERT INTO log (at, ops) VALUES (?, ?)", now, JSON.stringify(this.unsavedLog.slice(i, i + LOG_ROW_ENTRIES)));
      }
      sql.exec("DELETE FROM log WHERE at < ?", now - LOG_MS);
      if (this.damageDirty) {
        // Only pieces still standing.
        const damage = [...this.damage].filter(([id]) => this.build.get(id));
        sql.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('damage', ?)", JSON.stringify(damage));
      }
    });
    this.damageDirty = false;
    this.dirty.clear();
    this.unsavedLog = [];
  }

  // ── Sending ────────────────────────────────────────────────────────────

  private allPieces(): WirePiece[] {
    return [...this.build.all()].map(encodePiece);
  }

  private broadcast(msg: ServerMessage, except?: WebSocket): void {
    const text = JSON.stringify(msg);
    for (const ws of this.players.keys()) if (ws !== except) this.pass(ws, text);
  }

  /**
   * Sends something that happened to someone here. In a crowd it waits a
   * moment, to go with whatever else does, as one message (an array): a
   * hundred builders each hearing of all the others is ten thousand messages
   * a second one by one, more than a world can send. What is said to one
   * builder alone (`send`) never overtakes what waits for them, so everyone
   * still hears everything in the order it happened.
   */
  private pass(ws: WebSocket, text: string): void {
    // (A page of an older version does not know of several at once.)
    if (this.players.size <= CROWD || this.players.get(ws)?.outdated) {
      flush(ws);
      return put(ws, text);
    }
    const list = waiting.get(ws);
    if (list) list.push(text);
    else waiting.set(ws, [text]);
    this.passing ??= setTimeout(() => {
      this.passing = null;
      for (const to of this.players.keys()) flush(to);
    }, PASS_MS);
  }
  private passing: ReturnType<typeof setTimeout> | null = null;
}

/** Builders who come (or go) at the same moment are told of one by one up to this many, gathered this long (ms). */
const NEWS_EACH = 3;
const NEWS_MS = 900;
/** Back within this (ms), a builder never left: nothing is said. */
const BACK_WITHIN_MS = 8_000;
/** With more builders than this in a world, what happens is passed on several messages at a time, this often (ms). */
const CROWD = 20;
const PASS_MS = 50;
/** What waits to go to each builder (see World.pass). */
const waiting = new WeakMap<WebSocket, string[]>();

/** Sends whatever waits for a builder. */
function flush(ws: WebSocket): void {
  const list = waiting.get(ws);
  if (!list) return;
  waiting.delete(ws);
  put(ws, list.length === 1 ? list[0]! : `[${list.join(",")}]`);
}

function put(ws: WebSocket, text: string): void {
  try {
    ws.send(text);
  } catch {
    // Closing; webSocketClose tidies up.
  }
}

function send(ws: WebSocket, msg: ServerMessage): void {
  flush(ws);
  put(ws, JSON.stringify(msg));
}

/** This private world is not there: the page is told, and goes home. */
function closed(ws: WebSocket): void {
  send(ws, { t: "error", reason: "closed" });
  try {
    ws.close(4004, "This world is closed");
  } catch {
    // Already closing.
  }
}

const publicPlayer = (p: Attachment): WirePlayer => ({ id: p.id, name: p.name, color: p.color, ...(p.uid ? { uid: p.uid } : {}) });

/** True when a builder with body centre `c` was standing on, or right at the edge of, piece `p`. */
function wasStandingOn(p: Piece, c: Vec, env: Environment): boolean {
  const [x0, y0, z0, x1, y1, z1] = pieceBounds(p, env);
  const feet = c[1] - 0.9;
  const margin = 0.6;
  return c[0] > x0 - margin && c[0] < x1 + margin && c[2] > z0 - margin && c[2] < z1 + margin && feet > y0 - 0.5 && feet < y1 + 1.5;
}

/** A point in metres from a message, or null when malformed or far outside the world. */
function readVec(v: unknown): Vec | null {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const [x, y, z] = v as number[];
  if (Math.abs(x!) > MAX_COORD / 100 || Math.abs(z!) > MAX_COORD / 100 || y! < -10 || y! > (MAX_LEVEL + 3) * LEVEL * 2) return null;
  return [x!, y!, z!];
}

const round = (v: Vec): [number, number, number] => [Math.round(v[0] * 100) / 100, Math.round(v[1] * 100) / 100, Math.round(v[2] * 100) / 100];
