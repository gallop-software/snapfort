import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuildState } from "../../game/buildState";
import type { Fall } from "../../game/fall";
import type { Piece } from "../../game/pieces";
import type { Vec } from "../../game/trebuchet";
import type { Room } from "../serverDoors";
import { teamOfSlot } from "../../net/places";
import { COMPUTER, LEAVE_GRACE, MAX_GENERALS, PIECE_COST, RESET_WAIT, START_LITHIUM, UNIT_KINDS } from "./kit";
import { STARTS } from "./map";
import { server } from "./server";
import { T_BUILDING, T_UNIT, type Building, type Sim } from "./sim";
import { UNIT_FIELDS, type ToPage } from "./wire";
import { HALF_CELLS, world } from "./world";

/**
 * SnapWars's server half, in a stand-in room: who becomes a general, what each
 * page is told (and, above all, what it is not), orders from pages, pieces,
 * leaving, and a room that sleeps.
 */

let now = 1_700_000_000_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

function fakeRoom(opts: { saved?: Map<string, unknown>; test?: boolean; visitors?: string[] } = {}) {
  const build = new BuildState();
  build.halfCells = HALF_CELLS;
  const saved = opts.saved ?? new Map<string, unknown>();
  const sent: { to: string; msg: ToPage }[] = [];
  const flown: { id: string; fall: Fall }[] = [];
  const removed: string[] = [];
  const worn: [string, number][] = [];
  const news: { about: string | null; text: string; color?: string; except?: string }[] = [];
  const visitors = new Set(opts.visitors ?? []);
  let timers: { at: number; fn: () => void }[] = [];
  const at = new Map<string, Vec>();
  const tabs = new Map<string, string>();
  const room: Room = {
    env: world,
    build,
    memory: undefined,
    positionOf: (id) => at.get(id) ?? null,
    isDown: () => false,
    send: (to, msg) => void sent.push({ to, msg: msg as ToPage }),
    broadcast: (msg) => {
      for (const to of at.keys()) sent.push({ to, msg: msg as ToPage });
    },
    fly: (id, fall) => void flown.push({ id, fall }),
    later: (ms, fn) => void timers.push({ at: now + ms, fn }),
    players: () => [...at.keys()],
    mayBuild: (id) => !visitors.has(id),
    save: (name, value) => void saved.set(name, JSON.parse(JSON.stringify(value))),
    load: (name) => saved.get(name),
    worlds: () => [],
    canGo(id: string) {
      return this.worlds().some((w) => w.id === id);
    },
    toWorld: async () => undefined,
    who: (id) => (at.has(id) ? { name: `General ${id}`, color: "#f07356" } : null),
    tabOf: (id) => tabs.get(id) ?? null,
    remove: (ids) => {
      removed.push(...ids);
      for (const id of ids) build.apply({ kind: "remove", id });
    },
    wear: (_p, hits) => void worn.push(...hits.map(([id, n]) => [id, n] as [string, number])),
    test: () => opts.test === true,
    isPlaying: () => true,
    news: (about, text, color, except) => void news.push({ about, text, ...(color ? { color } : {}), ...(except ? { except } : {}) }),
  };
  room.memory = server.open!(room);
  const sim = () => (room.memory as { sim: Sim }).sim;
  /** Lets the clock run: the war steps as it would. */
  const run = (seconds: number) => {
    const end = now + seconds * 1000;
    while (now < end) {
      now += 50;
      vi.setSystemTime(now);
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.fn();
    }
  };
  /** A builder comes in; with `slot`, they choose that army to serve at once. Gives back the army they serve (null: none yet). */
  const join = (id: string, slot = -1, tab = `tab-of-${id}`) => {
    at.set(id, [0, 0.9, 0]);
    tabs.set(id, tab);
    server.joined!(room, id);
    if (slot >= 0) server.message!(room, id, { m: "serve", slot });
    const g = sim().generalOf(id);
    if (g) at.set(id, [STARTS[g.start]!.spawn[0], 0.9, STARTS[g.start]!.spawn[1]]);
    return g;
  };
  const leave = (id: string) => {
    at.delete(id);
    server.left!(room, id);
  };
  const to = (id: string) => sent.filter((s) => s.to === id).map((s) => s.msg);
  /** Every unit a page has been told of and not told is gone: id → owner. */
  const knows = (id: string) => {
    const units = new Map<number, number>();
    for (const msg of to(id)) {
      if (msg.m !== "tick") continue;
      for (let i = 0; i < (msg.u?.length ?? 0); i += UNIT_FIELDS) units.set(msg.u![i]!, msg.u![i + 1]! & 15);
      for (let i = 0; i < (msg.x?.length ?? 0); i += 2) units.delete(msg.x![i]!);
    }
    return units;
  };
  const buildings = (id: string) => {
    const known = new Map<number, number>();
    for (const msg of to(id)) {
      if (msg.m !== "tick") continue;
      for (const b of msg.b ?? []) known.set(b.i, b.o);
      for (let i = 0; i < (msg.bx?.length ?? 0); i += 2) known.delete(msg.bx![i]!);
    }
    return known;
  };
  return { room, build, sim, sent, flown, removed, worn, saved, news, visitors, at, run, join, leave, to, knows, buildings, say: (id: string, msg: unknown) => server.message!(room, id, msg) };
}

describe("who is a general", () => {
  it("someone who may command chooses a colour and an army is begun for them; someone without the Full Game is sent nothing of the war from the menu, and cannot choose", () => {
    const r = fakeRoom({ visitors: ["v"] });
    // No army before anyone comes: there is one only for someone playing.
    expect(r.sim().generals.every((x) => x === null)).toBe(true);
    const buildings = r.sim().buildings.size, units = r.sim().units.length;
    // Arriving: asked to choose, told the eight colours (nobody serving any), and sent nothing else of the war.
    expect(r.join("a")).toBeNull();
    const first = r.to("a").find((m) => m.m === "you") as Extract<ToPage, { m: "you" }>;
    expect(first.slot).toBe(-1);
    expect(first.why).toBe("choose");
    const list = r.to("a").find((m) => m.m === "gens") as Extract<ToPage, { m: "gens" }>;
    expect(list.g.map((x) => x.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(list.g.map((x) => x.color)).size).toBe(MAX_GENERALS);
    expect(list.g.every((x) => x.pids.length === 0)).toBe(true);
    // (Pink is the computer's, not to be chosen.)
    expect(list.g.filter((x) => x.ai).map((x) => x.slot)).toEqual([COMPUTER]);
    r.run(3);
    expect(r.to("a").some((m) => m.m === "tick" || m.m === "res" || m.m === "fields")).toBe(false);
    // Choosing: an army of their own, begun for them (a Core, four Haulers, the first lithium), and they command it at
    // once; and the computer's, begun with it, the same.
    r.say("a", { m: "serve", slot: 2 });
    const g = r.sim().generalOf("a")!;
    expect(g.slot).toBe(2);
    expect(g.lithium).toBe(START_LITHIUM);
    expect(r.sim().buildings.size).toBe(buildings + 2);
    expect(r.sim().units.length).toBe(units + 8);
    expect(r.sim().generals[COMPUTER]!.ai).toBe(true);
    const you = r.to("a").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>;
    expect(you.slot).toBe(2);
    // (Where to stand: before the army's Core, on the side toward the middle of the map.)
    expect(Math.hypot(you.start![0] - STARTS[g.start]!.spawn[0], you.start![1] - STARTS[g.start]!.spawn[1])).toBeLessThan(1);
    expect(you.pids).toEqual(["a"]);
    expect(r.to("a").some((m) => m.m === "fields")).toBe(true);
    expect(r.join("v")).toBeNull();
    const out = r.to("v").find((m) => m.m === "you") as Extract<ToPage, { m: "you" }>;
    expect(out.slot).toBe(-1);
    expect(out.why).toBe("choose");
    r.run(3);
    const bank = r.to("a").filter((m) => m.m === "res").pop() as Extract<ToPage, { m: "res" }>;
    expect(bank.l).toBeGreaterThanOrEqual(START_LITHIUM);
    expect(bank.used).toBeGreaterThanOrEqual(4);
    const gens = r.to("a").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(gens.g).toHaveLength(MAX_GENERALS);
    expect(gens.g.find((x) => x.slot === 2)!.pids).toEqual(["a"]);
    // Not playing yet, they were told who they are and what armies there are, and nothing of the war.
    expect(r.to("v").every((m) => m.m === "you" || m.m === "gens")).toBe(true);
    // Someone who may not command cannot choose an army either.
    r.say("v", { m: "serve", slot: 2 });
    expect(r.sim().generalOf("v")).toBeNull();
  });

  it("one general to a colour: nobody else may take it while they have it, nor for the minute it is kept for them", () => {
    const r = fakeRoom({ test: true });
    expect(r.join("a", 3)?.slot).toBe(3);
    expect(r.join("b", 3)).toBeNull();
    expect(r.to("b").some((m) => m.m === "no" && /Green is taken/.test(m.text))).toBe(true);
    expect(r.sim().generals[3]!.here).toEqual(["a"]);
    r.run(2);
    const list = () => (r.to("b").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>).g;
    expect(list().filter((g) => g.open).map((g) => g.slot)).toEqual([0, 1, 2, 4, 5, 6]);
    expect(list()[3]!.pids).toEqual(["a"]);
    // Another may not order its units, nor see them.
    const trooper = r.sim().addUnit("trooper", 3, STARTS[r.sim().generals[3]!.start]!.spawn[0], STARTS[r.sim().generals[3]!.start]!.spawn[1]);
    r.say("b", { m: "order", ids: [trooper.id], k: "hold" });
    expect(trooper.order.k).not.toBe("hold");
    // Its general goes to blue: green is kept for them alone.
    r.say("a", { m: "serve", slot: 1 });
    expect(r.sim().generalOf("a")!.slot).toBe(1);
    r.run(1);
    expect(list()[3]!.open).toBeUndefined();
    expect(list()[3]!.held).toBeGreaterThan(55);
    r.say("b", { m: "serve", slot: 3 });
    expect(r.sim().generalOf("b")).toBeNull();
    // Back in time: as it stood, and blue is kept for them now.
    r.say("a", { m: "serve", slot: 3 });
    expect(r.sim().generalOf("a")!.slot).toBe(3);
    expect(r.sim().units).toContain(trooper);
    // Away again, for over a minute: green is gone, open, and everyone is told so, as soon as it is.
    r.say("a", { m: "serve", slot: 1 });
    r.run(LEAVE_GRACE + 2);
    expect(r.sim().generals[3]).toBeNull();
    expect(list()[3]!.open).toBe(true);
    expect(r.news.some((n) => n.text === "Green is open" && n.about === null)).toBe(true);
    r.say("b", { m: "serve", slot: 3 });
    expect(r.sim().generalOf("b")!.slot).toBe(3);
    expect(r.sim().generalOf("b")!.lithium).toBe(START_LITHIUM);
  });

  it("one army at most is kept for a general, the last they left: nobody keeps every colour from everyone; and going back and forth is not told of for ever", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.join("b");
    r.run(1);
    for (const slot of [1, 2, 3, 4, 5, 6]) r.say("a", { m: "serve", slot });
    const list = (r.to("b").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>).g;
    expect(list.filter((g) => g.open).map((g) => g.slot)).toEqual([0, 1, 2, 3, 4]);
    expect(list[5]!.held).toBeGreaterThan(50);
    expect(list[5]!.was).toBe("a");
    expect(r.sim().units.filter((u) => !u.dead && u.owner < 5)).toHaveLength(0);
    const said = () => r.news.filter((n) => n.about === "a").length;
    for (let i = 0; i < 20; i++) r.say("a", { m: "serve", slot: i % 2 ? 6 : 5 });
    expect(said()).toBe(4);
    r.run(11);
    r.say("a", { m: "watch" });
    expect(said()).toBe(5);
    // A bystander too: only the army just left is kept.
    r.say("b", { m: "serve", slot: 0 });
    expect(r.sim().generalOf("b")!.slot).toBe(0);
  });

  it("two reaching for one colour at once: the first has it", () => {
    const r = fakeRoom();
    r.join("a");
    r.join("b");
    r.say("a", { m: "serve", slot: 6 });
    r.say("b", { m: "serve", slot: 6 });
    expect(r.sim().generals[6]!.here).toEqual(["a"]);
    expect(r.sim().generalOf("b")).toBeNull();
  });

  it("a bystander walks about and is sent what is near them, commands and builds nothing, and is in nobody's way; with no colour open, whoever plays is one", () => {
    const r = fakeRoom({ visitors: ["v"] });
    const g = r.join("a", 0)!;
    const s = STARTS[g.start]!;
    // Not before they play (the page is on its menu): nothing is said of them, and they are sent nothing of the war.
    r.join("v");
    r.run(2);
    expect(r.to("v").some((m) => m.m === "tick")).toBe(false);
    server.played!(r.room, "v", false);
    expect((r.to("v").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>).why).toBe("bystander");
    expect(r.news.at(-1)).toMatchObject({ about: "v", text: "is a bystander", except: "v" });
    const gens = () => r.to("a").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(gens().by).toEqual(["v"]);
    expect(server.inNobodysWay!(r.room, "v")).toBe(true);
    expect(server.inNobodysWay!(r.room, "a")).toBe(false);
    // Far from the base: none of it. By it: its Haulers and its Core.
    r.at.set("v", [0, 0.9, 0]);
    r.run(2);
    expect(r.knows("v").size).toBe(0);
    r.at.set("v", [s.spawn[0], 0.9, s.spawn[1]]);
    r.run(2);
    expect([...r.knows("v").values()].filter((o) => o === 0).length).toBe(4);
    expect([...r.buildings("v").values()]).toContain(0);
    expect(r.to("v").some((m) => m.m === "res")).toBe(false);
    r.at.set("v", [0, 0.9, 0]);
    r.run(2);
    expect(r.knows("v").size).toBe(0);
    // No army is theirs to take without the Full Game, and nothing of anyone's is theirs to order or change.
    r.say("v", { m: "serve", slot: 2 });
    expect(r.sim().generalOf("v")).toBeNull();
    const hauler = r.sim().units.find((u) => u.owner === 0)!;
    r.say("v", { m: "order", ids: [hauler.id], k: "stop" });
    r.say("v", { m: "build", kind: "relay", x: s.cx + 6, z: s.cz + 6 });
    expect([...r.sim().buildings.values()].filter((b) => b.owner !== COMPUTER)).toHaveLength(1);
    expect(server.mayPlace!(r.room, "v", { id: "v-1", type: "floor", x: 5, y: 0, z: 5, rot: 0, material: "wood", edit: 0 })).toBe(false);
    // Every colour taken: an owner who plays is a bystander too, sees one open, and takes it.
    for (let i = 1; i < COMPUTER; i++) r.join(`p${i}`, i);
    r.join("late");
    server.played!(r.room, "late", false);
    expect((r.to("late").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>).why).toBe("bystander");
    r.leave("p4");
    r.run(LEAVE_GRACE + 2);
    const last = r.to("late").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(last.g.filter((x) => x.open).map((x) => x.slot)).toEqual([4]);
    r.say("late", { m: "serve", slot: 4 });
    expect(r.sim().generalOf("late")!.slot).toBe(4);
    expect(r.news.at(-1)).toMatchObject({ about: "late", text: "commands Purple" });
    expect(gens().by).toEqual(["v"]);
  });

  it("a general may become a bystander at any moment; their army is kept a minute, and goes before the eyes of whoever waits, though nobody plays", () => {
    const r = fakeRoom();
    const g = r.join("a", 2, "tab-quits-1")!;
    r.join("w");
    r.run(2);
    r.say("a", { m: "watch" });
    expect(r.sim().generalOf("a")).toBeNull();
    expect(r.news.at(-1)).toMatchObject({ about: "a", text: "left Yellow and is a bystander" });
    r.run(20);
    expect(r.sim().generals[2]).toBe(g);
    r.run(LEAVE_GRACE);
    expect(r.sim().generals[2]).toBeNull();
    const list = r.to("w").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(list.g[2]!.open).toBe(true);
    // The war has stopped: there is no army left to run it for.
    const t = r.sim().t;
    r.run(5);
    expect(r.sim().t).toBe(t);
    // Their tab, back again, is a bystander as it was, and told of only if it was away a while.
    r.leave("a");
    const said = r.news.length;
    r.join("a2", -1, "tab-quits-1");
    server.played!(r.room, "a2", true);
    expect((r.to("a2").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>).why).toBe("bystander");
    expect(r.news.length).toBe(said);
  });

  it("whoever loses the Full Game's seat leaves their army, kept for them, and takes it up again with a seat", () => {
    const r = fakeRoom();
    r.join("a", 5);
    r.run(1);
    r.visitors.add("a");
    server.access!(r.room, "a");
    expect(r.sim().generalOf("a")).toBeNull();
    expect((r.to("a").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>).why).toBe("bystander");
    r.visitors.delete("a");
    server.access!(r.room, "a");
    r.say("a", { m: "serve", slot: 5 });
    expect(r.sim().generalOf("a")!.slot).toBe(5);
  });

  it("a general changes sides at any moment: they command the other army from then, and are sent what it sees and nothing of the one they left", () => {
    // (Each against all, as a test room is: in the public war the army they left is on their own side still.)
    const r = fakeRoom({ test: true });
    const a = r.join("a", 0)!;
    r.run(3);
    expect([...r.knows("a").values()].filter((o) => o === 0).length).toBe(4);
    const before = r.sent.length;
    r.say("a", { m: "serve", slot: 5 });
    expect(r.sim().generalOf("a")!.slot).toBe(5);
    expect(a.here).toHaveLength(0);
    r.at.set("a", [STARTS[5]!.spawn[0], 0.9, STARTS[5]!.spawn[1]]);
    const you = r.to("a").filter((m) => m.m === "you").pop() as Extract<ToPage, { m: "you" }>;
    expect(you.slot).toBe(5);
    expect(Math.hypot(you.start![0] - STARTS[5]!.spawn[0], you.start![1] - STARTS[5]!.spawn[1])).toBeLessThan(1);
    r.run(3);
    // Everything since: of the army they serve now (and the sentries), never of the one they left.
    for (const { to, msg } of r.sent.slice(before)) {
      if (to !== "a" || msg.m !== "tick") continue;
      for (let i = 0; i < (msg.u?.length ?? 0); i += UNIT_FIELDS) expect(msg.u![i + 1]! & 15).not.toBe(0);
      expect((msg.b ?? []).every((x) => x.o !== 0)).toBe(true);
    }
    // The army they left stands, with nobody: nothing of it was removed, and nobody plays it.
    expect(r.sim().units.filter((u) => u.owner === 0)).toHaveLength(4);
    expect([...r.sim().buildings.values()].filter((x) => x.owner === 0)).toHaveLength(1);
    // And they may go back within the minute: it is theirs, as it stands.
    r.say("a", { m: "serve", slot: 0 });
    expect(r.sim().generalOf("a")).toBe(a);
    // Nonsense is ignored.
    for (const bad of [{ m: "serve" }, { m: "serve", slot: 9 }, { m: "serve", slot: -1 }, { m: "serve", slot: "blue" }, { m: "bots", n: 3 }, { m: "ally", slot: 1 }]) expect(() => r.say("a", bad)).not.toThrow();
    expect(r.sim().generalOf("a")!.slot).toBe(0);
  });

  it("the computer plays pink while anyone plays: begun with the first army as anyone's is, nobody's to serve, and gone with the last", () => {
    const r = fakeRoom();
    // Nobody here: no computer, nothing running.
    expect(r.sim().generals.every((x) => x === null)).toBe(true);
    r.join("a", 0);
    const c = r.sim().generals[COMPUTER]!;
    expect(c.ai).toBe(true);
    expect(c.lithium).toBe(START_LITHIUM);
    expect([...r.sim().buildings.values()].filter((b) => b.owner === COMPUTER).map((b) => b.kind)).toEqual(["core"]);
    expect(r.sim().units.filter((u) => u.owner === COMPUTER).map((u) => u.kind)).toEqual(["hauler", "hauler", "hauler", "hauler"]);
    for (let slot = 1; slot < COMPUTER; slot++) expect(r.sim().generals[slot]).toBeNull();
    // Nobody serves it: not by choosing it, nor by a tab.
    r.join("b");
    r.say("b", { m: "serve", slot: COMPUTER });
    expect(r.sim().generalOf("b")).toBeNull();
    expect(c.here).toEqual([]);
    // It plays: four minutes on, it has built up.
    r.run(240);
    expect([...r.sim().buildings.values()].filter((b) => b.owner === COMPUTER).length).toBeGreaterThan(3);
    // The last general goes: the war is paused at once, the computer with it (nothing runs for nobody).
    r.leave("a");
    r.leave("b");
    const t = r.sim().t;
    r.run(LEAVE_GRACE + 5);
    expect(r.sim().t).toBe(t);
    // Someone new, more than a minute later: every army left is gone, the computer's too, and a fresh one is begun
    // beside theirs, as fresh as they are.
    r.join("d", 3);
    expect(r.sim().generals.filter((x) => x).map((x) => x!.slot)).toEqual([3, COMPUTER]);
    expect([...r.sim().buildings.values()].filter((b) => b.owner === COMPUTER)).toHaveLength(1);
    expect(r.sim().generals[COMPUTER]!.lithium).toBe(START_LITHIUM);
    expect(r.sim().units.filter((u) => u.owner === COMPUTER)).toHaveLength(4);
  }, 60_000);

  it("a test room is quiet: no computer until a check asks for one", () => {
    const r = fakeRoom({ test: true });
    r.join("a", 0);
    expect(r.sim().generals[COMPUTER]).toBeNull();
    r.say("a", { m: "dev", do: "computer", on: true });
    expect(r.sim().generals[COMPUTER]?.ai).toBe(true);
    r.say("a", { m: "dev", do: "computer", on: false });
    expect(r.sim().generals[COMPUTER]).toBeNull();
  });

  it("a war saved before the computer, with a person's pink army: it stays theirs to come back to, and the computer takes pink once it is gone", () => {
    const r = fakeRoom({ test: true });
    r.join("a", 0);
    const old = r.sim().seat(COMPUTER);
    // (As saved before: a person's army, with no `ai`, that "p" served.)
    old.ai = false;
    old.pids.push("p");
    r.room.save("war", { at: Date.now(), sim: JSON.parse(JSON.stringify(r.sim().snapshot(), (k, v) => (k === "ai" ? undefined : v))) });
    const again = fakeRoom({ saved: r.saved });
    expect(again.sim().generals[COMPUTER]!.ai).toBe(false);
    // Its own general comes back to it (their tab served it), and someone else may not take it.
    again.join("q");
    again.say("q", { m: "serve", slot: COMPUTER });
    expect(again.sim().generalOf("q")).toBeNull();
    again.join("p", COMPUTER);
    expect(again.sim().generalOf("p")?.slot).toBe(COMPUTER);
    expect(again.sim().generals[COMPUTER]!.ai).toBe(false);
    // They go, and a minute later their army is gone; the computer takes pink, begun afresh.
    again.say("q", { m: "serve", slot: 2 });
    again.leave("p");
    again.run(LEAVE_GRACE + 5);
    expect(again.sim().generals[COMPUTER]?.ai).toBe(true);
    expect([...again.sim().buildings.values()].filter((b) => b.owner === COMPUTER)).toHaveLength(1);
  });
});

describe("what a page is told", () => {
  it("its own army and what that sees: never an enemy out of sight", () => {
    const r = fakeRoom({ test: true });
    const a = r.join("a", 0)!, b = r.join("b", 1)!;
    r.run(3);
    const mine = (id: string, slot: number) => [...r.knows(id).values()].filter((o) => o === slot).length;
    expect(mine("a", a.slot)).toBe(4);
    expect(mine("b", b.slot)).toBe(4);
    // Each a long way from every other army: nothing of anyone else's has been sent.
    expect([...r.knows("a").values()].every((o) => o === a.slot || o === 8)).toBe(true);
    expect([...r.knows("b").values()].every((o) => o === b.slot || o === 8)).toBe(true);
    expect([...r.buildings("a").values()]).toEqual([a.slot]);

    // A scout of A's beside B's base: A is told of B's Core and Haulers. B is told of the scout.
    const sb = STARTS[b.start]!;
    const scout = r.sim().addUnit("scout", a.slot, sb.spawn[0], sb.spawn[1]);
    r.run(2);
    expect(mine("a", b.slot)).toBeGreaterThan(0);
    expect([...r.buildings("a").values()]).toContain(b.slot);
    expect(r.knows("b").get(scout.id)).toBe(a.slot);

    // The scout is gone: B's Haulers are out of A's sight again (told so: out of sight, not destroyed), but the Core is remembered as it was.
    const lostBefore = r.to("a").flatMap((m) => (m.m === "tick" ? (m.x ?? []) : [])).length;
    r.sim().kill(scout, false);
    r.run(2);
    expect(mine("a", b.slot)).toBe(0);
    const whys = r.to("a").flatMap((m) => (m.m === "tick" ? (m.x ?? []) : [])).slice(lostBefore).filter((_, i) => i % 2 === 1);
    expect(whys.filter((w) => w === 0).length).toBeGreaterThanOrEqual(4);
    expect([...r.buildings("a").values()]).toContain(b.slot);
    expect(r.knows("b").has(scout.id)).toBe(false);
  });
});

describe("orders from pages", () => {
  it("move a general's own army's units, and nobody else's; nonsense is ignored", () => {
    const r = fakeRoom({ test: true });
    const a = r.join("a", 0)!, b = r.join("b", 1)!;
    const spawn = STARTS[a.start]!.spawn;
    const mine = [r.sim().addUnit("trooper", a.slot, spawn[0], spawn[1]).id];
    const theirs = [r.sim().addUnit("trooper", b.slot, STARTS[b.start]!.spawn[0], STARTS[b.start]!.spawn[1])];
    const before = theirs.map((u) => u.order.k);
    r.say("a", { m: "order", ids: theirs.map((u) => u.id), k: "hold" });
    expect(theirs.map((u) => u.order.k)).toEqual(before);
    r.say("a", { m: "order", ids: mine, k: "move", at: [100, 0, 100] });
    expect(r.sim().unitById.get(mine[0]!)!.order.k).toBe("move");
    // Its own Haulers take no orders at all: they are at work, and stay at work.
    const haulers = r.sim().units.filter((u) => u.owner === a.slot && u.kind === "hauler");
    r.say("a", { m: "order", ids: haulers.map((u) => u.id), k: "move", at: [100, 0, 100] });
    expect(haulers.every((u) => u.order.k === "gather")).toBe(true);
    for (const bad of [null, 7, "x", {}, { m: "order" }, { m: "order", ids: "all", k: "stop" }, { m: "order", ids: [1.5], k: "stop" }, { m: "order", ids: mine, k: "move", at: [NaN, 0, 0] }, { m: "build", kind: "palace", x: 1, z: 1 }, { m: "make", id: "x", kind: "tank" }]) {
      expect(() => r.say("a", bad)).not.toThrow();
    }
    // A refusal comes back in words.
    r.say("a", { m: "build", kind: "foundry", x: 0, z: 0 });
    expect(r.to("a").some((m) => m.m === "no")).toBe(true);
  });

  it("a building stands finished the moment it is paid for, where the general who ordered it stands near", () => {
    const r = fakeRoom({ test: true });
    const g = r.join("a", 0)!;
    r.say("a", { m: "dev", do: "rich" });
    const s = STARTS[g.start]!;
    const inX = -Math.sign(s.cx) || 1, inZ = -Math.sign(s.cz) || 1;
    r.say("a", { m: "build", kind: "foundry", x: s.cx + inX * 4, z: s.cz + inZ * 4 });
    const foundry = [...r.sim().buildings.values()].find((b) => b.kind === "foundry")!;
    expect(foundry.doneAt).toBe(0);
    r.say("a", { m: "make", id: foundry.id, kind: "trooper" });
    expect(foundry.queue).toHaveLength(1);
    r.run(1);
    const told = r.to("a").flatMap((m) => (m.m === "tick" ? (m.b ?? []) : [])).filter((b) => b.i === foundry.id).pop()!;
    expect(told.d).toBe(0);
    expect(told.q).toHaveLength(1);
  });

  it("what is bought or built is saved within a second or so: a room restarted just after takes the war up with it", () => {
    const r = fakeRoom({ test: true });
    const g = r.join("a", 0)!;
    r.say("a", { m: "dev", do: "rich" });
    // Just after the ten-second save: the next would be ten seconds off.
    r.run(10.5);
    const s = STARTS[g.start]!;
    const inX = -Math.sign(s.cx) || 1, inZ = -Math.sign(s.cz) || 1;
    for (let i = 0; i < 3; i++) r.say("a", { m: "build", kind: "relay", x: s.cx + inX * (5 + i * 2), z: s.cz + inZ * 5 });
    expect([...r.sim().buildings.values()].filter((b) => b.kind === "relay")).toHaveLength(3);
    r.run(1.5);
    // The room is restarted (a new version went out): it wakes with the three masts.
    const again = fakeRoom({ saved: r.saved, test: true });
    expect([...again.sim().buildings.values()].filter((b) => b.kind === "relay")).toHaveLength(3);
  });

  it("what is only for checks is refused outside a test room", () => {
    const live = fakeRoom();
    const g = live.join("a", 0)!;
    live.say("a", { m: "dev", do: "rich" });
    live.say("a", { m: "dev", do: "spawn", kind: "titan", n: 50 });
    expect(g.lithium).toBe(START_LITHIUM);
    expect(live.sim().units.some((u) => u.kind === "titan")).toBe(false);
    const test = fakeRoom({ test: true });
    const t = test.join("a", 0)!;
    test.say("a", { m: "dev", do: "rich" });
    expect(t.lithium).toBeGreaterThan(10_000);
    // An army begun afresh for a check: a Core, four Haulers, the first lithium, and the same general.
    test.sim().addUnit("tank", t.slot, 0, 0);
    test.say("a", { m: "dev", do: "fresh" });
    const again = test.sim().generalOf("a")!;
    expect(again.slot).toBe(t.slot);
    expect(again.lithium).toBe(START_LITHIUM);
    expect(test.sim().units.filter((u) => u.owner === t.slot).map((u) => u.kind)).toEqual(["hauler", "hauler", "hauler", "hauler"]);
  });
});

describe("pieces", () => {
  it("cost lithium, and are the army's they were built for: only its general may change them", () => {
    const r = fakeRoom();
    const g = r.join("a", 0)!;
    const s = STARTS[g.start]!;
    // By its Core (nowhere else: a wall goes where a turret may).
    const wall: Piece = { id: "a-1", type: "wall", x: s.cx + (-Math.sign(s.cx) || 1) * 5, y: 0, z: s.cz + (-Math.sign(s.cz) || 1) * 5, rot: 0, material: "wood", edit: 0 };
    expect(server.mayPlace!(r.room, "a", { ...wall, id: "a-0", x: 60, z: 60 })).toBe(false);
    expect(server.mayPlace!(r.room, "a", wall)).toBe(true);
    r.build.apply({ kind: "place", piece: wall });
    server.placed!(r.room, "a", [wall]);
    expect(g.lithium).toBe(START_LITHIUM - PIECE_COST);
    expect(server.mayChange!(r.room, "a", wall, "remove")).toBe(true);
    r.join("b", 1);
    r.join("c");
    expect(server.mayChange!(r.room, "b", wall, "remove")).toBe(false);
    expect(server.mayChange!(r.room, "c", wall, "remove")).toBe(false);
    expect(server.mayPlace!(r.room, "nobody", { ...wall, id: "nobody-1", x: 61 })).toBe(false);
    const core = [...r.sim().buildings.values()].find((b) => b.owner === g.slot)!;
    expect(server.blocks!(r.room, { ...wall, id: "a-2", type: "floor", x: core.cx + 1, z: core.cz + 1 })).toBe(true);
    // Nobody builds a siege engine here.
    g.lithium = 10_000;
    expect(server.mayPlace!(r.room, "a", { ...wall, id: "a-3", type: "trebuchet", x: 70 })).toBe(false);
    r.run(1);
    // The builder changes sides: the wall stays the army's they built it for, and is no longer theirs to change.
    r.say("a", { m: "serve", slot: 2 });
    expect(server.mayChange!(r.room, "a", wall, "remove")).toBe(false);
    r.say("a", { m: "serve", slot: 0 });
    expect(server.mayChange!(r.room, "a", wall, "remove")).toBe(true);
    r.run(50);
    expect(r.removed).toHaveLength(0);
    expect(r.build.size).toBe(1);
  });

  it("left over from before a war began are cleared; and so is a siege engine left standing from when there were such things", () => {
    const r = fakeRoom();
    r.build.apply({ kind: "place", piece: { id: "old-1", type: "wall", x: 3, y: 0, z: 3, rot: 0, material: "wood", edit: 0 } });
    r.join("a", 0);
    expect(r.removed).toEqual(["old-1"]);
    r.build.apply({ kind: "place", piece: { id: "a-9", type: "trebuchet", x: 30, y: 0, z: 30, rot: 0, material: "wood", edit: 0 } });
    r.build.apply({ kind: "place", piece: { id: "a-8", type: "wall", x: 40, y: 0, z: 40, rot: 0, material: "wood", edit: 0 } });
    r.join("b", 1);
    expect(r.removed).toEqual(["old-1", "a-9"]);
    expect(server.shotHits).toBeUndefined();
    expect(server.struck).toBeUndefined();
  });
});

describe("leaving and sleeping", () => {
  it("the same tab back within a minute is in the army it last served, without being asked again", () => {
    const r = fakeRoom();
    const g = r.join("a", 4, "tab-one-xyz")!;
    r.join("other", 0);
    r.run(2);
    r.leave("a");
    r.run(LEAVE_GRACE - 10);
    const back = r.join("a2", -1, "tab-one-xyz")!;
    expect(back).toBe(g);
    const you = r.to("a2").find((m) => m.m === "you") as Extract<ToPage, { m: "you" }>;
    expect(you.slot).toBe(4);
    expect(you.why).toBeUndefined();
    r.run(2);
    // Everything of the army is sent to the new page afresh.
    expect([...r.knows("a2").values()].filter((o) => o === g.slot).length).toBeGreaterThanOrEqual(4);
  });

  it("an army nobody serves for a minute disappears, everything of it: whoever comes back later begins again", () => {
    const r = fakeRoom();
    const g = r.join("a", 4, "tab-gone-1")!;
    r.join("other", 0);
    const wall: Piece = { id: "a-1", type: "wall", x: 60, y: 0, z: 60, rot: 0, material: "wood", edit: 0 };
    r.build.apply({ kind: "place", piece: wall });
    server.placed!(r.room, "a", [wall]);
    g.lithium = 5000;
    r.run(2);
    r.leave("a");
    r.run(LEAVE_GRACE + 2);
    // Gone: its Core, its units, what was built for it; the other army is untouched, and is told it went.
    expect(r.sim().generals[4]).toBeNull();
    expect(r.sim().units.some((u) => u.owner === 4)).toBe(false);
    expect([...r.sim().buildings.values()].some((b) => b.owner === 4)).toBe(false);
    expect(r.removed).toEqual(["a-1"]);
    expect(r.sim().generals[0]!.here).toEqual(["other"]);
    const gens = r.to("other").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(gens.g.find((x) => x.slot === 4)!.pids).toEqual([]);
    // The same tab, back later: asked to choose like anyone; the same colour is begun afresh.
    expect(r.join("a2", -1, "tab-gone-1")).toBeNull();
    r.say("a2", { m: "serve", slot: 4 });
    const fresh = r.sim().generalOf("a2")!;
    expect(fresh).not.toBe(g);
    expect(fresh.lithium).toBe(START_LITHIUM);
    // Someone else may not take up an army whose general has just gone: nobody inherits one. The minute over, it is begun afresh for them.
    const before = r.sim().generals[0]!;
    before.lithium = 9999;
    r.leave("other");
    r.run(5);
    expect(r.join("newcomer", 0, "tab-newcomer")).toBeNull();
    r.run(LEAVE_GRACE);
    r.say("newcomer", { m: "serve", slot: 0 });
    expect(r.sim().generalOf("newcomer")).not.toBe(before);
    expect(r.sim().generalOf("newcomer")!.lithium).toBe(START_LITHIUM);
  });

  it("with nobody serving any army the war is paused; the next general starts it again, and an army left for over a minute is gone by then", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.run(3);
    const units = r.sim().units.length, buildings = r.sim().buildings.size;
    r.leave("a");
    r.run(1);
    const t = r.sim().t;
    r.run(LEAVE_GRACE + 30);
    expect(r.sim().t).toBe(t);
    expect(r.sim().units.length).toBe(units);
    expect(r.sim().buildings.size).toBe(buildings);
    expect(r.saved.has("war")).toBe(true);
    // Someone comes, and has not chosen yet: still paused. They choose: it carries on from there.
    r.join("b");
    r.run(3);
    expect(r.sim().t).toBe(t);
    expect(r.sim().generals[0]).toBeNull();
    r.say("b", { m: "serve", slot: 6 });
    r.run(3);
    expect(r.sim().t).toBeGreaterThan(t + 2);
  });

  it("a room restarted takes the war up where it was: the same tab back within the minute is in its army; after longer, the army is gone", () => {
    const first = fakeRoom();
    const g = first.join("a", 2, "tab-keep-1")!;
    g.lithium = 1234;
    first.run(12);
    expect(first.saved.has("war")).toBe(true);
    const units = first.sim().units.length;

    // Restarted at once (a new version went out): the same war, and the tab is in its army again without being asked.
    const second = fakeRoom({ saved: first.saved });
    expect(second.sim().units.length).toBe(units);
    expect(second.sim().generals[2]!.here).toHaveLength(0);
    expect(second.sim().generals[2]!.lithium).toBeGreaterThanOrEqual(1234);
    const back = second.join("a", -1, "tab-keep-1")!;
    expect(back.slot).toBe(2);
    expect(back.lithium).toBeGreaterThanOrEqual(1234);
    second.run(3);
    expect(second.sim().t).toBeGreaterThan(12.5);

    // Days later: nothing of it is left, and the tab begins again like anyone.
    now += 3 * 24 * 3600_000;
    vi.setSystemTime(now);
    const third = fakeRoom({ saved: first.saved });
    expect(third.join("a", -1, "tab-keep-1")).toBeNull();
    expect(third.sim().generals.every((x) => x === null)).toBe(true);
    expect(third.sim().units.every((u) => u.owner === MAX_GENERALS)).toBe(true);
  });

  it("a war saved under earlier rules is taken up: its armies kept, buildings that were printing finished, nobody serving until they come", () => {
    const first = fakeRoom();
    const g = first.join("a", 0, "tab-old-1")!;
    first.join("b", 1, "tab-old-2");
    first.run(12);
    const old = JSON.parse(JSON.stringify(first.saved.get("war"))) as { sim: { generals: (Record<string, unknown> | null)[]; units: { owner: number }[]; buildings: { owner: number; doneAt: number }[]; truces?: unknown; owners?: unknown; tabs?: unknown } };
    for (const slot of [5, 6, 7]) {
      old.sim.generals[slot] = null;
      old.sim.units = old.sim.units.filter((u) => u.owner !== slot);
      old.sim.buildings = old.sim.buildings.filter((b) => b.owner !== slot);
    }
    // As older saves had a general: one person, a computer flag, a team, a name of their own.
    Object.assign(old.sim.generals[g.slot]!, { team: 100, asked: [1], color: "#123456", pid: "a", tab: "tab-old-1", ai: false, leftAt: 0, joinedAt: 3, immuneUntil: 0, name: "Ann" });
    delete old.sim.generals[g.slot]!.here;
    Object.assign(old.sim.generals[1]!, { team: 100, ai: true, pid: null, name: "Vega" });
    delete old.sim.generals[1]!.here;
    old.sim.buildings[0]!.doneAt = 99999;
    old.sim.truces = [];
    delete old.sim.owners;
    delete old.sim.tabs;
    const second = fakeRoom({ saved: new Map<string, unknown>([["war", old]]) });
    const sim = second.sim();
    expect(sim.generals.every((x) => x === null || x.here.length === 0)).toBe(true);
    expect(sim.generals.slice(5).every((x) => x === null)).toBe(true);
    // (Its sides are the public war's now: the people together, against the computer's pink.)
    expect(sim.generals[g.slot]!.team).toBe(0);
    expect(sim.hostile(g.slot, 1)).toBe(false);
    expect(sim.hostile(g.slot, COMPUTER)).toBe(true);
    expect(sim.generals[g.slot]!.color).not.toBe("#123456");
    expect(sim.generals[1]!.name).toMatch(/army$/);
    expect([...sim.buildings.values()].every((b) => b.doneAt === 0)).toBe(true);
    // The one who was its general is asked to choose, like anyone (their tab was not saved then): their colour is begun afresh, its minute over.
    expect(second.join("a2", -1, "tab-old-1")).toBeNull();
    second.run(LEAVE_GRACE + 2);
    second.say("a2", { m: "serve", slot: g.slot });
    expect(sim.generalOf("a2")!.slot).toBe(g.slot);
    expect(sim.generalOf("a2")!.lithium).toBe(START_LITHIUM);
  });
});

describe("a room that wakes with pages still connected", () => {
  it("knows them again as soon as anyone says anything: each is back in the army their tab served", () => {
    const first = fakeRoom({ visitors: ["v"] });
    first.join("a", 3, "tab-wake-1");
    first.run(12);
    // The room's memory is gone (it slept, or was moved to new code); the two pages are still connected.
    const second = fakeRoom({ saved: first.saved, visitors: ["v"] });
    second.at.set("a", [0, 0.9, 0]);
    second.at.set("v", [0, 0.9, 0]);
    second.say("a", { m: "order", ids: [1], k: "stop" });
    second.run(2);
    expect(second.to("v").every((m) => m.m === "you" || m.m === "gens")).toBe(true);
    expect(second.sim().generalOf("a")).toBeNull();
  });
});

describe("a war never runs wild", () => {
  it("with no page connected to the room at all, it pauses, even if no general was ever said to have left", () => {
    const r = fakeRoom();
    const g = r.join("a", 0)!;
    r.run(3);
    // The page is gone, and the room was never told (it was moved onto new code, say).
    r.at.delete("a");
    r.run(LEAVE_GRACE + 20);
    expect(g.here).toEqual(["a"]);
    r.run(20);
    expect(r.sim().generals.every((x) => !x || x.here.length === 0)).toBe(true);
    const t = r.sim().t;
    r.run(5);
    expect(r.sim().t).toBe(t);
  });

  it("a fault in the war begins it afresh, and everyone is told; the room carries on, with an army begun again for whoever served one", () => {
    const r = fakeRoom();
    r.join("a", 5);
    r.run(2);
    const sim = r.sim();
    const tick = sim.tick.bind(sim);
    let broken = true;
    sim.tick = () => {
      if (broken) {
        broken = false;
        throw new Error("a fault, for the test");
      }
      tick();
    };
    sim.addUnit("titan", 5, 0, 0);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    r.run(1);
    quiet.mockRestore();
    expect(r.to("a").some((m) => m.m === "note" && /fault/.test(m.text))).toBe(true);
    expect(sim.generals.filter((x) => x !== null).map((x) => x!.slot)).toEqual([5, COMPUTER]);
    expect(sim.units.some((u) => u.kind === "titan")).toBe(false);
    expect([...sim.buildings.values()].filter((b) => b.kind === "core")).toHaveLength(2);
    expect(sim.generalOf("a")?.slot).toBe(5);
    const t = sim.t;
    r.run(3);
    expect(sim.t).toBeGreaterThan(t + 2);
  });
});

describe("the kit on the wire", () => {
  it("fits: sixteen kinds of unit and nine owners at most in one number", () => {
    expect(UNIT_KINDS.length).toBeLessThanOrEqual(16);
    expect(MAX_GENERALS + 1).toBeLessThanOrEqual(16);
  });
});

describe("the public war: everyone against pink", () => {
  const coreOf = (sim: Sim, slot: number) => [...sim.buildings.values()].find((b) => b.owner === slot && b.kind === "core" && !b.dead)!;
  /** Shot down (not gone with its army). */
  const fell = (sim: Sim, b: Building) => (sim as unknown as { raze(b: Building, left: boolean): void }).raze(b, false);
  const won = (r: ReturnType<typeof fakeRoom>, id: string) => r.to(id).filter((m) => m.m === "won") as Extract<ToPage, { m: "won" }>[];

  it("every colour a person plays is on one side and the computer's pink on the other: said to each page, with no room's mode", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.join("b", 1);
    const sim = r.sim();
    expect(sim.versus).toBe(true);
    const gens = r.to("b").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>;
    expect(gens.g.map((g) => g.team)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(gens.mode).toBeUndefined();
    expect(gens.g[COMPUTER]!.ai).toBe(true);
    for (let x = 0; x < COMPUTER; x++) for (let y = 0; y < COMPUTER; y++) expect(sim.hostile(x, y)).toBe(false);
    for (let x = 0; x < COMPUTER; x++) expect(sim.hostile(x, COMPUTER)).toBe(true);
    // They see what each other sees, and nothing of pink's far away.
    r.run(3);
    expect([...r.knows("a").values()].filter((o) => o === 1).length).toBe(4);
    expect([...r.knows("b").values()].filter((o) => o === 0).length).toBe(4);
    expect([...r.knows("a").values()].some((o) => o === COMPUTER)).toBe(false);
    // Pink is still nobody's to serve.
    r.join("c");
    r.say("c", { m: "serve", slot: COMPUTER });
    expect(sim.generalOf("c")).toBeNull();
  });

  it("nobody hurts their own side, nor is told to, whatever a page sends; pink is hurt, and hurts", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.join("b", 1);
    const sim = r.sim();
    for (const g of sim.generals) if (g) g.shield = null;
    // Troopers of red's beside blue's Core: nothing happens, and an order to attack it (or a unit of blue's) is refused.
    const blue = coreOf(sim, 1), [bx, , bz] = sim.centreOf(blue);
    const mine = [0, 1, 2].map((i) => sim.addUnit("trooper", 0, bx + 9 + i * 2, bz).id);
    const theirs = sim.units.find((u) => u.owner === 1)!;
    expect(sim.command(0, mine, { k: "attack", tk: T_BUILDING, id: blue.id })).toBe("They are on your side");
    expect(sim.command(0, mine, { k: "attack", tk: T_UNIT, id: theirs.id })).toBe("They are on your side");
    const hp = blue.hp;
    r.run(6);
    expect(blue.hp).toBe(hp);
    expect(sim.units.filter((u) => u.owner === 1 && !u.dead)).toHaveLength(4);
    // The same troopers beside pink's: told to attack it, they do.
    const pink = coreOf(sim, COMPUTER), [px, , pz] = sim.centreOf(pink);
    const more = [0, 1, 2].map((i) => sim.addUnit("trooper", 0, px + 9 + i * 2, pz).id);
    expect(sim.command(0, more, { k: "attack", tk: T_BUILDING, id: pink.id })).toBe("");
    const was = pink.hp;
    r.run(6);
    expect(pink.hp).toBeLessThan(was);
  });

  it("a war saved when each was against all: nobody goes on attacking what is on their own side now", () => {
    const first = fakeRoom({ test: true });
    first.join("a", 0);
    first.join("b", 1);
    const sim = first.sim();
    const blue = coreOf(sim, 1), [bx, , bz] = sim.centreOf(blue);
    const u = sim.addUnit("trooper", 0, bx + 60, bz);
    expect(sim.command(0, [u.id], { k: "attack", tk: T_BUILDING, id: blue.id })).toBe("");
    expect(sim.command(0, [u.id], { k: "attack", tk: T_UNIT, id: sim.units.find((x) => x.owner === 1)!.id }, true)).toBe("");
    first.run(12);
    const second = fakeRoom({ saved: first.saved });
    const again = second.sim().units.find((x) => x.id === u.id)!;
    expect(again.order.k).toBe("stop");
    expect(again.queue).toEqual([]);
  });

  it("pink's last Core falls: the war is over. Pink is gone at once and builds nothing more, everyone is told how long is left, and then the war begins afresh for all", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.join("b", 1);
    const sim = r.sim();
    r.run(5);
    sim.addUnit("tank", 0, 0, 0);
    expect(sim.wonAt).toBe(0);
    expect(won(r, "a")).toHaveLength(0);
    fell(sim, coreOf(sim, COMPUTER));
    expect(sim.wonAt).toBeGreaterThan(0);
    r.run(2);
    // Gone, everything of it, and no free Core for it: nobody is pink.
    expect(sim.generals[COMPUTER]).toBeNull();
    expect(sim.units.some((u) => u.owner === COMPUTER)).toBe(false);
    expect([...sim.buildings.values()].some((b) => b.owner === COMPUTER)).toBe(false);
    const first = won(r, "b")[0]!;
    expect(first.s).toBeGreaterThanOrEqual(RESET_WAIT - 2);
    expect(first.s).toBeLessThanOrEqual(RESET_WAIT);
    expect(first.by).toEqual([0, 1]);
    // Someone arriving meanwhile is told too; and it counts down.
    r.join("c", 2);
    r.run(RESET_WAIT / 2);
    expect(sim.generals[COMPUTER]).toBeNull();
    const mid = won(r, "c").pop()!;
    expect(mid.s).toBeLessThan(RESET_WAIT / 2 + 2);
    expect(mid.s).toBeGreaterThan(0);
    expect(mid.by).toEqual([0, 1, 2]);
    expect(sim.units.some((u) => u.kind === "tank")).toBe(true);
    // Time is up: a new war, every army as it begins (what was built in the last one gone), each still its general's; pink too.
    r.run(RESET_WAIT / 2 + 2);
    expect(sim.wonAt).toBe(0);
    expect(won(r, "a").pop()!.s).toBe(0);
    expect(sim.units.some((u) => u.kind === "tank")).toBe(false);
    expect(sim.generalOf("a")!.slot).toBe(0);
    expect(sim.generalOf("b")!.slot).toBe(1);
    expect(sim.generalOf("c")!.slot).toBe(2);
    for (const slot of [0, 1, 2, COMPUTER]) {
      expect(sim.units.filter((u) => u.owner === slot).map((u) => u.kind)).toEqual(["hauler", "hauler", "hauler", "hauler"]);
      expect([...sim.buildings.values()].filter((b) => b.owner === slot).map((b) => b.kind)).toEqual(["core"]);
    }
    expect(sim.generals[COMPUTER]!.ai).toBe(true);
    // …and nothing more is said of the old one.
    const said = won(r, "a").length;
    r.run(3);
    expect(won(r, "a")).toHaveLength(said);
  }, 60_000);

  it("a room restarted while it counts down goes on counting, with no pink, and begins afresh when it is time", () => {
    const first = fakeRoom();
    first.join("a", 0);
    first.run(3);
    fell(first.sim(), coreOf(first.sim(), COMPUTER));
    first.run(12);
    const second = fakeRoom({ saved: first.saved });
    expect(second.sim().wonAt).toBeGreaterThan(0);
    second.join("a", 0);
    second.run(5);
    expect(second.sim().generals[COMPUTER]).toBeNull();
    expect(won(second, "a").pop()!.s).toBeLessThan(RESET_WAIT - 10);
    second.run(RESET_WAIT);
    expect(second.sim().wonAt).toBe(0);
    expect(second.sim().generals[COMPUTER]!.ai).toBe(true);
    expect(second.sim().generalOf("a")!.slot).toBe(0);
  }, 60_000);

  it("everyone leaves a war that was won: the next to come begins a new one at once, pink with it", () => {
    const r = fakeRoom();
    r.join("a", 0);
    r.run(3);
    fell(r.sim(), coreOf(r.sim(), COMPUTER));
    r.run(3);
    r.leave("a");
    r.run(LEAVE_GRACE + 40);
    r.join("d", 3);
    r.run(2);
    expect(r.sim().wonAt).toBe(0);
    expect(r.sim().generals.filter((x) => x).map((x) => x!.slot)).toEqual([3, COMPUTER]);
  }, 60_000);

  it("only the public war: where each is against all, a routed computer drops a free Core as ever, and a room a player made keeps its own teams", () => {
    const r = fakeRoom({ test: true });
    r.join("a", 0);
    r.say("a", { m: "dev", do: "computer", on: true });
    const sim = r.sim();
    expect(sim.versus).toBe(false);
    expect(sim.hostile(0, 1)).toBe(true);
    r.run(2);
    fell(sim, coreOf(sim, COMPUTER));
    expect(sim.wonAt).toBe(0);
    expect(sim.generals[COMPUTER]!.routedAt).toBeGreaterThan(0);
    r.run(30);
    expect(sim.generals[COMPUTER]).not.toBeNull();
    expect(won(r, "a")).toHaveLength(0);
    // A check may ask for the public war's sides.
    r.say("a", { m: "dev", do: "versus", on: true });
    expect(sim.generals[0]!.team).toBe(0);
    expect(sim.generals[COMPUTER]!.team).toBe(1);
    expect((r.to("a").filter((m) => m.m === "gens").pop() as Extract<ToPage, { m: "gens" }>).g.map((g) => g.team)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // (A room's own sides come first, whatever else is set.)
    sim.match = "two";
    for (let slot = 0; slot < MAX_GENERALS; slot++) expect(sim.teamOf(slot)).toBe(teamOfSlot("two", slot));
  });
});
