import type { BuildOp } from "../game/buildState";
import type { Fall } from "../game/fall";
import type { Piece } from "../game/pieces";
import type { Identity } from "../identity";
import type { ChatTo } from "./chat";
import type { ReportReason } from "./moderation";
import type { PlaceInfo } from "./places";
import {
  BUILD_ID,
  decodeOps,
  decodePieces,
  encodeOp,
  PROTOCOL_VERSION,
  type ClientMessage,
  type SeatReason,
  type ServerMessage,
  type WireMove,
  type WirePlayer,
  type WireSaid,
  type WireSeat,
  type WireVec,
} from "./protocol";
import { siteSocket } from "./site";
import { loadSeat, saveSeat } from "./seat";

export interface WelcomeExtras {
  crews: [string, string][];
  damage: [string, number][];
  /** World-wide chat lines from the last few seconds. */
  chat: WireSaid[];
  /** May you build here (false: visiting a paid world without the Full Game). */
  builder: boolean;
  /** Not building because every seat of the key is in use. */
  full: boolean;
  /** The seats of the key this page joined with, when it is a good one. */
  seats: number | undefined;
  /** The key's player this page plays as: their username and colour. */
  seat: WireSeat | undefined;
  /** A guest's name, as the server holds it. */
  name: string | undefined;
  /** The name a guest asked for, when someone else has it. */
  taken: string | undefined;
}

/** "banned": the owner removed this device; it does not try again. "closed": this private world is not there (deleted, or its owner was banned). */
export type NetStatus = "connecting" | "online" | "offline" | "full" | "outdated" | "banned" | "closed";

export interface NetHandlers {
  status(status: NetStatus): void;
  /** Joined (or joined again): your id, the whole world and who is here. */
  welcome(you: string, pieces: Piece[], players: WirePlayer[], moves: WireMove[], extras: WelcomeExtras): void;
  /** The whole world again (after an admin reset or rollback, or when asked for). */
  snapshot(pieces: Piece[]): void;
  ops(by: string, ops: BuildOp[]): void;
  ack(seq: number, rejected: number[], extra: BuildOp[]): void;
  join(player: WirePlayer): void;
  leave(id: string): void;
  moves(moves: WireMove[]): void;
  crew(id: string, by: string | null): void;
  shot(shot: number, id: string, by: string, from: WireVec, to: WireVec): void;
  /** `ops` are applied like anyone's changes; this is told which pieces they remove first. */
  impact(shot: number, point: WireVec, ops: BuildOp[], fallen: string[], damage: [string, number][]): void;
  /** Pieces worn down by something of the world's own: as an impact, with no stone. */
  worn(point: WireVec, ops: BuildOp[], fallen: string[], damage: [string, number][]): void;
  /** Builder `id` is thrown or falls along a planned flight. */
  thrown(id: string, fall: Fall): void;
  denied(reason: string): void;
  /** Someone (perhaps you) said something. */
  said(said: WireSaid): void;
  /** Your message was not passed on. */
  hush(reason: "flood", wait: number): void;
  /** Something happened here (somebody joined, left, took up an army). */
  news(news: { text: string; who?: string; color?: string; uid?: string }): void;
  /** Your report of builder `who` was received (`ok` false: not taken, too many just now). */
  reported(who: string, ok: boolean): void;
  /** Whether you may build here, after sending a key ("elsewhere": your key is now played on another device). */
  access(builder: boolean, reason?: SeatReason, seats?: number, seat?: WireSeat): void;
  /** What became of a new name: theirs now (`name`), or not ("taken": someone has it; "bad": nothing usable was left of it). */
  named(name: string | undefined, error: "taken" | "bad" | undefined): void;
  /** A newer version of SnapFort is live: this page should restart. */
  update(): void;
  /** A message of the world's own, for its page half. */
  world(data: unknown): void;
  /** About the private world this is (its name; for its owner, who builds and who could). */
  place(place: PlaceInfo): void;
  /** What became of the owner's change to their world. */
  owned(what: "rename" | "let" | "unmake", error?: string): void;
}

/** How often this builder's position goes out while they move, ms. */
const MOVE_INTERVAL = 100;
/**
 * Heartbeat: a "ping" goes out this often (the server's edge answers "pong"
 * without waking the world), and a connection that has heard nothing for
 * DEAD_AFTER is taken for dead (a laptop that slept, a Wi-Fi switch) and
 * replaced.
 */
const PING_EVERY = 15_000;
const DEAD_AFTER = 45_000;
/** After coming back to the tab or the network, a pong must arrive this fast. */
const CHECK_WITHIN = 5_000;

/**
 * The connection to the shared world. Reconnects on its own (waiting a little
 * longer after each failure) and joins again with the same name and colour.
 */
export class NetClient {
  private ws: WebSocket | null = null;
  private retry = 500;
  private lastMoveAt = 0;
  private lastMove = "";
  private stopped = false;
  /** When anything last arrived (performance.now()). */
  private heardAt = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  status: NetStatus = "connecting";
  /** The SnapFort key sent on joining (lets its owner build in a paid world). */
  key: string | null = null;

  constructor(
    private readonly url: string,
    private identity: Identity,
    private readonly handlers: NetHandlers,
  ) {}

  get online(): boolean {
    return this.status === "online";
  }

  connect(): void {
    this.startHeartbeat();
    this.setStatus("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.heardAt = performance.now();
      this.raw({ t: "hello", v: PROTOCOL_VERSION, name: this.identity.name, ...(this.identity.chosen ? { chosen: true } : {}), color: this.identity.color, build: pageBuild(), tab: tabId(), device: deviceId(), ...(this.key ? { key: this.key } : {}), ...(this.key && loadSeat() ? { seat: loadSeat()! } : {}) });
    };
    ws.onmessage = (event) => {
      this.heardAt = performance.now();
      if (typeof event.data === "string" && event.data !== "pong") this.receive(event.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped) return;
      if (this.status !== "full" && this.status !== "outdated" && this.status !== "banned" && this.status !== "closed") this.setStatus("offline");
      // A full world is worth trying again later; an outdated page needs a reload; a banned device stays out; a closed world is gone.
      if (this.status === "outdated" || this.status === "banned" || this.status === "closed") return;
      const wait = this.status === "full" ? 15_000 : this.retry;
      this.retry = Math.min(10_000, this.retry * 2);
      setTimeout(() => this.connect(), wait);
    };
  }

  /** Starts the heartbeat, and checks the connection on coming back to the tab or the network. */
  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (performance.now() - this.heardAt > DEAD_AFTER) return this.drop(ws);
      ws.send("ping");
    }, PING_EVERY);
    const check = () => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN || document.hidden) return;
      const asked = performance.now();
      ws.send("ping");
      setTimeout(() => {
        if (this.ws === ws && this.heardAt < asked) this.drop(ws);
      }, CHECK_WITHIN);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
  }

  /** Gives up on a connection that has gone quiet, and connects again. */
  private drop(ws: WebSocket): void {
    if (this.ws !== ws) return;
    ws.onclose = null;
    ws.close();
    this.ws = null;
    this.setStatus("offline");
    setTimeout(() => this.connect(), 200);
  }

  /** Sends one action (operations applied together). */
  sendAction(seq: number, ops: readonly BuildOp[]): void {
    this.raw({ t: "act", seq, ops: ops.map(encodeOp) });
  }

  /** Playing now: tells the world (again, on joining again). */
  here(): void {
    this.raw({ t: "here" });
  }

  /** Sends where this builder is, at most every 100 ms and only when it changed. */
  /** Sends a message of the world's own to its server half. */
  sendWorld(data: unknown): void {
    this.raw({ t: "w", d: data });
  }

  /** The owner of this private world: lets a player build or stops them (by player id here, or `bid` from the list of builders). */
  letBuild(who: { id?: string; bid?: string }, on: boolean): void {
    this.raw({ t: "let", ...(who.id ? { who: who.id } : {}), ...(who.bid ? { bid: who.bid } : {}), on });
  }

  /** The owner renames this private world. */
  renamePlace(name: string, about?: string): void {
    this.raw({ t: "rename", name, ...(about === undefined ? {} : { about }) });
  }

  /** The owner deletes this private world. */
  unmakePlace(): void {
    this.raw({ t: "unmake" });
  }

  sendMove(x: number, y: number, z: number, yaw: number, onGround: boolean, now: number, tumbling = false, flying = false): void {
    if (!this.online || now - this.lastMoveAt < MOVE_INTERVAL) return;
    const yawMilli = Math.round((((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) * 1000);
    const m: [number, number, number, number, number] = [Math.round(x * 100), Math.round(y * 100), Math.round(z * 100), yawMilli, (onGround ? 1 : 0) | (tumbling ? 2 : 0) | (flying ? 4 : 0)];
    const key = m.join(",");
    if (key === this.lastMove) return;
    this.lastMove = key;
    this.lastMoveAt = now;
    this.raw({ t: "move", m });
  }

  setIdentity(identity: Identity): void {
    this.identity = identity;
    this.raw({ t: "name", name: identity.name, color: identity.color });
  }

  board(id: string, at: WireVec): void {
    this.raw({ t: "board", id, at });
  }

  leaveTrebuchet(): void {
    this.raw({ t: "leave" });
  }

  fire(id: string, to: WireVec): void {
    this.raw({ t: "fire", id, to });
  }

  /** Says something to builders nearby or to everyone; an empty text with a spot is a ping. */
  say(text: string, to: ChatTo, at: WireVec | null): void {
    this.raw(at ? { t: "say", text, to, at } : { t: "say", text, to });
  }

  /** Reports builder `who` (their player id) to the owner; the answer comes back as `reported`. */
  report(who: string, why: ReportReason): void {
    this.raw({ t: "report", who, why });
  }

  /**
   * A key bought or typed in: remembered for joining, and sent now so building
   * opens at once (on a free seat). `seat`: play as that player of the key
   * instead (picked in "Who's playing?"), if nobody is on it.
   */
  sendKey(key: string, seat?: string): void {
    this.key = key;
    this.raw(seat ? { t: "key", key, seat } : { t: "key", key });
  }

  /** The key was removed from this device: its seat is free at once, and joining again sends none. */
  dropKey(): void {
    this.key = null;
    this.raw({ t: "key", key: null });
  }

  /** A seat the server gave this page: remembered for next time, and its name and colour are this page's. */
  private seated(seat: WireSeat | undefined): WireSeat | undefined {
    if (!seat) return undefined;
    saveSeat(seat.id);
    this.identity = { name: seat.name, color: seat.color };
    return seat;
  }

  requestSnapshot(): void {
    this.raw({ t: "sync" });
  }

  close(): void {
    this.stopped = true;
    this.ws?.close();
  }

  private raw(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private receive(text: string): void {
    let said: ServerMessage | ServerMessage[];
    try {
      said = JSON.parse(text) as ServerMessage | ServerMessage[];
    } catch {
      return;
    }
    // (In a crowd the world says several things at once, in order.)
    for (const msg of Array.isArray(said) ? said : [said]) this.hear(msg);
  }

  private hear(msg: ServerMessage): void {
    const h = this.handlers;
    switch (msg.t) {
      case "welcome":
        this.retry = 500;
        this.lastMove = "";
        this.setStatus("online");
        return h.welcome(msg.you, decodePieces(msg.pieces), msg.players, msg.moves, { crews: msg.crews ?? [], damage: msg.damage ?? [], chat: msg.chat ?? [], builder: msg.builder ?? true, full: msg.full === true, seats: msg.seats, seat: this.seated(msg.seat), name: msg.name, taken: msg.taken });
      case "snap":
        return h.snapshot(decodePieces(msg.pieces));
      case "ops":
        return h.ops(msg.by, decodeOps(msg.ops));
      case "ack":
        return h.ack(msg.seq, msg.rejected, decodeOps(msg.extra));
      case "join":
        return h.join(msg.player);
      case "news":
        return h.news(msg);
      case "leave":
        return h.leave(msg.id);
      case "moves":
        return h.moves(msg.m);
      case "crew":
        return h.crew(msg.id, msg.by);
      case "shot":
        return h.shot(msg.shot, msg.id, msg.by, msg.from, msg.to);
      case "impact":
        return h.impact(msg.shot, msg.point, decodeOps(msg.ops), msg.fallen, msg.damage);
      case "worn":
        return h.worn(msg.point, decodeOps(msg.ops), msg.fallen, msg.damage);
      case "thrown":
        return h.thrown(msg.id, { from: msg.path[0] ?? msg.land, v: [0, 0, 0], time: msg.time, land: msg.land, path: msg.path, ...(typeof msg.glide === "number" ? { glideFrom: msg.glide } : {}) });
      case "denied":
        return h.denied(msg.reason);
      case "said": {
        const { t: _t, ...said } = msg;
        return h.said(said);
      }
      case "hush":
        return h.hush(msg.reason, msg.wait ?? 0);
      case "reported":
        return h.reported(msg.who, msg.ok);
      case "access":
        return h.access(msg.builder, msg.reason, msg.seats, this.seated(msg.seat));
      case "named":
        if (msg.name) this.identity = { ...this.identity, name: msg.name };
        return h.named(msg.name, msg.error);
      case "update":
        return h.update();
      case "w":
        return h.world(msg.d);
      case "place":
        return h.place(msg.place);
      case "owned":
        return h.owned(msg.what, msg.error);
      case "error":
        if (msg.reason === "full") this.setStatus("full");
        else if (msg.reason === "banned") this.setStatus("banned");
        else if (msg.reason === "closed") this.setStatus("closed");
        // The server is on an older protocol than this page: it is about to be updated (a deploy
        // takes a minute to reach every world). Keep trying instead of asking for a restart.
        else if (msg.reason === "version" && (msg.v ?? 0) < PROTOCOL_VERSION) this.retry = 3_000;
        else if (msg.reason === "version") this.setStatus("outdated");
        return;
    }
  }

  private setStatus(status: NetStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.handlers.status(status);
  }
}

/** This page's build; on a dev server ?build=<x> pretends to be another one (to try the update notice). */
export function pageBuild(): string {
  return (import.meta.env.DEV && new URLSearchParams(location.search).get("build")) || BUILD_ID;
}

/**
 * This browser tab's id: the same across reloads and world switches (it lives
 * in sessionStorage), different in every other tab. Joining again from the
 * same tab replaces the old connection, so nobody is ever seen twice.
 */
export function tabId(): string {
  let id = sessionStorage.getItem("snapfort.tab");
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join("");
    sessionStorage.setItem("snapfort.tab", id);
  }
  return id;
}

/**
 * This browser's device id: the same every visit (it lives in localStorage),
 * so a block or a ban lasts (see moderation.ts). Where storage is blocked, one
 * for this visit.
 */
let visitDevice = "";
export function deviceId(): string {
  try {
    const saved = localStorage.getItem("snapfort.device");
    if (saved && /^[a-z0-9]{16,40}$/.test(saved)) return saved;
  } catch {
    // Storage blocked: one for this visit.
  }
  visitDevice ||= Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => (b % 36).toString(36)).join("");
  try {
    localStorage.setItem("snapfort.device", visitDevice);
  } catch {
    // Kept for this visit only.
  }
  return visitDevice;
}

/** The shared world's address on the game's server (`place`: a private world's id). */
export function worldUrl(env: string, place: string | null = null): string {
  const params = new URLSearchParams();
  params.set("env", env);
  if (place) params.set("place", place);
  // A local dev server can open a separate world with ?world=<name> (the server ignores it elsewhere).
  const world = new URLSearchParams(location.search).get("world");
  if (world) params.set("world", world);
  return `${siteSocket()}/ws?${params}`;
}
