import { CELL, LEVEL } from "../../../game/constants";
import { gridBox, type Piece, type PieceSpec } from "../../../game/pieces";
import type { PageGame, RowTile, WorldFeature } from "../../pageDoors";
import {
  COMPUTER,
  buildingBox,
  BUILDING_KINDS,
  BUILDINGS,
  EMP,
  GUARD_RADIUS,
  HIGH_GROUND,
  MAKES,
  PIECE_COST,
  UNIT_KINDS,
  UNITS,
  UPGRADE_COST,
  UPGRADE_KEYS,
  UPGRADE_LEVELS,
  UPGRADE_TIME,
  UPGRADES,
  upkeep,
  type BuildingKind,
  type UnitKind,
  CORE_STAYS,
} from "../kit";
import { ARMY_COLOR_NAMES, ARMY_COLORS, BUILD_REACH, generalSight } from "../sim";
import type { ToPage, ToServer, WireGeneral, WireSpot, WireTarget } from "../wire";
import type { WarMode } from "../../../net/places";
import { HALF_CELLS } from "../world";
import { ArmyView, type SeenBuilding, type SeenField, type SeenUnit } from "./army";
import { ICONS } from "./icons";
import { Panel, type MapDot } from "./panel";
import { Sight } from "./sight";

/**
 * Commanding, from the ground. The general keeps the view every world has and
 * gives StarCraft's orders with the crosshair: a click on a unit selects it,
 * a right click sends what is selected (to move, to attack what was clicked,
 * to gather, to rally), and the keys are StarCraft's wherever they do not
 * clash with the keys every world shares (so attack is F and stop is X: A and
 * S walk the general).
 *
 * What the keys mean depends on what is selected, as in StarCraft:
 * nothing (the building keys of every world), units (orders), or a building
 * (what it makes). Whatever they mean now is shown on the row, in the same
 * boxes the pieces are picked from: the Command tile opens the general's own
 * menu there, and a selection puts its orders there.
 *
 * The land is never dark, but an enemy is known of only while it is in sight.
 * What was seen and is no longer in sight stays on the map as a report, where
 * it was last seen, fading with age, until that ground is looked at again.
 */

type Pending = "move" | "amove" | "patrol" | "unload" | "emp" | "rally";
/** A menu on the row: the general's own (what the Command tile opens), the eight armies to serve, or the buildings (basic, advanced). */
type Menu = "army" | "sel" | 0 | 1;
/** (`from`: a patrol's first end, once it has been clicked.) */
type Mode = null | { k: "target"; what: Pending; from?: WireSpot } | { k: "menu"; page: Menu } | { k: "place"; kind: BuildingKind };
/** An enemy unit seen and no longer in sight: where it was, and when. */
interface Report { x: number; z: number; owner: number; kind: UnitKind; at: number; lookedAt: number }
type Picked = { k: "unit"; u: SeenUnit } | { k: "building"; b: SeenBuilding } | { k: "field"; f: SeenField } | { k: "general"; slot: number } | null;

const HALF = HALF_CELLS * CELL;
const PENDING_TEXT: Record<Pending, string> = {
  move: "Move: click where",
  amove: "Attack: click where, or on what",
  patrol: "Patrol: click one end",
  unload: "Unload: click where",
  emp: "EMP: click where",
  rally: "Rally point: click where",
};
/** What an order waiting for its click asks for. */
const pendingText = (m: { what: Pending; from?: WireSpot }) => (m.what === "patrol" && m.from ? "Patrol: click the other end" : PENDING_TEXT[m.what]);
/**
 * The keys that pick a piece in every world. With something selected or a
 * menu open, one that means nothing there lets go of it and picks that piece,
 * so the way back to building is the key the builder already knows.
 */
/** The pieces' keys that pick one from a menu or a selection: walls, floors and ramps (F and X, the floor's and the ramp's letters, are orders there; with nothing selected they pick those pieces as everywhere). */
type PieceTool = "wall" | "floor" | "ramp";
const PIECE_KEYS: Record<string, PieceTool> = { KeyZ: "wall", F1: "wall", F2: "floor", F3: "ramp" };
/** How near the unit clicked twice the others of its kind are, to be selected with it, m. */
const TWICE_NEAR = 100;
/** The keys that pick one kind out of the army once the whole of it is selected (R): letters no order has, so an order can follow at once. */
const SELECT_KEYS: Partial<Record<UnitKind, string>> = { trooper: "T", scout: "O", tank: "K", artillery: "Y", missile: "N", gunship: "G", transport: "U", emp: "L", titan: "I" };
/** What a kind is called where there is little room (the row with all of them on it). */
const SHORT: Partial<Record<UnitKind, string>> = { scout: "Scout", artillery: "Artillery", missile: "Missile", gunship: "Gunship", transport: "Transport", emp: "EMP", titan: "Titan" };
/** What a bystander wears. */
const BYSTANDER_GREY = "#9aa0a6";
/** After an order's click, another this soon is the same click (ms): it neither selects nor lets go of anything. */
const SAME_CLICK = 220;
/** A report is as faint as it gets after this long, ms (it is never dropped for its age: only when the spot is seen again). */
const REPORT_FADES_MS = 5 * 60_000;
/** The orders: their keys (the one on the tile first, under the left hand with W A S D; StarCraft's letters work as well), and their names. */
const ORDER_KEYS: [readonly string[], string, Pending | "stop" | "hold", string][] = [
  [["KeyF"], "F", "amove", "Attack"],
  [["KeyX"], "X", "stop", "Stop"],
  [["KeyC", "KeyH"], "C", "hold", "Hold"],
  [["KeyV", "KeyP"], "V", "patrol", "Patrol"],
  [["KeyE"], "E", "emp", "EMP"],
  [["KeyE"], "E", "unload", "Unload"],
  [["KeyM"], "M", "move", "Move"],
];

export function startCommand(game: PageGame): WorldFeature & Record<string, unknown> {
  const army = new ArmyView(game);
  const sight = new Sight();
  const panel = new Panel();
  panel.badge = (html) => game.badge(html);
  const reports = new Map<number, Report>();
  /** Who is dressed in an army's colour now (see `PageGame.wear`). */
  let wearing = new Set<string>();

  /** Who this player is here: a general's slot, or -1 (there is no place for them: they are kept out), and why. */
  let slot = -1;
  let why: "choose" | "bystander" | undefined;
  /** A bystander: no army, only looking round and talking. */
  const watching = () => slot < 0 && why === "bystander";
  /** The bystanders here. */
  let bystanders: string[] = [];
  /** When this player became one (the line that says so goes after a moment). */
  let watchSince = 0;
  /** When the list of armies came (what is kept for someone counts down from then). */
  let gensAt = 0;
  /** Whether a colour is kept for this player. */
  const keptForMe = (g: WireGeneral) => !!g.held && g.was === game.myId();
  let start: [number, number] | null = null;
  let placed = false;
  const myPids = new Set<string>();
  let generals: WireGeneral[] = [];
  /** A SnapWars room a player made: how its colours side (null: the public war, where pink is the computer's). */
  let warMode: WarMode | null = null;
  let bank = { l: 0, p: 0, used: 0, max: 0, up: [0, 0] as [number, number], routed: -1 };

  const selected = new Set<number>();
  const selectedBuildings = new Set<number>();
  army.selected = selected;
  army.selectedBuildings = selectedBuildings;
  /** The whole army was selected (R), or one kind of it picked since: the kinds are on the row to pick from. */
  let armyView = false;
  /** The last key was R, going through the kinds: R again is the next of them (after anything else it is everyone). */
  let cycling = false;
  /** When an order was last given by a click (see SAME_CLICK). */
  let orderedAt = -Infinity;
  const groups = new Map<number, { units: number[]; buildings: number[] }>();
  let mode: Mode = null;
  let mapOn = false;
  const cursor = { x: 0, z: 0 };
  let painting = false;
  /** A ring being drawn on the ground to select in: where it was begun (on a phone, by a tap: finished by the next). */
  let ring: { x: number; y: number; z: number; tap: boolean } | null = null;
  let tookLeft = false, tookRight = false;
  let lastClick = { id: 0, at: 0 };
  let lastDigit = { n: -1, at: 0 };
  const pings: { x: number; z: number; at: number; color: string }[] = [];
  let cardDirty = true;
  let lookAt = 0, mapAt = 0, cardAt = 0, shotAt = 0, boomAt = 0;
  let lastHint: string | null = null;
  /** What the row and the line over it last showed (for the checks that read them). */
  let shownRow: RowTile[] | null = null;
  let shownStatus: string | null = null;
  let shownHtml: string | null = null;
  /** Frames left in which a general who has just arrived is turned to face their base. */
  let faceHome = 0;
  /** What a hint says, without its markup. */
  const plain = (html: string | null) => (html ?? "").replace(/<[^>]+>/g, "");

  const general = (s: number) => generals.find((g) => g.slot === s);
  /** How many colours a person may command: seven (pink is the computer's), or in a room a player made all eight. Bystander is the next number. */
  const colours = () => (warMode ? 8 : 7);
  const bystanderKey = () => String(colours() + 1);
  /** Mine: what I command (select, order, build with). */
  const mine = (owner: number) => slot >= 0 && owner === slot;
  /** On my side: mine, or (in a room of teams) a teammate's. Never shot at; seen with; not reported when it goes out of sight. */
  const friend = (owner: number) => {
    if (mine(owner)) return true;
    const me = general(slot)?.team, them = general(owner)?.team;
    return slot >= 0 && me !== undefined && me === them;
  };
  army.colorOf = (owner) => general(owner)?.color ?? "#8a8f98";
  army.inSight = (x, z) => sight.sees(x, z);
  // An enemy that goes out of sight stays on the map where it was last seen.
  army.onUnseen = (u) => {
    if (friend(u.owner)) return;
    reports.set(u.id, { x: u.x, z: u.z, owner: u.owner, kind: u.kind, at: performance.now(), lookedAt: 0 });
    if (reports.size > 2500) reports.delete(reports.keys().next().value as number);
  };

  const send = (msg: ToServer) => game.send(msg);
  /**
   * Shift: an order after the one before, one more to the selection, five at once. Not while walking: there Shift is
   * running, and an order given on the run is meant now (it used to wait behind the last one, and look ignored).
   */
  const walking = () => ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].some((k) => game.held(k));
  const shift = () => (game.held("ShiftLeft") || game.held("ShiftRight")) && !walking();
  /** Says, under the crosshair, what was just ordered (a tick to the ear too), or why it was not. */
  const said = (text: string, kind: "go" | "attack" | "no") => {
    if (game.touch) return;
    panel.said(text, kind);
    if (kind === "no") game.play("deny");
    else if (kind === "attack") game.sound.tone("square", 520, 390, 0.07, 0.05);
    else game.sound.tone("triangle", 620, 760, 0.07, 0.09);
  };
  const NOWHERE = "Aim lower: at the ground";
  const setMode = (next: Mode) => {
    // Any menu, building or order of the army's puts away the piece (or Remove) in hand, so a click or key meant for
    // the menu never builds or takes down (the user, 2026-11-27: V while placing a building picked Remove, and a click
    // took a building down). A piece's key picks it up again.
    if (next) game.putAway();
    mode = next;
    cardDirty = true;
  };
  const deselect = () => {
    armyView = false;
    selected.clear();
    selectedBuildings.clear();
    cardDirty = true;
  };

  // ── What the crosshair is on ───────────────────────────────────────────

  /** The spot under the crosshair, on the ground or anything solid. */
  const aimSpot = (): WireSpot | null => game.aim(600);

  /** Phones: what is being picked was tapped with a finger. */
  let tapping = false;
  /** What the crosshair is on: the nearest unit along it, else the building, field or general at the spot it lands on. */
  function pick(): Picked {
    const { from, dir } = game.sight();
    const spot = aimSpot();
    const reach = spot ? Math.hypot(spot[0] - from[0], spot[1] - from[1], spot[2] - from[2]) + 1.5 : 600;
    let best: Picked = null, bestAlong = reach;
    for (const u of army.units.values()) {
      // (A Hauler of this army's is never picked: it works by itself, and is not to be selected or ordered.)
      if (u.kind === "hauler" && mine(u.owner)) continue;
      const def = UNITS[u.kind];
      const cx = u.x - from[0], cy = u.y + def.height * 0.5 - from[1], cz = u.z - from[2];
      const along = cx * dir[0] + cy * dir[1] + cz * dir[2];
      if (along < 0.5 || along > bestAlong) continue;
      const off = Math.hypot(cx - dir[0] * along, cy - dir[1] * along, cz - dir[2] * along);
      // Generous far away: a Trooper at 150 m is a few pixels.
      // (And for a finger, more so.)
      if (off > Math.max(def.radius * 1.15, def.height * 0.6, along * (tapping ? 0.035 : 0.013))) continue;
      best = { k: "unit", u };
      bestAlong = along;
    }
    if (best) return best;
    for (const o of game.others()) {
      const g = generals.find((x) => x.pids.includes(o.id));
      if (!g || !o.position || !sight.sees(o.position[0], o.position[2])) continue;
      const cx = o.position[0] - from[0], cy = o.position[1] - from[1], cz = o.position[2] - from[2];
      const along = cx * dir[0] + cy * dir[1] + cz * dir[2];
      if (along < 0.5 || along > reach) continue;
      if (Math.hypot(cx - dir[0] * along, cy - dir[1] * along, cz - dir[2] * along) < Math.max(1, along * 0.012)) return { k: "general", slot: g.slot };
    }
    if (!spot) return null;
    // On a building as it is drawn (a wall built on the ground by its foot is not a click on it).
    for (const b of army.buildings.values()) {
      const [x0, y0, z0, x1, y1, z1] = buildingBox(b.kind, b.x, b.z, b.l ?? 0);
      if (spot[0] > x0 - 0.6 && spot[0] < x1 + 0.6 && spot[2] > z0 - 0.6 && spot[2] < z1 + 0.6 && spot[1] < y1 + 1.5 && spot[1] > y0 - 0.5) return { k: "building", b };
    }
    if (spot[1] < 3) {
      for (const f of army.fields.values()) if (Math.abs(spot[0] - (f.cx + 0.5) * CELL) < CELL * 0.75 && Math.abs(spot[2] - (f.cz + 0.5) * CELL) < CELL * 0.75) return { k: "field", f };
    }
    return null;
  }

  // ── Selecting ──────────────────────────────────────────────────────────

  function selectUnits(ids: Iterable<number>, add: boolean, kinds = false): void {
    armyView = kinds;
    if (!add) selected.clear();
    selectedBuildings.clear();
    // (Never a Hauler: they work by themselves.)
    for (const id of ids) if (army.units.get(id)?.kind !== "hauler") selected.add(id);
    cardDirty = true;
  }

  /** How wide the ring being drawn is now: from where it was begun to where the crosshair is (0 off the ground). */
  function ringRadius(): number {
    const at = aimSpot();
    return ring && at ? Math.hypot(at[0] - ring.x, at[2] - ring.z) : 0;
  }

  /** The ring is let go of: every unit inside it selected (one too small to be a ring: a click, letting go of the selection). */
  function finishRing(): void {
    const r = ringRadius(), was = ring;
    ring = null;
    if (!was) return;
    if (r < 2) {
      // (Units stay selected on a computer: a click meant for something else never loses an army. Backspace lets go of it.)
      if (!shift() && (game.touch || selected.size === 0)) deselect();
      return;
    }
    selectInRing(was.x, was.z, r);
  }

  /** A ring of dots on the ground for this frame (one torus that wide would be drawn thick). */
  function dotted(x: number, y: number, z: number, r: number, color: readonly [number, number, number]): void {
    if (r < 3.5) return army.mark(x, y, z, r, color);
    const n = Math.max(18, Math.min(96, Math.round(r * 2.2)));
    for (let i = 0; i < n; i++) army.mark(x + Math.sin((i / n) * Math.PI * 2) * r, y, z + Math.cos((i / n) * Math.PI * 2) * r, 0.32, color);
  }

  /** How much room the selected units take round the spot they are sent to, m (as the server works it out: Sim.command). */
  function spreadOf(): number {
    let area = 0;
    for (const id of selected) {
      const u = army.units.get(id);
      if (u) area += (UNITS[u.kind].radius * 2 + 0.8) ** 2;
    }
    return 1 + Math.sqrt(area / Math.PI);
  }

  /** What an order would be given at, under the crosshair, ringed this frame: the enemy aimed at, or the ground and how wide they spread there. */
  function aimRing(): void {
    const what = mode?.k === "target" ? mode.what : null;
    if (what === "rally") return;
    const color: Record<string, readonly [number, number, number]> = { move: [0.5, 1, 0.5], amove: [1, 0.4, 0.3], patrol: [0.45, 0.75, 1], unload: [0.6, 0.8, 1], emp: [0.5, 0.9, 1] };
    // On an enemy (a right click, or Attack): that one, ringed.
    if (what === null || what === "amove") {
      const p = pick();
      if (p?.k === "unit" && !friend(p.u.owner)) return army.mark(p.u.x, p.u.y, p.u.z, UNITS[p.u.kind].radius + 0.9, [1, 0.3, 0.25]);
      if (p?.k === "building" && !friend(p.b.o)) {
        const half = (BUILDINGS[p.b.kind].size * CELL) / 2;
        return dotted(p.b.x * CELL + half, 0, p.b.z * CELL + half, half + 1.5, [1, 0.3, 0.25]);
      }
      // On another army's wall (or floor): that piece, outlined, to be shot down.
      const piece = enemyPiece(aimSpot());
      if (piece) return outline(piece, [1, 0.3, 0.25]);
    }
    const spot = aimSpot();
    if (!spot) return;
    dotted(spot[0], spot[1], spot[2], what === "emp" ? EMP.radius : spreadOf(), color[what ?? "move"]!);
  }

  /** This army's units, wherever they are (not its Haulers), of a kind or all. */
  function myUnits(kind?: UnitKind): SeenUnit[] {
    return [...army.units.values()].filter((u) => mine(u.owner) && u.kind !== "hauler" && (!kind || u.kind === kind));
  }

  /** Every unit of the army, wherever it is. */
  function selectArmy(): void {
    const ids = myUnits().map((u) => u.id);
    if (ids.length === 0) return void (game.touch ? game.toast("You have no army yet") : said("No army yet: build a Foundry", "no"));
    selectUnits(ids, false, !game.touch);
    game.play("select");
  }

  /** Of the army, the kind selected and no other (all of it: null), as the row shows it. */
  function kindPicked(): UnitKind | "all" | null {
    const kinds = new Set([...selected].flatMap((id) => army.units.get(id)?.kind ?? []));
    if (selected.size === myUnits().length) return "all";
    const only = kinds.size === 1 ? [...kinds][0]! : null;
    return only && selected.size === myUnits(only).length ? only : null;
  }

  /** R: the whole army. Again, the kinds of it one after another, and round to the whole of it. */
  function armyKey(): void {
    const kinds = kindsOf().map(([k]) => k), at = armyView && (cycling || kindPicked() === "all") ? kindPicked() : null;
    const next = at === null || kinds.length < 2 ? undefined : at === "all" ? kinds[0] : kinds[kinds.indexOf(at) + 1];
    game.putAway();
    if (next) selectKind(next, false);
    else selectArmy();
    cycling = true;
  }

  // ── What makes units ───────────────────────────────────────────────────

  /** The kinds of building Q goes through: what makes units, those used most first, then the Armory. */
  const WORKS: readonly BuildingKind[] = ["foundry", "skyport", "titanbay", "core", "armory"];
  const PLURAL: Partial<Record<BuildingKind, string>> = { foundry: "Foundries", armory: "Armories" };
  const plural = (kind: BuildingKind) => PLURAL[kind] ?? `${BUILDINGS[kind].label}s`;
  /** Every building of a kind this army has, finished. */
  const worksOf = (kind: BuildingKind) => [...army.buildings.values()].filter((b) => mine(b.o) && b.kind === kind && b.d === 0);
  /** What Q would select now: after the kind that is selected, the next one there is. */
  function nextWorks(): BuildingKind | null {
    const kinds = WORKS.filter((k) => worksOf(k).length > 0);
    const now = new Set([...selectedBuildings].flatMap((id) => army.buildings.get(id)?.kind ?? []));
    const at = now.size === 1 ? kinds.indexOf([...now][0]!) : -1;
    // (Not all of that kind yet, one clicked say: all of them first.)
    if (at >= 0 && worksOf(kinds[at]!).length > selectedBuildings.size) return kinds[at]!;
    return kinds[(at + 1) % Math.max(1, kinds.length)] ?? null;
  }
  /** Q: every Foundry; again, every Skyport, every Titan bay, and so on round. */
  function worksKey(): void {
    const kind = nextWorks();
    if (!kind) return said("Nothing to make units at", "no");
    game.putAway();
    armyView = false;
    selected.clear();
    selectedBuildings.clear();
    for (const b of worksOf(kind)) selectedBuildings.add(b.i);
    cardDirty = true;
    game.play("select");
  }

  /** The kinds of unit the army has, with how many of each, in the order the units are listed. */
  function kindsOf(): [UnitKind, number][] {
    const n = new Map<UnitKind, number>();
    for (const u of myUnits()) n.set(u.kind, (n.get(u.kind) ?? 0) + 1);
    return (Object.keys(UNITS) as UnitKind[]).filter((k) => n.has(k)).map((k) => [k, n.get(k)!]);
  }

  /** Every unit of a kind, wherever it is (Shift: added to what is selected). */
  function selectKind(kind: UnitKind, add = shift()): void {
    const ids = myUnits(kind).map((u) => u.id);
    if (ids.length === 0) return game.toast(`You have no ${UNITS[kind].label}s`);
    selectUnits(ids, add, armyView && !game.touch);
    game.play("select");
  }

  /** Every unit of this army's in a ring on the ground (not its Haulers). */
  function selectInRing(cx: number, cz: number, r: number): void {
    const ids = [...army.units.values()].filter((u) => mine(u.owner) && u.kind !== "hauler" && Math.hypot(u.x - cx, u.z - cz) <= r + UNITS[u.kind].radius).map((u) => u.id);
    if (ids.length === 0) {
      if (!shift() && (game.touch || selected.size === 0)) deselect();
      return;
    }
    selectUnits(ids, shift());
    game.play("select");
  }

  function faceSpot(x: number, z: number): void {
    const p = game.player.position;
    if (Math.hypot(x - p.x, z - p.z) > 2) game.face(Math.atan2(x - p.x, z - p.z));
    pings.push({ x, z, at: performance.now(), color: "#ffffff" });
  }

  function saveGroup(n: number): void {
    if (selected.size === 0 && selectedBuildings.size === 0) return;
    groups.set(n, { units: [...selected], buildings: [...selectedBuildings] });
    game.toast(`Group ${n} saved`, 1200);
  }

  function recallGroup(n: number): void {
    const g = groups.get(n);
    const now = performance.now();
    const units = g ? g.units.filter((id) => army.units.has(id)) : [];
    const buildings = g ? g.buildings.filter((id) => army.buildings.has(id)) : [];
    if (units.length === 0 && buildings.length === 0) return game.toast(`Group ${n} is empty: Shift + ${n} saves what is selected`, 2200);
    armyView = false;
    selected.clear();
    selectedBuildings.clear();
    for (const id of units) selected.add(id);
    for (const id of buildings) selectedBuildings.add(id);
    cardDirty = true;
    // Twice: the view turns to face them.
    if (lastDigit.n === n && now - lastDigit.at < 450) {
      let x = 0, z = 0, c = 0;
      for (const id of units) {
        const u = army.units.get(id)!;
        x += u.x;
        z += u.z;
        c++;
      }
      for (const id of buildings) {
        const b = army.buildings.get(id)!;
        x += (b.x + BUILDINGS[b.kind].size / 2) * CELL;
        z += (b.z + BUILDINGS[b.kind].size / 2) * CELL;
        c++;
      }
      faceSpot(x / c, z / c);
    }
    lastDigit = { n, at: now };
    game.play("select");
  }

  /** A click on something of this general's: selected (with Shift, added or taken out; twice on a unit, all of its kind nearby). */
  function clickOn(p: Picked): boolean {
    const now = performance.now();
    if (p?.k === "unit" && mine(p.u.owner)) {
      const twice = lastClick.id === p.u.id && now - lastClick.at < 380;
      lastClick = { id: p.u.id, at: now };
      if (twice) {
        const near = [...army.units.values()].filter((u) => mine(u.owner) && u.kind === p.u.kind && Math.hypot(u.x - p.u.x, u.z - p.u.z) <= TWICE_NEAR);
        selectUnits(near.map((u) => u.id), shift());
      } else if (shift() && selected.has(p.u.id)) {
        selected.delete(p.u.id);
        cardDirty = true;
      } else selectUnits([p.u.id], shift());
      painting = true;
      game.play("select");
      return true;
    }
    if (p?.k === "building" && mine(p.b.o)) {
      const twice = lastClick.id === -p.b.i && now - lastClick.at < 380;
      lastClick = { id: -p.b.i, at: now };
      if (!shift()) selectedBuildings.clear();
      armyView = false;
      selected.clear();
      if (twice) for (const b of army.buildings.values()) if (mine(b.o) && b.kind === p.b.kind) selectedBuildings.add(b.i);
      selectedBuildings.add(p.b.i);
      cardDirty = true;
      game.play("select");
      return true;
    }
    return false;
  }

  // ── Orders ─────────────────────────────────────────────────────────────

  function mark(spot: WireSpot, color: [number, number, number]): void {
    army.ping(spot[0], spot[1], spot[2], color, performance.now());
    pings.push({ x: spot[0], z: spot[2], at: performance.now(), color: `rgb(${color.map((c) => Math.round(c * 255)).join(",")})` });
  }

  const ORDER_WORD: Record<Pending | "stop" | "hold", string> = { move: "Move", amove: "Attack", patrol: "Patrol", unload: "Unload", emp: "EMP", rally: "Rally", stop: "Stop", hold: "Hold" };
  /** What was ordered, and how many it went to. */
  const told = (word: string, n: number, queue: boolean, attack = false) => {
    orderedAt = performance.now();
    said(`${queue ? "Then " : ""}${word} · ${n}`, attack ? "attack" : "go");
  };
  /** True when the order was given. */
  function order(k: Pending | "stop" | "hold", spot: WireSpot | null, queue: boolean): boolean {
    const ids = [...selected];
    if (ids.length === 0) return false;
    if (k === "stop" || k === "hold") {
      send({ m: "order", ids, k, q: queue });
      told(ORDER_WORD[k], ids.length, queue);
      return true;
    }
    if (!spot) {
      if (game.touch) game.toast("Aim at the ground");
      else said(NOWHERE, "no");
      return false;
    }
    if (k === "rally") return false;
    send({ m: "order", ids, k, at: spot, q: queue });
    told(ORDER_WORD[k], ids.length, queue, k === "amove");
    mark(spot, k === "amove" ? [1, 0.4, 0.3] : k === "emp" ? [0.5, 0.9, 1] : [0.5, 1, 0.5]);
    return true;
  }

  /**
   * Patrol takes two clicks, one for each end: the first is kept (and marked) until the second. True once both are in
   * and the order is sent; they go to the first end, then back and forth.
   */
  function patrol(spot: WireSpot | null, queue: boolean): boolean {
    if (!spot) {
      if (game.touch) game.toast("Aim at the ground");
      else said(NOWHERE, "no");
      return false;
    }
    const first = mode?.k === "target" ? mode.from : undefined;
    if (!first) {
      setMode({ k: "target", what: "patrol", from: spot });
      mark(spot, [0.5, 1, 0.5]);
      return false;
    }
    const ids = [...selected];
    if (ids.length > 0) {
      send({ m: "order", ids, k: "patrol", at: first, back: spot, q: queue });
      told("Patrol", ids.length, queue);
    }
    mark(spot, [0.5, 1, 0.5]);
    return true;
  }

  /** A right click with units selected: what it means depends on what it is on. */
  function smartOrder(): void {
    const p = pick();
    const spot = aimSpot();
    const queue = shift();
    const ids = [...selected];
    const attack = (on: WireTarget, at: WireSpot | null) => {
      send({ m: "order", ids, k: "attack", on, q: queue });
      told("Attack", ids.length, queue, true);
      if (at) mark(at, [1, 0.3, 0.25]);
    };
    if (p?.k === "unit" && !friend(p.u.owner)) return attack([1, p.u.id], [p.u.x, p.u.y, p.u.z]);
    if (p?.k === "building" && !friend(p.b.o)) return attack([2, p.b.i], spot);
    if (p?.k === "unit" && p.u.kind === "transport" && mine(p.u.owner) && !selected.has(p.u.id)) {
      send({ m: "order", ids, k: "load", into: p.u.id, q: queue });
      told("Get in", ids.length, queue);
      return mark([p.u.x, 0, p.u.z], [0.6, 0.8, 1]);
    }
    // An enemy's wall or floor: shot down.
    const piece = enemyPiece(spot);
    if (piece) return attack([4, piece.id], spot);
    order("move", spot, queue);
  }

  /** A piece of another army's that a spot is on (a wall or floor to shoot down), or null. */
  function enemyPiece(spot: WireSpot | null): Piece | null {
    if (!spot || spot[1] <= 0.3) return null;
    const piece = pieceAt(spot);
    if (!piece || myPids.has(ownerPid(piece.id)) || ownerPid(piece.id) === game.myId()) return null;
    // (A teammate's wall is not to be shot down.)
    const whose = generals.find((g) => g.pids.includes(ownerPid(piece.id)));
    return whose && friend(whose.slot) ? null : piece;
  }

  /** A piece outlined in dots for this frame (the wall or floor an order would shoot down). */
  function outline(piece: Piece, color: readonly [number, number, number]): void {
    const [x0, y0, z0, x1, y1, z1] = gridBox(piece);
    const ax = x0 * CELL, az = z0 * CELL, bx = x1 * CELL, bz = z1 * CELL, low = y0 * LEVEL, high = Math.max(y1, y0 + 0.1) * LEVEL;
    const run = (fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) => {
      const n = Math.max(2, Math.round(Math.hypot(tx - fx, ty - fy, tz - fz) / 0.6));
      for (let i = 0; i <= n; i++) army.mark(fx + ((tx - fx) * i) / n, fy + ((ty - fy) * i) / n - 0.14, fz + ((tz - fz) * i) / n, 0.22, color);
    };
    // Its long edges, top and bottom, and its ends: along whichever way it runs.
    const long = bx - ax >= bz - az;
    const [p0, p1] = long ? [[ax, (az + bz) / 2], [bx, (az + bz) / 2]] : [[(ax + bx) / 2, az], [(ax + bx) / 2, bz]];
    for (const y of [low + 0.05, high]) run(p0[0]!, y, p0[1]!, p1[0]!, y, p1[1]!);
    for (const p of [p0, p1]) run(p[0]!, low, p[1]!, p[0]!, high, p[1]!);
  }

  /** The built piece a spot is on, if any. */
  function pieceAt(spot: WireSpot): Piece | null {
    let best: Piece | null = null, bestD = 0.8;
    for (const p of game.build.near(spot[0], spot[1], spot[2])) {
      const [x0, y0, z0, x1, y1, z1] = gridBox(p);
      const dx = Math.max(x0 * CELL - spot[0], 0, spot[0] - x1 * CELL), dy = Math.max(y0 * LEVEL - spot[1], 0, spot[1] - Math.max(y1, y0 + 0.1) * LEVEL), dz = Math.max(z0 * CELL - spot[2], 0, spot[2] - z1 * CELL);
      const d = Math.hypot(dx, dy, dz);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }
  const ownerPid = (pieceId: string) => pieceId.slice(0, Math.max(0, pieceId.lastIndexOf("-")));

  // ── Buildings: where they go, what they make ───────────────────────────

  /**
   * The cell a building of this kind would go at, from the spot under the crosshair, and why it cannot (or ""). A
   * turret aimed onto a floor goes up on it (`l`, the floor's storey); everything else stands on the ground.
   */
  function placing(kind: BuildingKind): { cx: number; cz: number; l: number; why: string } | null {
    const spot = aimSpot();
    if (!spot) return null;
    const def = BUILDINGS[kind];
    const cx = Math.round(spot[0] / CELL - def.size / 2), cz = Math.round(spot[2] / CELL - def.size / 2);
    const up = Math.round(spot[1] / LEVEL);
    const l = def.nearCore && spot[1] > LEVEL * 0.5 && game.build.occupant({ type: "floor", x: cx, y: up, z: cz, rot: 0 })?.type === "floor" ? up : 0;
    return { cx, cz, l, why: cannotBuild(kind, cx, cz, l) };
  }

  /** As the server judges a turret going up on a floor (Sim.cannotRaise), after the price, reach and Core checks. */
  function cannotRaise(kind: BuildingKind, cx: number, cz: number, l: number): string {
    const def = BUILDINGS[kind];
    const floor = game.build.occupant({ type: "floor", x: cx, y: l, z: cz, rot: 0 });
    if (!floor || floor.type !== "floor") return "A turret goes up on a floor";
    const whose = generals.find((g) => g.pids.includes(ownerPid(floor.id)));
    if (whose && !friend(whose.slot)) return "That floor is another army's";
    for (const b of army.buildings.values()) if (b.x === cx && b.z === cz && (b.l ?? 0) > 0 && (b.l ?? 0) <= l && (b.l ?? 0) + Math.ceil(BUILDINGS[b.kind].height / LEVEL) > l) return "Something is in the way";
    for (let y = l + 1; y < l + Math.ceil(def.height / LEVEL); y++) {
      if (game.build.occupant({ type: "floor", x: cx, y, z: cz, rot: 0 }) || game.build.occupant({ type: "ramp", x: cx, y, z: cz, rot: 0 })) return "Something is built there";
    }
    const x0 = cx * CELL - 0.45, z0 = cz * CELL - 0.45, x1 = (cx + 1) * CELL + 0.45, z1 = (cz + 1) * CELL + 0.45, y0 = l * LEVEL - 0.5;
    const on = (at: readonly [number, number, number] | null) => !!at && at[0] > x0 && at[0] < x1 && at[2] > z0 && at[2] < z1 && at[1] > y0 && at[1] < y0 + def.height + 1;
    const p = game.player.position;
    if (on([p.x, p.y, p.z])) return "You are standing there";
    if (game.others().some((o) => generals.some((g) => g.pids.includes(o.id)) && !!o.position && sight.sees(o.position[0], o.position[2]) && on(o.position))) return "A general is standing there";
    return "";
  }

  function cannotBuild(kind: BuildingKind, cx: number, cz: number, l = 0): string {
    const def = BUILDINGS[kind];
    const free = kind === "core" && bank.routed === 0;
    if (!free) {
      for (const need of def.needs ?? []) if (![...army.buildings.values()].some((b) => mine(b.o) && b.kind === need && b.d === 0)) return `Needs ${BUILDINGS[need].label} first`;
      if (bank.l < def.lithium) return "Not enough lithium";
      if (bank.p < def.plasma) return "Not enough plasma";
    }
    const p = game.player.position;
    if (Math.hypot(p.x - (cx + def.size / 2) * CELL, p.z - (cz + def.size / 2) * CELL) > BUILD_REACH + (def.size * CELL) / 2) return "Too far away: go closer";
    if (Math.abs(cx) > HALF_CELLS - def.size - 1 || Math.abs(cz) > HALF_CELLS - def.size - 1) return "Outside the building area";
    if (def.nearCore) {
      const why = guardWhy((cx + def.size / 2) * CELL, (cz + def.size / 2) * CELL, "turret");
      if (why) return why;
    }
    if (l > 0) return cannotRaise(kind, cx, cz, l);
    if (kind === "tap") {
      const vent = [...army.fields.values()].find((f) => f.vent && f.cx === cx && f.cz === cz);
      if (!vent) return "A Tap goes on a plasma vent";
      return taken(cx, cz, true) ? "That vent already has a Tap" : "";
    }
    // As the server judges it (Sim.cannotBuild): every storey it stands up through, and nobody standing where it goes.
    const storeys = Math.ceil(def.height / LEVEL);
    for (let x = cx; x < cx + def.size; x++) {
      for (let z = cz; z < cz + def.size; z++) {
        if (taken(x, z, false)) return "Something is in the way";
        for (let y = 0; y < storeys; y++) {
          if (game.build.occupant({ type: "floor", x, y, z, rot: 0 }) || game.build.occupant({ type: "ramp", x, y, z, rot: 0 })) return "Something is built there";
          if (x > cx && game.build.occupant({ type: "wall", x, y, z, rot: 1 })) return "Something is built there";
          if (z > cz && game.build.occupant({ type: "wall", x, y, z, rot: 0 })) return "Something is built there";
        }
      }
    }
    const x0 = cx * CELL - 0.45, z0 = cz * CELL - 0.45, x1 = (cx + def.size) * CELL + 0.45, z1 = (cz + def.size) * CELL + 0.45;
    const on = (at: readonly [number, number, number] | null) => !!at && at[0] > x0 && at[0] < x1 && at[2] > z0 && at[2] < z1 && at[1] < def.height + 1;
    if (on([p.x, p.y, p.z])) return "You are standing there";
    // (Another general out of sight is not given away: the server refuses that one, and says why.)
    if (game.others().some((o) => generals.some((g) => g.pids.includes(o.id)) && !!o.position && sight.sees(o.position[0], o.position[2]) && on(o.position))) return "A general is standing there";
    return "";
  }

  /** Whether a ground cell is taken by a building (or, unless `buildingsOnly`, a field). */
  function taken(x: number, z: number, buildingsOnly: boolean): boolean {
    for (const b of army.buildings.values()) {
      const s = BUILDINGS[b.kind].size;
      if (!b.l && x >= b.x && x < b.x + s && z >= b.z && z < b.z + s) return true;
    }
    if (buildingsOnly) return false;
    for (const f of army.fields.values()) if (f.cx === x && f.cz === z) return true;
    return false;
  }

  /** This army's finished Cores: where each stands (m). */
  function myCores(): [number, number][] {
    const size = BUILDINGS.core.size * CELL;
    return [...army.buildings.values()].filter((b) => mine(b.o) && b.kind === "core" && b.d === 0).map((b) => [b.x * CELL + size / 2, b.z * CELL + size / 2]);
  }

  /** Whether a spot is near enough one of this army's Cores for a turret (as Sim.nearCore judges it). */
  function coreNear(x: number, z: number): boolean {
    return myCores().some(([cx, cz]) => Math.hypot(cx - x, cz - z) <= GUARD_RADIUS);
  }

  /** How far from each of this army's Cores a turret or a wall may go: dotted round on the ground, this frame. */
  function guardRings(): void {
    for (const [kx, kz] of myCores()) for (let i = 0; i < 72; i++) army.mark(kx + Math.sin((i / 72) * Math.PI * 2) * GUARD_RADIUS, 0, kz + Math.cos((i / 72) * Math.PI * 2) * GUARD_RADIUS, 0.7, [0.45, 0.8, 1]);
  }

  /** Why a turret or a wall may not go at a spot (m), or "" (as Sim.guardWhy judges it). */
  function guardWhy(x: number, z: number, what: "turret" | "wall"): string {
    if (!coreNear(x, z)) return `${what === "turret" ? "A turret" : "A wall"} goes within ${GUARD_RADIUS} m of your Command Core`;
    // (Of the others' Cores, those this page has seen: the server knows them all.)
    if ([...army.buildings.values()].some((b) => !friend(b.o) && b.kind === "core" && Math.hypot((b.x + BUILDINGS.core.size / 2) * CELL - x, (b.z + BUILDINGS.core.size / 2) * CELL - z) <= GUARD_RADIUS)) return `No ${what} within ${GUARD_RADIUS} m of another army's Command Core`;
    return "";
  }
  /** Why a wall may not go there: its middle, by the Cores (floors and ramps go anywhere). */
  const wallWhy = (spec: PieceSpec) => spec.type !== "wall" ? "" : guardWhy((spec.x + (spec.rot % 2 === 1 ? 0 : 0.5)) * CELL, (spec.z + (spec.rot % 2 === 0 ? 0 : 0.5)) * CELL, "wall");

  function placeBuilding(kind: BuildingKind): void {
    const at = placing(kind);
    if (!at) return void game.toast("Aim at the ground");
    if (at.why) {
      game.toast(at.why);
      return game.play("deny");
    }
    send({ m: "build", kind, x: at.cx, z: at.cz, ...(at.l > 0 ? { l: at.l } : {}) });
    game.play("place");
    if (!shift()) setMode(null);
  }

  // ── Everything a key or a button can do ────────────────────────────────

  function act(id: string, many = false): void {
    const [what, arg] = id.split(":") as [string, string | undefined];
    switch (what) {
      case "o": {
        const k = arg as Pending | "stop" | "hold";
        if (k === "stop" || k === "hold") return void order(k, null, many);
        return setMode({ k: "target", what: k });
      }
      case "menu": {
        const page: Menu = arg === "army" ? "army" : arg === "sel" ? "sel" : arg === "1" ? 1 : 0;
        return setMode(mode?.k === "menu" && mode.page === page ? null : { k: "menu", page });
      }
      case "b":
        if (BUILDING_KINDS.includes(arg as BuildingKind)) setMode({ k: "place", kind: arg as BuildingKind });
        return;
      case "make":
        {
          // (One, or five with Shift, shared among all of them that make it: the server gives each to whichever is done soonest.)
          const ids = [...selectedBuildings].filter((b) => army.buildings.get(b)?.kind === UNITS[arg as UnitKind]?.madeAt);
          if (ids.length === 0) return;
          send({ m: "make", ids, kind: arg as UnitKind, n: many ? 5 : 1 });
          if (!game.touch) panel.said(`${UNITS[arg as UnitKind].label}${many ? " × 5" : ""}`, "go");
        }
        return;
      case "up":
        {
          // (At an Armory with nothing to do, when there is one.)
          const at = [...selectedBuildings].flatMap((b) => (army.buildings.get(b)?.kind === "armory" ? [army.buildings.get(b)!] : []));
          const free = at.find((b) => b.r === 0) ?? at[0];
          if (free) send({ m: "research", id: free.i, kind: arg as (typeof UPGRADES)[number] });
        }
        return;
      case "rally":
        // (Only for what makes fighting units: a Core's Haulers go to work by themselves.)
        if (![...selectedBuildings].some((b) => MAKES[army.buildings.get(b)?.kind ?? "core"].some((u) => u !== "hauler"))) return;
        return setMode({ k: "target", what: "rally" });
      case "cancel":
        if (selectedBuildings.size > 0) send({ m: "cancel", ids: [...selectedBuildings] });
        return;
      case "army":
        if (mode?.k === "menu") setMode(null);
        return selectArmy();
      case "works":
        if (mode?.k === "menu") setMode(null);
        return worksKey();
      case "sel":
        if (mode?.k === "menu") setMode(null);
        return selectKind(arg as UnitKind);
      case "desel":
        setMode(null);
        return deselect();
      case "map":
        if (mode?.k === "menu") setMode(null);
        return toggleMap();
      case "serve": {
        // Serve this army: on arriving, or changing sides.
        const to = Number(arg);
        if (to === slot) return setMode(null);
        const g = general(to);
        // (Not the computer's, and not somebody's.)
        if (!g || g.ai) return;
        if (!g.open && !keptForMe(g)) {
          const who = g.pids[0] ? game.others().find((o) => o.id === g.pids[0])?.name : null;
          game.play("deny");
          return game.toast(who ? `${who} has it` : "Not open yet", 1800);
        }
        // An army comes with the Full Game.
        if (!game.mayBuild()) return game.offer();
        send({ m: "serve", slot: to });
        return;
      }
      case "watch":
        if (watching()) return setMode(null);
        send({ m: "watch" });
        return;
      case "back":
        // One level up, however the row was reached: from placing a building to its page of buildings, from the advanced
        // ones to the basic, from any other menu or an order waiting for its click to what is selected, and from a
        // selection to nothing selected.
        if (mapOn) return toggleMap();
        // (Someone who serves no army yet has only the armies to choose from: there is nothing to go back to.)
        if (slot < 0 && !watching()) return;
        // (A ring being drawn is let go of first.)
        if (ring) return void (ring = null);
        if (mode?.k === "place") return setMode({ k: "menu", page: BUILDINGS[mode.kind].advanced ? 1 : 0 });
        if (mode?.k === "menu" && mode.page === 1) return setMode({ k: "menu", page: 0 });
        if (mode) return setMode(null);
        return deselect();
    }
  }

  function toggleMap(): void {
    mapOn = !mapOn;
    panel.setBig(mapOn);
    if (mapOn) {
      cursor.x = game.player.position.x;
      cursor.z = game.player.position.z;
    }
  }

  /**
   * What the row shows now in place of the pieces, and the line over it: the
   * menu that is open, or what is selected and what it can be told. Null row:
   * the pieces (nothing selected, nothing open).
   */
  /**
   * What is selected, as pictures over the row (as a building's queue is): a tile for each kind, its count on it and a
   * bar for their health (green, amber, red); no words under them (the user: "the visual is enough"). One unit: its
   * name, health and what it does.
   */
  function selectedPictures(counts: ReadonlyMap<UnitKind, number>, only: SeenUnit | undefined): string {
    const health = new Map<UnitKind, { sum: number; n: number }>();
    for (const id of selected) {
      const u = army.units.get(id);
      if (!u) continue;
      const h = health.get(u.kind) ?? { sum: 0, n: 0 };
      h.sum += u.hp;
      h.n++;
      health.set(u.kind, h);
    }
    const kinds = UNIT_KINDS.filter((k) => counts.has(k));
    const pics = kinds.map((k) => {
      const n = counts.get(k)!, h = health.get(k), hp = h ? Math.round(h.sum / h.n) : 100;
      const tone = hp > 60 ? "" : hp > 30 ? " mid" : " low";
      return `<i class="sel" title="${escapeHtml(`${n} ${UNITS[k].label}`)}"><svg viewBox="0 0 40 40" aria-hidden="true">${ICONS[k === "emp" ? "emp_unit" : k] ?? ""}</svg><em><u class="hp${tone}" style="width:${hp}%"></u></em>${n > 1 || !only ? `<b>${n}</b>` : ""}</i>`;
    });
    const title = only ? `${UNITS[only.kind].label} · ${only.hp}%` : `${selected.size} selected`;
    // (The pictures say it: no words under them, but for one unit, what it does.)
    return `<span class="mjq"><b>${escapeHtml(title)}</b><span class="q sel">${pics.join("")}</span>${only ? `<small>${escapeHtml(UNITS[only.kind].blurb)}</small>` : ""}</span>`;
  }

  function row(): { tiles: RowTile[] | null; status: string | null; html?: string } {
    const tile = (id: string, key: string, label: string, icon: string, more: Partial<RowTile> = {}): RowTile => ({ id, key, label, icon: ICONS[icon] ?? "", ...more });
    /** Who a builder is, by id. */
    const nameOf = (pid: string) => (pid === game.myId() ? "you" : (game.others().find((o) => o.id === pid)?.name ?? "taken"));
    /** Seconds a kept colour has left. */
    const heldFor = (g: WireGeneral) => Math.max(1, Math.ceil((g.held ?? 0) - (performance.now() - gensAt) / 1000));
    /** The colours, each a tile: open, or who has it, or how long it is kept for whoever left it; and, last, a bystander's grey. */
    const armies = (): RowTile[] => [
      ...[...generals]
        // (Pink is the computer's, but in a room a player made: there, every colour is a person's.)
        .filter((g) => !g.ai)
        // (In a room of teams, each team's colours side by side, the team under each.)
        .sort((a, b) => (a.team ?? 0) - (b.team ?? 0) || a.slot - b.slot)
        .map((g) => {
          const name = ARMY_COLOR_NAMES[g.slot] ?? "grey", own = g.slot === slot, theirs = keptForMe(g);
          const who = own ? "you" : g.held ? (theirs ? `back in ${heldFor(g)} s` : `opens ${heldFor(g)} s`) : g.pids[0] ? nameOf(g.pids[0]) : "open";
          // (Only a room has teams to name: in the public war every colour here is on the one side.)
          const sub = warMode && g.team !== undefined ? `Team ${g.team + 1} · ${who}` : who;
          return tile(`serve:${g.slot}`, `${g.slot + 1}`, name[0]!.toUpperCase() + name.slice(1), "", { icon: flag(g.color), sub, on: own, off: !own && !g.open && !theirs });
        }),
      tile("watch", bystanderKey(), "Bystander", "", { icon: flag(BYSTANDER_GREY), sub: watching() ? "you" : "only look", on: watching() }),
    ];
    // Not a general of any army yet: the armies, to choose from.
    const back = (label = "Back") => tile("back", "⌫", label, label === "Cancel" || label === "Deselect" ? "cancel" : "back");
    // (In a room of teams, a colour is a team too.)
    const pickWhat = warMode === "two" || warMode === "four" ? "colour and team" : "colour";
    // (The public war: everyone here is together, against the computer's pink.)
    const together = !warMode && generals.some((g) => g.team !== undefined) ? " Everyone against Pink." : "";
    const choosing = game.touch ? `Pick your ${pickWhat}!${together}` : `Pick your ${pickWhat}!${together} Press its number`;
    if (watching() && !(mode?.k === "menu" && mode.page === "army")) return { tiles: [tile("menu:army", "J", "Join an army", "army")], status: performance.now() - watchSince < 8000 ? "Bystander: look around and chat" : null };
    if (slot < 0 && why === "choose") return { tiles: armies(), status: choosing };
    if (watching()) return { tiles: [...armies(), back()], status: generals.some((g) => g.open) ? choosing : "All taken: wait here, one opens by itself" };
    if (slot < 0) return { tiles: null, status: null };
    const cost = (lithium: number, plasma: number) => (plasma > 0 ? `${lithium} · ${plasma} pl` : `${lithium}`);
    const has = (kind: BuildingKind) => [...army.buildings.values()].some((b) => mine(b.o) && b.kind === kind && b.d === 0);
    const building = (k: BuildingKind, more: Partial<RowTile> = {}) => {
      const def = BUILDINGS[k];
      const free = k === "core" && bank.routed === 0;
      const lacks = (def.needs ?? []).find((n) => !has(n));
      return tile(`b:${k}`, def.key, def.label, k, { sub: free ? "free" : lacks ? game.touch ? "locked" : `needs ${BUILDINGS[lacks].label}` : cost(def.lithium, def.plasma), off: !free && (!!lacks || bank.l < def.lithium || bank.p < def.plasma), ...more });
    };
    const routed = bank.routed >= 0 ? (bank.routed === 0 ? "Your Core is gone! Build a free one. " : `A free Core in ${bank.routed} s. `) : "";
    if (mode?.k === "place") {
      const def = BUILDINGS[mode.kind];
      if (game.touch) return { tiles: [building(mode.kind, { on: true, off: false }), back()], status: lastHint?.includes("bad") ? plain(lastHint) : `${def.label}: tap where it goes` };
      return { tiles: [building(mode.kind, { on: true, off: false }), back()], status: plain(lastHint) || `${def.label}: ${def.blurb}` };
    }
    if (mode?.k === "target") {
      const what = mode.what;
      const found = ORDER_KEYS.find(([, , k]) => k === what);
      const tiles = [found ? tile(`o:${what}`, found[1], found[3], what, { on: true }) : tile("rally", "P", "Rally point", "rally", { on: true }), back("Cancel")];
      return { tiles, status: game.touch ? "Tap where to go" : pendingText(mode) };
    }
    if (mode?.k === "menu" && mode.page === "sel") {
      // ` again: the whole army; a kind's key: every one of that kind.
      const kinds = kindsOf();
      return {
        tiles: [tile("army", "`", "Whole army", "army", { sub: `${myUnits().length}` }), ...kinds.map(([kind, n]) => tile(`sel:${kind}`, SELECT_KEYS[kind] ?? "", `${UNITS[kind].label}s`, kind === "emp" ? "emp_unit" : kind, { sub: `${n}` })), back()],
        status: game.touch ? (kinds.length ? null : "No army yet: build a Foundry") : kinds.length ? "` again: everyone" : "No army yet: build a Foundry",
      };
    }
    if (mode?.k === "menu" && mode.page === "army") {
      return { tiles: [...armies(), back()], status: game.touch ? "Tap a colour to switch" : "Press a number to switch. Your army waits a minute for you, then is gone" };
    }
    if (mode?.k === "menu") {
      const page = mode.page as 0 | 1;
      const kinds = BUILDING_KINDS.filter((k) => !!BUILDINGS[k].advanced === (page === 1));
      return {
        tiles: [...kinds.map((k) => building(k)), tile(`menu:${page === 1 ? 0 : 1}`, "V", page === 1 ? "Basic" : "Advanced", page === 1 ? "less" : "more"), back()],
        status: game.touch ? routed || null : routed || "Pick one, then click where it goes",
      };
    }
    if (selected.size > 0) {
      const counts = new Map<UnitKind, number>();
      for (const id of selected) {
        const u = army.units.get(id);
        if (u) counts.set(u.kind, (counts.get(u.kind) ?? 0) + 1);
      }
      const only = selected.size === 1 ? army.units.get([...selected][0]!) : undefined;
      const status = game.touch ? (only ? UNITS[only.kind].label : `${selected.size} selected`) : only ? `${UNITS[only.kind].label} · ${only.hp}% · ${UNITS[only.kind].blurb}` : `${selected.size} selected: ${[...counts].map(([k, n]) => `${n} ${UNITS[k].label}`).join(", ")}`;
      const given = orders();
      const tiles = given.map(([, key, k, label]) => tile(`o:${k}`, key, label, k));
      // Move comes first, on phones and on a computer (user, 2026-12-06: "have move on the desktop row with its M key. leave the right click also").
      const move = tiles.findIndex((t) => t.id === "o:move");
      if (move >= 0) tiles.unshift(...tiles.splice(move, 1));
      // (The whole army selected by its key: its kinds first, to pick one out of it.)
      if (armyView && !game.touch) {
        const picked = kindPicked(), kinds = kindsOf();
        if (kinds.length > 1) tiles.unshift(tile("army", "R", "Everyone", "army", { sub: `${myUnits().length}`, on: picked === "all" }), ...kinds.map(([kind, n]) => tile(`sel:${kind}`, SELECT_KEYS[kind] ?? "", SHORT[kind] ?? UNITS[kind].label, kind === "emp" ? "emp_unit" : kind, { sub: `${n}`, on: picked === kind })));
      }
      // (Not with a great many kinds there too: B and Backspace are known by then.)
      if (tiles.length <= 10) tiles.push(tile("menu:0", "B", "Build", "build"), back(game.touch ? "Done" : "Deselect"));
      return { tiles, status, html: selectedPictures(counts, only) };
    }
    if (selectedBuildings.size > 0) {
      const list = [...selectedBuildings].flatMap((id) => army.buildings.get(id) ?? []);
      const first = list[0];
      if (!first) return { tiles: null, status: null };
      const def = BUILDINGS[first.kind];
      const now = performance.now();
      const left = (s: number) => Math.max(0, Math.ceil(s - (now - first.at) / 1000));
      const doing =
        first.d > 0 ? `printing, ${left(first.d)} s` : first.r > 0 ? `working on ${UPGRADES[first.r - 1]}, ${left(first.rl)} s` : first.q.length > 0 ? `making ${first.q.map((k) => UNITS[UNIT_KIND_AT(k)].label).join(", ")} · ${left(first.ql)} s` : def.blurb;
      const kinds = new Set(list.map((b) => b.kind));
      // The army is at its limit: said plainly wherever units are made, since their tiles are faded and nothing more can be ordered until there is room.
      const makes = [...kinds].some((k) => MAKES[k].length > 0);
      const full = makes && bank.used >= bank.max ? (game.touch ? " · Army full: build a Relay mast" : bank.max >= 200 ? ` · Your army is at its limit (${bank.used} / ${bank.max})` : ` · Army full: build a Relay mast (B, then R)`) : "";
      const tiles: RowTile[] = [];
      for (const kind of kinds) {
        for (const unit of MAKES[kind]) {
          const u = UNITS[unit];
          const lacks = (u.needs ?? []).find((n) => !has(n));
          tiles.push(tile(`make:${unit}`, u.key, u.label, unit === "emp" ? "emp_unit" : unit, { sub: lacks ? (game.touch ? "locked" : `needs ${BUILDINGS[lacks].label}`) : bank.used + u.supply > bank.max ? "no supply" : cost(u.lithium, u.plasma), off: !!lacks || bank.l < u.lithium || bank.p < u.plasma || bank.used + u.supply > bank.max }));
        }
        if (kind === "armory") {
          UPGRADES.forEach((up, i) => {
            const level = bank.up[i]!;
            const price = UPGRADE_COST[level];
            tiles.push(tile(`up:${up}`, UPGRADE_KEYS[up], `${up === "weapons" ? "Weapons" : "Armour"} ${Math.min(UPGRADE_LEVELS, level + 1)}`, up, { sub: price === undefined ? "done" : `${price} · ${price} pl`, off: price === undefined || bank.l < price || bank.p < price }));
          });
        }
      }
      // (A rally point for what makes fighting units: Haulers made at a Core go to work by themselves.)
      if ([...kinds].some((k) => MAKES[k].some((u) => u !== "hauler"))) tiles.push(tile("rally", "P", "Rally point", "rally"));
      if ([...kinds].some((k) => MAKES[k].length > 0)) {
        // (Phones: only when there is something to call off.)
        if (!game.touch || list.some((b) => b.q.length > 0)) tiles.push(tile("cancel", "X", game.touch ? "Cancel" : "Cancel last", "cancel"));
      }
      else if (first.r > 0) tiles.push(tile("cancel", "X", "Cancel", "cancel"));
      // The next kind of building that makes things, on the key (or the tap) that got here.
      const next = nextWorks();
      if (next && (!kinds.has(next) || worksOf(next).length > selectedBuildings.size)) tiles.push(tile("works", "Q", plural(next), next, { sub: `${worksOf(next).length}` }));
      tiles.push(back(game.touch ? "Done" : "Deselect"));
      const title = list.length > 1 ? `${list.length} ${kinds.size === 1 ? plural(first.kind) : "buildings"}` : `${def.label} · ${first.h}%`;
      // (One line of words under them: how long is left, or that the army is full.)
      // What it is doing, as a line of pictures: the first with a bar that fills as it nears being done (units being
      // made, an upgrade being worked on, the building itself being printed).
      const pictures = (items: readonly { icon: string; label: string }[], whole: number, leftS: number, words: string) => {
        const done = Math.max(0, Math.min(1, 1 - leftS / whole));
        return (
          `<span class="mjq"><b>${escapeHtml(title)}</b><span class="q">` +
          items.map((it, i) => `<i class="${i === 0 ? "now" : ""}" title="${escapeHtml(it.label)}"><svg viewBox="0 0 40 40" aria-hidden="true">${ICONS[it.icon] ?? ""}</svg>${i === 0 ? `<em><u style="width:${Math.round(done * 100)}%"></u></em>` : ""}</i>`).join("") +
          `</span>${full ? `<small class="bad">${escapeHtml(full.replace(/^ · /, ""))}</small>` : `<small>${escapeHtml(words)}</small>`}</span>`
        );
      };
      const since = (now - first.at) / 1000;
      let html: string | undefined;
      // Several: everything being made at any of them, what is done soonest first.
      const busy = list.filter((b) => b.q.length > 0).map((b) => ({ b, left: b.ql - (now - b.at) / 1000 })).sort((x, y) => x.left - y.left);
      if (list.length > 1 && busy.length > 0) {
        const all = [...busy.map(({ b }) => b.q[0]!), ...busy.flatMap(({ b }) => b.q.slice(1))].map((k) => UNIT_KIND_AT(k));
        const soonest = busy[0]!;
        html = pictures(all.slice(0, 12).map((k) => ({ icon: k === "emp" ? "emp_unit" : k, label: UNITS[k].label })), UNITS[all[0]!].time, soonest.left, `${all.length} on the way · next in ${Math.max(0, Math.ceil(soonest.left))} s`);
      } else if (first.d > 0) {
        html = pictures([{ icon: first.kind, label: def.label }], def.time, first.d - since, `Printing · ${left(first.d)} s`);
      } else if (first.r > 0) {
        const up = UPGRADES[first.r - 1]!;
        const level = Math.min(UPGRADE_LEVELS - 1, bank.up[first.r - 1] ?? 0);
        const label = `${up === "weapons" ? "Weapons" : "Armour"} ${level + 1}`;
        html = pictures([{ icon: up, label }], UPGRADE_TIME[level]!, first.rl - since, `${label} · ${left(first.rl)} s`);
      } else if (first.q.length > 0) {
        const kindsQ = first.q.map((k) => UNIT_KIND_AT(k));
        html = pictures(
          kindsQ.map((k) => ({ icon: k === "emp" ? "emp_unit" : k, label: UNITS[k].label })),
          UNITS[kindsQ[0]!].time,
          first.ql - since,
          `${UNITS[kindsQ[0]!].label} · ${left(first.ql)} s${kindsQ.length > 1 ? ` · ${kindsQ.length - 1} more after it` : ""}`,
        );
      }
      return { tiles, status: game.touch && doing === def.blurb ? `${title}${full}` : `${title} · ${doing}${full}`, ...(html ? { html } : {}) };
    }
    return { tiles: null, status: routed ? game.touch ? routed : `${routed}Press B to put it down.` : null };
  }
  /** The orders the selected units can be given: those on the row, and the only ones their keys mean. */
  function orders(): typeof ORDER_KEYS {
    const kinds = new Set([...selected].flatMap((id) => army.units.get(id)?.kind ?? []));
    return ORDER_KEYS.filter(([, , k]) => {
      // (With EMP drones among them, E is theirs: the transports are picked out to unload.)
      if (k === "unload") return kinds.has("transport") && (game.touch || !kinds.has("emp"));
      if (k === "emp") return kinds.has("emp");
      // (Phones have room for the orders that matter most.)
      if (k === "patrol" && game.touch) return false;
      return true;
    });
  }
  /** A flag in an army's colour, for its tile. */
  const flag = (color: string) => `<path d="M11 35V6"/><path style="fill:${/^#[0-9a-f]{6}$/i.test(color) ? color : "#888888"}" d="M11 7h20l-5 7 5 7H11Z"/>`;
  const UNIT_KIND_AT = (i: number): UnitKind => (Object.keys(UNITS) as UnitKind[])[i] ?? "trooper";

  /** A new general's first notes, once in each browser: what they have, and the first keys. */
  function intro(): void {
    try {
      if (localStorage.getItem("snapfort.snapwars.intro") === "seen") return;
      localStorage.setItem("snapfort.snapwars.intro", "seen");
    } catch {
      return;
    }
    const lines = game.touch
      ? ["Tap your base to make Haulers", "Tap Build to make a Foundry", "Tap Army, then tap where to go"]
      : ["Click your base, then press H for a Hauler", "Press B to build a Foundry", "Press Q for your Foundries", "Press R for your army, right click to send it", "Press Tab for the map"];
    lines.forEach((text, i) => setTimeout(() => panel.note(text, "info"), 1500 + i * 6500));
  }

  // ── From the server ────────────────────────────────────────────────────

  function onMessage(data: unknown): void {
    const msg = data as ToPage;
    if (!msg || typeof msg !== "object") return;
    const now = performance.now();
    switch (msg.m) {
      case "you": {
        const was = slot;
        slot = msg.slot;
        const wasWatching = watching();
        why = msg.why;
        for (const pid of msg.pids ?? []) myPids.add(pid);
        start = msg.start ?? null;
        // After saying who this is, the server sends everything afresh. The same army as before (the connection was
        // lost and found): what is drawn stays until then, so nothing blinks. Another army: nothing of the old is kept.
        if (was === slot && (slot >= 0 || watching())) army.refresh(now);
        else {
          army.clear();
          reports.clear();
          deselect();
          setMode(null);
        }
        if (watching() && !wasWatching) watchSince = performance.now();
        // (A general who leaves their army for none stays where they stand.)
        if (watching() && was >= 0) placed = true;
        if (was !== slot) {
          sight.clear();
          if (!watching()) placed = false;
          if (slot >= 0) intro();
          // Whose all this is: said every time a place is taken, since it is never the general's own colour that marks it.
          if (slot >= 0) panel.note(`You command the ${ARMY_COLOR_NAMES[slot] ?? "grey"} army: this base and everything ${ARMY_COLOR_NAMES[slot] ?? "grey"} is yours.`, "ready");
          // Playing already (they have just chosen an army, or changed sides): straight to its base.
          if (slot >= 0 && start && game.playing()) {
            placed = true;
            // (On clear ground: a unit or a building may stand on the spot.)
            const at = game.clearSpot(start[0], 0.95, start[1]) ?? [start[0], 0.95, start[1]];
            game.player.teleport(at[0], at[1], at[2]);
            faceHome = 3;
          }
        }
        cardDirty = true;
        return;
      }
      case "gens":
        // (For a moment after a new version goes out, a world may still be running the one before, which named one builder to an army: read either.)
        generals = msg.g.map((g) => ({ ...g, pids: Array.isArray(g.pids) ? g.pids : typeof (g as { pid?: unknown }).pid === "string" && (g as { pid?: string }).pid ? [(g as { pid?: string }).pid!] : [] }));
        bystanders = msg.by ?? [];
        warMode = msg.mode ?? null;
        gensAt = now;
        cardDirty = true;
        return;
      case "fields":
        return army.setFields(msg.f);
      case "res":
        bank = msg;
        cardDirty = true;
        return;
      case "note":
        panel.note(msg.text, msg.kind);
        if (msg.x !== undefined && msg.z !== undefined) pings.push({ x: msg.x, z: msg.z, at: now, color: msg.kind === "attack" ? "#ff5a4a" : "#7ee2a0" });
        if (msg.kind === "attack") game.play("horn");
        return;
      case "won":
        if (panel.won(msg.s, msg.by.map((s) => ARMY_COLORS[s] ?? "#888888"), ARMY_COLORS[COMPUTER]!)) game.play("horn");
        return;
      case "no":
        // (In place of what was just said: it was not done after all.)
        if (!game.touch) return said(msg.text, "no");
        game.toast(msg.text);
        return game.play("deny");
      case "tick": {
        if (msg.u) {
          army.seeUnits(msg.u, now);
          // Seen again: the old report of it is done with.
          if (reports.size > 0) for (let i = 0; i < msg.u.length; i += 9) reports.delete(msg.u[i]!);
        }
        if (msg.k) army.tumbles(msg.k, now);
        if (msg.x) {
          army.loseUnits(msg.x, now);
          for (let i = 0; i < msg.x.length; i += 2) selected.delete(msg.x[i]!) && (cardDirty = true);
        }
        if (msg.b) {
          army.seeBuildings(msg.b, now);
          if (msg.b.some((b) => selectedBuildings.has(b.i))) cardDirty = true;
        }
        if (msg.bx) {
          army.loseBuildings(msg.bx, now);
          for (let i = 0; i < msg.bx.length; i += 2) selectedBuildings.delete(msg.bx[i]!) && (cardDirty = true);
        }
        if (msg.s) {
          army.shots(msg.s, now);
          shotSound(msg.s, now);
        }
        if (msg.bl) {
          army.blasts(msg.bl, now);
          blastSound(msg.bl, now);
        }
        if (msg.p) army.pulses(msg.p, now, EMP.radius);
        if (msg.z) army.zaps(msg.z, now);
        if (msg.sh) army.shields(msg.sh, now);
        if (msg.f) {
          for (let i = 0; i + 1 < msg.f.length; i += 2) {
            const f = army.fields.get(msg.f[i]!);
            if (f) f.amount = msg.f[i + 1]!;
          }
        }
        return;
      }
    }
  }

  /** How near something is, for how loud it sounds: 1 right here, 0 from 140 m. */
  const nearness = (x: number, z: number) => Math.max(0, 1 - Math.hypot(x - game.player.position.x, z - game.player.position.z) / 140);
  function shotSound(s: readonly number[], now: number): void {
    if (now - shotAt < 70) return;
    let near = 0, big = false;
    for (let i = 0; i + 10 <= s.length; i += 10) {
      const n = nearness(s[i]! / 10, s[i + 2]! / 10);
      if (n > near) {
        near = n;
        big = s[i + 6] !== 0;
      }
    }
    if (near <= 0.05) return;
    shotAt = now;
    if (big) game.sound.tone("sawtooth", 220, 70, 0.16, 0.07 * near);
    else game.sound.noise(0.045, 0.05 * near, 2600);
  }
  function blastSound(bl: readonly number[], now: number): void {
    if (now - boomAt < 140) return;
    let near = 0;
    for (let i = 0; i + 4 <= bl.length; i += 4) near = Math.max(near, nearness(bl[i]! / 10, bl[i + 2]! / 10));
    if (near <= 0.05) return;
    boomAt = now;
    game.sound.noise(0.32, 0.16 * near, 700);
    game.sound.tone("sine", 110, 40, 0.3, 0.12 * near);
  }

  // ── Keys and the mouse ─────────────────────────────────────────────────

  function onKey(code: string, event: KeyboardEvent): boolean {
    if (code === "Tab") {
      toggleMap();
      return true;
    }
    const digit = code.startsWith("Digit") ? Number(code.slice(5)) : -1;
    // Choosing an army (on arriving, or changing sides): its number.
    if (why === "choose" && slot < 0) {
      if (digit >= 1 && digit <= colours() + 1) act(digit === colours() + 1 ? "watch" : `serve:${digit - 1}`);
      return /^(Key[A-Z]|Digit\d|F[1-4]|Backspace|Backquote)$/.test(code);
    }
    if (mode?.k === "menu" && mode.page === "army") {
      if (digit >= 1 && digit <= colours() + 1) act(digit === colours() + 1 ? "watch" : `serve:${digit - 1}`);
      else act("back");
      return true;
    }
    // A bystander: J to join an army; nothing to build or command with. (Anything else of everyone's, the Full Game's U say, is theirs.)
    if (watching()) {
      if (code === "KeyJ") act("menu:army");
      return code === "KeyJ" || digit >= 0 || /^(Key[ZFXCVBGTRQENH]|F[1-4]|Backspace|Backquote)$/.test(code);
    }
    if (slot < 0) return false;
    if (digit >= 0) {
      // (Ctrl, Alt or Shift saves: some browsers keep Ctrl + number for themselves.)
      // (Not Shift on the run: that is running, and the group is wanted, not overwritten.)
      if (event.ctrlKey || event.altKey || event.metaKey || shift()) saveGroup(digit);
      else recallGroup(digit);
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    // R (or `): the whole army; again, the kinds of it one after another. (In the build menu R is a building; with the
    // ramp in hand it turns it, as everywhere.)
    const build = mode?.k === "menu" && mode.page !== "sel";
    if (code === "Backquote" || (code === "KeyR" && !build && !(game.hands() === "ramp" && !mode && selected.size === 0 && selectedBuildings.size === 0))) {
      setMode(null);
      return armyKey(), true;
    }
    cycling = false;
    // Q: what makes units.
    if (code === "KeyQ" && !build) {
      setMode(null);
      return worksKey(), true;
    }
    if (code === "Backspace") return act("back"), true;
    // J: Change army (also in the Esc menu), wherever.
    if (code === "KeyJ" && slot >= 0) return act("menu:army"), true;
    const piece = PIECE_KEYS[code];
    /** Lets go of every menu, order and selection, and picks the piece: building again, its preview showing. */
    const toPieces = (tool: PieceTool) => {
      setMode(null);
      deselect();
      game.hold(tool);
      return true;
    };
    if (mode?.k === "menu" && mode.page === "sel") {
      // The select menu: a kind's key selects every one of that kind; B, Build; a piece's key builds; anything else closes it.
      const kind = kindsOf().find(([k]) => `Key${SELECT_KEYS[k]}` === code)?.[0];
      if (kind) act(`sel:${kind}`);
      else if (code === "KeyB") act("menu:0");
      else if (piece) return toPieces(piece);
      else setMode(null);
      return true;
    }
    if (mode?.k === "menu") {
      const key = code.replace("Key", "");
      const page = mode.page as 0 | 1;
      const kind = BUILDING_KINDS.find((k) => !!BUILDINGS[k].advanced === (page === 1) && BUILDINGS[k].key === key);
      if (kind) act(`b:${kind}`);
      else if (code === "KeyV") act(`menu:${page === 1 ? 0 : 1}`);
      // B, the basic buildings (again: closed).
      else if (code === "KeyB") act("menu:0");
      else if (piece) return toPieces(piece);
      else setMode(null);
      return true;
    }
    if (code === "KeyB") return act("menu:0"), true;
    // V while placing a building: the other page of buildings, as in the menu (it used to fall through to Remove).
    if (code === "KeyV" && mode?.k === "place") return act(`menu:${BUILDINGS[mode.kind].advanced ? 0 : 1}`), true;
    // Placing a building or an order waiting for its click: any other key lets go of it (a piece's key, for that piece).
    const letGo = mode?.k === "place" || mode?.k === "target";
    if (letGo) setMode(null);
    if (selected.size > 0) {
      const found = orders().find(([codes]) => codes.includes(code));
      if (found) return act(`o:${found[2]}`, shift()), true;
      // (The whole army selected by its key: a kind's, to pick it out.)
      const kind = armyView ? kindsOf().find(([k]) => `Key${SELECT_KEYS[k]}` === code)?.[0] : undefined;
      if (kind) return selectKind(kind), true;
      if (piece) return toPieces(piece);
      // The other building keys of every world (R turns, T, G, Q, E) would only confuse while commanding.
      return /^Key[A-Z]$/.test(code);
    }
    if (selectedBuildings.size > 0) {
      const kinds = new Set([...selectedBuildings].flatMap((id) => army.buildings.get(id)?.kind ?? []));
      const key = code.replace("Key", "");
      if (kinds.has("armory")) {
        const up = UPGRADES.find((u) => UPGRADE_KEYS[u] === key);
        if (up) return act(`up:${up}`), true;
      }
      for (const kind of kinds) {
        const unit = MAKES[kind].find((u) => UNITS[u].key === key);
        if (unit) return act(`make:${unit}`, shift()), true;
      }
      if (code === "KeyP") return act("rally"), true;
      if (code === "KeyX") return act("cancel"), true;
      if (piece) return toPieces(piece);
      return /^Key[A-Z]$/.test(code);
    }
    // (Pressing a piece's key normally puts the piece away when it is the one picked: here it is picked again.)
    if (letGo && piece) return toPieces(piece);
    return false;
  }

  function onMouse(button: number, down: boolean, tapped = false): boolean {
    if (!down) {
      if (button === 0) {
        painting = false;
        if (ring && !ring.tap) finishRing();
        const took = tookLeft;
        tookLeft = false;
        return took;
      }
      const took = tookRight;
      tookRight = false;
      return took;
    }
    const take = () => {
      if (button === 0) tookLeft = true;
      else tookRight = true;
      return true;
    };
    if (mapOn) {
      const spot: WireSpot = [cursor.x, 0, cursor.z];
      if (button === 0) {
        faceSpot(cursor.x, cursor.z);
        toggleMap();
      } else if (slot >= 0 && selected.size > 0 && mode?.k === "target" && mode.what === "patrol") {
        if (patrol(spot, shift())) setMode(shift() ? { k: "target", what: "patrol" } : null);
      } else if (slot >= 0 && selected.size > 0) order(mode?.k === "target" && mode.what !== "rally" ? mode.what : "move", spot, shift());
      else if (slot >= 0 && selectedBuildings.size > 0) send({ m: "rally", ids: [...selectedBuildings], at: spot });
      return take();
    }
    if (slot < 0) return why === "choose" || watching() ? take() : false;
    // (A ring begun by a tap is finished by the next.)
    if (ring && button === 0) {
      finishRing();
      return take();
    }
    if (mode?.k === "place") {
      if (button === 0) placeBuilding(mode.kind);
      else setMode(null);
      return take();
    }
    if (mode?.k === "target") {
      // (Either button: a right click with an order in hand is that order there, not a change of mind. Backspace, or any other key, is.)
      if (button === 0 || (button === 2 && !game.touch)) {
        const what = mode.what;
        let given = true;
        const spot = aimSpot();
        if (what === "patrol") {
          // (Shift keeps Patrol in hand for the next pair of ends.)
          if (patrol(spot, shift())) setMode(shift() ? { k: "target", what: "patrol" } : null);
          return take();
        }
        if (what === "rally") {
          if (spot) {
            send({ m: "rally", ids: [...selectedBuildings], at: spot });
            mark(spot, [1, 0.9, 0.4]);
          }
        } else if (what === "amove") {
          // On an enemy: that one. On the ground: there, fighting on the way.
          const p = pick();
          const on: WireTarget | null = p?.k === "unit" && !friend(p.u.owner) ? [1, p.u.id] : p?.k === "building" && !friend(p.b.o) ? [2, p.b.i] : enemyPiece(spot) ? [4, enemyPiece(spot)!.id] : null;
          if (on) {
            send({ m: "order", ids: [...selected], k: "attack", on, q: shift() });
            told("Attack", selected.size, shift(), true);
            if (spot) mark(spot, [1, 0.3, 0.25]);
          } else given = order("amove", spot, shift());
        } else given = order(what, spot, shift());
        // (Not given, aimed at nothing: still in hand, for the next click.)
        if (given && !shift()) setMode(null);
      } else setMode(null);
      return take();
    }
    if (mode) {
      setMode(null);
      return take();
    }
    // (The second of a double click that gave an order: nothing more.)
    if (button === 0 && !tapped && performance.now() - orderedAt < SAME_CLICK && selected.size > 0) return take();
    if (button === 0) {
      // A click on something of this general's selects it, a piece in hand or not; on the ground, the piece in hand is
      // built there. With Remove in hand a click takes down, never selects. (A phone's Select button selects.)
      if (!tapped && selected.size === 0 && selectedBuildings.size === 0 && game.hands() === "remove") return false;
      if (clickOn(pick())) return take();
      // On the ground with nothing in hand (or something selected): a ring is begun there, to select in. Look away to
      // widen it; let go and every unit of this army's inside it is selected. A click with no ring lets go of the selection.
      if (game.hands() === null || selected.size > 0 || selectedBuildings.size > 0) {
        const at = aimSpot();
        if (at) {
          ring = { x: at[0], y: at[1], z: at[2], tap: tapped };
          return take();
        }
      }
      if (selected.size > 0 || selectedBuildings.size > 0) {
        deselect();
        return take();
      }
      return false;
    }
    if (button === 2) {
      if (selected.size > 0) {
        smartOrder();
        return take();
      }
      if (selectedBuildings.size > 0) {
        const spot = aimSpot();
        if (spot) {
          send({ m: "rally", ids: [...selectedBuildings], at: spot });
          mark(spot, [1, 0.9, 0.4]);
        }
        return take();
      }
    }
    return false;
  }

  panel.onButton = (id) => {
    if (id === "t-go") {
      onMouse(0, true, true);
      onMouse(0, false);
    } else if (id === "t-army") act("army");
    else if (id === "t-map") act("map");
    else act(id);
  };
  // Phones: a tap on the little map opens it; on the big one, it sends whatever units are selected there (else turns to face it), and closes it.
  panel.onMap = (at) => {
    if (at && slot >= 0) {
      if (selected.size > 0) order("move", [at.x, 0, at.z], false);
      else faceSpot(at.x, at.z);
    }
    toggleMap();
  };

  /**
   * Phones: a tap on the world. Something of this general's is selected; with
   * units selected, they go there, or attack what was tapped; a building or
   * an order waiting for a spot gets that one.
   */
  function tap(): boolean {
    if (mapOn) return toggleMap(), true;
    if (slot < 0) return watching() && mode?.k === "menu" ? (setMode(null), true) : false;
    if (ring || mode?.k === "place" || mode?.k === "target") {
      onMouse(0, true, true);
      onMouse(0, false);
      return true;
    }
    if (mode) return setMode(null), true;
    tapping = true;
    const p = pick();
    tapping = false;
    const aboard = p?.k === "unit" && mine(p.u.owner) && p.u.kind === "transport" && selected.size > 0 && !selected.has(p.u.id);
    if (!aboard && clickOn(p)) {
      painting = false;
      return true;
    }
    if (selected.size > 0) {
      tapping = true;
      smartOrder();
      tapping = false;
      game.play("place");
      return true;
    }
    if (selectedBuildings.size > 0) return deselect(), true;
    return false;
  }

  // ── Every frame ────────────────────────────────────────────────────────

  function update(): void {
    const now = performance.now();
    if (watching() && !placed && start && game.playing()) {
      placed = true;
      const at = game.clearSpot(start[0], 0.95, start[1]) ?? [start[0], 0.95, start[1]];
      game.player.teleport(at[0], at[1], at[2]);
    }
    if (faceHome > 0 && start && game.playing()) {
      faceHome--;
      game.face(Math.atan2(start[0], start[1]));
      // (Looking level, so the crosshair is on the Core and not on the ground before it: a click selects it.)
      game.look(0.04);
    }
    // Whoever is selected and has gone is let go of.
    for (const id of selected) if (!army.units.has(id) || !mine(army.units.get(id)!.owner)) selected.delete(id) && (cardDirty = true);
    for (const id of selectedBuildings) if (!army.buildings.has(id)) selectedBuildings.delete(id) && (cardDirty = true);

    // The ring being drawn to select in, and (units selected) where an order would go, ringed.
    if (slot >= 0 && game.playing() && !mapOn) {
      if (ring) dotted(ring.x, ring.y, ring.z, Math.max(0.8, ringRadius()), [1, 1, 1]);
      else if (selected.size > 0) aimRing();
    }
    // Holding the button and sweeping the crosshair: everything of mine it passes over.
    if (painting && game.playing()) {
      const p = pick();
      if (p?.k === "unit" && mine(p.u.owner) && p.u.kind !== "hauler" && !selected.has(p.u.id)) {
        selected.add(p.u.id);
        cardDirty = true;
      }
    }

    if (now - lookAt > 250) {
      lookAt = now;
      // (Not before the general has arrived at their base: where they stood on the menu is not seen.)
      if ((slot >= 0 || watching()) && placed) {
        const sources: [number, number, number][] = [];
        for (const u of army.units.values()) {
          if (!friend(u.owner)) continue;
          const def = UNITS[u.kind];
          sources.push([u.x, u.z, def.sight * (!def.air && u.y > 1.5 ? HIGH_GROUND : 1)]);
        }
        for (const b of army.buildings.values()) if (friend(b.o)) sources.push([(b.x + BUILDINGS[b.kind].size / 2) * CELL, (b.z + BUILDINGS[b.kind].size / 2) * CELL, BUILDINGS[b.kind].sight * (b.d > 0 ? 0.4 : 1)]);
        const p = game.player.position;
        sources.push([p.x, p.z, generalSight(p.y)]);
        sight.look(sources);
      }
      // A report holds until its spot has been looked at again for a moment: then what is there now is what shows.
      for (const [id, r] of reports) {
        if (!sight.sees(r.x, r.z)) r.lookedAt = 0;
        else if (r.lookedAt === 0) r.lookedAt = now;
        else if (now - r.lookedAt > 900) reports.delete(id);
      }
      // Every general wears their army's colour while they command it (this one too): whose general is whose is plain.
      const dressed = new Set<string>();
      for (const g of generals) {
        for (const pid of g.pids) {
          dressed.add(pid);
          game.wear(pid, g.color);
        }
      }
      for (const pid of bystanders) {
        dressed.add(pid);
        game.wear(pid, BYSTANDER_GREY);
      }
      if ((slot >= 0 || watching()) && game.myId()) {
        dressed.add(game.myId());
        game.wear(game.myId(), slot >= 0 ? (ARMY_COLORS[slot] ?? null) : BYSTANDER_GREY);
      }
      // A bystander is in nobody's way: built round, they are put beside it.
      if (watching() && placed && game.playing()) {
        const p = game.player.position, at = game.clearSpot(p.x, p.y, p.z);
        if (at && Math.hypot(at[0] - p.x, at[1] - p.y, at[2] - p.z) > 0.4) game.player.teleport(at[0], at[1], at[2]);
      }
      for (const id of wearing) if (!dressed.has(id)) game.wear(id, null);
      wearing = dressed;
      // Only those in sight are drawn: where the others are is not this general's to know (and whoever is still choosing is not here at all).
      for (const o of game.others()) {
        const g = generals.some((x) => x.pids.includes(o.id)) || bystanders.includes(o.id);
        game.conceal(o.id, !g || (slot < 0 && !watching()) || (!!o.position && !sight.sees(o.position[0], o.position[2])));
      }
    }

    let hint: string | null = null;
    if (mode?.k === "place" && game.playing()) {
      const at = placing(mode.kind);
      if (at) {
        const size = BUILDINGS[mode.kind].size * CELL;
        const c: [number, number, number] = at.why ? [1, 0.3, 0.25] : [0.4, 1, 0.5];
        const x = at.cx * CELL + size / 2, z = at.cz * CELL + size / 2;
        // The building itself, see-through, where it would stand; and its corners, so the square it takes is plain.
        army.ghost(mode.kind, x, z, !at.why, at.l);
        for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) army.mark(at.cx * CELL + dx * size, at.l * LEVEL, at.cz * CELL + dz * size, 0.6, c);
        // A turret: how far from each Core it may go, dotted round on the ground.
        if (BUILDINGS[mode.kind].nearCore) guardRings();
        hint = at.why ? `<span class="bad">${at.why}</span>` : `<span class="ok">${BUILDINGS[mode.kind].label}: ${game.touch ? "tap Place" : "click"} to put it here</span>`;
      } else hint = `<span class="bad">Aim at the ground</span>`;
    } else if (!mode && game.playing() && slot >= 0 && game.hands() === "wall") {
      // The Wall in hand: the same rings (a wall goes where a turret may).
      guardRings();
    } else if (mode?.k === "target") {
      hint = `<b>${pendingText(mode)}</b>`;
      if (!game.touch && game.playing()) panel.armed(`${ORDER_WORD[mode.what]}${mode.from ? ": the other end" : ""}`, mode.what === "amove");
      // A patrol's first end, until the other is clicked.
      if (mode.from) army.mark(mode.from[0], mode.from[1], mode.from[2], 1.2, [0.5, 1, 0.5]);
    }
    if (mode?.k !== "target") panel.armed(null);
    if (hint !== lastHint) {
      lastHint = hint;
      cardDirty = true;
    }
    if (game.touch)
      panel.setTouch(
        slot < 0
          ? null
          : mapOn
            ? { id: "t-map", icon: '<path d="m11 11 18 18M29 11 11 29"/>', word: "Close" }
            : mode?.k === "place"
              ? { id: "t-go", icon: ICONS[mode.kind] ?? "", word: "Put here", go: true }
              : mode?.k === "target"
                ? { id: "t-go", icon: '<path d="m9 21 8 8 15-18"/>', word: "Here", go: true }
                : game.hands() !== null
                  ? null
                  : { id: "t-army", icon: ICONS.army ?? "", word: "Army" },
      );

    // Rally points of what is selected.
    for (const id of selectedBuildings) {
      const b = army.buildings.get(id);
      if (b?.rx !== undefined && b.rz !== undefined) army.mark(b.rx, 0, b.rz, 1.2, [1, 0.9, 0.4]);
    }

    army.update(now);

    if (now - mapAt > (mapOn ? 60 : 220)) {
      mapAt = now;
      const dots: MapDot[] = [];
      const fresh = (since: number) => Math.max(0, 1 - (now - since) / REPORT_FADES_MS);
      for (const f of army.fields.values()) dots.push({ x: (f.cx + 0.5) * CELL, z: (f.cz + 0.5) * CELL, color: f.vent ? "#8a4fe0" : f.amount > 0 ? "#1f9e94" : "#8f8a78", size: 2 });
      // Buildings out of sight are as they were last seen: a report, as old as that.
      for (const b of army.buildings.values()) dots.push({ x: (b.x + BUILDINGS[b.kind].size / 2) * CELL, z: (b.z + BUILDINGS[b.kind].size / 2) * CELL, color: army.colorOf(b.o), size: 2 + BUILDINGS[b.kind].size * 1.6, ...(b.stale && !friend(b.o) ? { report: fresh(b.staleAt || now) } : {}) });
      for (const r of reports.values()) dots.push({ x: r.x, z: r.z, color: army.colorOf(r.owner), size: UNITS[r.kind].radius > 1.9 ? 4 : 3, report: fresh(r.at) });
      for (const u of army.units.values()) dots.push({ x: u.x, z: u.z, color: selected.has(u.id) ? "#ffffff" : army.colorOf(u.owner), size: UNITS[u.kind].radius > 1.9 ? 3 : 2 });
      for (const o of game.others()) {
        const g = generals.find((x) => x.pids.includes(o.id));
        if (g && o.position && sight.sees(o.position[0], o.position[2])) dots.push({ x: o.position[0], z: o.position[2], color: g.color, size: 4 });
      }
      while (pings.length > 0 && now - pings[0]!.at > 2500) pings.shift();
      const p = game.player.position;
      panel.drawMap({
        visible: slot >= 0 || watching() ? sight.visible : null,
        dots,
        me: { x: p.x, z: p.z, yaw: game.viewYaw() },
        pings: pings.map((q) => ({ x: q.x, z: q.z, age: ((now - q.at) % 1250) / 1250, color: q.color })),
        cursor: mapOn ? cursor : null,
      });
    }

    if (cardDirty || now - cardAt > 500) {
      cardDirty = false;
      cardAt = now;
      const shown = row();
      shownRow = shown.tiles;
      shownStatus = shown.status;
      shownHtml = shown.html ?? null;
      // (While something is being made, the bar on it is kept moving.)
      if (shownHtml) cardAt = now - 350;
      game.row(shown.tiles, (id) => act(id));
      panel.setStatus(game.touch ? shown.status : null, game.touch ? shownHtml : null);
      panel.setBank(slot >= 0 ? { color: ARMY_COLORS[slot] ?? "#888888", lithium: bank.l, plasma: bank.p, used: bank.used, max: bank.max, upkeep: upkeep(bank.used) } : null);
    }
    // The line over the row: where a building would go or what an order waits for, else what is selected. (A phone has it under its bank: the row is at the top there.)
    game.panel(game.touch ? null : (hint ?? shownHtml ?? (shownStatus ? escapeHtml(shownStatus) : null)));
  }

  // ── Pieces: whose they are, and what is in their way ───────────────────

  /** A piece cut into a building or a field, as the server judges it (see Sim.blocks). */
  function cutsIn(spec: PieceSpec): boolean {
    const [x0, y0, z0] = gridBox(spec);
    const full = (x: number, z: number) => {
      for (const b of army.buildings.values()) {
        const s = BUILDINGS[b.kind].size;
        if (x >= b.x && x < b.x + s && z >= b.z && z < b.z + s && y0 < Math.ceil(BUILDINGS[b.kind].height / LEVEL)) return true;
      }
      if (y0 < 1) for (const f of army.fields.values()) if (f.cx === x && f.cz === z) return true;
      return false;
    };
    if (spec.type === "wall") return spec.rot % 2 === 0 ? full(x0, z0 - 1) && full(x0, z0) : full(x0 - 1, z0) && full(x0, z0);
    return full(x0, z0);
  }
  const escapeHtml = (text: string) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

  return {
    message: onMessage,
    tap,
    joined() {
      // Joined again (a dropped connection, or the room restarted): the server sends everything afresh. What is drawn
      // stays until it has, so the war does not blink out and in; what is selected stays selected.
      army.refresh(performance.now());
    },
    update,
    key: onKey,
    mouse: onMouse,
    // With something selected or a menu open the wheel does nothing: a trackpad's two fingers brushing it would
    // otherwise let go of what was selected, or change the piece out of sight. (A piece's key goes back to building.)
    wheel() {
      return slot >= 0 && (mapOn || mode !== null || selected.size > 0 || selectedBuildings.size > 0);
    },
    look(dx, dy) {
      if (!mapOn) return false;
      const k = panel.metresPerPixel();
      cursor.x = Math.max(-HALF, Math.min(HALF, cursor.x + dx * k));
      cursor.z = Math.max(-HALF, Math.min(HALF, cursor.z - dy * k));
      return true;
    },
    mayPing: () => !watching(),
    busy: () => watching() || slot >= 0 && (selected.size > 0 || selectedBuildings.size > 0 || mode !== null || mapOn),
    spawn() {
      if (slot >= 0 && start) {
        placed = true;
        // (They arrive looking at their own Core, which stands a few cells further from the middle of the map.)
        faceHome = 3;
        return game.clearSpot(start[0], 0.95, start[1]) ?? [start[0], 0.95, start[1]];
      }
      if (watching() && start) {
        placed = true;
        return game.clearSpot(start[0], 0.95, start[1]) ?? [start[0], 0.95, start[1]];
      }
      // (Choosing still: this is only where they look from.)
      return [2.5, 0.95, -62.5];
    },
    useTool(id) {
      // Build and Select, on the row beside the pieces.
      if (id === "build") act("menu:0");
      else if (id === "works") worksKey();
      else if (id === "select") game.touch ? act("menu:sel") : armyKey();
    },
    extras: () => (slot >= 0 || watching() ? [{ label: slot >= 0 ? "Change army" : "Join an army", key: "J", run: () => act("menu:army") }] : []),
    blocks: (spec) => slot < 0 || cutsIn(spec) || bank.l < PIECE_COST || !!wallWhy(spec),
    whyBlocked(spec) {
      if (slot < 0) return "Choose an army first";
      if (cutsIn(spec)) return "A building or a field is in the way";
      const far = wallWhy(spec);
      if (far) return far;
      return `Not enough lithium: a piece costs ${PIECE_COST}`;
    },
    keeps(piece) {
      if (slot < 0) return "You are not a general here";
      return myPids.has(ownerPid(piece.id)) || ownerPid(piece.id) === game.myId() ? null : "That is another general's: your army can shoot it down";
    },
    aimRemove() {
      const p = pick();
      if (p?.k === "building" && mine(p.b.o)) {
        if (p.b.kind === "core") {
          game.panel(`<span class="bad">${CORE_STAYS}</span>`);
          return;
        }
        const size = BUILDINGS[p.b.kind].size * CELL;
        army.mark(p.b.x * CELL + size / 2, 0, p.b.z * CELL + size / 2, size * 0.74, [1, 0.3, 0.25]);
        game.panel(`<span class="bad">${BUILDINGS[p.b.kind].label}: click to take it down (half its price back)</span>`);
      }
    },
    remove() {
      const p = pick();
      if (p?.k !== "building" || !mine(p.b.o)) return false;
      if (p.b.kind === "core") {
        game.toast(CORE_STAYS);
        game.play("deny");
        return true;
      }
      send({ m: "scrap", id: p.b.i });
      game.play("remove");
      return true;
    },
    // (Kept in reach for the checks that drive the game.)
    army,
    sight,
    // Units on the ground are solid to the general (thrown ones too: a tank coming down is not walked through).
    *bodies() {
      if (slot < 0 && !watching()) return;
      for (const u of army.units.values()) {
        const def = UNITS[u.kind];
        if (def.air || u.goneAt) continue;
        if (u.kind === "trooper") yield { x: u.x, y: u.y, z: u.z, yaw: u.h, w: 0.8, h: 1.85, d: 0.8 };
        else yield { x: u.x, y: u.y, z: u.z, yaw: u.h, w: def.radius * 1.7, h: def.height, d: def.radius * 2.1 };
      }
    },
    // Buildings stand still: as boxes, for the page's questions of what is solid (where to put a general down, say).
    solids() {
      const out: [number, number, number, number, number, number][] = [];
      for (const b of army.buildings.values()) out.push(buildingBox(b.kind, b.x, b.z, b.l ?? 0));
      return out;
    },
    reports,
    panel,
    get row() {
      return shownRow;
    },
    get status() {
      return shownStatus;
    },
    get why() {
      return why;
    },
    get slot() {
      return slot;
    },
    get bank() {
      return bank;
    },
    get generals() {
      return generals;
    },
    get mode() {
      return mode;
    },
    selected,
    selectedBuildings,
    run: act,
    pick,
  };
}
