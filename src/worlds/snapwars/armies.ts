import { CELL, LEVEL } from "../../game/constants";
import type { Piece } from "../../game/pieces";
import type { Room } from "../serverDoors";
import { Computer } from "./ai";
import { BUILDING_KINDS, BUILDINGS, COMPUTER, LEAVE_GRACE, MAX_UNITS, RESET_WAIT, ROUTED_WAIT, UNIT_KINDS, UNITS, UPGRADES, type BuildingKind, type UnitKind } from "./kit";
import { mid, STARTS } from "./map";
import { ARMY_COLOR_NAMES, ARMY_COLORS, DT, NEUTRAL, emptyHappened, generalSight, Sim, T_BUILDING, T_PIECE, T_UNIT, type Building, type General, type Order, type TargetKind, type Unit } from "./sim";
import { F_DEPLOYED, F_DIGGING, F_DOWN, F_FIRING, F_HIT, F_LOADED, F_MOVING, F_STUNNED, LOOKS, type ToPage, type ToServer, type WireBuilding } from "./wire";
import { HALF_CELLS } from "./world";

/**
 * The war, in a room: this runs the simulation (sim.ts) ten times a second
 * while anyone serves an army, takes the generals' orders, and tells each
 * page what its army can see and nothing more (an enemy out of sight is never
 * sent, so nobody can see further by tampering with their page).
 *
 * There are seven colours for people, and the computer's (pink, ai.ts). A
 * general chooses a colour; one nobody has begins an army afresh, with a
 * Core, four Haulers and the first lithium. Any number of people may serve
 * one army, each commanding all of it, and a general may change at any
 * moment. An army nobody serves is kept for a minute (a reload or a dropped
 * connection comes straight back to it), then everything of it disappears,
 * what was built for it too: someone who comes back later begins again, as
 * anyone new does. The computer's army is here while anyone's army is: begun
 * with the first (as anyone's is begun) and gone with the last. In the public
 * war the people are one side and the computer the other; when its last Core
 * falls the war is won, and begins afresh for everyone a minute later (see
 * `victory`). With nobody
 * here at all the war is paused, the computer with it. Someone without the
 * Full Game is told so and sent nothing of the war: nobody watches.
 */

/** A page connected to the room. */
interface Viewer {
  pid: string;
  /** The army they command, or -1 (none: they have still to choose, or are a bystander). */
  slot: number;
  /** A bystander: no army; they walk about and talk, and see what is near them. */
  watch: boolean;
  /** When things were last told of them (ms). */
  said: number[];
  /** What they were last told of who they are (so it is said once). */
  told: string;
  /** What was last sent of each unit they know of: two numbers that change when anything shown does. */
  sentA: Map<number, number>;
  sentB: Map<number, number>;
  /** The buildings they know of, and at what revision. */
  sentBuildings: Map<number, number>;
  /** Buildings that have gone while out of their sight: where they stood. They are told when they next look there. */
  ghosts: Map<number, [number, number, number]>;
  bank: string;
  /** For the load test only (a test room): sent every unit and building in the world, in sight or not. */
  all: boolean;
}

interface War {
  sim: Sim;
  viewers: Map<string, Viewer>;
  running: boolean;
  /** When the last step was taken (ms). */
  last: number;
  savedAt: number;
  /** Something was bought or built since the war was last saved: it is saved again within a second, not at the next ten. */
  dirty: boolean;
  gens: string;
  /** What was last sent of each field. */
  fieldSent: Map<number, number>;
  /** Steps of game per step of the clock (checks may run it faster). */
  speed: number;
  swept: boolean;
  /** Since when no page has been connected to the room (ms), or 0. */
  empty: number;
  /** Since when nobody has served each army (ms, by slot): after LEAVE_GRACE it is gone. */
  gone: Map<number, number>;
  /** For the load test only (a test room): armies nobody serves are kept, not swept away after a minute. */
  keep: boolean;
  /** The computer's mind (it plays the pink army). */
  computer: Computer;
  /** How long steps have been taking (for the load test): how many, the milliseconds in all, the worst, and the characters sent. */
  perf: { steps: number; ms: number; worst: number; sent: number };
  /** The tabs that chose to be bystanders: they are again when they come back. */
  watchers: Set<string>;
}

const STEP_MS = DT * 1000;
/** Units and what happened go out every this many steps. */
const SEND_EVERY = 2;
const SAVE_MS = 10_000;
const SAVE_SOON_MS = 1000;
const HALF_DM = HALF_CELLS * 50;

const war = (room: Room) => room.memory as War;

export function openWar(room: Room): War {
  const sim = new Sim(room.build, room.env, {
    positionOf: (pid) => room.positionOf(pid),
    wear: (point, hits, by) => room.wear?.(point, hits, by),
    removePieces: (ids, by) => room.remove?.(ids, by),
    placePieces: (pieces, by) => room.place?.(pieces, by) ?? [],
  });
  const w: War = { sim, viewers: new Map(), running: false, last: 0, savedAt: 0, dirty: false, gens: "", fieldSent: new Map(), speed: 1, swept: false, empty: 0, gone: new Map(), keep: false, computer: new Computer(sim), perf: { steps: 0, ms: 0, worst: 0, sent: 0 }, watchers: new Set() };
  // How the colours side: a room a player made has no computer, and maybe teams. (Set before the war is restored: each army's team follows it.)
  sim.match = room.match?.() ?? null;
  // (A test room, where the checks run, is quiet: no computer until a check asks for one.)
  sim.computerOn = !sim.match && room.test?.() !== true;
  // The public war: every colour a person plays against the computer's pink, together. (Not in a room a player made; nor in a test room, until a check asks.)
  sim.versus = sim.computerOn;
  // The war is taken up where it was left, however long ago: it has no end.
  const saved = room.load("war") as { at?: number; sim?: unknown } | undefined;
  if (saved && typeof saved.at === "number" && sim.restore(saved.sim)) {
    // (Nobody is serving an army when a room wakes: whoever is still connected takes theirs up again as soon as they are known,
    // and an army nobody has served for a minute since it was saved is gone.)
    w.swept = true;
    for (const g of sim.generals) if (g) w.gone.set(g.slot, saved.at);
  }
  return w;
}

const newViewer = (pid: string): Viewer => ({ pid, slot: -1, watch: false, said: [], told: "", sentA: new Map(), sentB: new Map(), sentBuildings: new Map(), ghosts: new Map(), bank: "", all: false });
const fieldsFor = (w: War): ToPage => ({ m: "fields", f: w.sim.fields.map((f) => [f.id, f.kind === "crystal" ? 0 : 1, f.cx, f.cz, Math.round(f.amount), f.full]) });

/**
 * Everyone connected has a viewer. (A room that slept, or was moved onto new
 * code, wakes with its pages still connected and no memory of them.)
 */
function everyoneViews(room: Room): void {
  const w = war(room);
  for (const pid of room.players()) {
    if (w.viewers.has(pid)) continue;
    const viewer = newViewer(pid);
    viewer.slot = w.sim.generalOf(pid)?.slot ?? -1;
    w.viewers.set(pid, viewer);
    enlist(room, viewer);
    w.gens = "";
  }
  for (const pid of [...w.viewers.keys()]) if (!room.players().includes(pid)) w.viewers.delete(pid);
}

/** A builder here already unlocked the Full Game, or no longer has it: an army is commanded only with it. */
export function warAccess(room: Room, pid: string): void {
  const v = war(room).viewers.get(pid);
  if (!v) return;
  if (v.slot >= 0 && !room.mayBuild(pid)) return stand(room, v, true);
  if (v.slot < 0) enlist(room, v);
  run(room);
}

/**
 * A builder plays (not only looks at the menu). Without the Full Game, or with
 * no colour open, they are a bystander; so is a tab that was one a moment ago.
 * Anyone else has a colour to choose.
 */
export function warPlayed(room: Room, pid: string, back: boolean): void {
  const w = war(room);
  const v = w.viewers.get(pid);
  if (!v || v.watch) return;
  if (v.slot >= 0) return back ? undefined : room.news?.(pid, `commands ${nameOf(v.slot)}`, undefined, pid);
  const tab = room.tabOf?.(pid) ?? null;
  const open = room.mayBuild(pid) && w.sim.generals.some((_, slot) => w.sim.mayTake(slot, pid, tab));
  if (!open || (tab !== null && w.watchers.has(tab))) stand(room, v, !back);
}

/** Is a bystander's body in nobody's way? It is: they can stop nothing being built. */
export const warPasses = (room: Room, pid: string): boolean => war(room).viewers.get(pid)?.watch === true;

/** A builder becomes a bystander, leaving whatever army they had (kept for them for a minute). */
function stand(room: Room, v: Viewer, aloud: boolean): void {
  const w = war(room);
  if (v.watch) return;
  const left = v.slot;
  const tab = room.tabOf?.(v.pid) ?? null;
  w.sim.leave(v.pid);
  w.sim.forget(tab);
  if (tab) w.watchers.add(tab);
  if (w.watchers.size > 500) w.watchers.clear();
  v.slot = -1;
  v.watch = true;
  v.told = "";
  letGo(room, v.pid, left);
  tell(room, v, "bystander");
  if (aloud && room.isPlaying?.(v.pid) !== false) say(room, v, left >= 0 ? `left ${nameOf(left)} and is a bystander` : "is a bystander");
  run(room);
  tellGens(room);
}

/**
 * One army at most is kept for a general: having left another since, they let
 * the one before go (else one person could keep every colour from everyone).
 */
function letGo(room: Room, pid: string, kept: number): void {
  const w = war(room);
  for (const g of w.sim.generals) {
    if (!g || g.ai || g.here.length > 0 || g.slot === kept || g.pids[g.pids.length - 1] !== pid) continue;
    w.gone.set(g.slot, 0);
  }
  sweep(room);
}

/** Tells everyone of a builder's doings (not over and over: whoever goes back and forth is heard of a few times). */
function say(room: Room, v: Viewer, text: string): void {
  const now = Date.now();
  v.said = v.said.filter((t) => now - t < 10_000);
  if (v.said.length >= 4) return;
  v.said.push(now);
  room.news?.(v.pid, text, undefined, v.pid);
}

/** "Red". */
const nameOf = (slot: number) => (ARMY_COLOR_NAMES[slot] ?? "grey").replace(/^./, (c) => c.toUpperCase());

/** A builder has joined: straight back into the army their tab last served, or asked to choose one. */
export function warJoined(room: Room, pid: string): void {
  const w = war(room);
  if (!w.swept) {
    // A war begun afresh: nothing built before it is left standing (it would be nobody's).
    w.swept = true;
    const left = [...room.build.all()].map((p) => p.id);
    if (left.length > 0) room.remove?.(left, "left");
  }
  // (Nobody builds a siege engine here any more: one left standing from before is taken away.)
  const engines = [...room.build.all()].filter((p) => p.type === "trebuchet").map((p) => p.id);
  if (engines.length > 0) room.remove?.(engines, "left");
  // (An army left for longer than it is kept, while the war was paused, is gone before anyone could take it up.)
  sweep(room);
  const viewer = newViewer(pid);
  w.viewers.set(pid, viewer);
  enlist(room, viewer);
  w.gens = "";
  everyoneViews(room);
  run(room);
}

/**
 * An army nobody has served for LEAVE_GRACE seconds disappears, everything of
 * it (what was built for it too), and its colour is free: whoever takes it up
 * next begins afresh.
 */
function sweep(room: Room): void {
  const w = war(room);
  const now = Date.now();
  for (const g of w.sim.generals) {
    // (The computer's army is never anyone's: it goes with the last person's, below.)
    if (!g || g.ai) continue;
    if (g.here.length > 0 || w.keep) {
      w.gone.delete(g.slot);
      continue;
    }
    const since = w.gone.get(g.slot);
    if (since === undefined) w.gone.set(g.slot, now);
    else if (now - since >= LEAVE_GRACE * 1000) {
      const slot = g.slot;
      w.sim.wipe(slot);
      w.gone.delete(slot);
      w.gens = "";
      w.dirty = true;
      if (slot !== COMPUTER || w.sim.match) room.news?.(null, `${nameOf(slot)} is open`, ARMY_COLORS[slot]);
    }
  }
  // The computer is here while someone's army is (and pink is free of a person's from before).
  const had = !!w.sim.generals[COMPUTER];
  w.sim.keepComputer();
  if (had !== !!w.sim.generals[COMPUTER]) {
    w.gens = "";
    w.dirty = true;
  }
}

/** Where a general stands on arriving: before their army's Core, on the side toward the middle of the map. */
function arrival(sim: Sim, g: General): [number, number] {
  let core: Building | null = null;
  for (const b of sim.buildings.values()) if (b.owner === g.slot && !b.dead && b.kind === "core" && (!core || b.id < core.id)) core = b;
  if (!core) return [...STARTS[g.start]!.spawn] as [number, number];
  const c = sim.centreOf(core);
  const d = Math.hypot(c[0], c[2]) || 1;
  // (Four cells from its middle: clear of its walls, with the whole of it in view.)
  return [c[0] - (c[0] / d) * 4 * CELL, c[2] - (c[2] / d) * 4 * CELL];
}

/**
 * Tells someone who they are here (once: again only when that changes): a
 * general of an army, a bystander, or neither yet (they have still to choose).
 * A tab that had an army a moment ago is put straight back in it.
 */
function enlist(room: Room, viewer: Viewer): void {
  const w = war(room);
  if (viewer.slot < 0 && !viewer.watch && room.mayBuild(viewer.pid)) {
    const tab = room.tabOf?.(viewer.pid) ?? null;
    const last = w.sim.lastServed(tab);
    // (Only back to what is kept for them: never an army begun afresh without their asking.)
    const g = last >= 0 && w.sim.generals[last] ? w.sim.serve(viewer.pid, last, tab) : null;
    if (g) viewer.slot = g.slot;
  }
  tell(room, viewer, viewer.slot >= 0 ? undefined : viewer.watch ? "bystander" : "choose");
}

function tell(room: Room, viewer: Viewer, why?: "choose" | "bystander"): void {
  const w = war(room);
  const g = viewer.slot >= 0 ? w.sim.generals[viewer.slot] : null;
  const told = `${viewer.slot}|${why ?? ""}`;
  if (told === viewer.told) return;
  viewer.told = told;
  room.send(viewer.pid, { m: "you", slot: viewer.slot, ...(why ? { why } : {}), ...(g ? { start: arrival(w.sim, g), pids: g.pids } : why === "bystander" ? { start: beside(viewer.pid) } : {}) } satisfies ToPage);
  // A new side: everything it may see is sent afresh.
  viewer.sentA.clear();
  viewer.sentB.clear();
  viewer.sentBuildings.clear();
  viewer.ghosts.clear();
  viewer.bank = "";
  // (The armies there are, and who has each: a general or a bystander may change at any moment, and sees at once what opens.)
  room.send(viewer.pid, gensFor(w));
  if (g || why === "bystander") room.send(viewer.pid, fieldsFor(w));
  w.gens = "";
}

/** Where a bystander starts: near the middle of the map, each somewhere of their own. */
function beside(pid: string): [number, number] {
  let h = 7;
  for (const c of pid) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = (h % 628) / 100, d = 45 + (h % 50);
  return [Math.sin(a) * d, Math.cos(a) * d];
}

/** Sends everyone the armies and who has each, when that has changed. */
function tellGens(room: Room): void {
  const w = war(room);
  const gens = gensFor(w);
  // (Not for the seconds a kept colour has left: each page counts those down.)
  const text = JSON.stringify(gens, (key, value) => (key === "held" ? value > 0 : value));
  if (text === w.gens) return;
  w.gens = text;
  for (const v of w.viewers.values()) room.send(v.pid, gens);
}

/** The eight colours, and who serves each now (a colour with no army is nobody's: taking it up begins one). */
const gensFor = (w: War): ToPage => {
  const match = w.sim.match;
  // (In a room of teams, each colour says its team; in the public war, its side: the people's, or the computer's.)
  const team = (slot: number) => (w.sim.versus || (match && match !== "ffa") ? { team: w.sim.teamOf(slot) } : {});
  // (Pink is the computer's even before its army is begun, but in a room a player made, where it is anyone's. A person's army there from before is shown as theirs.)
  const computers = !match;
  return {
    m: "gens",
    g: w.sim.generals.map((g, slot) =>
      g ? { slot, name: g.name, color: g.color, pids: [...g.here], ...team(slot), ...(g.ai ? { ai: true } : {}), ...(!g.ai && g.here.length === 0 ? { held: Math.max(1, Math.ceil(LEAVE_GRACE - (Date.now() - (w.gone.get(slot) ?? Date.now())) / 1000)), ...(g.pids.length ? { was: g.pids[g.pids.length - 1] } : {}) } : {}) } : { slot, name: slot === COMPUTER && computers ? "Computer" : `${ARMY_COLOR_NAMES[slot]!} army`, color: ARMY_COLORS[slot]!, pids: [], ...team(slot), ...(slot === COMPUTER && computers ? { ai: true } : { open: true }) },
    ),
    by: [...w.viewers.values()].filter((v) => v.watch).map((v) => v.pid),
    ...(match ? { mode: match } : {}),
  };
};

/** A builder takes up an army (on arriving, or changing at any moment): it is theirs alone from now, and they stand before its Core. */
function serve(room: Room, viewer: Viewer, slot: number): void {
  const w = war(room);
  if (!room.mayBuild(viewer.pid) || viewer.slot === slot) return;
  const left = viewer.slot, tab = room.tabOf?.(viewer.pid) ?? null;
  // (One whose minute is up, and not yet looked at, is open.)
  sweep(room);
  const g = w.sim.serve(viewer.pid, slot, tab);
  if (!g) {
    room.send(viewer.pid, { m: "no", text: `${nameOf(slot)} is taken` } satisfies ToPage);
    w.gens = "";
    return tellGens(room);
  }
  viewer.slot = g.slot;
  viewer.watch = false;
  if (tab) w.watchers.delete(tab);
  viewer.told = "";
  w.gone.delete(slot);
  letGo(room, viewer.pid, left);
  tell(room, viewer);
  say(room, viewer, left >= 0 ? `left ${nameOf(left)} for ${nameOf(slot)}` : `commands ${nameOf(slot)}`);
  run(room);
  tellGens(room);
}

export function warLeft(room: Room, pid: string): void {
  const w = war(room);
  w.viewers.delete(pid);
  w.sim.leave(pid);
  w.gens = "";
  sweep(room);
  tellGens(room);
}

/**
 * Whether the war runs: while anyone commands an army; and, with someone here
 * to see it, for the minute an army is kept for its general (so a colour opens
 * before the eyes of whoever waits for it). Else it is paused, as it stands.
 */
function goesOn(room: Room): boolean {
  const { sim } = war(room);
  return sim.generals.some((g) => g && g.here.length > 0) || (room.players().length > 0 && sim.generals.some((g) => g && !g.ai));
}

/** Runs the war, if it goes on. */
function run(room: Room): void {
  const w = war(room);
  if (w.running) return;
  if (!goesOn(room)) return;
  w.running = true;
  w.last = Date.now();
  w.empty = 0;
  const stop = () => {
    w.running = false;
    sweep(room);
    w.sim.forgetPaths();
    w.sim.happened = emptyHappened();
    save(room);
  };
  const loop = () => {
    try {
      const now = Date.now();
      // With no page connected at all for longer than anyone is given to come back, there is nobody to run it for,
      // whatever the war itself believes (a room moved onto new code can be left holding generals who never "left").
      if (room.players().length > 0) w.empty = 0;
      else if (w.empty === 0) w.empty = now;
      else if (now - w.empty > (LEAVE_GRACE + 30) * 1000) for (const g of w.sim.generals) for (const pid of [...(g?.here ?? [])]) w.sim.leave(pid);
      if (!goesOn(room)) return stop();
      const due = Math.floor(((now - w.last) / STEP_MS) * w.speed);
      let steps = Math.min(4, due);
      // (Far behind, after a hiccup: the lost time is let go.)
      if (due > 8) w.last = now;
      else w.last += (steps * STEP_MS) / w.speed;
      for (; steps > 0; steps--) step(room);
      // Saved every ten seconds, and within a second of anything being bought or built: a room may be restarted at any
      // moment (a new version going out does it), and takes the war up from the last save.
      if (now - w.savedAt > SAVE_MS || (w.dirty && now - w.savedAt > SAVE_SOON_MS)) save(room);
    } catch (error) {
      // A fault in the war must never leave it running wild, or hold the room up: it is written down, and the war begins afresh.
      console.error("The war stopped on a fault:", error);
      w.running = false;
      try {
        afresh(room);
        room.broadcast({ m: "note", kind: "attack", text: "The war was stopped by a fault on the server, and has begun afresh. Sorry!" } satisfies ToPage);
        room.later(STEP_MS, () => run(room));
      } catch {
        // Nothing more to be done.
      }
      return;
    }
    room.later(STEP_MS / 2, loop);
  };
  room.later(STEP_MS, loop);
}

/** The war begins afresh: every army of it gone, and everyone serving the army they did, new (a Core and its Haulers). */
function afresh(room: Room): void {
  const w = war(room);
  const served = new Map([...w.viewers.values()].map((v) => [v.pid, v.slot]));
  for (const g of w.sim.generals) if (g) w.sim.wipe(g.slot);
  w.gone.clear();
  w.sim.wonAt = 0;
  for (const v of w.viewers.values()) {
    const slot = served.get(v.pid) ?? -1;
    v.slot = slot >= 0 && w.sim.serve(v.pid, slot, room.tabOf?.(v.pid) ?? null) ? slot : -1;
    v.told = "";
    enlist(room, v);
  }
  w.gens = "";
  save(room);
}

/**
 * The public war, won (user, 2026-12-06: "when pink is routed and defeated, the game is over. pink doesnt rebuild.
 * The game should reset in 60 seconds"): the computer's army is gone at once, everything of it, everyone is told how
 * long is left (every second: whoever arrives meanwhile sees it too), and then the war begins afresh.
 */
function victory(room: Room): void {
  const w = war(room);
  const sim = w.sim;
  if (sim.wonAt === 0) return;
  if (sim.generals[COMPUTER]?.ai) {
    sim.wipe(COMPUTER);
    w.gens = "";
    w.dirty = true;
  }
  const left = Math.ceil(RESET_WAIT - (sim.t - sim.wonAt));
  const by = sim.generals.flatMap((g) => (g && !g.ai ? [g.slot] : []));
  if (left > 0 && by.length > 0) return void room.broadcast({ m: "won", s: left, by } satisfies ToPage);
  afresh(room);
  room.broadcast({ m: "won", s: 0, by } satisfies ToPage);
}

function save(room: Room): void {
  const w = war(room);
  w.savedAt = Date.now();
  w.dirty = false;
  room.save("war", { at: w.savedAt, sim: w.sim.snapshot() });
}

function step(room: Room): void {
  const w = war(room);
  const sim = w.sim;
  const began = performance.now();
  sim.tick();
  // The computer thinks every second.
  if (sim.step % 10 === 7) w.computer.think();
  if (sim.step % 10 === 0) everySecond(room);
  if (sim.step % SEND_EVERY === 0) {
    sendAll(room);
    sim.happened = emptyHappened();
  }
  const took = performance.now() - began;
  w.perf.steps++;
  w.perf.ms += took;
  w.perf.worst = Math.max(w.perf.worst, took);
}

/** Once a second: who serves which army, for everyone who may command. */
function everySecond(room: Room): void {
  const w = war(room);
  const sim = w.sim;
  victory(room);
  sweep(room);
  for (const v of w.viewers.values()) {
    // Their army is not theirs any more (it was begun afresh): they choose again.
    if (v.slot >= 0 && sim.generalOf(v.pid)?.slot !== v.slot) v.slot = -1;
    if (v.slot < 0) enlist(room, v);
  }
  tellGens(room);
}

// ── What each page is told ────────────────────────────────────────────────

const dm = (v: number) => Math.round(v * 10);

function flagsOf(sim: Sim, u: Unit): number {
  return (
    (u.goal && !u.arrived ? F_MOVING : 0) |
    (u.tk ? F_FIRING : 0) |
    (u.deployedAt > 0 && sim.t >= u.deployedAt ? F_DEPLOYED : 0) |
    (sim.t < u.stunUntil ? F_STUNNED : 0) |
    (sim.t < u.downUntil ? F_DOWN : 0) |
    (u.carry > 0 ? F_LOADED : 0) |
    (u.phase === 2 && (u.order.k === "gather" || u.order.k === "return") ? F_DIGGING : 0) |
    (sim.t < u.hitUntil ? F_HIT : 0)
  );
}

function wireBuilding(sim: Sim, b: Building): WireBuilding {
  const def = BUILDINGS[b.kind];
  return {
    i: b.id, k: BUILDING_KINDS.indexOf(b.kind), o: b.owner, x: b.cx, z: b.cz, ...(b.l > 0 ? { l: b.l } : {}), h: Math.max(1, Math.round((b.hp / def.hp) * 100)),
    d: b.doneAt === 0 ? 0 : Math.max(0.1, Math.round((b.doneAt - sim.t) * 10) / 10),
    q: b.queue.map((q) => UNIT_KINDS.indexOf(q.kind)), ql: b.queue[0] ? Math.round(b.queue[0].left * 10) / 10 : 0,
    r: b.research ? UPGRADES.indexOf(b.research.kind) + 1 : 0, rl: b.research ? Math.round(b.research.left) : 0,
    ...(b.rally ? { rx: Math.round(b.rally.x), rz: Math.round(b.rally.z) } : {}),
    st: Math.max(0, Math.round(b.stunUntil - sim.t)),
  };
}

function sendAll(room: Room): void {
  const w = war(room);
  const sim = w.sim;
  const h = sim.happened;
  // Every unit's numbers, worked out once for everyone.
  const wire = new Map<number, number[]>();
  const hashA = new Map<number, number>(), hashB = new Map<number, number>();
  for (const u of sim.units) {
    if (u.dead || u.inside) continue;
    const x = dm(u.x), y = dm(u.y), z = dm(u.z);
    const byte = (a: number) => Math.round(((((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2)) * 255) & 255;
    // The hull's heading, and (above it) where the gun points, plus one: 0 there says "along the hull" (see wire.ts).
    const heading = byte(u.heading) + 256 * (byte(u.aim) + 1);
    const hp = Math.max(1, Math.round((u.hp / UNITS[u.kind].hp) * 100));
    const flags = flagsOf(sim, u);
    const extra = u.kind === "transport" ? u.cargo.length : Math.round(u.carry);
    wire.set(u.id, [u.id, UNIT_KINDS.indexOf(u.kind) * 16 + u.owner, x, y, z, heading, hp, flags, extra]);
    hashA.set(u.id, ((x + HALF_DM) * (HALF_DM * 2 + 1) + (z + HALF_DM)) * 4096 + Math.max(0, Math.min(4095, y)));
    hashB.set(u.id, ((heading * 128 + hp) * 256 + flags) * 256 + extra);
  }
  // Fields whose contents changed (to the nearest ten).
  const fields: number[] = [];
  if (sim.step % 20 === 0) {
    for (const f of sim.fields) {
      const amount = Math.round(f.amount / 10) * 10;
      if (w.fieldSent.get(f.id) !== amount) {
        w.fieldSent.set(f.id, amount);
        fields.push(f.id, amount);
      }
    }
  }
  for (const v of w.viewers.values()) {
    const g = v.slot >= 0 ? sim.generals[v.slot] : null;
    // (Someone who is neither a general nor a bystander is sent nothing of the war.)
    const eyes = !g && v.watch ? room.positionOf(v.pid) : null;
    if (!g && !eyes) continue;
    const team = g?.team ?? -1;
    // A bystander sees what is near them, as a general's own eyes do, and nothing of any army's sight.
    const far = eyes ? generalSight(eyes[1]) ** 2 : 0;
    const seesSpot = g ? (x: number, z: number) => v.all || sim.sees(team, x, z) : (x: number, z: number) => (x - eyes![0]) ** 2 + (z - eyes![2]) ** 2 <= far;
    const mine = (owner: number) => !!g && owner === g.slot;
    const out: Extract<ToPage, { m: "tick" }> = { m: "tick", t: sim.t };

    const u: number[] = [], x: number[] = [];
    for (const unit of sim.units) {
      if (unit.dead) continue;
      const seen = !unit.inside && (mine(unit.owner) || seesSpot(unit.x, unit.z));
      if (!seen) {
        if (v.sentA.delete(unit.id)) {
          v.sentB.delete(unit.id);
          x.push(unit.id, 0);
        }
        continue;
      }
      const a = hashA.get(unit.id)!, b = hashB.get(unit.id)!;
      if (v.sentA.get(unit.id) === a && v.sentB.get(unit.id) === b) continue;
      v.sentA.set(unit.id, a);
      v.sentB.set(unit.id, b);
      u.push(...wire.get(unit.id)!);
    }
    const bx: number[] = [];
    for (const gone of h.gone) {
      if (gone.unit) {
        if (v.sentA.delete(gone.id)) {
          v.sentB.delete(gone.id);
          x.push(gone.id, gone.left ? 2 : 1);
        }
      } else if (v.sentBuildings.has(gone.id)) {
        // Seen to go, or learnt of the next time they look there.
        if (mine(gone.owner) || seesSpot(gone.at[0], gone.at[2])) {
          v.sentBuildings.delete(gone.id);
          bx.push(gone.id, gone.left ? 2 : 1);
        } else v.ghosts.set(gone.id, [gone.at[0], gone.at[2], gone.left ? 2 : 1]);
      }
    }
    for (const [id, [gx, gz, why]] of v.ghosts) {
      if (!seesSpot(gx, gz)) continue;
      v.ghosts.delete(id);
      v.sentBuildings.delete(id);
      bx.push(id, why);
    }
    const b: WireBuilding[] = [];
    for (const building of sim.buildings.values()) {
      if (v.sentBuildings.get(building.id) === building.rev) continue;
      const c = sim.centreOf(building);
      if (!mine(building.owner) && !seesSpot(c[0], c[2])) continue;
      v.sentBuildings.set(building.id, building.rev);
      b.push(wireBuilding(sim, building));
    }
    if (u.length) out.u = u;
    if (x.length) out.x = x;
    if (b.length) out.b = b;
    if (bx.length) out.bx = bx;

    const s: number[] = [];
    for (const shot of h.shots) {
      if (!seesSpot(shot.from[0], shot.from[2]) && !seesSpot(shot.to[0], shot.to[2])) continue;
      // (The look, and above it who fired, plus one: see wire.ts.)
      s.push(dm(shot.from[0]), dm(shot.from[1]), dm(shot.from[2]), dm(shot.to[0]), dm(shot.to[1]), dm(shot.to[2]), LOOKS.indexOf(shot.look) + 8 * ((shot.by ?? 0) + 1), Math.round(shot.time * 10), shot.owner, shot.hit);
    }
    if (s.length) out.s = s;
    const k: number[] = [];
    for (const t of h.tumbles) if (v.sentA.has(t.id)) k.push(t.id, dm(t.from[0]), dm(t.from[1]), dm(t.from[2]), dm(t.to[0]), dm(t.to[1]), dm(t.to[2]), Math.round(t.time * 10));
    if (k.length) out.k = k;
    const bl: number[] = [];
    for (const blast of h.blasts) if (seesSpot(blast.at[0], blast.at[2])) bl.push(dm(blast.at[0]), dm(blast.at[1]), dm(blast.at[2]), dm(blast.radius));
    if (bl.length) out.bl = bl;
    const p: number[] = [];
    for (const pulse of h.pulses) if (seesSpot(pulse.x, pulse.z)) p.push(Math.round(pulse.x), Math.round(pulse.z));
    if (p.length) out.p = p;
    const zz: number[] = [];
    for (const zap of h.zaps) if (seesSpot(zap.to[0], zap.to[2])) zz.push(...zap.from.map(dm), ...zap.to.map(dm));
    if (zz.length) out.z = zz;
    const sh: number[] = [];
    for (const t of h.shields) if (seesSpot(t.at[0], t.at[2])) sh.push(dm(t.at[0]), dm(t.at[1]), dm(t.at[2]), Math.round(t.x), Math.round(t.z), Math.round(t.r));
    if (sh.length) out.sh = sh;
    if (fields.length) out.f = fields;
    room.send(v.pid, out satisfies ToPage);
    w.perf.sent += u.length * 5 + s.length * 4 + 40;

    if (!g) continue;
    for (const note of h.notes) if (note.slot === g.slot) room.send(v.pid, { m: "note", text: note.text, kind: note.kind, ...(note.x === undefined ? {} : { x: Math.round(note.x), z: Math.round(note.z ?? 0) }) } satisfies ToPage);
    const routed = g.routedAt > 0 ? Math.max(0, Math.ceil(ROUTED_WAIT - (sim.t - g.routedAt))) : -1;
    const bank: Extract<ToPage, { m: "res" }> = { m: "res", l: Math.floor(g.lithium), p: Math.floor(g.plasma), used: sim.supplyUsed(g.slot), max: sim.supplyMax(g.slot), up: [g.upgrades.weapons, g.upgrades.armour], routed };
    const text = JSON.stringify(bank);
    if (text !== v.bank) {
      v.bank = text;
      room.send(v.pid, bank satisfies ToPage);
    }
  }
}

// ── Orders from pages ─────────────────────────────────────────────────────

const isInt = (v: unknown): v is number => Number.isInteger(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function spot(v: unknown): [number, number, number] | null {
  return Array.isArray(v) && v.length === 3 && v.every(num) ? (v as [number, number, number]) : null;
}

function idList(v: unknown): number[] | null {
  return Array.isArray(v) && v.length > 0 && v.length <= 400 && v.every(isInt) ? (v as number[]) : null;
}

/** A message from a general's page: anything at all, so everything is checked. */
export function warMessage(room: Room, pid: string, data: unknown): void {
  const w = war(room);
  const sim = w.sim;
  if (typeof data !== "object" || data === null) return;
  const msg = data as Partial<ToServer> & Record<string, unknown>;
  if (!w.viewers.has(pid)) {
    everyoneViews(room);
    run(room);
  }
  if (msg.m === "serve") {
    const v = w.viewers.get(pid);
    if (v && isInt(msg.slot)) serve(room, v, msg.slot);
    return;
  }
  if (msg.m === "watch") {
    const v = w.viewers.get(pid);
    if (v) stand(room, v, true);
    return;
  }
  const g = sim.generalOf(pid);
  if (msg.m === "dev") return void (room.test?.() === true && devMessage(room, pid, g, msg));
  if (!g) return;
  const refuse = (why: string) => {
    if (why) room.send(pid, { m: "no", text: why } satisfies ToPage);
  };
  // (What spends or makes: the war is saved soon after.)
  if (msg.m === "build" || msg.m === "make" || msg.m === "research" || msg.m === "scrap" || msg.m === "cancel") w.dirty = true;
  switch (msg.m) {
    case "order": {
      const ids = idList(msg.ids);
      if (!ids) return;
      const order = readOrder(sim, msg);
      if (order) refuse(sim.command(g.slot, ids, order, msg.q === true));
      return;
    }
    case "build":
      if (!BUILDING_KINDS.includes(msg.kind as BuildingKind) || !isInt(msg.x) || !isInt(msg.z)) return;
      // (`l`: a turret up on the floor of that storey.)
      if (msg.l !== undefined && !(isInt(msg.l) && msg.l >= 0)) return;
      return refuse(sim.orderBuilding(g.slot, msg.kind as BuildingKind, msg.x, msg.z, pid, msg.l ?? 0));
    case "make": {
      const among = idList(msg.ids);
      if (among && UNIT_KINDS.includes(msg.kind as UnitKind)) return refuse(sim.makeAmong(g.slot, among, msg.kind as UnitKind, isInt(msg.n) ? msg.n : 1));
      if (!isInt(msg.id) || !UNIT_KINDS.includes(msg.kind as UnitKind)) return;
      return refuse(sim.make(g.slot, msg.id, msg.kind as UnitKind, isInt(msg.n) ? msg.n : 1));
    }
    case "cancel":
      if (idList(msg.ids)) return refuse(sim.cancelNewest(g.slot, idList(msg.ids)!));
      return isInt(msg.id) ? refuse(sim.cancel(g.slot, msg.id)) : undefined;
    case "research":
      if (!isInt(msg.id) || !UPGRADES.includes(msg.kind as (typeof UPGRADES)[number])) return;
      return refuse(sim.research(g.slot, msg.id, msg.kind as (typeof UPGRADES)[number]));
    case "rally": {
      const ids = idList(msg.ids), at = spot(msg.at);
      if (ids && at) sim.rally(g.slot, ids, at[0], at[1], at[2]);
      return;
    }
    case "scrap":
      return isInt(msg.id) ? refuse(sim.scrap(g.slot, msg.id)) : undefined;
  }
}

function readOrder(sim: Sim, msg: Record<string, unknown>): Order | null {
  const at = spot(msg.at);
  const level = (y: number) => Math.max(0, Math.min(80, Math.floor((y + 0.6) / LEVEL)));
  switch (msg.k) {
    case "stop":
      return { k: "stop" };
    case "hold":
      return { k: "hold" };
    case "move":
    case "amove":
      return at ? { k: msg.k, x: at[0], z: at[2], l: level(at[1]) } : null;
    case "patrol": {
      // Back and forth between the two ends clicked (with one, between there and where the first of them stands now).
      const back = spot(msg.back);
      if (at && back) return { k: "patrol", x: at[0], z: at[2], l: level(at[1]), bx: back[0], bz: back[2], bl: level(back[1]) };
      const first = Array.isArray(msg.ids) ? sim.unitById.get(msg.ids[0] as number) : undefined;
      return at && first ? { k: "patrol", x: at[0], z: at[2], l: level(at[1]), bx: first.x, bz: first.z, bl: first.level } : null;
    }
    case "unload":
    case "emp":
      return at ? { k: msg.k, x: at[0], z: at[2] } : null;
    case "load":
      return isInt(msg.into) ? { k: "load", into: msg.into } : null;
    case "attack": {
      const on = msg.on;
      if (!Array.isArray(on) || on.length !== 2) return null;
      const [tk, id] = on as [unknown, unknown];
      if ((tk === T_UNIT || tk === T_BUILDING) && isInt(id)) return { k: "attack", tk: tk as TargetKind, id };
      if (tk === T_PIECE && typeof id === "string" && id.length <= 24) return { k: "attack", tk: T_PIECE, id };
      return null;
    }
  }
  return null;
}

/** For checks, on a developer's own computer only: money, units out of nowhere, a full-size battle. */
function devMessage(room: Room, pid: string, g: General | null, msg: Record<string, unknown>): void {
  const w = war(room);
  const sim = w.sim;
  if (msg.do === "speed" && num(msg.n)) w.speed = Math.max(0.1, Math.min(20, msg.n));
  // The computer on or off (a test room has it off): off, its army is gone at once.
  if (msg.do === "computer") {
    sim.computerOn = msg.on !== false;
    sim.keepComputer();
    w.gens = "";
  }
  // The public war's sides, on or off (a test room is each against all): everyone sees afresh what their side sees.
  if (msg.do === "versus") {
    sim.versus = msg.on !== false;
    if (!sim.versus) sim.wonAt = 0;
    for (const each of sim.generals) if (each) each.team = sim.teamOf(each.slot);
    for (const v of w.viewers.values()) {
      v.told = "";
      enlist(room, v);
    }
    w.gens = "";
  }
  if (msg.do === "perf") {
    // How the server is doing, and afresh from here.
    const p = w.perf;
    room.send(pid, { m: "note", kind: "info", text: `perf ${JSON.stringify({ units: sim.units.length, steps: p.steps, mean: p.steps ? Math.round((p.ms / p.steps) * 100) / 100 : 0, worst: Math.round(p.worst * 10) / 10, sentKb: Math.round(p.sent / 1024), viewers: w.viewers.size })}` } satisfies ToPage);
    w.perf = { steps: 0, ms: 0, worst: 0, sent: 0 };
  }
  // The most a page could ever be asked to draw: everything in the world, whoever sees it (the load test measures that).
  if (msg.do === "all") {
    const v = w.viewers.get(pid);
    if (v) v.all = msg.on !== false;
  }
  if (!g) return;
  const slot = isInt(msg.slot) && msg.slot >= 0 && msg.slot <= NEUTRAL ? msg.slot : g.slot;
  if (msg.do === "fresh") {
    // This general's army as a war begins it: a Core, four Haulers, the first lithium, nothing else; whoever served it still does.
    const at = g.slot, people = [...g.here];
    sim.wipe(at);
    for (const who of people) {
      sim.serve(who, at, room.tabOf?.(who) ?? null);
      const v = w.viewers.get(who);
      if (v) {
        v.slot = at;
        v.told = "";
        tell(room, v);
      }
    }
  } else if (msg.do === "shield") {
    // (An army's shield down before its time, for checks of what happens round a base.)
    const army = sim.generals[slot];
    if (army) army.shield = null;
  } else if (msg.do === "rich") {
    g.lithium += 20_000;
    g.plasma += 20_000;
  } else if (msg.do === "spawn" && UNIT_KINDS.includes(msg.kind as UnitKind)) {
    const at = spot(msg.at) ?? room.positionOf(pid) ?? [0, 0, 0];
    const n = isInt(msg.n) ? Math.min(400, msg.n) : 1;
    const side = Math.ceil(Math.sqrt(n));
    for (let i = 0; i < n && sim.units.length < MAX_UNITS; i++) sim.addUnit(msg.kind as UnitKind, slot, at[0] + ((i % side) - side / 2) * 3, at[2] + (Math.floor(i / side) - side / 2) * 3);
  } else if (msg.do === "rout") {
    sim.rout(slot);
  } else if (msg.do === "kill") {
    for (const u of [...sim.units]) if (u.owner === slot) sim.kill(u, false);
  } else if (msg.do === "stress") {
    // All eight generals with a full army each, all sent to the middle (an army begun on every colour nobody has, and kept).
    w.keep = true;
    sim.computerOn = true;
    sim.fill();
    w.gens = "";
    const kinds: UnitKind[] = ["trooper", "trooper", "trooper", "tank", "scout", "gunship", "artillery", "missile"];
    for (const general of sim.generals) {
      if (!general) continue;
      const s = STARTS[general.start]!;
      const ids: number[] = [];
      for (let i = 0; i < 210 && sim.units.length < MAX_UNITS; i++) ids.push(sim.addUnit(kinds[i % kinds.length]!, general.slot, s.spawn[0] + (i % 15) * 3 - 20, s.spawn[1] + Math.floor(i / 15) * 3 - 20).id);
      sim.command(general.slot, ids, { k: "amove", x: mid(general.slot - 4), z: mid((general.slot % 3) - 1), l: 0 });
    }
  }
}

// ── The shared rules' questions ───────────────────────────────────────────

export const warMayPlace = (room: Room, pid: string, piece: Piece): boolean => war(room).sim.mayPlace(pid, piece);
export const warPlaced = (room: Room, pid: string, pieces: readonly Piece[]): void => {
  war(room).sim.placed(pid, pieces);
  war(room).dirty = true;
};
export const warMayChange = (room: Room, pid: string, piece: Piece): boolean => war(room).sim.mayChange(pid, piece);
export const warBlocks = (room: Room, piece: Piece): boolean => (room.memory ? war(room).sim.blocks(piece) : false);
/** The buildings standing, as drawn: solid to builders thrown and to stones. */
export const warSolids = (room: Room): [number, number, number, number, number, number][] => (room.memory ? war(room).sim.solidBoxes() : []);
