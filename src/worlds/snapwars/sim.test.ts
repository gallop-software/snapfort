import { describe, expect, it } from "vitest";
import { BuildState } from "../../game/buildState";
import { CELL, LEVEL, THICK } from "../../game/constants";
import type { MaterialId, Piece, PieceType, Rot } from "../../game/pieces";
import type { Vec } from "../../game/trebuchet";
import { buildingBox, BUILDINGS, COMPUTER, GUARD_RADIUS, OPEN_SITE, PIECE_COST, ROUTED_WAIT, SHIELD_RADIUS, SHIELD_TIME, START_HAULERS, START_LITHIUM, UNITS, WALL_WEAR } from "./kit";
import { SITES, STARTS } from "./map";
import { DT, emptyHappened, NEUTRAL, Sim, T_BUILDING, T_UNIT, type Host, type Unit } from "./sim";
import { HALF_CELLS, world } from "./world";
import { teamOfSlot } from "../../net/places";

/** A room that remembers what the war asked of it. */
function fakeHost() {
  const at = new Map<string, Vec>();
  const host = {
    at,
    worn: [] as [string, number][],
    removed: [] as string[],
    positionOf: (pid: string) => at.get(pid) ?? null,
    wear: (_p: Vec, hits: [string, number][]) => void host.worn.push(...hits),
    removePieces: (ids: string[]) => void host.removed.push(...ids),
  };
  return host satisfies Host & Record<string, unknown>;
}

function setup() {
  const build = new BuildState();
  build.halfCells = HALF_CELLS;
  const host = fakeHost();
  const sim = new Sim(build, world, host);
  let n = 0;
  const piece = (by: string, type: PieceType, x: number, y: number, z: number, rot: Rot = 0, material: MaterialId = "wood", edit = 0): Piece => {
    const p: Piece = { id: `${by}-${(n++).toString(36)}`, type, x, y, z, rot, material, edit };
    expect(build.apply({ kind: "place", piece: p })).not.toBeNull();
    return p;
  };
  const run = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) sim.tick();
  };
  /** A person serving the army at start `start` (begun for them if nobody serves it), standing by its Core. */
  let r = 0;
  const general = (pid: string, start: number) => {
    const g = sim.serve(pid, start, `tab${pid}${r++}`.padEnd(8, "x"))!;
    host.at.set(pid, [STARTS[g.start]!.spawn[0], 0.9, STARTS[g.start]!.spawn[1]]);
    return g;
  };
  const mine = (slot: number, kind?: string) => sim.units.filter((u) => u.owner === slot && (!kind || u.kind === kind));
  return { build, host, sim, piece, run, general, mine };
}

/** An open spot well away from every start and field, m. */
const OPEN: [number, number] = [200, 150];

describe("a general arrives", () => {
  it("in a place with a Core and Haulers that go to work by themselves", () => {
    const { sim, general, run, mine } = setup();
    const g = general("p1", 2);
    expect(g.start).toBe(2);
    expect(g.lithium).toBe(START_LITHIUM);
    const cores = [...sim.buildings.values()].filter((b) => b.owner === g.slot && b.kind === "core");
    expect(cores).toHaveLength(1);
    expect(cores[0]!.doneAt).toBe(0);
    expect(mine(g.slot, "hauler")).toHaveLength(START_HAULERS);
    expect(sim.supplyUsed(g.slot)).toBe(START_HAULERS);
    expect(sim.supplyMax(g.slot)).toBe(BUILDINGS.core.supply);
    run(60);
    // A minute of four Haulers: well over a hundred lithium.
    expect(g.lithium).toBeGreaterThan(START_LITHIUM + 100);
  });

  it("Haulers are always at work: they take no orders, mine for the nearest Core, go to the next when it falls, and start again by themselves", () => {
    const { sim, general, run, mine } = setup();
    const g = general("p1", 0);
    const raze = (b: object) => (sim as unknown as { raze(b: object, left: boolean): void }).raze(b, false);
    const home = [...sim.buildings.values()].find((b) => b.owner === g.slot && b.kind === "core")!;
    // A second Core at the next start along, with crystals of its own by it.
    const far = STARTS[1]!;
    const other = sim.addBuilding("core", g.slot, far.cx - 1, far.cz - 1, true);
    const haulers = mine(g.slot, "hauler");
    const near = (b: typeof home) => haulers.filter((u) => Math.hypot(u.x - sim.centreOf(b)[0], u.z - sim.centreOf(b)[2]) < 80).length;
    // No orders: not even a move.
    expect(sim.command(g.slot, haulers.map((u) => u.id), { k: "move", x: 0, z: 0, l: 0 })).toBe("Nothing to order");
    run(30);
    expect(haulers.every((u) => u.order.k === "gather")).toBe(true);
    expect(near(home)).toBe(haulers.length);
    // Their Core falls: they go to work for the other one, and bring its lithium in there.
    raze(home);
    run(150);
    expect(near(other)).toBe(haulers.length);
    const before = g.lithium;
    run(30);
    expect(g.lithium).toBeGreaterThan(before + 40);
    // No Core at all: they wait; a new one, and they are at work again with nobody telling them.
    raze(other);
    run(10);
    const waiting = g.lithium;
    run(10);
    expect(g.lithium).toBe(waiting);
    sim.addBuilding("core", g.slot, home.cx, home.cz, true);
    run(90);
    expect(haulers.every((u) => u.order.k === "gather")).toBe(true);
    expect(g.lithium).toBeGreaterThan(waiting + 40);
  });

  it("an army is begun only for someone who takes up its colour, at a start of its own; one general to a colour, and each may change at any moment", () => {
    const { sim } = setup();
    // Nobody here: no army at all (no computer plays one).
    expect(sim.generals.every((g) => g === null)).toBe(true);
    const blue = sim.serve("p3", 1, "tabtab3")!;
    expect(blue.slot).toBe(1);
    expect(blue.lithium).toBe(START_LITHIUM);
    expect(sim.generals.filter((g) => g !== null)).toHaveLength(1);
    // Nobody else takes it, and nothing of it changes for their asking.
    blue.lithium = 4321;
    const tank = sim.addUnit("tank", 1, STARTS[blue.start]!.spawn[0], STARTS[blue.start]!.spawn[1]);
    const buildings = sim.buildings.size, units = sim.units.length;
    for (let i = 4; i < 12; i++) expect(sim.serve(`p${i}`, 1, `tabtab${i}`)).toBeNull();
    expect(blue.here).toEqual(["p3"]);
    expect(sim.generalOf("p7")).toBeNull();
    expect(sim.mayTake(1, "p7")).toBe(false);
    expect(sim.mayTake(2, "p7")).toBe(true);
    expect(blue.lithium).toBe(4321);
    expect(sim.buildings.size).toBe(buildings);
    expect(sim.units.length).toBe(units);
    expect(sim.command(1, [tank.id], { k: "hold" })).toBe("");
    // They change: red is begun for them, and blue stands as it was, with nobody, theirs alone to go back to.
    const red = sim.serve("p3", 0, "tabtab3")!;
    expect(red.slot).toBe(0);
    expect(red.start).not.toBe(blue.start);
    expect(red.color).not.toBe(blue.color);
    expect(sim.generalOf("p3")).toBe(red);
    expect(blue.here).toEqual([]);
    expect(sim.mayTake(1, "p3")).toBe(true);
    expect(sim.serve("p7", 1, "tabtab7")).toBeNull();
    expect(red.here).toEqual(["p3"]);
    expect(sim.units.length).toBe(units + START_HAULERS);
    // Their tab is remembered: a reload comes back to the army they last served.
    expect(sim.lastServed("tabtab3")).toBe(0);
    expect(sim.lastServed("tabtab5")).toBe(-1);
    expect(sim.lastServed("never-seen")).toBe(-1);
    expect(sim.serve("px", 99)).toBeNull();
    expect(sim.serve("px", -1)).toBeNull();
  });

  it("makes units at a building: paid for, counted against supply, there after their time", () => {
    const { sim, general, run, mine } = setup();
    const g = general("p1", 0);
    g.lithium = 1000;
    const core = [...sim.buildings.values()].find((b) => b.owner === g.slot)!;
    expect(sim.make(g.slot, core.id, "hauler", 3)).toBe("");
    expect(g.lithium).toBe(1000 - 3 * UNITS.hauler.lithium);
    expect(sim.supplyUsed(g.slot)).toBe(START_HAULERS + 3);
    expect(sim.make(g.slot, core.id, "trooper")).toBe("Not made here");
    run(UNITS.hauler.time * 3 + 2);
    expect(mine(g.slot, "hauler")).toHaveLength(START_HAULERS + 3);
    // Supply runs out at the Core's 12.
    g.lithium = 5000;
    expect(sim.make(g.slot, core.id, "hauler", 10)).toBe("");
    expect(sim.supplyUsed(g.slot)).toBe(BUILDINGS.core.supply);
    expect(sim.make(g.slot, core.id, "hauler")).toMatch(/Relay mast/);
    // Cancelling gives the money back.
    const before = g.lithium;
    expect(sim.cancel(g.slot, core.id)).toBe("");
    expect(g.lithium).toBe(before + UNITS.hauler.lithium);
  });

  it("puts buildings down within reach, on clear ground, with what they need first", () => {
    const { sim, general, run, host } = setup();
    const g = general("p1", 0);
    const s = STARTS[g.start]!;
    const at = (dx: number, dz: number): [number, number] => [s.cx + dx, s.cz + dz];
    // Away from the middle of the map is where the crystals are: build toward the middle.
    const inX = -Math.sign(s.cx) || 1, inZ = -Math.sign(s.cz) || 1;
    expect(sim.orderBuilding(g.slot, "foundry", ...at(inX * 4, inZ * 4))).toBe("Not enough lithium");
    g.lithium = 2000;
    g.plasma = 2000;
    expect(sim.orderBuilding(g.slot, "armory", ...at(inX * 4, inZ * 4))).toMatch(/Foundry first/);
    expect(sim.orderBuilding(g.slot, "foundry", s.cx, s.cz)).toBe("Something is in the way");
    expect(sim.orderBuilding(g.slot, "foundry", ...at(inX * 4, inZ * 4))).toBe("");
    expect(sim.orderBuilding(g.slot, "foundry", ...at(inX * 5, inZ * 5))).toBe("Something is in the way");
    // Paid for, it stands there finished at once: at full strength, and making units straight away.
    const foundry = [...sim.buildings.values()].find((b) => b.kind === "foundry")!;
    expect(g.lithium).toBe(2000 - BUILDINGS.foundry.lithium);
    expect(foundry.doneAt).toBe(0);
    expect(foundry.hp).toBe(BUILDINGS.foundry.hp);
    expect(sim.make(g.slot, foundry.id, "trooper")).toBe("");
    // A Relay mast raises supply the moment it is put down.
    const supply = sim.supplyMax(g.slot);
    expect(sim.orderBuilding(g.slot, "relay", ...at(inX * 8, inZ * 2), "p1")).toBe("");
    expect(sim.supplyMax(g.slot)).toBe(supply + BUILDINGS.relay.supply!);
    // Units still take their time.
    run(1);
    expect(foundry.queue).toHaveLength(1);
    // A turret goes up near a Core of its own army, and nowhere else.
    const core = [...sim.buildings.values()].find((b) => b.kind === "core" && b.owner === g.slot)!;
    expect(sim.orderBuilding(g.slot, "sentry", core.cx + inX * 9, core.cz)).toBe("");
    expect(sim.orderBuilding(g.slot, "flak", core.cx + inX * 17, core.cz)).toMatch(/within 75 m of your Command Core/);
    expect(sim.orderBuilding(g.slot, "sentry", core.cx + inX * 17, core.cz + inZ * 17)).toMatch(/within 75 m of your Command Core/);
    // Another army's Core is no help.
    const h = general("p2", 4);
    const theirs = [...sim.buildings.values()].find((b) => b.kind === "core" && b.owner === h.slot)!;
    expect(sim.orderBuilding(g.slot, "sentry", theirs.cx + 4, theirs.cz)).toMatch(/within 75 m/);
    // A Core dropped by someone else's base lets no turrets in: not theirs, and none of the base's own near it now.
    h.lithium = 5000;
    h.plasma = 5000;
    sim.addBuilding("foundry", h.slot, theirs.cx + 4, theirs.cz + 4, true);
    const dropped = sim.addBuilding("core", h.slot, core.cx + inX * 12, core.cz, true);
    expect(sim.orderBuilding(h.slot, "sentry", dropped.cx - inX * 4, dropped.cz + inZ * 4)).toMatch(/No turret within 75 m of another army's Command Core/);
    expect(sim.orderBuilding(g.slot, "flak", core.cx + inX * 9, core.cz + inZ * 4)).toMatch(/No turret within 75 m of another army's Command Core/);
    // Away from it, on the far side of their own Core, the base still guards itself.
    expect(sim.orderBuilding(g.slot, "flak", core.cx - inX * 6, core.cz - inZ * 4)).toBe("");
    // Too far from where the general who orders it stands.
    host.at.set("p1", [0, 0.9, 0]);
    expect(sim.orderBuilding(g.slot, "relay", ...at(inX * 8, inZ * 8), "p1")).toMatch(/Too far/);
    void run;
  });
});

describe("getting about", () => {
  it("goes where it is told, and a group stops together round the spot", () => {
    const { sim, general, run } = setup();
    const g = general("p1", 0);
    const units = Array.from({ length: 12 }, (_, i) => sim.addUnit("trooper", g.slot, OPEN[0] + i, OPEN[1]));
    sim.command(g.slot, units.map((u) => u.id), { k: "move", x: OPEN[0] + 60, z: OPEN[1] + 40, l: 0 });
    run(20);
    for (const u of units) {
      expect(Math.hypot(u.x - (OPEN[0] + 60), u.z - (OPEN[1] + 40))).toBeLessThan(9);
      expect(u.order.k).toBe("stop");
    }
    // Nobody is standing in anybody else.
    for (const a of units) for (const b of units) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(0.7);
  });

  it("a group marches side by side, each keeping its place, straight along the grid or across it", () => {
    for (const [dx, dz] of [[0, 1], [1, 0], [0.707, 0.707], [-0.9, 0.44]] as const) {
      const { sim, general } = setup();
      const g = general("p1", 0);
      // Twelve Troopers in a block four wide, and four tanks beside them.
      const units = Array.from({ length: 12 }, (_, i) => sim.addUnit("trooper", g.slot, OPEN[0] + (i % 4) * 3, OPEN[1] + Math.floor(i / 4) * 3));
      for (let i = 0; i < 4; i++) units.push(sim.addUnit("tank", g.slot, OPEN[0] + 16 + (i % 2) * 5, OPEN[1] + Math.floor(i / 2) * 6));
      const from = units.map((u) => [u.x, u.z] as const);
      const mid = [from.reduce((n, p) => n + p[0], 0) / 16, from.reduce((n, p) => n + p[1], 0) / 16];
      const to = [mid[0] + dx * 36, mid[1] + dz * 36];
      sim.command(g.slot, units.map((u) => u.id), { k: "move", x: to[0]!, z: to[1]!, l: 0 });
      // 36 m at a Trooper's 7 m/s is a little over five seconds: all are there well inside nine.
      let done = 0;
      for (let i = 0; i < 90; i++) {
        sim.tick();
        if (!done && units.every((u) => u.arrived)) done = (i + 1) / 10;
      }
      expect(done, `toward ${dx},${dz}`).toBeGreaterThan(0);
      expect(done, `toward ${dx},${dz}`).toBeLessThan(8);
      units.forEach((u, i) => {
        // Where each stood from the middle of the group is where it stands now, to within a few metres (a tank is four across).
        const wantX = to[0]! + from[i]![0] - mid[0]!, wantZ = to[1]! + from[i]![1] - mid[1]!;
        expect(Math.hypot(u.x - wantX, u.z - wantZ), `unit ${i} toward ${dx},${dz}`).toBeLessThan(3.5);
      });
    }
  });

  it("goes round a wall, through a door on foot, and up a ramp onto a floor", () => {
    const { sim, general, run, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A long wall along x at z = cz + 4, with a door in the middle panel.
    for (let x = cx - 6; x <= cx + 6; x++) piece("p1", "wall", x, 0, cz + 4, 0, "wood", x === cx ? 0b010010 : 0);
    const trooper = sim.addUnit("trooper", g.slot, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    const tank = sim.addUnit("tank", g.slot, (cx + 0.5) * CELL, (cz + 1.5) * CELL);
    const to = { x: (cx + 0.5) * CELL, z: (cz + 8.5) * CELL };
    sim.command(g.slot, [trooper.id, tank.id], { k: "move", ...to, l: 0 });
    let throughDoor = false, tankThroughWall = false;
    for (let i = 0; i < 400; i++) {
      sim.tick();
      if (trooper.cz === cz + 4 && trooper.cx === cx) throughDoor = true;
      if (tank.cz >= cz + 4 && Math.abs(tank.cx - cx) <= 5 && tank.cz === cz + 4 && tank.z < (cz + 4) * CELL + 0.2) tankThroughWall = tankThroughWall || false;
    }
    expect(throughDoor).toBe(true);
    expect(Math.hypot(trooper.x - to.x, trooper.z - to.z)).toBeLessThan(6);
    // The tank had to go round the end of the wall, and got there too.
    expect(Math.hypot(tank.x - to.x, tank.z - to.z)).toBeLessThan(8);

    // A ramp climbing toward +x onto a floor one storey up.
    const rx = cx + 20;
    piece("p1", "ramp", rx, 0, cz, 1);
    piece("p1", "floor", rx + 1, 1, cz);
    piece("p1", "floor", rx + 2, 1, cz);
    const climber = sim.addUnit("trooper", g.slot, (rx - 2) * CELL, (cz + 0.5) * CELL);
    sim.command(g.slot, [climber.id], { k: "move", x: (rx + 2.5) * CELL, z: (cz + 0.5) * CELL, l: 1 });
    run(15);
    expect(climber.level).toBe(1);
    expect(climber.cx).toBe(rx + 2);
    expect(climber.y).toBeGreaterThan(LEVEL - 0.1);
  });

  it("cannot walk into a walled box, and stops", () => {
    const { sim, general, run, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL) + 30, cz = Math.floor(OPEN[1] / CELL);
    piece("p1", "wall", cx, 0, cz, 0);
    piece("p1", "wall", cx, 0, cz + 1, 0);
    piece("p1", "wall", cx, 0, cz, 1);
    piece("p1", "wall", cx + 1, 0, cz, 1);
    const u = sim.addUnit("tank", g.slot, (cx - 3) * CELL, (cz + 0.5) * CELL);
    sim.command(g.slot, [u.id], { k: "move", x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, l: 0 });
    run(12);
    expect(u.cx === cx && u.cz === cz).toBe(false);
    expect(u.order.k).toBe("stop");
  });
});

describe("nothing passes through anything", () => {
  it("a big slow army gets where it is sent, not short of it (it used to stop as much as 16 m away)", () => {
    for (const kinds of [Array<"titan">(12).fill("titan"), Array.from({ length: 40 }, (_, i) => (["trooper", "trooper", "trooper", "tank", "scout", "artillery", "missile", "titan"] as const)[i % 8]!)]) {
      const { sim, general, run } = setup();
      const g = general("p1", 0);
      const side = Math.ceil(Math.sqrt(kinds.length));
      const us = kinds.map((k, i) => sim.addUnit(k, g.slot, 100 + (i % side) * 4, -100 + Math.floor(i / side) * 4));
      run(1);
      const mid = () => [us.reduce((n, u) => n + u.x, 0) / us.length, us.reduce((n, u) => n + u.z, 0) / us.length] as const;
      const [x, z] = mid();
      sim.command(g.slot, us.map((u) => u.id), { k: "move", x, z: z + 100, l: 0 });
      run(60);
      const [ex, ez] = mid();
      expect(Math.hypot(ex - x, ez - (z + 100))).toBeLessThan(3);
      expect(us.every((u) => u.arrived)).toBe(true);
    }
  });

  it("sent somewhere there is no way to (inside a building, or walled in), an army goes as near as it can, never nowhere", () => {
    const { sim, general, run, piece } = setup();
    const g = general("p1", 0);
    const core = [...sim.buildings.values()].find((b) => b.owner === g.slot && b.kind === "core")!;
    const c = sim.centreOf(core);
    const us = Array.from({ length: 8 }, (_, i) => sim.addUnit(i % 2 ? "tank" : "trooper", g.slot, c[0] + 90 + (i % 4) * 4, c[2] + 90 + Math.floor(i / 4) * 4));
    run(1);
    sim.command(g.slot, us.map((u) => u.id), { k: "move", x: c[0], z: c[2], l: 0 });
    run(40);
    for (const u of us) expect(Math.hypot(u.x - c[0], u.z - c[2])).toBeLessThan(30);
    // A cell with walls all round it, out in the open.
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    for (const [x, z, r] of [[cx, cz, 0], [cx, cz + 1, 0], [cx, cz, 1], [cx + 1, cz, 1]] as const) piece("p1", "wall", x, 0, z, r);
    const two = Array.from({ length: 6 }, (_, i) => sim.addUnit("trooper", g.slot, OPEN[0] + 80 + i * 2, OPEN[1]));
    run(1);
    sim.command(g.slot, two.map((u) => u.id), { k: "move", x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, l: 0 });
    run(30);
    for (const u of two) expect(Math.hypot(u.x - (cx + 0.5) * CELL, u.z - (cz + 0.5) * CELL)).toBeLessThan(20);
  });

  it("a Titan and Troopers head to head in a lane one cell wide, or a Hauler in it: they get by each other in the end", () => {
    const { sim, general, run, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    for (let i = 0; i < 12; i++) {
      piece("p1", "wall", cx, 0, cz + i, 1);
      piece("p1", "wall", cx + 1, 0, cz + i, 1);
    }
    const x = (cx + 0.5) * CELL;
    const up = sim.addUnit("titan", g.slot, x, (cz + 2.5) * CELL), down = sim.addUnit("titan", g.slot, x, (cz + 9.5) * CELL);
    sim.command(g.slot, [up.id], { k: "move", x, z: (cz + 20) * CELL, l: 0 });
    sim.command(g.slot, [down.id], { k: "move", x, z: (cz - 8) * CELL, l: 0 });
    run(90);
    expect(up.z).toBeGreaterThan((cz + 17) * CELL);
    expect(down.z).toBeLessThan((cz - 5) * CELL);
  });

  it("artillery set up and in range shells on when told to attack again, and does not pack up for it", () => {
    const { sim, general, run } = setup();
    const a = general("p1", 0), b = general("p2", 4);
    a.shield = b.shield = null;
    const gun = sim.addUnit("artillery", a.slot, OPEN[0], OPEN[1]);
    const target = sim.addBuilding("relay", b.slot, Math.floor(OPEN[0] / CELL), Math.floor((OPEN[1] + 60) / CELL), true);
    target.hp = 1e6;
    sim.command(a.slot, [gun.id], { k: "attack", tk: T_BUILDING, id: target.id });
    run(8);
    expect(gun.deployedAt).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) {
      sim.command(a.slot, [gun.id], { k: i % 2 ? "attack" : "amove", ...(i % 2 ? { tk: T_BUILDING, id: target.id } : { x: OPEN[0], z: OPEN[1] + 60, l: 0 }) } as never);
      run(0.5);
      expect(gun.deployedAt).toBeGreaterThan(0);
    }
    // (Told to move, it does pack up, and goes.)
    sim.command(a.slot, [gun.id], { k: "move", x: OPEN[0] + 30, z: OPEN[1], l: 0 });
    run(10);
    expect(gun.x).toBeGreaterThan(OPEN[0] + 20);
  });

  it("units ordered at several buildings are shared out, each to whichever is done soonest; calling off takes the newest", () => {
    const { sim, general, run } = setup();
    const g = general("p1", 0);
    g.lithium = g.plasma = 100_000;
    const at = (n: number) => [Math.floor(OPEN[0] / CELL) + n * 6, Math.floor(OPEN[1] / CELL)] as const;
    for (let i = 0; i < 6; i++) sim.addBuilding("core", g.slot, at(i)[0], at(i)[1] + 20, true);
    const works = [0, 1, 2].map((i) => sim.addBuilding("foundry", g.slot, ...at(i), true)), ids = works.map((b) => b.id);
    const lengths = () => works.map((b) => b.queue.length);
    // One already busy with a Tank is the last to be given anything.
    expect(sim.make(g.slot, ids[0]!, "tank")).toBe("");
    expect(sim.makeAmong(g.slot, ids, "trooper", 2)).toBe("");
    expect(lengths()).toEqual([1, 1, 1]);
    expect(sim.makeAmong(g.slot, ids, "trooper")).toBe("");
    expect(sim.makeAmong(g.slot, ids, "trooper")).toBe("");
    expect(lengths()).toEqual([1, 2, 2]);
    // The newest goes, wherever it is, and what was paid for it comes back.
    const before = g.lithium;
    expect(sim.cancelNewest(g.slot, ids)).toBe("");
    expect(lengths().reduce((x, y) => x + y)).toBe(4);
    expect(g.lithium).toBe(before + UNITS.trooper.lithium);
    expect(sim.cancelNewest(g.slot, ids)).toBe("");
    expect(lengths()).toEqual([1, 1, 1]);
    // What cannot make it has no part in it; nor another army's.
    const bay = sim.addBuilding("titanbay", g.slot, ...at(3), true);
    expect(sim.makeAmong(g.slot, [bay.id, ...ids], "trooper")).toBe("");
    expect(bay.queue).toHaveLength(0);
    expect(sim.makeAmong(g.slot, [bay.id], "trooper")).toBe("Not made here");
    expect(sim.makeAmong(general("p2", 4).slot, ids, "trooper")).toBe("Not made here");
    // Only as much as there is money for, and then it says why.
    g.lithium = UNITS.trooper.lithium * 2;
    expect(sim.makeAmong(g.slot, ids, "trooper", 5)).toBe("");
    expect(g.lithium).toBe(0);
    expect(sim.makeAmong(g.slot, ids, "trooper")).toMatch(/lithium/);
    run(60);
    expect(lengths()).toEqual([0, 0, 0]);
    expect(sim.cancelNewest(g.slot, ids)).toBe("Nothing to cancel");
  });

  it("Haulers at work keep out of each other, the crystals and the Core, and still bring lithium in", () => {
    const { sim, general, mine } = setup();
    const g = general("p1", 0);
    const core = [...sim.buildings.values()].find((b) => b.owner === g.slot && b.kind === "core")!;
    // A busy base: twelve Haulers on the round (the eight more set to work by themselves: no Hauler stands idle).
    for (let i = 0; i < 8; i++) (sim as unknown as { spawnBeside(b: typeof core, kind: "hauler"): Unit | null }).spawnBeside(core, "hauler");
    const haulers = mine(g.slot, "hauler");
    const before = g.lithium;
    const r = UNITS.hauler.radius;
    let worstEach = 0, worstCrystal = 0, worstCore = 0;
    const deepIn = (u: Unit, x0: number, z0: number, x1: number, z1: number) => r - Math.hypot(u.x - Math.max(x0, Math.min(x1, u.x)), u.z - Math.max(z0, Math.min(z1, u.z)));
    for (let i = 0; i < Math.round(120 / DT); i++) {
      sim.tick();
      if (i < Math.round(10 / DT)) continue;
      for (const u of haulers) {
        for (const o of haulers) if (o.id < u.id) worstEach = Math.max(worstEach, 2 * r - Math.hypot(u.x - o.x, u.z - o.z));
        for (const f of sim.fields) if (f.kind === "crystal" && Math.abs(f.cx * CELL - u.x) < 12 && Math.abs(f.cz * CELL - u.z) < 12) worstCrystal = Math.max(worstCrystal, deepIn(u, f.cx * CELL, f.cz * CELL, (f.cx + 1) * CELL, (f.cz + 1) * CELL));
        const [x0, , z0, x1, , z1] = buildingBox("core", core.cx, core.cz);
        worstCore = Math.max(worstCore, deepIn(u, x0, z0, x1, z1));
      }
    }
    // (Twelve coming and going between a few patches brush past each other a moment, never more than a little.)
    expect(worstEach).toBeLessThan(0.4);
    expect(worstCrystal).toBeLessThan(0.1);
    expect(worstCore).toBeLessThan(0.1);
    expect(haulers.every((u) => u.order.k === "gather")).toBe(true);
    // All twelve at work: well over a thousand in this time (four alone bring in about 700).
    expect(g.lithium - before).toBeGreaterThan(1000);
  });

  it("Troopers and Tanks through a gap one cell wide: every one gets there in the end, nobody settles on the way", () => {
    const { sim, general, piece, run } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A long wall of their own across the way, with one cell left open in the middle.
    for (let i = -10; i <= 10; i++) if (i !== 0) piece("p1", "wall", cx + i, 0, cz, 0);
    // (Held up in the crowd, a unit looks for its way afresh and steps aside, rather than settle where it is.)
    const units = Array.from({ length: 24 }, (_, i) => sim.addUnit(i % 3 === 0 ? "tank" : "trooper", g.slot, (cx - 6) * CELL + (i % 10) * 3, (cz - 6) * CELL - Math.floor(i / 10) * 3));
    sim.command(g.slot, units.map((u) => u.id), { k: "move", x: (cx + 0.5) * CELL, z: (cz + 12) * CELL, l: 0 });
    run(120);
    const short = units.filter((u) => u.z < (cz + 3) * CELL);
    expect(short.map((u) => [Math.round(u.x), Math.round(u.z)])).toEqual([]);
  });

  it("a crowd marching past a building and the end of a wall keeps every body out of both", () => {
    const { sim, general, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A Foundry (two cells square) and, beside it, a wall ending in the open: the way on is between them and round them.
    sim.addBuilding("foundry", g.slot, cx + 4, cz + 3, true);
    for (let z = cz - 2; z <= cz + 1; z++) piece("p1", "wall", cx + 8, 0, z, 1);
    const units = [
      ...Array.from({ length: 16 }, (_, i) => sim.addUnit("trooper", g.slot, (cx - 2) * CELL + (i % 4) * 2.2, (cz + 0.5) * CELL + Math.floor(i / 4) * 2.2)),
      ...Array.from({ length: 6 }, (_, i) => sim.addUnit("tank", g.slot, (cx - 4) * CELL + (i % 2) * 5, (cz - 1) * CELL + Math.floor(i / 2) * 5)),
    ];
    sim.command(g.slot, units.map((u) => u.id), { k: "move", x: (cx + 14.5) * CELL, z: (cz + 2) * CELL, l: 0 });
    const fx0 = (cx + 4) * CELL, fx1 = (cx + 6) * CELL, fz0 = (cz + 3) * CELL, fz1 = (cz + 5) * CELL;
    const wx = (cx + 8) * CELL, wz0 = (cz - 2) * CELL, wz1 = (cz + 2) * CELL;
    let worst = 0;
    for (let i = 0; i < 250; i++) {
      sim.tick();
      for (const u of units) {
        const r = UNITS[u.kind].radius;
        // How deep its body is in the building: the distance from its middle to the nearest point of the building, short of its radius.
        const qx = Math.max(fx0, Math.min(fx1, u.x)), qz = Math.max(fz0, Math.min(fz1, u.z));
        worst = Math.max(worst, r - Math.hypot(u.x - qx, u.z - qz));
        // And in the wall (0.3 m thick, along z).
        const wqx = Math.max(wx - THICK / 2, Math.min(wx + THICK / 2, u.x)), wqz = Math.max(wz0, Math.min(wz1, u.z));
        worst = Math.max(worst, r - Math.hypot(u.x - wqx, u.z - wqz));
      }
    }
    expect(worst).toBeLessThan(0.1);
    // And they got there.
    expect(units.filter((u) => u.x > (cx + 9) * CELL).length).toBeGreaterThan(units.length * 0.8);
  });

  it("a tank in the middle of its own army standing packed round it drives out: they make way, and nobody is driven into", () => {
    const { sim, general } = setup();
    const g = general("p1", 0);
    const [x0, z0] = OPEN;
    // Troopers standing in a tight block, a tank in the middle of them.
    const crowd = [];
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (Math.abs(i) > 1 || Math.abs(j) > 1) crowd.push(sim.addUnit("trooper", g.slot, x0 + i * 1.6, z0 + j * 1.6));
    const tank = sim.addUnit("tank", g.slot, x0, z0);
    for (let i = 0; i < 20; i++) sim.tick();
    sim.command(g.slot, [tank.id], { k: "move", x: x0 + 30, z: z0, l: 0 });
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      sim.tick();
      for (const c of crowd) worst = Math.max(worst, UNITS.tank.radius + UNITS.trooper.radius - Math.hypot(c.x - tank.x, c.z - tank.z));
    }
    // Six seconds: out, and most of the way there. (A little more squeeze than there was: those it pushed aside stay
    // where they were pushed now, rather than walk back into its way.)
    expect(tank.x).toBeGreaterThan(x0 + 20);
    expect(worst).toBeLessThan(0.6);
  });

  it("a Titan goes round a floor too low to walk under; a tank goes under it", () => {
    const { sim, general, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A floor one storey up across cells cx..cx+2 on row cz, held up by walls at its ends: a low bridge over the way.
    piece("p1", "wall", cx, 0, cz, 1);
    piece("p1", "wall", cx + 3, 0, cz, 1);
    for (let x = cx; x <= cx + 2; x++) piece("p1", "floor", x, 1, cz);
    const titan = sim.addUnit("titan", g.slot, (cx + 1.5) * CELL, (cz - 3.5) * CELL);
    const tank = sim.addUnit("tank", g.slot, (cx + 1.5) * CELL, (cz - 3.5) * CELL + 0.1);
    sim.command(g.slot, [titan.id, tank.id], { k: "move", x: (cx + 1.5) * CELL, z: (cz + 3.5) * CELL, l: 0 });
    let titanUnder = false, tankUnder = false;
    for (let i = 0; i < 500; i++) {
      sim.tick();
      if (titan.cz === cz && titan.cx >= cx && titan.cx <= cx + 2 && titan.level === 0) titanUnder = true;
      if (tank.cz === cz && tank.cx >= cx && tank.cx <= cx + 2 && tank.level === 0) tankUnder = true;
    }
    expect(titanUnder).toBe(false);
    expect(tankUnder).toBe(true);
    // The Titan went round, and got there too.
    expect(Math.hypot(titan.x - (cx + 1.5) * CELL, titan.z - (cz + 3.5) * CELL)).toBeLessThan(10);
  });

  it("drones rise over a Core and a tower of pieces, and come back down past them", () => {
    const { sim, general, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    sim.addBuilding("core", g.slot, cx + 6, cz - 1, true);
    for (let y = 0; y < 6; y++) piece("p1", "wall", cx + 14, y, cz, 1);
    const drone = sim.addUnit("gunship", g.slot, cx * CELL, (cz + 0.5) * CELL);
    sim.command(g.slot, [drone.id], { k: "move", x: (cx + 20) * CELL, z: (cz + 0.5) * CELL, l: 0 });
    let lowest = Infinity;
    for (let i = 0; i < 120; i++) {
      sim.tick();
      const overCore = drone.x > (cx + 6) * CELL - 1.8 && drone.x < (cx + 9) * CELL + 1.8;
      const overTower = Math.abs(drone.x - (cx + 14) * CELL) < 1.8 + 0.2;
      if (overCore) lowest = Math.min(lowest, drone.y - UNITS.gunship.height / 2 - BUILDINGS.core.height);
      if (overTower) lowest = Math.min(lowest, drone.y - UNITS.gunship.height / 2 - 6 * LEVEL);
    }
    expect(lowest).toBeGreaterThan(0.3);
    // Past them, it settles back to its usual height.
    for (let i = 0; i < 60; i++) sim.tick();
    expect(drone.y).toBeCloseTo(14, 0);
  });

  it("a building between stops a straight shot; the building aimed at does not", () => {
    const { sim, general } = setup();
    const g = general("p1", 0), h = general("p2", 1);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const shooter = sim.addUnit("tank", g.slot, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    const behind = sim.addUnit("trooper", h.slot, (cx + 6.5) * CELL, (cz + 0.5) * CELL);
    expect(sim.nav.clearLine(shooter.x, shooter.z, behind.x, behind.z, 0)).toBe(true);
    // A relay mast goes up between them.
    sim.addBuilding("relay", g.slot, cx + 3, cz, true);
    expect(sim.nav.clearLine(shooter.x, shooter.z, behind.x, behind.z, 0)).toBe(false);
    // An enemy Foundry beyond: aimed at, its own cells do not get in the way.
    const foundry = sim.addBuilding("foundry", h.slot, cx, cz + 4, true);
    const c = [(cx + 1) * CELL, (cz + 5) * CELL];
    expect(sim.nav.clearLine(shooter.x, shooter.z, c[0]!, c[1]!, 0, (BUILDINGS[foundry.kind].size * CELL) / 2)).toBe(true);
    // A field of crystals is low: shots go over it.
    const f = sim.fields[0]!;
    expect(sim.nav.clearLine((f.cx - 3.5) * CELL, (f.cz + 0.5) * CELL, (f.cx + 4.5) * CELL, (f.cz + 0.5) * CELL, 0)).toBe(true);
  });

  it("stands on a floor's top on the ground, and on a ramp's slope", () => {
    const { sim, general, piece } = setup();
    const g = general("p1", 0);
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    piece("p1", "floor", cx + 2, 0, cz);
    const u = sim.addUnit("trooper", g.slot, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    sim.command(g.slot, [u.id], { k: "move", x: (cx + 2.5) * CELL, z: (cz + 0.5) * CELL, l: 0 });
    for (let i = 0; i < 40; i++) sim.tick();
    expect(u.cx).toBe(cx + 2);
    expect(u.y).toBeCloseTo(THICK / 2, 5);
  });

  it("a building is not put down on a general, or under a floor over its ground", () => {
    const { sim, general, piece, host } = setup();
    const g = general("p1", 0);
    g.lithium = 5000;
    g.plasma = 5000;
    const s = STARTS[g.start]!;
    const inX = -Math.sign(s.cx) || 1, inZ = -Math.sign(s.cz) || 1;
    const [bx, bz] = [s.cx + inX * 4, s.cz + inZ * 4];
    // The general stands right where the Foundry would go.
    host.at.set("p1", [(bx + 1) * CELL, 0.9, (bz + 1) * CELL]);
    expect(sim.cannotBuild(g.slot, "foundry", bx, bz)).toBe("A general is standing there");
    host.at.set("p1", [(bx - 3) * CELL, 0.9, bz * CELL]);
    expect(sim.cannotBuild(g.slot, "foundry", bx, bz)).toBe("");
    // A floor one storey up over one of its cells (held by walls beyond it): no.
    piece("p1", "wall", bx + 2, 0, bz, 1);
    piece("p1", "floor", bx + 1, 1, bz);
    expect(sim.cannotBuild(g.slot, "foundry", bx, bz)).toBe("Something is built there");
  });
});

describe("units do as they are told, and shoot whatever is in range", () => {
  function twoSides() {
    const s = setup();
    const a = s.general("pa", 0), b = s.general("pb", 4);
    return { ...s, a, b };
  }
  /** A block of Troopers, `n` of them, `rows` deep, with its middle at (x, z), facing along z. */
  function squad(sim: Sim, slot: number, n: number, x: number, z: number) {
    const per = Math.ceil(Math.sqrt(n * 2));
    return Array.from({ length: n }, (_, i) => sim.addUnit("trooper", slot, x + ((i % per) - per / 2) * 2.2, z + Math.floor(i / per) * 2.2));
  }
  /** Who fired, and at whom, over the steps run. */
  function watchShots(sim: Sim, run: (s: number) => void) {
    const shooters = new Set<number>(), hits = new Map<number, number>();
    return (seconds: number) => {
      for (let i = 0; i < seconds * 10; i++) {
        run(0.1);
        for (const shot of sim.happened.shots) {
          if (shot.by) shooters.add(shot.by);
          if (shot.hit > 0) hits.set(shot.hit, (hits.get(shot.hit) ?? 0) + 1);
        }
        sim.happened = emptyHappened();
      }
      return { shooters, hits };
    };
  }

  it("twenty attack-moving into twenty: nearly every soldier fires, at targets of its own, not all at one", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 20, OPEN[0], OPEN[1]);
    const blue = squad(sim, b.slot, 20, OPEN[0], OPEN[1] + 45);
    sim.command(a.slot, red.map((u) => u.id), { k: "amove", x: OPEN[0], z: OPEN[1] + 45, l: 0 });
    sim.command(b.slot, blue.map((u) => u.id), { k: "amove", x: OPEN[0], z: OPEN[1], l: 0 });
    const { shooters, hits } = watchShots(sim, run)(15);
    const redFired = red.filter((u) => shooters.has(u.id)).length, blueFired = blue.filter((u) => shooters.has(u.id)).length;
    expect(redFired).toBeGreaterThanOrEqual(18);
    expect(blueFired).toBeGreaterThanOrEqual(18);
    const total = [...hits.values()].reduce((x, y) => x + y, 0);
    expect(Math.max(...hits.values())).toBeLessThan(total / 3);
    // Many targets were shot at, not a few.
    expect(hits.size).toBeGreaterThan(12);
  });

  it("a plain move shoots on the move at what it passes, and never stops or turns aside for it", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 6, OPEN[0], OPEN[1]);
    squad(sim, b.slot, 4, OPEN[0] + 18, OPEN[1] + 20);
    for (const u of [...sim.units]) if (u.owner === b.slot) sim.command(b.slot, [u.id], { k: "hold" });
    sim.command(a.slot, red.map((u) => u.id), { k: "move", x: OPEN[0], z: OPEN[1] + 45, l: 0 });
    // Shots fired while still on the move (not once there and standing).
    const firedMoving = new Set<number>();
    watchShots(sim, (s) => {
      const moving = new Set(red.filter((u) => u.order.k === "move").map((u) => u.id));
      run(s);
      for (const shot of sim.happened.shots) if (shot.by && moving.has(shot.by)) firedMoving.add(shot.by);
    })(9);
    expect(firedMoving.size).toBeGreaterThanOrEqual(3);
    // All the way there, every one still alive, nobody gone off after the enemy.
    for (const u of red.filter((u) => !u.dead)) expect(Math.hypot(u.x - OPEN[0], u.z - OPEN[1] - 45)).toBeLessThan(14);
  });

  it("an attack-move stops at the edge of range to destroy what it meets, never turning aside for it, then goes on and gets there", () => {
    const { sim, a, b, run } = twoSides();
    const X = OPEN[0], Z = OPEN[1];
    const red: Unit[] = [];
    for (let i = 0; i < 8; i++) red.push(sim.addUnit("trooper", a.slot, X + (i % 4) * 2.2, Z + Math.floor(i / 4) * 2.2));
    for (let i = 0; i < 2; i++) red.push(sim.addUnit("tank", a.slot, X + i * 5, Z - 6));
    for (const u of red) u.hp = 1e6;
    // Enemies standing beside the way, and a building of theirs on the other side.
    const blue = Array.from({ length: 4 }, (_, i) => sim.addUnit("trooper", b.slot, X + 22, Z + 30 + i * 12));
    sim.command(b.slot, blue.map((u) => u.id), { k: "hold" });
    const relay = sim.addBuilding("relay", b.slot, Math.floor((X - 24) / CELL), Math.floor((Z + 50) / CELL), true);
    sim.command(a.slot, red.map((u) => u.id), { k: "amove", x: X + 3, z: Z + 110, l: 0 });
    let widest = 0, nearest = Infinity, halted = 0;
    for (let i = 0; i < 600 && !(blue.every((u) => u.dead) && relay.dead); i++) {
      const before = red.map((u) => [u.x, u.z]);
      run(0.1);
      for (const [k, u] of red.entries()) {
        widest = Math.max(widest, Math.abs(u.x - X - 3));
        for (const e of blue) if (!e.dead) nearest = Math.min(nearest, Math.hypot(u.x - e.x, u.z - e.z));
        if (u.kind === "trooper" && blue.some((e) => !e.dead && Math.hypot(u.x - e.x, u.z - e.z) < UNITS.trooper.weapon!.range - 1) && Math.hypot(u.x - before[k]![0]!, u.z - before[k]![1]!) < 0.15) halted++;
      }
    }
    // Everything it met is destroyed, from as far off as they could shoot: they stopped for it (not walked on by) ...
    expect(blue.every((u) => u.dead)).toBe(true);
    expect(relay.dead).toBe(true);
    expect(halted).toBeGreaterThan(20);
    expect(nearest).toBeGreaterThan(UNITS.trooper.weapon!.range - 10);
    // ... never going off toward any of it ...
    expect(widest).toBeLessThan(14);
    // ... and then on to the spot.
    run(30);
    for (const u of red) {
      expect(Math.hypot(u.x - X - 3, u.z - Z - 110)).toBeLessThan(14);
      expect(u.order.k).toBe("stop");
    }
  });

  it("told to attack, they go there and attack it; it destroyed on their way, they go on to where it was and stop there, not where they were", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 8, OPEN[0], OPEN[1]);
    red.push(sim.addUnit("tank", a.slot, OPEN[0] + 4, OPEN[1] - 6));
    const target = sim.addUnit("tank", b.slot, OPEN[0], OPEN[1] + 120);
    sim.command(b.slot, [target.id], { k: "hold" });
    const spot = [target.x, target.z];
    sim.command(a.slot, red.map((u) => u.id), { k: "attack", tk: T_UNIT, id: target.id });
    run(4);
    // On their way, well short of it: it is destroyed (by something else).
    expect(red.every((u) => u.order.k === "attack" && Math.hypot(u.x - spot[0]!, u.z - spot[1]!) > 60)).toBe(true);
    sim.kill(target, false);
    run(2);
    // Still going: the order is over only once they are there.
    expect(red.every((u) => u.order.k === "attack")).toBe(true);
    run(25);
    for (const u of red) {
      expect(u.order.k).toBe("stop");
      expect(Math.hypot(u.x - spot[0]!, u.z - spot[1]!)).toBeLessThan(14);
    }
  });

  it("told to attack, they stop as far off as they can shoot from, destroy everything in range, go on, and end standing where the target was", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 6, OPEN[0], OPEN[1]);
    for (const u of red) u.hp = 1e6;
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor((OPEN[1] + 100) / CELL);
    const relay = sim.addBuilding("relay", b.slot, cx, cz, true);
    const c = sim.centreOf(relay);
    // One of theirs just past it: out of reach from where they stop for the relay.
    const guard = sim.addUnit("trooper", b.slot, c[0], c[2] + 12);
    sim.command(b.slot, [guard.id], { k: "hold" });
    sim.command(a.slot, red.map((u) => u.id), { k: "attack", tk: T_BUILDING, id: relay.id });
    let nearest = Infinity;
    for (let i = 0; i < 300 && !relay.dead; i++) {
      run(0.1);
      for (const u of red) nearest = Math.min(nearest, Math.hypot(u.x - c[0], u.z - c[2]) - (BUILDINGS.relay.size * CELL) / 2);
    }
    // They stopped at the edge of their range of it (not walked up to it), and destroyed it from there.
    expect(relay.dead).toBe(true);
    expect(nearest).toBeGreaterThan(UNITS.trooper.weapon!.range - 6);
    expect(red.every((u) => u.order.k === "attack")).toBe(true);
    // On to where it was: the guard by it is destroyed on the way, and they stand there, nothing left in range.
    run(40);
    expect(guard.dead).toBe(true);
    for (const u of red) {
      expect(u.order.k).toBe("stop");
      expect(Math.hypot(u.x - c[0], u.z - c[2])).toBeLessThan(14);
    }
  });

  it("told to attack a unit that moves off, they go after it", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 4, OPEN[0], OPEN[1]);
    for (const u of red) u.hp = 1e6;
    const target = sim.addUnit("scout", b.slot, OPEN[0], OPEN[1] + 100);
    target.hp = 1e9;
    sim.command(a.slot, red.map((u) => u.id), { k: "attack", tk: T_UNIT, id: target.id });
    run(2);
    sim.command(b.slot, [target.id], { k: "move", x: OPEN[0] + 80, z: OPEN[1] + 100, l: 0 });
    run(30);
    // After it, as far as its range and no nearer (it cannot be killed: they stand there shooting it).
    for (const u of red) {
      const d = Math.hypot(u.x - target.x, u.z - target.z);
      expect(d).toBeLessThan(UNITS.trooper.weapon!.range + 1);
      expect(d).toBeGreaterThan(UNITS.trooper.weapon!.range - 10);
    }
  });

  it("told to attack something shut in by walls nobody's army holds any more, they break in and get it", () => {
    const { sim, a, run, piece, host, build } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A closed square, 3 cells a side, built by someone who serves no army now (nobody's walls: anyone may break them).
    const walls: Piece[] = [];
    for (let i = 0; i < 3; i++) {
      walls.push(piece("gone", "wall", cx + i, 0, cz, 0), piece("gone", "wall", cx + i, 0, cz + 3, 0), piece("gone", "wall", cx, 0, cz + i, 1), piece("gone", "wall", cx + 3, 0, cz + i, 1));
    }
    const inside = sim.addUnit("hauler", NEUTRAL, (cx + 1.5) * CELL, (cz + 1.5) * CELL);
    const tanks = Array.from({ length: 4 }, (_, i) => sim.addUnit("tank", a.slot, (cx - 2 + i * 2) * CELL, (cz - 7) * CELL));
    sim.command(a.slot, tanks.map((t) => t.id), { k: "attack", tk: T_UNIT, id: inside.id });
    run(20);
    // They shoot the walls (the room takes a wall down once worn through: here, by hand).
    const ids = new Set(walls.map((w) => w.id));
    expect(host.worn.filter(([id]) => ids.has(id)).reduce((t, [, h]) => t + h, 0)).toBeGreaterThan(2);
    // They stopped as far off as they could shoot from, and shot the walls from there: none went anywhere else.
    for (const t of tanks) expect(Math.hypot(t.x - inside.x, t.z - inside.z)).toBeLessThan(UNITS.tank.weapon!.range + 4);
    for (const w of walls) build.apply({ kind: "remove", id: w.id });
    run(20);
    expect(inside.dead).toBe(true);
  });

  it("told to attack something behind a building of its own army's, a unit goes round the building for a shot and gets it", () => {
    const { sim, a, run } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A Foundry of its own (two cells square, a straight shot does not go through it) with the target hard against its
    // far side, and a Tank straight across from it.
    sim.addBuilding("foundry", a.slot, cx, cz, true);
    const target = sim.addUnit("hauler", NEUTRAL, (cx + 1) * CELL, (cz + 2) * CELL + 1.6);
    const tank = sim.addUnit("tank", a.slot, (cx + 1) * CELL, (cz - 5) * CELL);
    sim.command(a.slot, [tank.id], { k: "attack", tk: T_UNIT, id: target.id });
    run(40);
    expect(target.dead).toBe(true);
  });

  it("told to attack what its weapon cannot hit (a Tank at a drone), it still goes there, and stops once there", () => {
    const { sim, a, b, run } = twoSides();
    const tank = sim.addUnit("tank", a.slot, OPEN[0], OPEN[1]);
    const drone = sim.addUnit("gunship", b.slot, OPEN[0] + 40, OPEN[1]);
    drone.hp = 1e9;
    sim.command(b.slot, [drone.id], { k: "hold" });
    sim.command(a.slot, [tank.id], { k: "attack", tk: T_UNIT, id: drone.id });
    run(1);
    expect(tank.order.k).toBe("attack");
    run(10);
    expect(tank.order.k).toBe("stop");
    expect(Math.hypot(tank.x - drone.x, tank.z - drone.z)).toBeLessThan(6);
  });

  it("a standing soldier never moves of its own accord: an enemy just out of range is let be, and once in range it is shot", () => {
    const { sim, a, b, run } = twoSides();
    const guard = sim.addUnit("trooper", a.slot, OPEN[0], OPEN[1]);
    guard.hp = 1e6;
    run(0.5);
    const stood = [guard.x, guard.z];
    // 34 m off: out of both rifles' 28.
    const enemy = sim.addUnit("trooper", b.slot, OPEN[0], OPEN[1] + 34);
    sim.command(b.slot, [enemy.id], { k: "hold" });
    const first = watchShots(sim, run)(10);
    expect(first.shooters.has(guard.id)).toBe(false);
    expect(Math.hypot(guard.x - stood[0]!, guard.z - stood[1]!)).toBeLessThan(0.3);
    // It comes within range: shot.
    sim.command(b.slot, [enemy.id], { k: "move", x: OPEN[0], z: OPEN[1] + 20, l: 0 });
    run(10);
    expect(enemy.dead).toBe(true);
    expect(Math.hypot(guard.x - stood[0]!, guard.z - stood[1]!)).toBeLessThan(0.3);
  });

  it("shot at from out of its range, a standing or held soldier does not go to look: it stays where it was put", () => {
    const { sim, a, b, run } = twoSides();
    const standing = sim.addUnit("trooper", a.slot, OPEN[0], OPEN[1]);
    const held = sim.addUnit("trooper", a.slot, OPEN[0] + 40, OPEN[1]);
    sim.command(a.slot, [held.id], { k: "hold" });
    for (const u of [standing, held]) u.hp = 1e6;
    run(0.5);
    const at = [standing, held].map((u) => [u.x, u.z]);
    // A gunship reaches 30 m; a rifle 28.
    for (const u of [standing, held]) sim.command(b.slot, [sim.addUnit("gunship", b.slot, u.x, u.z + 29.5).id], { k: "hold" });
    run(10);
    [standing, held].forEach((u, i) => {
      expect(u.hp).toBeLessThan(1e6);
      expect(Math.hypot(u.x - at[i]![0]!, u.z - at[i]![1]!)).toBeLessThan(0.3);
    });
  });

  it("an enemy going past is shot while in range and let go: a standing unit never follows it", () => {
    const { sim, a, b, run } = twoSides();
    const [guard] = squad(sim, a.slot, 1, OPEN[0], OPEN[1]);
    guard!.hp = 1e6;
    run(0.5);
    // (A rifle: a shell would throw the guard, and it would lie there while the other went.)
    const runner = sim.addUnit("trooper", b.slot, OPEN[0], OPEN[1] + 12);
    runner.hp = 100_000;
    sim.command(b.slot, [runner.id], { k: "move", x: OPEN[0], z: OPEN[1] + 200, l: 0 });
    run(30);
    expect(runner.hp).toBeLessThan(100_000);
    expect(Math.hypot(guard!.x - OPEN[0], guard!.z - OPEN[1])).toBeLessThan(5);
  });

  it("a group told to attack one building goes there in its shape round it, and they all fire", () => {
    const { sim, a, b, run } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const target = sim.addBuilding("foundry", b.slot, cx, cz + 14, true);
    target.hp = 1e9;
    const red = squad(sim, a.slot, 12, OPEN[0], OPEN[1] - 10);
    sim.command(a.slot, red.map((u) => u.id), { k: "attack", tk: T_BUILDING, id: target.id });
    run(25);
    const c = sim.centreOf(target);
    const angles = red.map((u) => Math.atan2(u.x - c[0], u.z - c[2])).sort((x, y) => x - y);
    expect(((angles[angles.length - 1]! - angles[0]!) * 180) / Math.PI).toBeGreaterThan(120);
    // And they all fire.
    const { shooters } = watchShots(sim, run)(4);
    expect(red.filter((u) => shooters.has(u.id)).length).toBeGreaterThanOrEqual(11);
  });

  it("a patrol keeps its shape, leg after leg: no pile", () => {
    const { sim, a, run } = twoSides();
    const red = squad(sim, a.slot, 12, OPEN[0], OPEN[1]);
    const spacing = (list: Unit[]) => {
      let sum = 0, n = 0, min = Infinity;
      for (const p of list) for (const q of list) {
        if (p === q) continue;
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        sum += d;
        n++;
        min = Math.min(min, d);
      }
      return { mean: sum / n, min };
    };
    const start = spacing(red);
    sim.command(a.slot, red.map((u) => u.id), { k: "patrol", x: OPEN[0] + 60, z: OPEN[1], l: 0, bx: OPEN[0], bz: OPEN[1], bl: 0 });
    run(45);
    const later = spacing(red);
    expect(later.min).toBeGreaterThan(1);
    expect(later.mean).toBeGreaterThan(start.mean * 0.8);
    expect(red.every((u) => u.order.k === "patrol" && u.order.px !== undefined)).toBe(true);
  });

  it("a patrol stops where it is to destroy what comes within range, never leaving its way for it, then goes on", () => {
    const { sim, a, b, run } = twoSides();
    const red = squad(sim, a.slot, 4, OPEN[0], OPEN[1]);
    for (const u of red) u.hp = 1e6;
    // An enemy beside the way, 20 m off it, halfway along.
    const enemy = sim.addUnit("trooper", b.slot, OPEN[0] + 20, OPEN[1] + 50);
    enemy.hp = 300;
    sim.command(b.slot, [enemy.id], { k: "hold" });
    sim.command(a.slot, red.map((u) => u.id), { k: "patrol", x: OPEN[0], z: OPEN[1] + 100, l: 0, bx: OPEN[0], bz: OPEN[1], bl: 0 });
    let halted = 0, widest = 0;
    for (let i = 0; i < 400 && !enemy.dead; i++) {
      const before = red.map((u) => [u.x, u.z]);
      run(0.1);
      // Within range of it and alive: not moving (pushed a little by the others, at most).
      red.forEach((u, k) => {
        if (!u.dead && Math.hypot(u.x - enemy.x, u.z - enemy.z) < UNITS.trooper.weapon!.range - 1 && Math.hypot(u.x - before[k]![0]!, u.z - before[k]![1]!) < 0.15) halted++;
        widest = Math.max(widest, Math.abs(u.x - OPEN[0]));
      });
    }
    expect(enemy.dead).toBe(true);
    expect(halted).toBeGreaterThan(20);
    expect(widest).toBeLessThan(8);
    // And on along the way, still patrolling.
    const z = red.map((u) => u.z);
    run(10);
    expect(red.every((u, k) => u.order.k === "patrol" && Math.abs(u.z - z[k]!) > 10)).toBe(true);
  });

  it("a group marches at the pace of its slowest, in its shape: Scouts keep with the Troopers, and all get there together", () => {
    const { sim, a, run } = twoSides();
    const troopers = squad(sim, a.slot, 6, OPEN[0], OPEN[1]);
    const scouts = [0, 1, 2].map((i) => sim.addUnit("scout", a.slot, OPEN[0] - 4 + i * 4, OPEN[1] - 6));
    const all = [...troopers, ...scouts];
    const middle = () => [all.reduce((t, u) => t + u.x, 0) / all.length, all.reduce((t, u) => t + u.z, 0) / all.length];
    const spread = () => {
      const [mx, mz] = middle();
      return Math.max(...all.map((u) => Math.hypot(u.x - mx!, u.z - mz!)));
    };
    const start = spread();
    sim.command(a.slot, all.map((u) => u.id), { k: "move", x: OPEN[0], z: OPEN[1] + 140, l: 0 });
    let widest = 0, firstThere = -1, lastThere = -1;
    for (let i = 0; i < 400; i++) {
      run(0.1);
      widest = Math.max(widest, spread());
      const there = all.filter((u) => u.order.k === "stop").length;
      if (there > 0 && firstThere < 0) firstThere = i;
      if (there === all.length) {
        lastThere = i;
        break;
      }
    }
    // Never strung out (the Scouts would be 13 m/s ahead otherwise) ...
    expect(widest).toBeLessThan(start + 6);
    // ... at a Trooper's pace: 140 m at 7 m/s is 20 s ...
    expect(firstThere / 10).toBeGreaterThan(16);
    // ... and there together.
    expect(lastThere).toBeGreaterThan(0);
    expect((lastThere - firstThere) / 10).toBeLessThan(5);
  });

  it("artillery fires only standing: never on the move; told to attack, it goes only as far as it can hit from, sets up and shells it", () => {
    const { sim, a, b, run } = twoSides();
    const gun = sim.addUnit("artillery", a.slot, OPEN[0], OPEN[1]);
    gun.hp = 1e6;
    // On the move past a target in its range: no shot.
    const by = sim.addUnit("tank", b.slot, OPEN[0] + 60, OPEN[1] + 40);
    by.hp = 1e6;
    sim.command(b.slot, [by.id], { k: "hold" });
    sim.command(a.slot, [gun.id], { k: "move", x: OPEN[0], z: OPEN[1] + 70, l: 0 });
    let movingShots = 0;
    for (let i = 0; i < 120 && gun.order.k === "move"; i++) {
      run(0.1);
      movingShots += sim.happened.shots.filter((s) => s.by === gun.id).length;
      sim.happened = emptyHappened();
    }
    expect(movingShots).toBe(0);
    sim.kill(by, false);
    // Told to attack something far off: it stops in range of it, well short, and shells it.
    const target = sim.addUnit("tank", b.slot, OPEN[0], OPEN[1] + 250);
    target.hp = 1e6;
    sim.command(b.slot, [target.id], { k: "hold" });
    sim.command(a.slot, [gun.id], { k: "attack", tk: T_UNIT, id: target.id });
    run(40);
    const d = Math.hypot(gun.x - target.x, gun.z - target.z);
    expect(d).toBeLessThan(UNITS.artillery.weapon!.range + 2);
    expect(d).toBeGreaterThan(UNITS.artillery.weapon!.range - 15);
    expect(gun.deployedAt).toBeGreaterThan(0);
    expect(target.hp).toBeLessThan(1e6);
  });

  it("soldiers step round a general standing in their way", () => {
    const { sim, a, run, host } = twoSides();
    host.at.set("pa", [OPEN[0], 0.95, OPEN[1] + 15]);
    const red = squad(sim, a.slot, 6, OPEN[0], OPEN[1]);
    sim.command(a.slot, red.map((u) => u.id), { k: "move", x: OPEN[0], z: OPEN[1] + 30, l: 0 });
    let nearest = Infinity;
    for (let i = 0; i < 100; i++) {
      run(0.1);
      for (const u of red) nearest = Math.min(nearest, Math.hypot(u.x - OPEN[0], u.z - (OPEN[1] + 15)) - UNITS.trooper.radius);
    }
    expect(nearest).toBeGreaterThan(0.45);
    expect(red.filter((u) => u.z > OPEN[1] + 25).length).toBeGreaterThanOrEqual(5);
  });

  it("a tank's gun turns to its target while its hull keeps to the way it drives", () => {
    const { sim, a, b, run } = twoSides();
    const tank = sim.addUnit("tank", a.slot, OPEN[0], OPEN[1]);
    const target = sim.addUnit("tank", b.slot, OPEN[0] + 25, OPEN[1] + 25);
    target.hp = 1e9;
    sim.command(b.slot, [target.id], { k: "hold" });
    // (A plain move: it shoots as it drives past.)
    sim.command(a.slot, [tank.id], { k: "move", x: OPEN[0], z: OPEN[1] + 60, l: 0 });
    let apart = 0;
    for (let i = 0; i < 40; i++) {
      run(0.1);
      if (tank.tk && Math.abs(Math.atan2(Math.sin(tank.aim - tank.heading), Math.cos(tank.aim - tank.heading))) > 0.4) apart++;
    }
    expect(apart).toBeGreaterThan(5);
    // (On it, near enough: each shell throws the target a few metres, after the gun was laid.)
    expect(Math.abs(Math.atan2(Math.sin(tank.aim - Math.atan2(target.x - tank.x, target.z - tank.z)), Math.cos(tank.aim - Math.atan2(target.x - tank.x, target.z - tank.z))))).toBeLessThan(0.35);
  });
});

describe("fighting", () => {
  function twoSides() {
    const s = setup();
    const a = s.general("pa", 0), b = s.general("pb", 4);
    return { ...s, a, b };
  }

  it("enemies in range shoot each other until one side is gone; nobody shoots their own", () => {
    const { sim, a, b, run, mine } = twoSides();
    for (let i = 0; i < 6; i++) sim.addUnit("trooper", a.slot, OPEN[0] + i * 2, OPEN[1]);
    for (let i = 0; i < 3; i++) sim.addUnit("trooper", b.slot, OPEN[0] + i * 2, OPEN[1] + 20);
    run(30);
    expect(mine(b.slot, "trooper")).toHaveLength(0);
    expect(mine(a.slot, "trooper").length).toBeGreaterThan(2);
    expect(sim.happened.shots.length).toBeGreaterThan(10);
    expect(sim.happened.gone.filter((g) => g.unit && !g.left).length).toBeGreaterThanOrEqual(3);
  });

  it("a plain move goes on past the enemy, shooting as it goes; an attack-move stops at the edge of range to destroy it, then goes on", () => {
    const { sim, a, run } = twoSides();
    const mover = sim.addUnit("tank", a.slot, OPEN[0], OPEN[1]);
    const fighter = sim.addUnit("tank", a.slot, OPEN[0] + 60, OPEN[1]);
    // (Each 50 m ahead: out of a Tank's 36 to begin with.)
    const t1 = sim.addUnit("hauler", NEUTRAL, OPEN[0], OPEN[1] + 50);
    const t2 = sim.addUnit("hauler", NEUTRAL, OPEN[0] + 60, OPEN[1] + 50);
    t1.hp = 1e6;
    sim.command(a.slot, [mover.id], { k: "move", x: OPEN[0], z: OPEN[1] + 110, l: 0 });
    sim.command(a.slot, [fighter.id], { k: "amove", x: OPEN[0] + 60, z: OPEN[1] + 110, l: 0 });
    let nearest = Infinity;
    for (let i = 0; i < 250; i++) {
      run(0.1);
      if (!t2.dead) nearest = Math.min(nearest, Math.hypot(fighter.x - t2.x, fighter.z - t2.z));
    }
    // The mover shot what it passed (that one cannot be killed) and went on without stopping.
    expect(t1.hp).toBeLessThan(1e6);
    expect(mover.z).toBeGreaterThan(OPEN[1] + 100);
    // The attack-mover stopped as far off as it could shoot, destroyed it, and went on.
    expect(t2.dead).toBe(true);
    expect(nearest).toBeGreaterThan(UNITS.tank.weapon!.range - 4);
    expect(fighter.z).toBeGreaterThan(OPEN[1] + 100);
  });

  it("a blast throws units: they tumble away, lie a moment, and get up", () => {
    const { sim, a, b, run } = twoSides();
    const tank = sim.addUnit("tank", a.slot, OPEN[0], OPEN[1]);
    const victims = Array.from({ length: 4 }, (_, i) => sim.addUnit("scout", b.slot, OPEN[0] + (i % 2) * 3, OPEN[1] + 30 + Math.floor(i / 2) * 3));
    const before = victims.map((v) => [v.x, v.z]);
    sim.command(a.slot, [tank.id], { k: "hold" });
    sim.command(b.slot, victims.map((v) => v.id), { k: "hold" });
    run(1.2);
    expect(sim.happened.tumbles.length).toBeGreaterThan(0);
    const thrown = sim.happened.tumbles[0]!;
    const v = victims.find((u) => u.id === thrown.id)!;
    const i = victims.indexOf(v);
    expect(Math.hypot(v.x - before[i]![0]!, v.z - before[i]![1]!)).toBeGreaterThan(1);
    expect(v.downUntil).toBeGreaterThan(sim.t);
    expect(tank.id).toBeGreaterThan(0);
  });

  it("no shot gets through another army's wall, shells and drones included: the wall is shot down first, and shelters from blasts", () => {
    const { sim, a, run, piece, host, build } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A closed square of walls, 3 cells a side, round a Hauler.
    const walls: Piece[] = [];
    for (let i = 0; i < 3; i++) {
      walls.push(piece("pb", "wall", cx + i, 0, cz, 0), piece("pb", "wall", cx + i, 0, cz + 3, 0));
      walls.push(piece("pb", "wall", cx, 0, cz + i, 1), piece("pb", "wall", cx + 3, 0, cz + i, 1));
    }
    const inside = sim.addUnit("hauler", NEUTRAL, (cx + 1.5) * CELL, (cz + 1.5) * CELL);
    const full = inside.hp;
    const shotAtWall = () => host.worn.length > 0 && host.worn.every(([id]) => id.startsWith("pb-")) && inside.hp === full;
    // A Trooper holding outside, in range: it shoots the wall, never the Hauler.
    const trooper = sim.addUnit("trooper", a.slot, (cx + 1.5) * CELL, (cz - 3) * CELL);
    sim.command(a.slot, [trooper.id], { k: "hold" });
    run(5);
    expect(shotAtWall()).toBe(true);
    sim.kill(trooper, false);
    // Artillery lands its shells on the wall, not inside.
    host.worn.length = 0;
    const gun = sim.addUnit("artillery", a.slot, (cx + 1.5) * CELL, (cz - 9) * CELL);
    sim.command(a.slot, [gun.id], { k: "attack", tk: T_UNIT, id: inside.id });
    run(14);
    expect(shotAtWall()).toBe(true);
    sim.kill(gun, false);
    // A gunship holding outside, in the air, shoots the wall too. (Told to attack, it would fly over the wall to the
    // Hauler, as drones do, and shoot it from above.)
    host.worn.length = 0;
    const drone = sim.addUnit("gunship", a.slot, (cx + 1.5) * CELL, (cz - 4) * CELL);
    sim.command(a.slot, [drone.id], { k: "hold" });
    run(4);
    expect(shotAtWall()).toBe(true);
    sim.kill(drone, false);
    // A sentry turret cannot wear a wall: it does not shoot at all.
    host.worn.length = 0;
    sim.addBuilding("sentry", a.slot, cx + 1, cz - 4, true);
    run(4);
    expect(host.worn).toHaveLength(0);
    expect(inside.hp).toBe(full);
    // A Tank's shell bursting on the wall does not reach a Hauler just behind it.
    const close = sim.addUnit("hauler", NEUTRAL, (cx + 1.5) * CELL, cz * CELL + 1.2);
    const tank = sim.addUnit("tank", a.slot, (cx + 1.5) * CELL, (cz - 5) * CELL);
    sim.command(a.slot, [tank.id], { k: "attack", tk: T_UNIT, id: close.id });
    run(6);
    expect(close.hp).toBe(UNITS.hauler.hp);
    expect(host.worn.some(([id]) => walls.some((w) => w.id === id))).toBe(true);
    sim.kill(tank, false);
    // The walls gone, artillery finds the Hauler.
    for (const w of walls) build.apply({ kind: "remove", id: w.id });
    const gun2 = sim.addUnit("artillery", a.slot, (cx + 1.5) * CELL, (cz - 9) * CELL);
    sim.command(a.slot, [gun2.id], { k: "attack", tk: T_UNIT, id: inside.id });
    run(14);
    expect(inside.dead).toBe(true);
  });

  it("with nothing else in range, a soldier shoots the enemy's walls until they are down: never its own army's, nor nobody's", () => {
    const { sim, a, run, piece, host } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const theirs = piece("pb", "wall", cx, 0, cz + 2, 0);
    piece("pa", "wall", cx, 0, cz - 2, 0);
    piece("gone", "wall", cx + 2, 0, cz, 1);
    sim.addUnit("trooper", a.slot, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    run(6);
    expect(host.worn.length).toBeGreaterThan(0);
    expect(host.worn.every(([id]) => id === theirs.id)).toBe(true);
  });

  it("an army's own walls stop its own shots: it never shoots them, and shoots out over them only from above", () => {
    const { sim, b, run, piece, host } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    for (let i = -2; i <= 2; i++) piece("pb", "wall", cx + i, 0, cz, 0);
    const keeper = sim.addUnit("trooper", b.slot, (cx + 0.5) * CELL, (cz + 1.5) * CELL);
    sim.command(b.slot, [keeper.id], { k: "hold" });
    const comer = sim.addUnit("hauler", NEUTRAL, (cx + 0.5) * CELL, (cz - 3) * CELL);
    run(10);
    expect(comer.hp).toBe(UNITS.hauler.hp);
    expect(host.worn).toHaveLength(0);
    // A Sentry turret on the ground behind the same wall: stopped too.
    sim.kill(keeper, false);
    const low = sim.addBuilding("sentry", b.slot, cx + 1, cz, true);
    run(6);
    expect(comer.hp).toBe(UNITS.hauler.hp);
    // Up on a floor over the wall, it shoots over it.
    sim.scrap(b.slot, low.id);
    const floor = piece("pb", "floor", cx - 1, 1, cz, 0);
    const high = sim.addBuilding("sentry", b.slot, cx - 1, cz, true, 1);
    expect(sim.centreOf(high)[1]).toBeCloseTo(LEVEL);
    run(10);
    expect(comer.dead).toBe(true);
    // The floor under it goes: it falls with it.
    sim.build.apply({ kind: "remove", id: floor.id });
    expect(high.dead).toBe(true);
    expect(sim.buildings.has(high.id)).toBe(false);
  });

  it("a turret reaches as far as what shoots at it: a Tank stopping at the edge of its range of a Sentry is hit there", () => {
    const { sim, a, b, run } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const sentry = sim.addBuilding("sentry", b.slot, cx, cz, true);
    const [sx, , sz] = sim.centreOf(sentry);
    const tank = sim.addUnit("tank", a.slot, sx, sz - 60);
    sim.command(a.slot, [tank.id], { k: "attack", tk: T_BUILDING, id: sentry.id });
    run(6);
    // It stopped as far off as it can hit the Sentry from (its range to the Sentry's edge), and was hit standing there.
    const d = Math.hypot(tank.x - sx, tank.z - sz);
    expect(d).toBeGreaterThan(UNITS.tank.weapon!.range);
    expect(d).toBeLessThanOrEqual(UNITS.tank.weapon!.range + CELL / 2);
    expect(tank.hp).toBeLessThan(UNITS.tank.hp);
    expect(sentry.hp).toBeLessThan(BUILDINGS.sentry.hp);
  });

  it("a turret up on a floor reaches 1.3 times as far, as a unit up there does", () => {
    const { sim, a, b, run, piece } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // On the ground, a Tank holding 45 m off is out of its reach (36, from its edge).
    const low = sim.addBuilding("sentry", b.slot, cx, cz, true);
    const [sx, , sz] = sim.centreOf(low);
    const tank = sim.addUnit("tank", a.slot, sx, sz - 45);
    sim.command(a.slot, [tank.id], { k: "hold" });
    run(4);
    expect(tank.hp).toBe(UNITS.tank.hp);
    // The same Sentry up on a floor hits it.
    sim.scrap(b.slot, low.id);
    piece("pb", "floor", cx, 1, cz, 0);
    sim.addBuilding("sentry", b.slot, cx, cz, true, 1);
    run(4);
    expect(tank.hp).toBeLessThan(UNITS.tank.hp);
  });

  it("floors and ramps are roofs: a drone cannot hit what is under one (it shoots the roof), nor what is under one hit a drone; a shell bursts on it", () => {
    const { sim, a, b, run, piece, host } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const roof = piece("pb", "floor", cx, 1, cz, 0);
    const under = sim.addUnit("hauler", NEUTRAL, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    const drone = sim.addUnit("gunship", a.slot, (cx + 0.5) * CELL, (cz - 4) * CELL);
    sim.command(a.slot, [drone.id], { k: "attack", tk: T_UNIT, id: under.id });
    run(4);
    expect(under.hp).toBe(UNITS.hauler.hp);
    expect(host.worn.some(([id]) => id === roof.id)).toBe(true);
    sim.kill(drone, false);
    // A Trooper under its army's roof never fires at a drone overhead nearby (nor the drone at it).
    const keeper = sim.addUnit("trooper", b.slot, (cx + 0.5) * CELL, (cz + 0.5) * CELL + 1);
    sim.command(b.slot, [keeper.id], { k: "hold" });
    const flyer = sim.addUnit("gunship", a.slot, (cx + 0.5) * CELL + 8, (cz + 0.5) * CELL);
    sim.command(a.slot, [flyer.id], { k: "hold" });
    let atDrone = 0;
    for (let i = 0; i < 40; i++) {
      run(0.1);
      for (const fired of sim.happened.shots) if (fired.by === keeper.id && fired.hit === flyer.id) atDrone++;
      sim.happened = emptyHappened();
    }
    expect(atDrone).toBe(0);
    expect(flyer.hp).toBe(UNITS.gunship.hp);
    expect(keeper.hp).toBe(UNITS.trooper.hp);
    sim.kill(flyer, false);
    sim.kill(keeper, false);
    // Artillery: its shells burst on the roof, and the Hauler under it is sheltered.
    // (The Trooper beside it shot it: it is a neutral's.)
    host.worn.length = 0;
    const before = under.hp;
    expect(under.dead).toBe(false);
    const gun = sim.addUnit("artillery", a.slot, (cx + 0.5) * CELL, (cz - 12) * CELL);
    sim.command(a.slot, [gun.id], { k: "attack", tk: T_UNIT, id: under.id });
    run(14);
    expect(host.worn.some(([id]) => id === roof.id)).toBe(true);
    expect(under.hp).toBe(before);
  });

  it("only a turret goes up on a floor, and only on one of its own army's", () => {
    const { sim, a, b, piece } = twoSides();
    const core = [...sim.buildings.values()].find((x) => x.owner === b.slot && x.kind === "core")!;
    const c = sim.centreOf(core);
    const fx = Math.floor(c[0] / CELL) + 5, fz = Math.floor(c[2] / CELL);
    piece("pb", "floor", fx, 1, fz, 0);
    piece("pa", "floor", fx, 1, fz + 1, 0);
    expect(sim.cannotBuild(b.slot, "foundry", fx, fz, true, 1)).toBe("Only turrets go up on a floor");
    expect(sim.cannotBuild(b.slot, "sentry", fx + 1, fz, true, 1)).toBe("A turret goes up on a floor");
    expect(sim.cannotBuild(b.slot, "sentry", fx, fz + 1, true, 1)).toBe("That floor is another army's");
    expect(sim.cannotBuild(b.slot, "sentry", fx, fz, true, 1)).toBe("");
    sim.addBuilding("sentry", b.slot, fx, fz, true, 1);
    expect(sim.cannotBuild(b.slot, "flak", fx, fz, true, 1)).toBe("Something is in the way");
    // A floor over it, as high as it stands, would cut into it.
    expect(sim.blocks({ id: "pb-x", type: "floor", x: fx, y: 2, z: fz, rot: 0, material: "wood", edit: 0 } as Piece)).toBe(true);
    expect(a.slot).not.toBe(b.slot);
  });

  it("a laser shoots a shell out of the sky; an EMP stops what it hits", () => {
    const { sim, a, b, run } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    const target = sim.addUnit("hauler", NEUTRAL, (cx + 0.5) * CELL, (cz + 0.5) * CELL);
    sim.addBuilding("laser", b.slot, cx + 2, cz, true);
    const gun = sim.addUnit("artillery", a.slot, (cx + 0.5) * CELL, (cz - 12) * CELL);
    sim.command(a.slot, [gun.id], { k: "attack", tk: T_UNIT, id: target.id });
    run(6);
    expect(sim.happened.zaps.length).toBeGreaterThan(0);
    expect(target.dead).toBe(false);

    const drone = sim.addUnit("emp", a.slot, (cx + 0.5) * CELL, (cz - 20) * CELL);
    sim.command(a.slot, [drone.id], { k: "emp", x: target.x, z: target.z });
    run(6);
    expect(sim.happened.pulses).toHaveLength(1);
    expect(target.stunUntil).toBeGreaterThan(sim.t);
  });

  it("turrets guard, buildings are destroyed, and a general with no Core left is routed and may drop a new one", () => {
    const { sim, a, b, run } = twoSides();
    const core = [...sim.buildings.values()].find((x) => x.owner === b.slot && x.kind === "core")!;
    const c = sim.centreOf(core);
    // (Its shield down: a new army's is up for its first ten minutes.)
    b.shield = null;
    const tanks = Array.from({ length: 10 }, (_, i) => sim.addUnit("tank", a.slot, c[0] + 40 + (i % 5) * 5, c[2] + Math.floor(i / 5) * 5));
    sim.command(a.slot, tanks.map((t) => t.id), { k: "attack", tk: T_BUILDING, id: core.id });
    for (let i = 0; i < 600 && !core.dead; i++) sim.tick();
    expect(core.dead).toBe(true);
    expect(b.routedAt).toBeGreaterThan(0);
    expect(sim.cannotBuild(b.slot, "core", 40, 40)).toBe("Not enough lithium");
    run(ROUTED_WAIT + 1);
    expect(sim.cannotBuild(b.slot, "core", 40, 40)).toBe("");
  });

  it("no general takes down a Core of their own (so none is routed by their own hand, for a new shield); an enemy's shots still rout, and the new Core is shielded", () => {
    const { sim, b } = twoSides();
    const core = [...sim.buildings.values()].find((x) => x.owner === b.slot && x.kind === "core")!;
    const first = b.shield!.until;
    sim.t += 100;
    const had = [b.lithium, b.plasma];
    expect(sim.scrap(b.slot, core.id)).toBe("A Command Core cannot be taken down");
    expect(core.dead).toBe(false);
    expect([b.lithium, b.plasma]).toEqual(had);
    expect(b.routedAt).toBe(0);
    expect(b.shield!.until).toBe(first);
    // Anything else of theirs still comes down.
    const sentry = sim.addBuilding("sentry", b.slot, core.cx + 4, core.cz + 4, true);
    expect(sim.scrap(b.slot, sentry.id)).toBe("");
    expect(sentry.dead).toBe(true);
    // Shot down by an enemy: routed, and the Core put down after is shielded, for ten minutes.
    sim.rout(b.slot);
    expect(b.routedAt).toBeGreaterThan(0);
    sim.t += ROUTED_WAIT + 1;
    expect(sim.orderBuilding(b.slot, "core", core.cx, core.cz)).toBe("");
    expect(SHIELD_TIME).toBe(600);
    expect(b.shield!.until).toBe(sim.t + SHIELD_TIME);
  });

  it("a general is never hit: no unit, turret or sentry post shoots at one, and a blast leaves them be", () => {
    const { sim, a, b, run, host } = twoSides();
    const cx = Math.floor(OPEN[0] / CELL), cz = Math.floor(OPEN[1] / CELL);
    // A general right in front of a Tank, a Trooper, an artillery piece, a turret of the enemy's and a sentry post of nobody's.
    const pb: Vec = [OPEN[0], 0.9, OPEN[1] + 15];
    host.at.set("pb", pb);
    host.at.set("pa", [OPEN[0] - 300, 0.9, OPEN[1]]);
    const tank = sim.addUnit("tank", a.slot, OPEN[0] + 4, OPEN[1]);
    sim.addUnit("trooper", a.slot, OPEN[0] - 4, OPEN[1]);
    // (Even told to: an order to attack a general comes to nothing.)
    sim.command(a.slot, [tank.id], { k: "attack", tk: 3, id: b.slot });
    sim.addUnit("artillery", a.slot, OPEN[0], OPEN[1] - 15);
    sim.addBuilding("sentry", a.slot, cx + 4, cz + 3, true);
    sim.addBuilding("sentry", NEUTRAL, cx - 5, cz + 3, true);
    // (They shoot each other meanwhile: the sentry post is everyone's enemy.)
    let shots = 0, atGeneral = 0;
    for (let i = 0; i < Math.round(8 / DT); i++) {
      sim.tick();
      shots += sim.happened.shots.length;
      atGeneral += sim.happened.shots.filter((s) => Math.hypot(s.to[0] - pb[0], s.to[2] - pb[2]) < 3).length;
    }
    expect(shots).toBeGreaterThan(10);
    expect(atGeneral).toBe(0);
    // A blast at their feet: nothing at all happens to them (and nothing asks where they are to throw them).
    sim.blast([pb[0], 0.5, pb[2]], 6, 60, a.slot, { air: false, ground: true, wear: 1 });
    run(1);
    expect(host.at.get("pb")).toEqual(pb);
    expect(sim.generals[b.slot]).not.toBeNull();
  });
});

describe("pieces", () => {
  it("walls wear down four times as fast as floors and ramps", () => {
    const { sim, piece, host, run } = setup();
    const cx = Math.round(OPEN[0] / CELL), cz = Math.round(OPEN[1] / CELL);
    const wall = piece("x", "wall", cx, 0, cz);
    const floor = piece("x", "floor", cx, 0, cz);
    sim.blast([(cx + 0.5) * CELL, 1, (cz + 0.5) * CELL], 8, 0, 0, { air: false, ground: true, wear: 0.25 });
    run(1);
    const worn = (id: string) => host.worn.filter(([w]) => w === id).reduce((a, [, h]) => a + h, 0);
    expect(WALL_WEAR).toBe(4);
    expect(worn(floor.id)).toBeCloseTo(0.25);
    expect(worn(wall.id)).toBeCloseTo(0.25 * WALL_WEAR);
  });

  it("cost lithium, belong to who built them, and cannot be built into a building or a field", () => {
    const { sim, general, build } = setup();
    const g = general("p1", 0), other = general("p2", 4);
    const s = STARTS[g.start]!;
    const inX = -Math.sign(s.cx) || 1, inZ = -Math.sign(s.cz) || 1;
    // By the Core (a wall goes up only near a Core of its own army, as a turret does).
    const wall: Piece = { id: "p1-a", type: "wall", x: s.cx + inX * 5, y: 0, z: s.cz + inZ * 5, rot: 0, material: "metal", edit: 0 };
    // One price, whatever slot a piece is saved under; and nobody builds a siege engine.
    expect(sim.priceOf(wall)).toBe(sim.priceOf({ ...wall, material: "wood" }));
    g.lithium = 10_000;
    expect(sim.mayPlace("p1", { ...wall, id: "p1-t", type: "trebuchet" })).toBe(false);
    // Walls, floors and ramps; no canopies. A floor or a ramp goes anywhere (a wall only by its Core: below).
    expect(sim.mayPlace("p1", { ...wall, id: "p1-roof", type: "roof" })).toBe(false);
    for (const type of ["floor", "ramp"] as const) expect(sim.mayPlace("p1", { ...wall, id: `p1-${type}`, type, x: s.cx + inX * 40, z: s.cz + inZ * 40 })).toBe(true);
    g.pending = 0;
    g.lithium = PIECE_COST * 2 - 1;
    expect(sim.mayPlace("p1", wall)).toBe(true);
    // A second in the same action: the first is already promised.
    expect(sim.mayPlace("p1", { ...wall, id: "p1-b", x: wall.x + 1 })).toBe(false);
    sim.placed("p1", [wall]);
    expect(g.lithium).toBe(PIECE_COST - 1);
    // Out in the open, far from its Core, or by another army's Core: no.
    g.lithium = 1000;
    g.pending = 0;
    expect(sim.mayPlace("p1", { ...wall, id: "p1-far", x: s.cx + inX * 20, z: s.cz + inZ * 20 })).toBe(false);
    const theirs = STARTS[other.start]!;
    expect(sim.mayPlace("p1", { ...wall, id: "p1-theirs", x: theirs.cx + 4, z: theirs.cz + 4 })).toBe(false);
    expect(sim.guardWhy(g.slot, (s.cx + inX * 20) * CELL, (s.cz + inZ * 20) * CELL, "wall")).toMatch(/A wall goes within 75 m of your Command Core/);
    expect(sim.guardWhy(g.slot, (theirs.cx + 4) * CELL, (theirs.cz + 4) * CELL, "wall")).toMatch(/A wall goes within 75 m/);
    g.lithium = PIECE_COST - 1;
    // Someone else's id, or someone who is not a general.
    expect(sim.mayPlace("p1", { ...wall, id: "p2-a" })).toBe(false);
    expect(sim.mayPlace("nobody", { ...wall, id: "nobody-a" })).toBe(false);
    build.apply({ kind: "place", piece: wall });
    expect(sim.mayChange("p1", wall)).toBe(true);
    expect(sim.mayChange("p2", wall)).toBe(false);
    expect(other.slot).not.toBe(g.slot);
    // Into the Core: no. Flat against its side: yes.
    g.lithium = 1000;
    expect(sim.blocks({ id: "p1-c", type: "floor", x: s.cx, y: 0, z: s.cz, rot: 0, material: "wood", edit: 0 })).toBe(true);
    expect(sim.blocks({ id: "p1-d", type: "wall", x: s.cx, y: 0, z: s.cz, rot: 0, material: "wood", edit: 0 })).toBe(true);
    expect(sim.blocks({ id: "p1-e", type: "wall", x: s.cx - 1, y: 0, z: s.cz - 1, rot: 0, material: "wood", edit: 0 })).toBe(false);
    expect(sim.blocks({ id: "p1-f", type: "roof", x: s.cx, y: 6, z: s.cz, rot: 0, material: "wood", edit: 0 })).toBe(false);
    const f = sim.fields[0]!;
    expect(sim.blocks({ id: "p1-g", type: "ramp", x: f.cx, y: 0, z: f.cz, rot: 0, material: "wood", edit: 0 })).toBe(true);
  });
});

describe("leaving, and changing sides", () => {
  it("an army whose general left is theirs alone to come back to; once it is gone, what was built for it is too, and the colour is begun afresh", () => {
    const { sim, run, piece, host } = setup();
    const g = sim.serve("p1", 0, "tab-left-1")!;
    const wall = piece("p1", "wall", 10, 0, 10);
    sim.placed("p1", [wall]);
    g.lithium = 600;
    const tank = sim.addUnit("tank", 0, OPEN[0], OPEN[1]);
    sim.leave("p1");
    expect(g.here).toHaveLength(0);
    expect(sim.generalOf("p1")).toBeNull();
    run(30);
    // (How long it is kept is the room's to say: the war itself takes nothing away.)
    expect(sim.generals[0]).toBe(g);
    expect(tank.dead).toBe(false);
    expect(host.removed).toHaveLength(0);
    // Nobody plays an army nobody serves: it has built nothing more.
    expect([...sim.buildings.values()].filter((b) => b.owner === 0)).toHaveLength(1);
    // The same tab back (a reload: a new id): the army as it stands.
    expect(sim.serve("p1b", 0, "tab-left-1")).toBe(g);
    expect(tank.dead).toBe(false);
    expect(sim.mayChange("p1b", wall)).toBe(true);
    // They go again: it is nobody else's to take; and when the room lets it go, nothing of it is left, the wall neither.
    sim.leave("p1b");
    expect(sim.serve("p2", 0, "tab-someone-else")).toBeNull();
    expect(tank.dead).toBe(false);
    sim.wipe(0);
    const fresh = sim.serve("p2", 0, "tab-someone-else")!;
    expect(fresh).not.toBe(g);
    expect(fresh.lithium).toBe(START_LITHIUM);
    expect(tank.dead).toBe(true);
    expect(sim.units.filter((u) => u.owner === 0 && !u.dead).map((u) => u.kind)).toEqual(["hauler", "hauler", "hauler", "hauler"]);
    expect(host.removed).toContain(wall.id);
    // And the tab that served the old one is not taken back to the new.
    expect(sim.lastServed("tab-left-1")).toBe(-1);
  });

  it("what a general built stays with the army they built it for when they change sides", () => {
    const { sim, general, piece } = setup();
    general("p1", 0);
    general("p9", 5);
    const before = piece("p1", "wall", 10, 0, 10);
    sim.placed("p1", [before]);
    // The same builder, the same id: now serving the army at start 4.
    sim.serve("p1", 4, "tab-p1");
    const after = piece("p1", "wall", 12, 0, 10);
    sim.placed("p1", [after]);
    expect(sim.ownerOfPiece(before.id)).toBe(0);
    expect(sim.ownerOfPiece(after.id)).toBe(4);
    expect(sim.mayChange("p1", before)).toBe(false);
    expect(sim.mayChange("p1", after)).toBe(true);
    expect(sim.mayChange("p9", after)).toBe(false);
    // And it is so again after a sleep.
    const saved = JSON.parse(JSON.stringify(sim.snapshot()));
    const again = setup();
    again.build.apply({ kind: "place", piece: before });
    again.build.apply({ kind: "place", piece: after });
    expect(again.sim.restore(saved)).toBe(true);
    expect(again.sim.ownerOfPiece(before.id)).toBe(0);
    expect(again.sim.ownerOfPiece(after.id)).toBe(4);
    expect(again.sim.lastServed("tab-p1")).toBe(4);
    expect(again.sim.generals.every((g) => !g || g.here.length === 0)).toBe(true);
  });
});

describe("sides", () => {
  it("every general is against every other, and against the side nobody commands: there are no alliances", () => {
    const { sim, general, run } = setup();
    const a = general("pa", 0), b = general("pb", 4);
    const ua = sim.addUnit("trooper", a.slot, OPEN[0], OPEN[1]);
    const ub = sim.addUnit("trooper", b.slot, OPEN[0], OPEN[1] + 10);
    sim.command(a.slot, [ua.id], { k: "hold" });
    sim.command(b.slot, [ub.id], { k: "hold" });
    expect(sim.hostile(a.slot, b.slot)).toBe(true);
    expect(sim.hostile(a.slot, a.slot)).toBe(false);
    expect(sim.hostile(a.slot, NEUTRAL)).toBe(true);
    const hp = ua.hp + ub.hp;
    run(5);
    expect(ua.hp + ub.hp).toBeLessThan(hp);
  });
});

describe("a SnapWars room a player made: no computer, and teams", () => {
  it("puts neighbouring colours on a team: two teams of four, four of two, or each against all", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((s) => teamOfSlot("two", s))).toEqual([0, 0, 0, 1, 1, 1, 1, 0]);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((s) => teamOfSlot("four", s))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((s) => teamOfSlot("ffa", s))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((s) => teamOfSlot(null, s))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("teammates never hurt each other; enemies do", () => {
    const { sim, general, run } = setup();
    sim.match = "two";
    // Red (0) and blue (1) are a team; green (3) is on the other.
    const red = general("pr", 0), blue = general("pb", 1), green = general("pg", 3);
    expect(red.team).toBe(blue.team);
    expect(sim.hostile(red.slot, blue.slot)).toBe(false);
    expect(sim.hostile(red.slot, green.slot)).toBe(true);
    expect(sim.hostile(red.slot, NEUTRAL)).toBe(true);
    const ur = sim.addUnit("trooper", red.slot, OPEN[0], OPEN[1]);
    const ub = sim.addUnit("trooper", blue.slot, OPEN[0], OPEN[1] + 10);
    for (const u of [ur, ub]) sim.command(u.owner, [u.id], { k: "hold" });
    const hp = ur.hp + ub.hp;
    run(5);
    expect(ur.hp + ub.hp).toBe(hp);
    const ug = sim.addUnit("trooper", green.slot, OPEN[0] + 10, OPEN[1] + 5);
    sim.command(green.slot, [ug.id], { k: "hold" });
    run(5);
    expect(ur.hp + ub.hp + ug.hp).toBeLessThan(hp + UNITS.trooper.hp);
  });

  it("teammates see what each other sees", () => {
    const { sim, general, run } = setup();
    sim.match = "four";
    const red = general("pr", 0), blue = general("pb", 1);
    const scout = sim.addUnit("trooper", blue.slot, OPEN[0], OPEN[1]);
    sim.command(blue.slot, [scout.id], { k: "hold" });
    run(1);
    expect(sim.sees(red.team, OPEN[0], OPEN[1])).toBe(true);
  });

  it("has no computer, and pink is anyone's", () => {
    const { sim, general } = setup();
    sim.match = "ffa";
    sim.computerOn = false;
    general("p1", 0);
    expect(sim.generals[COMPUTER]).toBeFalsy();
    expect(sim.mayTake(COMPUTER, "p2")).toBe(true);
    const pink = general("p2", COMPUTER);
    expect(pink.slot).toBe(COMPUTER);
    expect(pink.ai).toBe(false);
  });

  it("in the public war, pink is still the computer's", () => {
    const { sim } = setup();
    expect(sim.mayTake(COMPUTER, "p2")).toBe(false);
    expect(sim.serve("p2", COMPUTER, "tabp2xxxx")).toBeNull();
  });

  it("lets a general build turrets by a teammate's Core, never by an enemy's", () => {
    const { sim, general } = setup();
    sim.match = "two";
    const red = general("pr", 0), blue = general("pb", 1), green = general("pg", 3);
    const coreOf = (slot: number) => [...sim.buildings.values()].find((b) => b.owner === slot && b.kind === "core")!;
    const near = (slot: number) => {
      const c = sim.centreOf(coreOf(slot));
      return [c[0] + GUARD_RADIUS / 2, c[2]] as const;
    };
    expect(sim.nearOtherCore(red.slot, ...near(blue.slot))).toBe(false);
    expect(sim.nearOtherCore(red.slot, ...near(green.slot))).toBe(true);
  });
});

describe("being thrown", () => {
  it("a Titan is never thrown: a blast hurts it, and it stays where it stands, on its feet, with its orders", () => {
    const { sim, general } = setup();
    const a = general("pa", 0), b = general("pb", 4);
    const titan = sim.addUnit("titan", b.slot, OPEN[0], OPEN[1]), tank = sim.addUnit("tank", b.slot, OPEN[0] + 8, OPEN[1]);
    // (A step, so the war knows where they stand.)
    sim.tick();
    const at = [titan.x, titan.z];
    sim.happened.tumbles.length = 0;
    sim.blast([titan.x + 4, 0.5, titan.z], 8, 100, a.slot, { air: false, ground: true, wear: 0 });
    expect(titan.hp).toBeLessThan(UNITS.titan.hp);
    expect([titan.x, titan.z]).toEqual(at);
    expect(titan.downUntil).toBeLessThanOrEqual(sim.t);
    // The Tank beside it is thrown as ever.
    expect(sim.happened.tumbles.map((t) => t.id)).toEqual([tank.id]);
  });

  it("bullets throw nobody; a shell throws a Trooper, further the bigger the hit", () => {
    const { sim, general, run } = setup();
    const a = general("pa", 0), b = general("pb", 4);
    // Rifles: hurt, never thrown.
    const shooter = sim.addUnit("trooper", a.slot, OPEN[0], OPEN[1]);
    const shot = sim.addUnit("trooper", b.slot, OPEN[0], OPEN[1] + 12);
    sim.command(a.slot, [shooter.id], { k: "hold" });
    sim.command(b.slot, [shot.id], { k: "hold" });
    sim.happened.tumbles.length = 0;
    run(4);
    expect(shot.hp).toBeLessThan(UNITS.trooper.hp);
    expect(sim.happened.tumbles).toHaveLength(0);
    // Blasts: thrown, and the heavier shell throws further.
    const far = (damage: number) => {
      const u = sim.addUnit("trooper", b.slot, OPEN[0] + 60, OPEN[1] + 60);
      u.hp = 10_000;
      // (A step, so the war knows where it stands.)
      sim.tick();
      const from = u.x;
      sim.happened.tumbles.length = 0;
      sim.blast([u.x - 1, 0.5, u.z], 5, damage, a.slot, { air: false, ground: true, wear: 0 });
      expect(sim.happened.tumbles).toHaveLength(1);
      const d = u.x - from;
      sim.kill(u, false);
      return d;
    };
    const tank = far(UNITS.tank.weapon!.damage), shell = far(UNITS.artillery.weapon!.damage);
    expect(tank).toBeGreaterThan(5);
    expect(shell).toBeGreaterThan(tank * 1.3);
  });
});

describe("sight", () => {
  it("a team sees round its own things, and no further", () => {
    const { sim, general, run } = setup();
    const a = general("pa", 0);
    const scout = sim.addUnit("scout", a.slot, OPEN[0], OPEN[1]);
    run(1);
    expect(sim.sees(a.team, scout.x + 40, scout.z)).toBe(true);
    expect(sim.sees(a.team, scout.x + 200, scout.z)).toBe(false);
    expect(sim.sees(a.team, STARTS[a.start]!.cx * CELL, STARTS[a.start]!.cz * CELL)).toBe(true);
  });
});

describe("through a sleep", () => {
  it("a snapshot carries the whole war on", () => {
    const first = setup();
    const g = first.general("p1", 0);
    g.lithium = 500;
    const core = [...first.sim.buildings.values()][0]!;
    first.sim.make(g.slot, core.id, "hauler", 2);
    const far = first.sim.addUnit("tank", g.slot, OPEN[0], OPEN[1]);
    first.sim.command(g.slot, [far.id], { k: "move", x: OPEN[0] + 50, z: OPEN[1], l: 0 });
    first.run(3);
    const saved = JSON.parse(JSON.stringify(first.sim.snapshot()));

    const second = setup();
    expect(second.sim.restore(saved)).toBe(true);
    expect(second.sim.t).toBeCloseTo(first.sim.t, 5);
    expect(second.sim.units.length).toBe(first.sim.units.length);
    expect(second.sim.generals[g.slot]!.lithium).toBeCloseTo(first.sim.generals[g.slot]!.lithium, 3);
    second.run(UNITS.hauler.time * 2 + 15);
    expect(second.sim.units.filter((u) => u.owner === g.slot && u.kind === "hauler")).toHaveLength(START_HAULERS + 2);
    const tank = second.sim.units.find((u) => u.kind === "tank")!;
    expect(Math.hypot(tank.x - (OPEN[0] + 50), tank.z - OPEN[1])).toBeLessThan(4);
    expect(second.sim.restore({ nonsense: true })).toBe(false);
  });
});

describe("transports", () => {
  it("carry ground units over a wall and set them down", () => {
    const { sim, general, run } = setup();
    const g = general("p1", 0);
    const lifter = sim.addUnit("transport", g.slot, OPEN[0], OPEN[1]);
    const squad = Array.from({ length: 4 }, (_, i) => sim.addUnit("trooper", g.slot, OPEN[0] + 6 + i, OPEN[1] + 6));
    sim.command(g.slot, squad.map((u) => u.id), { k: "load", into: lifter.id });
    run(6);
    expect(lifter.cargo).toHaveLength(4);
    expect(squad.every((u: Unit) => u.inside === lifter.id)).toBe(true);
    sim.command(g.slot, [lifter.id], { k: "unload", x: OPEN[0] + 120, z: OPEN[1] });
    run(12);
    expect(lifter.cargo).toHaveLength(0);
    for (const u of squad) {
      expect(u.inside).toBe(0);
      expect(Math.hypot(u.x - (OPEN[0] + 120), u.z - OPEN[1])).toBeLessThan(12);
    }
  });
});

describe("a new army: where it begins, and its shield", () => {
  it("begins on open ground: its own start when nothing of anyone's is near it, else another open start; with none open, by the Core with least round it", () => {
    const { sim, general } = setup();
    const a = general("pa", 0);
    expect(a.start).toBe(0);
    // Something of a's on start 1: whoever takes up colour 1 begins on another, open, start.
    sim.addBuilding("relay", a.slot, STARTS[1]!.cx + 2, STARTS[1]!.cz, true);
    const b = general("pb", 1);
    expect(b.start).not.toBe(1);
    const bCore = [...sim.buildings.values()].find((x) => x.owner === b.slot && x.kind === "core")!;
    for (const x of sim.buildings.values()) if (x.owner !== b.slot) expect(Math.hypot(sim.centreOf(bCore)[0] - sim.centreOf(x)[0], sim.centreOf(bCore)[2] - sim.centreOf(x)[2])).toBeGreaterThan(OPEN_SITE - 5);
    // Nothing open anywhere (a's Relays on every site): by the quietest Core, well clear of it.
    for (const site of SITES) sim.addBuilding("relay", a.slot, site.cx + 3, site.cz + 3, true);
    general("pc", 2);
    const cCore = [...sim.buildings.values()].find((x) => x.owner === 2 && x.kind === "core")!;
    expect(cCore).toBeTruthy();
    for (const x of sim.buildings.values()) if (x.kind === "core" && x.owner !== 2) expect(Math.hypot(sim.centreOf(cCore)[0] - sim.centreOf(x)[0], sim.centreOf(cCore)[2] - sim.centreOf(x)[2])).toBeGreaterThan(OPEN_SITE - 5);
  });

  it("its shield: nothing of an enemy's walks in (it stops at the edge, and the shield shows), no shot crosses it either way, a shell bursts on it; after ten minutes it is down", () => {
    const { sim, general, run } = setup();
    const a = general("pa", 0), b = general("pb", 4);
    b.shield = null;
    expect(a.shield).toBeTruthy();
    const core = [...sim.buildings.values()].find((x) => x.owner === a.slot && x.kind === "core")!;
    const c = sim.centreOf(core);
    // Tanks of b's attack-moving from 100 m off to the ground right by a's Core.
    const tanks = Array.from({ length: 4 }, (_, i) => sim.addUnit("tank", b.slot, c[0] + 100 + i * 5, c[2]));
    sim.command(b.slot, tanks.map((t) => t.id), { k: "amove", x: c[0] + 12, z: c[2], l: 0 });
    // A Trooper of a's inside by the edge, and a Hauler of b's just outside it, in its range.
    const inside = sim.addUnit("trooper", a.slot, c[0] - SHIELD_RADIUS + 8, c[2]);
    sim.command(a.slot, [inside.id], { k: "hold" });
    const outside = sim.addUnit("hauler", b.slot, c[0] - SHIELD_RADIUS - 12, c[2]);
    let shown = 0;
    for (let i = 0; i < 300; i++) {
      run(0.1);
      shown += sim.happened.shields.length;
      sim.happened = emptyHappened();
    }
    // At its edge, and no further.
    for (const t of tanks) {
      expect(Math.hypot(t.x - c[0], t.z - c[2])).toBeGreaterThan(SHIELD_RADIUS);
      expect(Math.hypot(t.x - c[0], t.z - c[2])).toBeLessThan(SHIELD_RADIUS + 15);
    }
    expect(core.hp).toBe(BUILDINGS.core.hp);
    expect(outside.hp).toBe(UNITS.hauler.hp);
    expect(shown).toBeGreaterThan(0);
    // A shell of b's coming down on the Core bursts on the shield.
    sim.blast([c[0], 1, c[2]], 5, 500, b.slot, { air: false, ground: true, wear: 1 });
    expect(core.hp).toBe(BUILDINGS.core.hp);
    expect(sim.happened.shields.length).toBeGreaterThan(0);
    // Ten minutes on: down, and the Tanks (sent in again: they had stopped at its edge) get in.
    run(SHIELD_TIME);
    expect(a.shield).toBeNull();
    sim.command(b.slot, tanks.map((t) => t.id), { k: "attack", tk: T_BUILDING, id: core.id });
    run(30);
    expect(core.hp).toBeLessThan(BUILDINGS.core.hp);
  }, 60_000);

  it("its shield is kept in a snapshot", () => {
    const { sim, general, build } = setup();
    const a = general("pa", 0);
    const again = new Sim(build, world, fakeHost());
    expect(again.restore(JSON.parse(JSON.stringify(sim.snapshot())))).toBe(true);
    expect(again.generals[a.slot]!.shield).toEqual(a.shield);
  });
});

describe("at full size", () => {
  it("1,700 units fighting take a few milliseconds a step", () => {
    const { sim } = setup();
    sim.fill();
    const gens = sim.generals.map((g) => g!);
    const kinds = ["trooper", "trooper", "trooper", "tank", "scout", "gunship", "artillery", "missile"] as const;
    for (const g of gens) {
      const s = STARTS[g.start]!;
      const ids: number[] = [];
      for (let i = 0; i < 205 && sim.units.length < 1700; i++) {
        const u = sim.addUnit(kinds[i % kinds.length]!, g.slot, s.spawn[0] + (i % 15) * 3 - 20, s.spawn[1] + Math.floor(i / 15) * 3 - 20);
        ids.push(u.id);
      }
      // Everyone to the middle.
      sim.command(g.slot, ids, { k: "amove", x: (g.slot - 4) * 6, z: (g.slot % 3) * 6, l: 0 });
    }
    expect(sim.units.length).toBeGreaterThan(1600);
    const times: number[] = [];
    for (let i = 0; i < 900; i++) {
      const at = performance.now();
      sim.tick();
      times.push(performance.now() - at);
      if (i % 50 === 0) sim.happened = emptyHappened();
    }
    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const p95 = times[Math.floor(times.length * 0.95)]!;
    console.log(`1,700 units: mean ${mean.toFixed(2)} ms a step, p95 ${p95.toFixed(2)} ms, worst ${times[times.length - 1]!.toFixed(1)} ms; ${sim.units.length} left`);
    // A step is 100 ms of game: it must take a small part of that.
    expect(mean).toBeLessThan(25);
    expect(p95).toBeLessThan(60);
    // They met and fought.
    expect(sim.units.length).toBeLessThan(1650);
  }, 120_000);
});
