import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import { CreateTorus } from "@babylonjs/core/Meshes/Builders/torusBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import type { Scene } from "@babylonjs/core/scene";
import { CELL, LEVEL } from "../../../game/constants";
import { Solids } from "../../../game/solids";
import type { PageGame } from "../../pageDoors";
import { buildingBox, BUILDING_KINDS, BUILDINGS, FLIGHT_HEIGHT, UNIT_KINDS, UNITS, type BuildingKind, type UnitKind } from "../kit";
import { F_DEPLOYED, F_DOWN, F_FIRING, F_HIT, F_LOADED, F_STUNNED, UNIT_FIELDS, type WireBuilding, type WireField } from "../wire";
import { Many, fading, place, placeOn, rgbOf, turn } from "./many";
import { buildingModel, crystalModel, headModel, MUZZLES, TITAN_LEG, titanLegModels, UNIT_HEADS, UNIT_MUZZLES, UNIT_PARTS, unitHeadModel, unitModel, unitPartModel, ventModel } from "./models";
import { flailFrame, POSE_AIM, POSE_DOWN, POSE_FLINCH, POSE_STAND, strideFrame, strideOn, TROOPER_MIDDLE, Troopers } from "./troopers";

/**
 * Draws SnapWars's war: every unit and building the server has told this page
 * of, the crystal fields and vents, and the shots, blasts and sparks between
 * them. Each kind of unit is two meshes drawn as many times as there are units
 * (thin instances): its body, and its trim in its general's colour. Troopers
 * are people, not machines: they are drawn by troopers.ts, in poses.
 *
 * The land always shows; an enemy shows only while this general sees it. So
 * units come into view and go out of it in the open: whole and where they
 * are, they fade in out of the haze and back into it over a moment, never
 * popping (and never growing out of the ground).
 *
 * Nothing is decided here. Units are drawn a fifth of a second behind what
 * the server last said, blended between its updates, and everything timed
 * runs on the clock, so a tab that comes back shows the present at once.
 */

export interface SeenUnit {
  id: number;
  kind: UnitKind;
  owner: number;
  /** Where it was drawn when the last word of it came, where that word puts it, and when it came (ms). */
  fx: number;
  fy: number;
  fz: number;
  fh: number;
  tx: number;
  ty: number;
  tz: number;
  th: number;
  at: number;
  /** Where its gun points: when the last word came, as that word has it, and as drawn now (a vehicle's turret turns on its own). */
  fa: number;
  ta: number;
  a: number;
  /** Where it is drawn now. */
  x: number;
  y: number;
  z: number;
  h: number;
  /** When it last fired (ms), and which of its muzzles fires next. */
  firedAt: number;
  muzzle: number;
  /** When it last gave off smoke (a vehicle badly hit). */
  smokeAt: number;
  hp: number;
  flags: number;
  extra: number;
  /** Thrown: tumbling from one spot to another. */
  tumble: { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; start: number; ms: number; spin: number; axis: number; hop: number } | null;
  /** When it was last hit (for its flash), and whether a blast did it (a Trooper flinches at a bullet, flies from a blast). */
  hitAt: number;
  /** How it is moving as drawn: where it was drawn last frame and when, how fast it has been going (m/s, smoothed), and how far through its stride (or its wheels' turn) that has taken it. */
  px: number;
  pz: number;
  drawnAt: number;
  speed: number;
  stride: number;
  /** The ground it has covered, m, back as well as forward (its wheels roll by it); how fast it is turning (rad/s), and speeding up (m/s²), smoothed; and its heading last frame. */
  dist: number;
  turning: number;
  accel: number;
  ph: number;
  /** A Titan: how much it is stepping (0 standing, 1 walking: eased in and out), and which feet are down (1 left, 2 right). */
  stepping: number;
  feet: number;
  /** When it came into view (ms): it fades in from then. */
  seenAt: number;
  /** When it went out of view (ms), or 0: it fades away from then, and is forgotten. */
  goneAt: number;
}

/** The height a building stands at: the ground, or the floor a turret is up on. */
const baseOf = (b: WireBuilding) => (b.l ?? 0) * LEVEL;

export interface SeenBuilding extends WireBuilding {
  kind: BuildingKind;
  /** When this word of it came (ms): what it says in seconds counts down from then. */
  at: number;
  /** Not in sight now: drawn as it was last seen. */
  stale: boolean;
  /** Since when it has been out of sight (ms), or 0 while in sight: how old the report of it is. */
  staleAt: number;
  /** A turret: which way its head is turned now, and which way it is turning to (what it last fired on), radians about the vertical. */
  yaw: number;
  aim: number;
  /** Which of its two muzzles fires next (they take turns). */
  side: number;
  body: PhysicsBody | null;
  node: TransformNode | null;
}

export interface SeenField {
  id: number;
  vent: boolean;
  cx: number;
  cz: number;
  amount: number;
  full: number;
}

/** How long a unit takes to reach where the server last put it, ms (a little more than the time between its words). */
const BLEND_MS = 230;
/** How long a unit takes to come into view or go out of it, ms. */
const APPEAR_MS = 600;
/** How much of a unit shows, a fraction `k` of the way into view: slow at first and at the end, as through haze. */
const easeView = (k: number) => (k >= 1 ? 1 : k <= 0 ? 0 : k * k * (3 - 2 * k));

interface Tracer { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; until: number; color: [number, number, number]; wide: number }
interface Shell { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; start: number; ms: number; arc: number }
interface Flash { x: number; y: number; z: number; start: number; ms: number; size: number; color: [number, number, number]; ring: boolean }
interface Spark { x: number; y: number; z: number; vx: number; vy: number; vz: number; start: number; ms: number; color: [number, number, number] }
/** Smoke: rises, spreads and thins. */
interface Puff { x: number; y: number; z: number; vx: number; vy: number; vz: number; start: number; ms: number; size: number; grow: number; shade: number }
/** A piece thrown out by an explosion: falls, tumbles, lies a moment. */
interface Chunk { x: number; y: number; z: number; vx: number; vy: number; vz: number; start: number; ms: number; size: number; spin: number; shade: number; rest: number }
/** Where something blew up: a dark mark on whatever it blew up on, that fades. */
interface Scorch { x: number; y: number; z: number; size: number; start: number }
/** A vehicle's turret blown off it as it is destroyed. */
interface Lid { kind: UnitKind; color: [number, number, number]; x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; spin: number; start: number }

/** How long a scorch mark lasts, ms, and how many there may be at once. */
const SCORCH_MS = 20_000;
const SCORCHES = 160;

export class ArmyView {
  readonly units = new Map<number, SeenUnit>();
  readonly buildings = new Map<number, SeenBuilding>();
  readonly fields = new Map<number, SeenField>();
  /** A general's colour, by slot (set by whoever knows the generals). */
  colorOf: (owner: number) => string = () => "#9aa0a8";
  /** Which units are selected (rings are drawn under them), and which buildings. */
  selected: ReadonlySet<number> = new Set();
  selectedBuildings: ReadonlySet<number> = new Set();
  /** Whether a spot is in this general's sight now (buildings out of it are drawn dim: as they were last seen). */
  inSight: (x: number, z: number) => boolean = () => true;
  /** A unit has gone out of view (not destroyed: only no longer seen): for whoever keeps reports of what was last seen. */
  onUnseen: (unit: SeenUnit) => void = () => {};

  private readonly scene: Scene;
  private readonly unitBody = new Map<UnitKind, Many>();
  private readonly unitTrim = new Map<UnitKind, Many>();
  /** Each kind's moving parts (wheels, rotor blades, legs: see UNIT_PARTS), one set of instances each. */
  private readonly unitParts = new Map<UnitKind, Many[]>();
  /** Titans' thighs, shins and feet (see titanLegs). */
  private readonly titanLegs: Many[] = [];
  private readonly buildingBody = new Map<BuildingKind, Many>();
  private readonly buildingTrim = new Map<BuildingKind, Many>();
  /** The turning heads of turrets (see models.ts): body and trim, as the buildings themselves. */
  private readonly headBody = new Map<BuildingKind, Many>();
  private readonly headTrim = new Map<BuildingKind, Many>();
  private lastDraw = 0;
  private readonly crystals: Many;
  private readonly vents: Many;
  /** What a Hauler carries, in its bed: a little heap of the crystals it mined. */
  private readonly loads: Many;
  private readonly rings: Many;
  private readonly tracerMesh: Many;
  private readonly ballMesh: Many;
  private readonly flashMesh: Many;
  private readonly pulseMesh: Many;
  private readonly sparkMesh: Many;
  private readonly tracers: Tracer[] = [];
  private readonly shells: Shell[] = [];
  private readonly flashes: Flash[] = [];
  private readonly sparks: Spark[] = [];
  private readonly puffs: Puff[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly scorches: Scorch[] = [];
  private readonly lids: Lid[] = [];
  /** The parts of vehicles that turn to aim (see UNIT_HEADS). */
  private readonly gunBody = new Map<UnitKind, Many>();
  private readonly gunTrim = new Map<UnitKind, Many>();
  private readonly smokeMesh: Many;
  private readonly chunkMesh: Many;
  private readonly scorchMesh: Many;
  /** What is solid (pieces as drawn): a thrown unit's arc is kept under the floor over it, and pieces of an explosion come to rest on what is under them. */
  private readonly solids: Solids;
  private readonly solid: PhysicsShapeBox[] = [];
  private readonly troopers: Troopers;
  /** Units that have gone out of view, fading away. */
  private readonly leaving: SeenUnit[] = [];
  /** A building shown where it would go, before it is placed: asked for each frame it is wanted. */
  private readonly ghosts = new Map<BuildingKind, Mesh>();
  private ghostWanted: { kind: BuildingKind; x: number; z: number; ok: boolean; l: number } | null = null;
  private readonly ghostOk: StandardMaterial;
  private readonly ghostBad: StandardMaterial;

  constructor(game: PageGame) {
    const scene = (this.scene = game.scene);
    const matt = new StandardMaterial("snapwars-army", scene);
    matt.specularColor = new Color3(0.12, 0.12, 0.12);
    const glow = new StandardMaterial("snapwars-glow", scene);
    glow.disableLighting = true;
    glow.emissiveColor = Color3.White();
    const prepare = (mesh: Mesh, tinted: boolean, material: StandardMaterial, shadow: boolean) => {
      // Trim takes its colour from each instance, so it carries none of its own.
      if (tinted && mesh.isVerticesDataPresent(VertexBuffer.ColorKind)) mesh.removeVerticesData(VertexBuffer.ColorKind);
      mesh.material = material;
      mesh.receiveShadows = !tinted;
      if (shadow) game.shadows.addShadowCaster(mesh);
      return new Many(mesh, tinted);
    };
    this.troopers = new Troopers(scene, game.shadows);
    this.solids = new Solids(game.build, game.env);
    const seeThrough = (name: string, r: number, g: number, b: number) => {
      const m = new StandardMaterial(name, scene);
      m.disableLighting = true;
      m.emissiveColor = new Color3(r, g, b);
      m.alpha = 0.4;
      return m;
    };
    this.ghostOk = seeThrough("snapwars-ghost-ok", 0.35, 1, 0.5);
    this.ghostBad = seeThrough("snapwars-ghost-bad", 1, 0.3, 0.25);
    for (const kind of UNIT_KINDS) {
      // (Troopers are drawn as people, in poses: see troopers.ts.)
      if (kind === "trooper") continue;
      const model = unitModel(kind, scene);
      this.unitBody.set(kind, prepare(model.body, false, matt, true));
      const moving = UNIT_PARTS[kind];
      if (moving) this.unitParts.set(kind, moving.map((_, n) => prepare(unitPartModel(kind, n, scene), false, matt, true)));
      if (kind === "titan") for (const leg of titanLegModels(scene)) this.titanLegs.push(prepare(leg, false, matt, true));
      this.unitTrim.set(kind, prepare(model.trim, true, matt, false));
      const gun = unitHeadModel(kind, scene);
      if (gun) {
        this.gunBody.set(kind, prepare(gun.body, false, matt, true));
        this.gunTrim.set(kind, prepare(gun.trim, true, matt, false));
      }
    }
    for (const kind of BUILDING_KINDS) {
      const model = buildingModel(kind, scene);
      this.buildingBody.set(kind, prepare(model.body, false, matt, true));
      this.buildingTrim.set(kind, prepare(model.trim, true, matt, false));
      const head = headModel(kind, scene);
      if (head) {
        this.headBody.set(kind, prepare(head.body, false, matt, true));
        this.headTrim.set(kind, prepare(head.trim, true, matt, false));
      }
    }
    const crystalMat = new StandardMaterial("snapwars-crystal", scene);
    crystalMat.emissiveColor = new Color3(0.18, 0.32, 0.34);
    crystalMat.specularColor = new Color3(0.5, 0.5, 0.5);
    this.crystals = prepare(crystalModel(scene), false, crystalMat, false);
    this.vents = prepare(ventModel(scene), false, matt, false);
    const load = crystalModel(scene);
    load.name = "snapwars-load";
    this.loads = prepare(load, false, crystalMat, false);

    const ring = CreateTorus("snapwars-ring", { diameter: 2, thickness: 0.12, tessellation: 20 }, scene);
    this.rings = prepare(ring, true, glow, false);
    this.tracerMesh = prepare(CreateBox("snapwars-tracer", { width: 1, height: 1, depth: 1 }, scene), true, glow, false);
    this.ballMesh = prepare(CreateSphere("snapwars-shell", { diameter: 1, segments: 6 }, scene), true, glow, false);
    this.flashMesh = prepare(CreateSphere("snapwars-flash", { diameter: 1, segments: 8 }, scene), true, glow, false);
    this.pulseMesh = prepare(CreateTorus("snapwars-pulse", { diameter: 2, thickness: 0.2, tessellation: 28 }, scene), true, glow, false);
    this.sparkMesh = prepare(CreateBox("snapwars-spark", { size: 1 }, scene), true, glow, false);
    // Smoke: soft grey, see-through. Debris: dark chunks that cast shadows. Scorch: a dark mark lying on the ground.
    const smoke = new StandardMaterial("snapwars-smoke", scene);
    smoke.specularColor = Color3.Black();
    smoke.alpha = 0.5;
    this.smokeMesh = prepare(CreateSphere("snapwars-smoke", { diameter: 1, segments: 6 }, scene), true, smoke, false);
    this.chunkMesh = prepare(CreateBox("snapwars-chunk", { size: 1 }, scene), true, matt, true);
    const scorch = new StandardMaterial("snapwars-scorch", scene);
    scorch.specularColor = Color3.Black();
    scorch.alpha = 0.55;
    scorch.zOffset = -2;
    this.scorchMesh = prepare(CreateCylinder("snapwars-scorch", { diameter: 1, height: 0.02, tessellation: 14 }, scene), true, scorch, false);
  }

  /**
   * The server is about to send everything afresh (the connection was lost
   * and found again, say). What is drawn stays drawn meanwhile, so nothing
   * blinks; whatever has not been heard of again a moment later is gone.
   */
  refresh(now: number): void {
    this.refreshFrom = now;
  }
  private refreshFrom = 0;

  /** Lets go of what was not heard of again after `refresh`. */
  private settle(now: number): void {
    if (this.refreshFrom === 0 || now - this.refreshFrom < 1800) return;
    for (const u of [...this.units.values()]) if (u.at < this.refreshFrom) this.units.delete(u.id);
    for (const b of [...this.buildings.values()]) {
      if (b.at >= this.refreshFrom) continue;
      this.unsolid(b);
      this.buildings.delete(b.i);
    }
    this.refreshFrom = 0;
  }

  /** Forgets everything at once (another army is served now: none of this is theirs to see). */
  clear(): void {
    this.units.clear();
    this.leaving.length = 0;
    for (const b of this.buildings.values()) this.unsolid(b);
    this.buildings.clear();
    this.tracers.length = this.shells.length = this.flashes.length = this.sparks.length = this.puffs.length = this.chunks.length = this.lids.length = 0;
  }

  setFields(list: readonly WireField[]): void {
    this.fields.clear();
    for (const [id, kind, cx, cz, amount, full] of list) this.fields.set(id, { id, vent: kind === 1, cx, cz, amount, full });
  }

  /** Units seen or changed (see UNIT_FIELDS). */
  seeUnits(u: readonly number[], now: number): void {
    for (let i = 0; i + UNIT_FIELDS <= u.length; i += UNIT_FIELDS) {
      const id = u[i]!, kind = UNIT_KINDS[u[i + 1]! >> 4], owner = u[i + 1]! & 15;
      if (!kind) continue;
      const x = u[i + 2]! / 10, y = u[i + 3]! / 10, z = u[i + 4]! / 10;
      // The hull's heading, and above it where the gun points, plus one (0: along the hull; see wire.ts).
      const raw = u[i + 5]!;
      const h = ((raw & 255) / 255) * Math.PI * 2, gun = Math.floor(raw / 256);
      const a = gun > 0 ? ((gun - 1) / 255) * Math.PI * 2 : h;
      let unit = this.units.get(id);
      if (!unit) {
        unit = { id, kind, owner, fx: x, fy: y, fz: z, fh: h, tx: x, ty: y, tz: z, th: h, at: now, fa: a, ta: a, a, x, y, z, h, hp: 100, flags: 0, extra: 0, tumble: null, hitAt: -1e9, seenAt: now, goneAt: 0, firedAt: -1e9, muzzle: 0, smokeAt: 0, px: x, pz: z, drawnAt: now, speed: 0, stride: (id * 0.37) % 1, dist: id * 1.3, turning: 0, accel: 0, ph: h, stepping: 0, feet: 3 };
        this.units.set(id, unit);
      } else {
        unit.fa = unit.a;
        unit.ta = a;
        unit.fx = unit.x;
        unit.fy = unit.y;
        unit.fz = unit.z;
        unit.fh = unit.h;
        unit.tx = x;
        unit.ty = y;
        unit.tz = z;
        unit.th = h;
        unit.at = now;
      }
      unit.owner = owner;
      if (u[i + 6]! < unit.hp || u[i + 7]! & F_HIT) unit.hitAt = now;
      unit.hp = u[i + 6]!;
      unit.flags = u[i + 7]!;
      unit.extra = u[i + 8]!;
    }
  }

  /** Units no longer seen: id, why (1: destroyed, in a burst of sparks). */
  loseUnits(x: readonly number[], now: number): void {
    for (let i = 0; i + 1 < x.length; i += 2) {
      const unit = this.units.get(x[i]!);
      if (!unit) continue;
      this.units.delete(unit.id);
      if (x[i + 1] === 0) {
        // Out of view, not destroyed: it shrinks away, and whoever keeps reports is told where it was.
        unit.goneAt = now;
        this.leaving.push(unit);
        this.onUnseen(unit);
      }
      if (x[i + 1] === 1) {
        const def = UNITS[unit.kind];
        this.burst(unit.x, unit.y + def.height * 0.5, unit.z, def.radius, rgbOf(this.colorOf(unit.owner)), now);
        // A vehicle blows up: a fireball, smoke, pieces thrown out, a scorch mark, and its turret blown up into the air.
        if (unit.kind !== "trooper") this.explode(unit.x, def.air ? unit.y : unit.y + 0.6, unit.z, def.radius * 1.4, now, !def.air);
        if (this.gunBody.has(unit.kind)) {
          const a = Math.random() * Math.PI * 2;
          this.lids.push({ kind: unit.kind, color: rgbOf(this.colorOf(unit.owner)), x: unit.x, y: unit.y, z: unit.z, vx: Math.sin(a) * 2.5, vy: 9 + Math.random() * 4, vz: Math.cos(a) * 2.5, yaw: unit.a, spin: (Math.random() - 0.5) * 9, start: now });
        }
      }
    }
  }

  seeBuildings(list: readonly WireBuilding[], now: number): void {
    for (const b of list) {
      const kind = BUILDING_KINDS[b.k];
      if (!kind) continue;
      const old = this.buildings.get(b.i);
      // (A turret new to this page faces the middle of the map, where trouble comes from.)
      const out = Math.atan2(-b.x, -b.z);
      const seen: SeenBuilding = { ...b, kind, at: now, stale: false, staleAt: 0, yaw: old?.yaw ?? out, aim: old?.aim ?? out, side: old?.side ?? 1, body: old?.body ?? null, node: old?.node ?? null };
      this.buildings.set(b.i, seen);
      if (!seen.body) this.makeSolid(seen);
    }
  }

  loseBuildings(bx: readonly number[], now: number): void {
    for (let i = 0; i + 1 < bx.length; i += 2) {
      const b = this.buildings.get(bx[i]!);
      if (!b) continue;
      this.unsolid(b);
      this.buildings.delete(b.i);
      if (bx[i + 1] !== 1) continue;
      const size = BUILDINGS[b.kind].size * CELL;
      const c = rgbOf(this.colorOf(b.o));
      const base = baseOf(b);
      for (let n = 0; n < 4; n++) this.burst((b.x + Math.random() * BUILDINGS[b.kind].size) * CELL, base + 1 + Math.random() * BUILDINGS[b.kind].height * 0.6, (b.z + Math.random() * BUILDINGS[b.kind].size) * CELL, size * 0.3, c, now + n * 90);
      this.flashes.push({ x: b.x * CELL + size / 2, y: base + 2, z: b.z * CELL + size / 2, start: now, ms: 500, size: size * 1.3, color: [1, 0.75, 0.4], ring: false });
    }
  }

  /** A building is solid: builders bump into it, and the crosshair lands on it. */
  private makeSolid(b: SeenBuilding): void {
    const node = new TransformNode(`snapwars-solid-${b.i}`, this.scene);
    // As wide and tall as it is drawn (kit.ts: buildingBox).
    const box = buildingBox(b.kind, b.x, b.z, b.l ?? 0);
    node.position.set((box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2);
    const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(box[3] - box[0], box[4] - box[1], box[5] - box[2]), this.scene);
    body.shape = shape;
    this.solid.push(shape);
    b.body = body;
    b.node = node;
  }

  private unsolid(b: SeenBuilding): void {
    b.body?.shape?.dispose();
    b.body?.dispose();
    b.node?.dispose();
    b.body = b.node = null;
  }

  // ── Things that happen ─────────────────────────────────────────────────

  /** Shots (see ToPage "tick"): ten numbers each. */
  shots(s: readonly number[], now: number): void {
    for (let i = 0; i + 10 <= s.length; i += 10) {
      let fx = s[i]! / 10, fy = s[i + 1]! / 10, fz = s[i + 2]! / 10;
      let tx = s[i + 3]! / 10, ty = s[i + 4]! / 10, tz = s[i + 5]! / 10;
      const raw = s[i + 6]!, time = s[i + 7]! / 10, owner = s[i + 8]!, hit = s[i + 9]!;
      // The look, and above it who fired, plus one (see wire.ts).
      const look = raw & 7, by = (raw >> 3) - 1;
      const shooter = by > 0 ? this.units.get(by) : undefined;
      // A turret's shot: its head turns to face what it fired on, and the shot is drawn from a muzzle (they take turns), not from its middle.
      const turret = shooter ? null : this.turretAt(fx, fz, owner);
      if (turret) {
        const muzzle = MUZZLES[turret.kind]!;
        const size = BUILDINGS[turret.kind].size * CELL;
        const cx = turret.x * CELL + size / 2, cz = turret.z * CELL + size / 2;
        turret.aim = Math.atan2(tx - cx, tz - cz);
        turret.side = -turret.side;
        const sin = Math.sin(turret.aim), cos = Math.cos(turret.aim);
        const right = muzzle[0] * turret.side;
        fx = cx + right * cos + muzzle[2] * sin;
        fy = baseOf(turret) + muzzle[1];
        fz = cz - right * sin + muzzle[2] * cos;
      }
      // A unit's shot: from the end of its barrel (or its rifle), turned as it is aimed; its gun laid on what it fires at.
      if (shooter && !shooter.tumble) {
        shooter.firedAt = now;
        const aim = Math.atan2(tx - shooter.x, tz - shooter.z);
        const head = UNIT_HEADS[shooter.kind];
        if (head) shooter.ta = shooter.a = aim;
        else shooter.th = shooter.h = aim;
        const m = this.muzzleOf(shooter);
        if (m) [fx, fy, fz] = m;
      }
      // It lands on what it was aimed at: a point on its body, on the side facing the shot.
      const target = hit > 0 ? this.units.get(hit) : undefined;
      const building = hit < 0 ? this.buildings.get(-hit) : undefined;
      if (target && !target.tumble) {
        const td = UNITS[target.kind];
        const toward = Math.atan2(fx - target.x, fz - target.z), r = td.radius * (target.kind === "trooper" ? 0.3 : 0.55);
        const jitter = ((by * 7 + now) % 10) / 10 - 0.5;
        tx = target.x + Math.sin(toward + jitter * 0.8) * r;
        tz = target.z + Math.cos(toward + jitter * 0.8) * r;
        ty = target.y + (target.kind === "trooper" ? 1.15 + jitter * 0.3 : td.air ? 0.5 : Math.min(td.height * 0.55, 2.4) + jitter * 0.3);
      } else if (building) {
        const def = BUILDINGS[building.kind];
        const size = def.size * CELL;
        const cx = building.x * CELL + size / 2, cz = building.z * CELL + size / 2;
        const toward = Math.atan2(fx - cx, fz - cz);
        tx = cx + Math.sin(toward) * size * 0.42;
        tz = cz + Math.cos(toward) * size * 0.42;
        ty = baseOf(building) + Math.min(def.height * 0.4, 4);
      }
      const c = rgbOf(this.colorOf(owner));
      // Bright, in the general's colour.
      const bright: [number, number, number] = [0.45 + c[0] * 0.55, 0.45 + c[1] * 0.55, 0.45 + c[2] * 0.55];
      if (time > 0) this.shells.push({ fx, fy, fz, tx, ty, tz, start: now, ms: time * 1000, arc: Math.min(40, Math.hypot(tx - fx, tz - fz) * 0.28) });
      else if (look === 1 || look === 2) this.shells.push({ fx, fy, fz, tx, ty, tz, start: now, ms: Math.min(260, Math.hypot(tx - fx, tz - fz) * 4), arc: 0 });
      else this.tracers.push({ fx, fy, fz, tx, ty, tz, until: now + 90, color: bright, wide: look === 3 ? 0.22 : 0.09 });
      // The muzzle flash, and smoke from a big gun.
      this.flashes.push({ x: fx, y: fy, z: fz, start: now, ms: look === 0 ? 70 : 120, size: look === 0 ? 0.45 : 1.4, color: [1, 0.9, 0.6], ring: false });
      if (look === 1 && time === 0) this.puff(fx, fy, fz, 0.9, 1.6, 0.75, now);
      // Where a bullet lands (a shell's landing is its blast): a spark on metal, a puff of dust on anything else.
      if (time === 0 && look !== 1 && look !== 2) {
        const hard = (target && target.kind !== "trooper") || building;
        if (hard) for (let n = 0; n < 2; n++) this.sparks.push({ x: tx, y: ty, z: tz, vx: (Math.random() - 0.5) * 5, vy: 1 + Math.random() * 3, vz: (Math.random() - 0.5) * 5, start: now + 60, ms: 260, color: [1, 0.85, 0.5] });
        else this.puff(tx, ty, tz, 0.35, 0.6, 0.8, now + 60);
      }
      if (target) target.hitAt = now;
    }
  }

  /** Where a unit's next shot leaves it, as it is drawn now (the muzzles taking turns), or null for one with none. */
  muzzleOf(u: SeenUnit): [number, number, number] | null {
    const head = UNIT_HEADS[u.kind];
    const own = UNIT_MUZZLES[u.kind];
    const lift = UNITS[u.kind].air ? Math.sin(performance.now() / 1000 * 2.2 + u.id) * 0.25 : 0;
    if (head) {
      const m = head.muzzles[u.muzzle++ % head.muzzles.length]!;
      const [px, , pz] = head.pivot;
      // The pivot on the hull, turned with the hull; the muzzle about the pivot, turned with the gun.
      const sh = Math.sin(u.h), ch = Math.cos(u.h), sa = Math.sin(u.a), ca = Math.cos(u.a);
      const ox = px * ch + pz * sh, oz = -px * sh + pz * ch;
      const mx = m[0] - px, mz = m[2] - pz;
      return [u.x + ox + mx * ca + mz * sa, u.y + m[1] + lift, u.z + oz - mx * sa + mz * ca];
    }
    if (own) {
      const sh = Math.sin(u.h), ch = Math.cos(u.h);
      return [u.x + own[0] * ch + own[2] * sh, u.y + own[1] + lift, u.z - own[0] * sh + own[2] * ch];
    }
    return null;
  }

  /** A puff of smoke (or dust): `size` across to start, growing by `grow` as it rises and thins over `seconds`. `shade`: 0 black to 1 pale. */
  private puff(x: number, y: number, z: number, size: number, seconds: number, shade: number, now: number, rise = 1.2): void {
    if (this.puffs.length > 700) this.puffs.splice(0, this.puffs.length - 700);
    this.puffs.push({ x, y, z, vx: (Math.random() - 0.5) * 0.8, vy: rise * (0.6 + Math.random() * 0.8), vz: (Math.random() - 0.5) * 0.8, start: now, ms: seconds * 1000, size, grow: size * 2.2, shade });
  }

  /**
   * An explosion: a fireball that swells and fades, a ring along the ground,
   * smoke rolling up, pieces thrown out, and (on the ground) a scorch mark
   * left behind.
   */
  private explode(x: number, y: number, z: number, r: number, now: number, ground: boolean): void {
    // (A bright core, then a darker ball of fire behind it, both quick: the smoke is what lingers.)
    this.flashes.push({ x, y: Math.max(0.6, y), z, start: now, ms: 220, size: r * 1.8, color: [1, 0.86, 0.5], ring: false });
    this.flashes.push({ x, y: Math.max(0.8, y + r * 0.3), z, start: now + 40, ms: 360, size: r * 2.1, color: [0.95, 0.42, 0.1], ring: false });
    if (ground) this.flashes.push({ x, y: 0.15, z, start: now, ms: 460, size: r * 1.7, color: [1, 0.85, 0.6], ring: true });
    const puffs = Math.min(9, 3 + Math.round(r * 1.5));
    for (let n = 0; n < puffs; n++) {
      const a = (n / puffs) * Math.PI * 2;
      this.puff(x + Math.sin(a) * r * 0.4, Math.max(0.5, y) + Math.random() * r * 0.5, z + Math.cos(a) * r * 0.4, r * 0.7, 2 + Math.random() * 1.4, 0.18 + Math.random() * 0.25, now + 120 + n * 30, 1.6);
    }
    const chunks = Math.min(10, 3 + Math.round(r * 1.8));
    for (let n = 0; n < chunks; n++) {
      const a = Math.random() * Math.PI * 2, v = 3 + Math.random() * 6;
      // (Each comes to rest on whatever is under where it falls: worked out now, from where it is thrown.)
      const vx = Math.sin(a) * v, vz = Math.cos(a) * v, vy = 4 + Math.random() * 7, y0 = Math.max(0.4, y);
      const flight = (vy + Math.sqrt(vy * vy + 19.6 * y0)) / 9.8;
      const rest = this.solids.surfaceUnder(x + vx * flight, z + vz * flight, y0 + 0.5, 0);
      this.chunks.push({ x, y: y0, z, vx, vy, vz, start: now, ms: 1300 + Math.random() * 700, size: 0.15 + Math.random() * 0.25 * Math.min(2, r), spin: (Math.random() - 0.5) * 14, shade: 0.12 + Math.random() * 0.2, rest });
    }
    if (this.chunks.length > 400) this.chunks.splice(0, this.chunks.length - 400);
    if (ground) {
      // On what it blew up on: the ground, or a floor, a ramp, a roof.
      const on = this.solids.surfaceUnder(x, z, y + 0.6, 0);
      if (y - on < 3) this.scorches.push({ x, y: on, z, size: r * 2.2, start: now });
      if (this.scorches.length > SCORCHES) this.scorches.splice(0, this.scorches.length - SCORCHES);
    }
  }

  /** The turret of this owner's standing where a shot came from, if a turret fired it. */
  private turretAt(x: number, z: number, owner: number): SeenBuilding | null {
    for (const b of this.buildings.values()) {
      if (b.o !== owner || !MUZZLES[b.kind]) continue;
      const half = (BUILDINGS[b.kind].size * CELL) / 2;
      if (Math.abs(x - (b.x * CELL + half)) < half + 0.5 && Math.abs(z - (b.z * CELL + half)) < half + 0.5) return b;
    }
    return null;
  }

  /** Units thrown: eight numbers each. */
  tumbles(k: readonly number[], now: number): void {
    for (let i = 0; i + 8 <= k.length; i += 8) {
      const unit = this.units.get(k[i]!);
      if (!unit) continue;
      const tx = k[i + 4]! / 10, ty = k[i + 5]! / 10, tz = k[i + 6]! / 10;
      const def = UNITS[unit.kind];
      const far = Math.hypot(tx - unit.x, tz - unit.z);
      // As high as it is flung, but never through a floor or roof over it (it is kept under, with room for its body).
      const flung = unit.kind === "trooper" ? far * 0.45 + 2 : far * 0.35 + 1.2;
      const low = Math.max(unit.y, ty);
      const ceiling = Math.min(this.solids.ceilingOver(unit.x, unit.z, low + def.height, def.radius * 0.6, 40), this.solids.ceilingOver((unit.x + tx) / 2, (unit.z + tz) / 2, low + def.height, def.radius * 0.6, 40), this.solids.ceilingOver(tx, tz, low + def.height, def.radius * 0.6, 40));
      unit.tumble = {
        fx: unit.x, fy: unit.y, fz: unit.z, tx, ty, tz, start: now, ms: k[i + 7]! * 100, hop: Math.max(0, Math.min(flung, ceiling - low - def.height * 0.9)),
        // Each one turns over its own way.
        spin: (2 + (unit.id % 3)) * Math.PI * ((unit.id & 1) === 0 ? 1 : -1), axis: (unit.id % 5) / 5,
      };
    }
  }

  blasts(bl: readonly number[], now: number): void {
    for (let i = 0; i + 4 <= bl.length; i += 4) {
      const x = bl[i]! / 10, y = bl[i + 1]! / 10, z = bl[i + 2]! / 10, r = bl[i + 3]! / 10;
      this.explode(x, y, z, r, now, y < FLIGHT_HEIGHT / 2);
      for (let n = 0; n < 6; n++) {
        const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 7;
        this.sparks.push({ x, y: y + 0.4, z, vx: Math.sin(a) * v, vy: 5 + Math.random() * 7, vz: Math.cos(a) * v, start: now, ms: 500 + Math.random() * 300, color: [1, 0.7, 0.35] });
      }
    }
  }

  pulses(p: readonly number[], now: number, radius: number): void {
    for (let i = 0; i + 2 <= p.length; i += 2) this.flashes.push({ x: p[i]!, y: 1, z: p[i + 1]!, start: now, ms: 700, size: radius, color: [0.5, 0.9, 1], ring: true });
  }

  zaps(z: readonly number[], now: number): void {
    for (let i = 0; i + 6 <= z.length; i += 6) {
      const tx = z[i + 3]! / 10, ty = z[i + 4]! / 10, tz = z[i + 5]! / 10;
      this.tracers.push({ fx: z[i]! / 10, fy: z[i + 1]! / 10, fz: z[i + 2]! / 10, tx, ty, tz, until: now + 160, color: [0.6, 0.95, 1], wide: 0.3 });
      this.flashes.push({ x: tx, y: ty, z: tz, start: now, ms: 260, size: 5, color: [0.7, 0.95, 1], ring: false });
    }
  }

  /**
   * A shield touched: it shows itself for a moment, a bright patch where it was hit or run into and a ring round its
   * whole width on the ground (it is otherwise not to be seen).
   */
  shields(sh: readonly number[], now: number): void {
    for (let i = 0; i + 6 <= sh.length; i += 6) {
      this.flashes.push({ x: sh[i]! / 10, y: sh[i + 1]! / 10, z: sh[i + 2]! / 10, start: now, ms: 450, size: 3.5, color: [0.55, 0.85, 1], ring: false });
      this.flashes.push({ x: sh[i + 3]!, y: 0.6, z: sh[i + 4]!, start: now, ms: 650, size: sh[i + 5]!, color: [0.45, 0.8, 1], ring: true });
    }
  }

  /** Something destroyed: a burst of sparks, and it is gone. No wreck, nothing left lying. */
  private burst(x: number, y: number, z: number, size: number, color: [number, number, number], now: number): void {
    this.flashes.push({ x, y, z, start: now, ms: 260, size: size * 2.6, color: [1, 0.9, 0.7], ring: false });
    const n = Math.min(14, 6 + Math.round(size * 3));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 3 + Math.random() * 6;
      this.sparks.push({ x, y, z, vx: Math.sin(a) * v, vy: 3 + Math.random() * 8, vz: Math.cos(a) * v, start: now, ms: 450 + Math.random() * 400, color: i % 3 === 0 ? color : [1, 0.85, 0.5] });
    }
    if (this.sparks.length > 900) this.sparks.splice(0, this.sparks.length - 900);
  }

  // ── Every frame ────────────────────────────────────────────────────────

  update(now: number): void {
    this.settle(now);
    const time = now / 1000;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastDraw) / 1000));
    this.lastDraw = now;
    for (const m of [...this.gunBody.values(), ...this.gunTrim.values(), this.smokeMesh, this.chunkMesh, this.scorchMesh, ...this.headBody.values(), ...this.headTrim.values(), ...this.unitBody.values(), ...this.unitTrim.values(), ...[...this.unitParts.values()].flat(), ...this.titanLegs, ...this.buildingBody.values(), ...this.buildingTrim.values(), this.crystals, this.vents, this.loads, this.rings, this.tracerMesh, this.ballMesh, this.flashMesh, this.pulseMesh, this.sparkMesh]) m.begin();

    this.drawMarks();
    this.troopers.begin();
    // Coming into view or going out of it: whole and where it is, only see-through for a moment (out of the haze, and back into it).
    for (const u of this.units.values()) {
      fading(easeView((now - u.seenAt) / APPEAR_MS));
      this.drawUnit(u, now, time);
    }
    for (let i = this.leaving.length - 1; i >= 0; i--) {
      const u = this.leaving[i]!;
      const k = 1 - (now - u.goneAt) / APPEAR_MS;
      if (k <= 0) this.leaving.splice(i, 1);
      else {
        fading(easeView(k));
        this.drawUnit(u, now, time);
      }
    }
    fading(1);
    this.troopers.end();

    for (const b of this.buildings.values()) {
      const def = BUILDINGS[b.kind];
      const size = def.size * CELL;
      const x = b.x * CELL + size / 2, z = b.z * CELL + size / 2, y = baseOf(b);
      b.stale = !this.inSight(x, z);
      b.staleAt = b.stale ? b.staleAt || now : 0;
      // Printing: it rises out of the ground as it is made.
      const left = b.d > 0 ? Math.max(0, b.d - (now - b.at) / 1000) : 0;
      const grown = b.d > 0 ? 0.12 + 0.88 * (1 - left / def.time) : 1;
      const body = this.buildingBody.get(b.kind)!, trim = this.buildingTrim.get(b.kind)!;
      const i = body.add();
      place(body.matrices, i, x, y, z, 0, 0, 0, 1, grown, 1);
      const j = trim.add();
      trim.matrices.set(body.matrices.subarray(i * 16, i * 16 + 16), j * 16);
      const c = rgbOf(this.colorOf(b.o));
      const dim = b.stale ? 0.45 : b.st > 0 ? 0.5 : 1;
      trim.colors!.set([c[0] * dim, c[1] * dim, c[2] * dim, 1], j * 4);
      // A turret's head, turning quickly (a tenth of a second or so) to face what it last fired on.
      const head = this.headBody.get(b.kind);
      if (head) {
        b.yaw = turn(b.yaw, b.aim, Math.min(1, dt * 18));
        const h = head.add(), headTrim = this.headTrim.get(b.kind)!;
        place(head.matrices, h, x, y, z, b.yaw, 0, 0, 1, grown, 1);
        const t = headTrim.add();
        headTrim.matrices.set(head.matrices.subarray(h * 16, h * 16 + 16), t * 16);
        headTrim.colors!.set([c[0] * dim, c[1] * dim, c[2] * dim, 1], t * 4);
      }
      if (this.selectedBuildings.has(b.i)) this.ring(x, y + 0.15, z, size * 0.72, b.h);
    }

    for (const f of this.fields.values()) {
      const many = f.vent ? this.vents : this.crystals;
      const i = many.add();
      // Crystals shrink as they are dug out.
      const s = f.vent ? 1 : 0.35 + 0.65 * Math.min(1, f.amount / f.full);
      place(many.matrices, i, (f.cx + 0.5) * CELL, f.amount <= 0 && !f.vent ? -2.2 : 0, (f.cz + 0.5) * CELL, f.id * 1.7, 0, 0, 1, s, 1);
    }

    this.effects(now);
    this.drawGhost();
    for (const m of [...this.gunBody.values(), ...this.gunTrim.values(), this.smokeMesh, this.chunkMesh, this.scorchMesh, ...this.headBody.values(), ...this.headTrim.values(), ...this.unitBody.values(), ...this.unitTrim.values(), ...[...this.unitParts.values()].flat(), ...this.titanLegs, ...this.buildingBody.values(), ...this.buildingTrim.values(), this.crystals, this.vents, this.loads, this.rings, this.tracerMesh, this.ballMesh, this.flashMesh, this.pulseMesh, this.sparkMesh]) m.end();
  }

  /** One unit, where it is now: blended toward what the server last said, or thrown through the air. */
  private drawUnit(u: SeenUnit, now: number, time: number): void {
    const def = UNITS[u.kind];
    const person = u.kind === "trooper";
    let pitch = 0, roll = 0, lift = 0;
    /** A Trooper's pose (see troopers.ts). */
    let pose = POSE_STAND;
    let flying = false;
    if (u.tumble && now - u.tumble.start < u.tumble.ms + 500) {
      // Thrown: over and over through the air to where it lands, then a moment down before it rights itself.
      const t = u.tumble, p = Math.min(1, (now - t.start) / t.ms);
      u.x = t.fx + (t.tx - t.fx) * p;
      u.z = t.fz + (t.tz - t.fz) * p;
      // (How high: worked out when it was thrown, kept under anything over it.)
      u.y = t.fy + (t.ty - t.fy) * p + Math.sin(Math.PI * p) * t.hop;
      if (person) {
        if (p < 1) {
          flying = true;
          pose = flailFrame((now - t.start) / 1000, u.id);
          pitch = t.spin * p * 1.4 * (1 - t.axis * 0.5);
          roll = t.spin * p * t.axis;
        } else pose = POSE_DOWN;
      } else {
        const settle = p < 1 ? 1 : Math.max(0, 1 - (now - t.start - t.ms) / 500);
        const angle = (p < 1 ? t.spin * p : t.spin) * settle;
        pitch = angle * (1 - t.axis);
        roll = angle * t.axis;
        lift = def.radius * 0.5 * Math.min(1, Math.abs(Math.sin(angle)) + (p < 1 ? 0.3 : 0)) * settle;
      }
    } else if (u.goneAt === 0) {
      u.tumble = null;
      const k = Math.min(1, (now - u.at) / BLEND_MS);
      u.x = u.fx + (u.tx - u.fx) * k;
      u.y = u.fy + (u.ty - u.fy) * k;
      u.z = u.fz + (u.tz - u.fz) * k;
      u.h = turn(u.fh, u.th, k);
      u.a = turn(u.fa, u.ta, k);
      if (u.flags & F_DOWN) {
        if (person) pose = POSE_DOWN;
        else roll = 1.2;
      }
    }
    // How it is really moving, as drawn: its speed (smoothed over a few frames), how fast that is changing, how fast it
    // is turning, the ground covered (for a Trooper's stride, and back as well as forward for wheels).
    const dt = Math.min(0.1, Math.max(0, (now - u.drawnAt) / 1000));
    u.drawnAt = now;
    const mx = u.x - u.px, mz = u.z - u.pz;
    const moved = Math.hypot(mx, mz);
    u.px = u.x;
    u.pz = u.z;
    // (Thrown, or put somewhere far off at once: not walked.)
    if (dt > 0 && moved < 6 && !u.tumble) {
      const was = u.speed;
      u.speed += (moved / dt - u.speed) * Math.min(1, dt * 8);
      u.accel += ((u.speed - was) / dt - u.accel) * Math.min(1, dt * 5);
      u.stride += strideOn(moved, u.speed);
      u.dist += mx * Math.sin(u.h) + mz * Math.cos(u.h) >= 0 ? moved : -moved;
      let dh = (u.h - u.ph) % (Math.PI * 2);
      if (dh > Math.PI) dh -= Math.PI * 2;
      if (dh < -Math.PI) dh += Math.PI * 2;
      u.turning += (dh / dt - u.turning) * Math.min(1, dt * 6);
    } else if (u.tumble) u.speed = u.accel = u.turning = 0;
    u.ph = u.h;
    // On the move: really covering ground (not nudged on the spot by those round it).
    const moving = u.speed > 0.8;
    const c = rgbOf(this.colorOf(u.owner));
    // A flash of white when hit; cold and dim when stopped by an EMP.
    const flash = Math.max(0, 1 - (now - u.hitAt) / 160);
    const stun = u.flags & F_STUNNED ? 0.45 : 1;
    const r = (c[0] + (1 - c[0]) * flash) * stun, g = (c[1] + (1 - c[1]) * flash) * stun, b = (c[2] + (1 - c[2]) * flash) * stun + (stun < 1 ? 0.25 : 0);
    if (person) {
      let x = u.x, z = u.z, y = u.y;
      if (flying) y += TROOPER_MIDDLE;
      else if (pose === POSE_DOWN) y += 0.24;
      else if (now - u.hitAt < 220) {
        // A bullet: knocked back a step, on their heels, and on with it.
        pose = POSE_FLINCH;
        const back = 0.3 * Math.sin((Math.PI * (now - u.hitAt)) / 220);
        x -= Math.sin(u.h) * back;
        z -= Math.cos(u.h) * back;
      } else if (moving) pose = strideFrame(u.stride, u.speed);
      else if (u.flags & F_FIRING) pose = POSE_AIM;
      this.troopers.add(pose, x, y, z, u.h, pitch, roll, r, g, b);
    } else {
      // Drones hover; a Titan sways as it walks.
      let bob = 0;
      if (def.air) bob = Math.sin(time * 2.2 + u.id) * 0.25;
      // A Titan walks: it dips a little as each foot comes down (twice a cycle), and its hips sway over the foot it stands on.
      const phase = u.dist / TITAN_LEG.stride;
      if (u.kind === "titan") {
        u.stepping += ((moving ? 1 : 0) - u.stepping) * Math.min(1, dt * 4);
        if (!u.tumble && !(u.flags & F_DOWN)) {
          bob -= ((1 - Math.cos(phase * Math.PI * 4)) / 2) * 0.16 * u.stepping;
          roll += Math.sin(phase * Math.PI * 2) * 0.035 * u.stepping;
        }
      }
      // Struck: a jolt, rocked back from the hit, settling at once.
      const jolt = Math.max(0, 1 - (now - u.hitAt) / 260);
      if (jolt > 0 && !def.air && !u.tumble) {
        pitch -= Math.sin(jolt * Math.PI) * 0.07;
        roll += Math.sin(jolt * Math.PI * 2) * 0.03;
      }
      // How it rides as it goes (upright, and not a Titan, which walks: see its legs): a vehicle sits back as it speeds
      // up and dips as it brakes, leans out of a turn and bumps over the ground; a drone noses down to fly and banks into a turn.
      let sway = 0, lean = 0;
      if (!u.tumble && !(u.flags & F_DOWN) && u.kind !== "titan") {
        const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
        if (def.air) {
          sway = Math.min(0.25, u.speed * 0.02) - clamp(u.accel * 0.01, 0.08);
          lean = clamp(-u.turning * 0.2, 0.2);
        } else {
          sway = clamp(-u.accel * 0.012, 0.07);
          lean = clamp(u.turning * u.speed * 0.008, 0.08);
          const going = Math.min(1, u.speed / 6);
          bob += UNIT_PARTS[u.kind]?.[0]?.steer ? Math.sin(u.dist * 2.2 + u.id) * 0.02 * going : Math.abs(Math.sin(u.dist * 1.6)) * 0.012 * going;
        }
      }
      const body = this.unitBody.get(u.kind)!, trim = this.unitTrim.get(u.kind)!;
      const i = body.add();
      place(body.matrices, i, u.x, u.y + bob + lift, u.z, u.h, pitch + sway, roll + lean);
      const j = trim.add();
      trim.matrices.set(body.matrices.subarray(i * 16, i * 16 + 16), j * 16);
      trim.colors!.set([r, g, b, 1], j * 4);
      if (u.kind === "titan") this.titanWalks(u, body.matrices, i, phase, bob, now);
      // Its moving parts, on the hull as it is placed: wheels rolling with the ground covered (the front ones steered into a
      // turn), rotor blades spinning, the artillery's legs down while it is set up and folded while it is not.
      const partsOf = this.unitParts.get(u.kind);
      if (partsOf) {
        const specs = UNIT_PARTS[u.kind]!;
        const steer = Math.max(-0.5, Math.min(0.5, u.turning * 0.6));
        for (let n = 0; n < specs.length; n++) {
          const spec = specs[n]!, m = partsOf[n]!;
          if ((spec.motion === "legsDown" && !(u.flags & F_DEPLOYED)) || (spec.motion === "legsUp" && u.flags & F_DEPLOYED)) continue;
          const spin = spec.motion === "wheel" ? u.dist / spec.radius : 0;
          const turned = spec.motion === "rotor" ? time * (u.flags & F_STUNNED ? 4 : 30) + u.id : spec.steer ? steer : 0;
          // (The index first: `matrices` is the list the last add went to, solid or fading.)
          for (const [lx, ly, lz] of spec.at) {
            const k = m.add();
            placeOn(m.matrices, k, body.matrices, i, lx, ly, lz, spin, turned);
          }
        }
      }
      // Its turret (launcher, upper body), turned to where it aims, kicking back as it fires. Thrown or lying on its side, it goes with the hull.
      const gun = this.gunBody.get(u.kind);
      if (gun) {
        const gunTrim = this.gunTrim.get(u.kind)!;
        const k = gun.add(), t = gunTrim.add();
        const head = UNIT_HEADS[u.kind]!;
        if (pitch !== 0 || roll !== 0 || u.tumble) place(gun.matrices, k, u.x, u.y + bob + lift, u.z, u.h, pitch, roll);
        else {
          const kick = head.recoil * Math.max(0, 1 - (now - u.firedAt) / 180);
          const [px, , pz] = head.pivot;
          const sh = Math.sin(u.h), ch = Math.cos(u.h), sa = Math.sin(u.a), ca = Math.cos(u.a);
          // (Turned about its pivot on the hull: the pivot where the hull puts it, the rest about it as the gun is laid.)
          const ox = px * ch + pz * sh - (px * ca + pz * sa), oz = -px * sh + pz * ch - (-px * sa + pz * ca);
          // (Tipped with the hull as it rides, as near as matters.)
          const off = Math.cos(u.a - u.h);
          place(gun.matrices, k, u.x + ox - sa * kick, u.y + bob + lift, u.z + oz - ca * kick, u.a, sway * off, lean * off);
        }
        gunTrim.matrices.set(gun.matrices.subarray(k * 16, k * 16 + 16), t * 16);
        gunTrim.colors!.set([r, g, b, 1], t * 4);
      }
      // Badly hit, it smokes; nearly done for, it burns.
      if (u.goneAt === 0 && u.hp < 50 && now - u.smokeAt > (u.hp < 25 ? 140 : 260)) {
        u.smokeAt = now;
        const top = u.y + bob + lift + Math.min(def.height, 3) * 0.85;
        this.puff(u.x, top, u.z, def.radius * 0.45, 1.8, u.hp < 25 ? 0.12 : 0.3, now, 1.6);
        if (u.hp < 25) this.flashes.push({ x: u.x + (Math.random() - 0.5) * def.radius * 0.6, y: top - 0.2, z: u.z + (Math.random() - 0.5) * def.radius * 0.6, start: now, ms: 180, size: def.radius * 0.5, color: [1, 0.55, 0.15], ring: false });
      }
      // A Hauler on its way back shows what it mined: crystals heaped in its bed.
      if (u.kind === "hauler" && u.flags & F_LOADED && pitch === 0 && roll === 0) {
        const k = this.loads.add();
        const back = -0.55, size = 0.34;
        place(this.loads.matrices, k, u.x + Math.sin(u.h) * back, u.y + 0.84, u.z + Math.cos(u.h) * back, u.h + u.id, 0, 0, size, size, size);
      }
    }
    if (u.goneAt === 0 && this.selected.has(u.id)) this.ring(u.x, def.air ? Math.max(0.12, u.y - FLIGHT_HEIGHT + 0.12) : u.y + 0.12, u.z, def.radius + 0.5, u.hp);
  }

  /**
   * A Titan's legs, on its pelvis as it is placed (`on`, entry `at`, drawn
   * `bob` up or down): each foot planted while the body goes on over it, then
   * lifted and swung ahead to come down again (the other half a cycle after),
   * by the ground covered, so the feet never slide; the knee where a thigh
   * and a shin of their lengths meet between the hip and the ankle (bending
   * back, as a Titan's does). Each foot coming down raises a little dust.
   */
  private titanWalks(u: SeenUnit, on: Float32Array, at: number, phase: number, bob: number, now: number): void {
    const L = TITAN_LEG, [thighs, shins, feet] = this.titanLegs as [Many, Many, Many];
    const duty = 0.55, half = ((duty * L.stride) / 2) * u.stepping;
    const reach = L.thigh + L.shin - 0.01;
    /** The turn about its own x that points a part's down (-y) from one point to another, in the (z, y) of the hull. */
    const toward = (z0: number, y0: number, z1: number, y1: number) => Math.atan2(-(z1 - z0), -(y1 - y0));
    const o = at * 16;
    for (const side of [-1, 1] as const) {
      const p = phase + (side > 0 ? 0.5 : 0), t = p - Math.floor(p);
      let fz: number, lift = 0;
      if (t < duty) fz = half - (t / duty) * 2 * half;
      else {
        const k = (t - duty) / (1 - duty);
        fz = -half + k * 2 * half;
        lift = Math.sin(Math.PI * k) * 0.7 * u.stepping;
      }
      const hx = side * L.hipX, hy = L.hipY, hz = L.hipZ;
      // The ankle, over its sole on the ground (the hull is drawn `bob` up from it).
      let dz = 0.1 + fz - hz, dy = L.ankle + lift - bob - hy;
      let d = Math.hypot(dz, dy);
      if (d > reach) {
        dz *= reach / d;
        dy *= reach / d;
        d = reach;
      }
      const uz = dz / d, uy = dy / d;
      const cos = Math.max(-1, Math.min(1, (L.thigh * L.thigh + d * d - L.shin * L.shin) / (2 * L.thigh * d)));
      const sin = Math.sqrt(1 - cos * cos);
      const kz = hz + L.thigh * (cos * uz + sin * uy), ky = hy + L.thigh * (cos * uy - sin * uz);
      const az = hz + dz, ay = hy + dy;
      // (The index first: `matrices` is the list the last add went to, solid or fading.)
      const ti = thighs.add(), si = shins.add(), fi = feet.add();
      placeOn(thighs.matrices, ti, on, at, hx, hy, hz, toward(hz, hy, kz, ky));
      placeOn(shins.matrices, si, on, at, hx, ky, kz, toward(kz, ky, az, ay));
      placeOn(feet.matrices, fi, on, at, hx, ay, az);
      // A foot coming down: dust where it lands.
      const bit = side > 0 ? 2 : 1, down = t < duty;
      if (down && !(u.feet & bit) && u.stepping > 0.5 && u.goneAt === 0) {
        const sole = L.ankle;
        const wx = hx * on[o]! + (ay - sole) * on[o + 4]! + az * on[o + 8]! + on[o + 12]!;
        const wy = hx * on[o + 1]! + (ay - sole) * on[o + 5]! + az * on[o + 9]! + on[o + 13]!;
        const wz = hx * on[o + 2]! + (ay - sole) * on[o + 6]! + az * on[o + 10]! + on[o + 14]!;
        this.puff(wx, wy + 0.2, wz, 0.9, 0.9, 0.78, now, 0.4);
      }
      u.feet = down ? u.feet | bit : u.feet & ~bit;
    }
  }

  /**
   * Shows a building where it would go, before it is placed: its own shape,
   * see-through, green where it may go and red where it may not. Asked for
   * each frame it is wanted; gone the frame it is not.
   */
  /** Shows where a building would go (`l`: up on the floor of that storey, a turret). */
  ghost(kind: BuildingKind, x: number, z: number, ok: boolean, l = 0): void {
    this.ghostWanted = { kind, x, z, ok, l };
  }

  private drawGhost(): void {
    const want = this.ghostWanted;
    this.ghostWanted = null;
    for (const [kind, mesh] of this.ghosts) if (kind !== want?.kind) mesh.setEnabled(false);
    if (!want) return;
    let mesh = this.ghosts.get(want.kind);
    if (!mesh) {
      const model = buildingModel(want.kind, this.scene), head = headModel(want.kind, this.scene);
      const all = [model.body, model.trim, ...(head ? [head.body, head.trim] : [])];
      for (const part of all) if (part.isVerticesDataPresent(VertexBuffer.ColorKind)) part.removeVerticesData(VertexBuffer.ColorKind);
      mesh = Mesh.MergeMeshes(all, true, true)!;
      mesh.name = `snapwars-ghost-${want.kind}`;
      mesh.isPickable = false;
      this.ghosts.set(want.kind, mesh);
    }
    mesh.material = want.ok ? this.ghostOk : this.ghostBad;
    mesh.position.set(want.x, want.l * LEVEL + 0.02, want.z);
    mesh.setEnabled(true);
  }

  /** A ring on the ground under something selected: green, through amber, to red as it is worn down. */
  private ring(x: number, y: number, z: number, radius: number, hp: number): void {
    const i = this.rings.add();
    place(this.rings.matrices, i, x, y, z, 0, 0, 0, radius, 1, radius);
    const k = Math.max(0, Math.min(1, hp / 100));
    this.rings.colors!.set([k > 0.5 ? (1 - k) * 2 * 0.9 + 0.1 : 1, k > 0.5 ? 1 : k * 2 * 0.85 + 0.1, 0.25, 1], i * 4);
  }

  /**
   * A mark on the ground (where a building would go, where an order would be
   * sent): a ring of this colour for the next frame drawn. Kept until `update`,
   * which starts the rings afresh each frame (a ring added straight away, before
   * that, would be wiped).
   */
  mark(x: number, y: number, z: number, radius: number, color: readonly [number, number, number]): void {
    this.marks.push(x, y, z, radius, color[0], color[1], color[2]);
  }
  /** The marks asked for since the last frame: x, y, z, radius, r, g, b each. */
  private marks: number[] = [];

  private drawMarks(): void {
    const m = this.marks;
    for (let k = 0; k < m.length; k += 7) {
      const i = this.rings.add();
      place(this.rings.matrices, i, m[k]!, m[k + 1]! + 0.14, m[k + 2]!, 0, 0, 0, m[k + 3]!, 1, m[k + 3]!);
      this.rings.colors!.set([m[k + 4]!, m[k + 5]!, m[k + 6]!, 1], i * 4);
    }
    m.length = 0;
  }

  /** Marks that last a moment (an order given): drawn by `effects`. */
  ping(x: number, y: number, z: number, color: [number, number, number], now: number): void {
    this.flashes.push({ x, y: y + 0.15, z, start: now, ms: 450, size: 2.2, color, ring: true });
  }

  private effects(now: number): void {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i]!;
      const t = (now - p.start) / 1000, k = (now - p.start) / p.ms;
      if (k >= 1) {
        this.puffs.splice(i, 1);
        continue;
      }
      if (k < 0) continue;
      const j = this.smokeMesh.add();
      // Swells as it rises and slows, and thins away (it shrinks a little at the very end).
      const size = (p.size + p.grow * Math.sqrt(k)) * (k > 0.8 ? 1 - (k - 0.8) * 2.5 : 1);
      place(this.smokeMesh.matrices, j, p.x + p.vx * t, p.y + p.vy * t * (1 - k * 0.4), p.z + p.vz * t, 0, 0, 0, size, size * 0.85, size);
      const c = p.shade + (1 - p.shade) * k * 0.35;
      this.smokeMesh.colors!.set([c, c * 0.97, c * 0.93, 1], j * 4);
    }
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i]!;
      const t = (now - c.start) / 1000;
      if (t * 1000 >= c.ms) {
        this.chunks.splice(i, 1);
        continue;
      }
      if (t < 0) continue;
      // Up and out, then down; on what it lands on it lies still.
      const floor = c.rest + c.size / 2;
      let y = c.y + c.vy * t - 4.9 * t * t, f = t;
      if (y < floor && t > 0.05) {
        const land = (c.vy + Math.sqrt(c.vy * c.vy + 19.6 * Math.max(0, c.y - floor))) / 9.8;
        f = Math.min(t, land);
        y = floor;
      }
      const j = this.chunkMesh.add();
      const s = c.size * (t * 1000 > c.ms - 250 ? (c.ms - t * 1000) / 250 : 1);
      place(this.chunkMesh.matrices, j, c.x + c.vx * f, y, c.z + c.vz * f, c.spin * f, c.spin * f * 0.7, 0, s, s * 0.7, s);
      this.chunkMesh.colors!.set([c.shade, c.shade, c.shade * 1.05, 1], j * 4);
    }
    for (let i = this.scorches.length - 1; i >= 0; i--) {
      const m = this.scorches[i]!;
      const k = (now - m.start) / SCORCH_MS;
      if (k >= 1) {
        this.scorches.splice(i, 1);
        continue;
      }
      if (k < 0) continue;
      const j = this.scorchMesh.add();
      // (Fades in its last quarter by drawing in from its edge.)
      const size = m.size * (k > 0.75 ? 1 - (k - 0.75) * 4 : 1);
      place(this.scorchMesh.matrices, j, m.x, m.y + 0.04 + (i % 7) * 0.002, m.z, i, 0, 0, size, 1, size);
      this.scorchMesh.colors!.set([0.09, 0.08, 0.07, 1], j * 4);
    }
    for (let i = this.lids.length - 1; i >= 0; i--) {
      const l = this.lids[i]!;
      const t = (now - l.start) / 1000;
      const y = l.y + l.vy * t - 9.8 * t * t;
      if (t > 0.4 && y < l.y) {
        // Down again: a last burst, and it is gone with the rest.
        this.burst(l.x + l.vx * t, Math.max(0.5, y + 1), l.z + l.vz * t, 1, l.color, now);
        this.lids.splice(i, 1);
        continue;
      }
      const gun = this.gunBody.get(l.kind), gunTrim = this.gunTrim.get(l.kind);
      if (!gun || !gunTrim) continue;
      const k = gun.add(), m = gunTrim.add();
      place(gun.matrices, k, l.x + l.vx * t, y, l.z + l.vz * t, l.yaw + l.spin * t * 0.4, l.spin * t, l.spin * t * 0.5);
      gunTrim.matrices.set(gun.matrices.subarray(k * 16, k * 16 + 16), m * 16);
      gunTrim.colors!.set([l.color[0] * 0.6, l.color[1] * 0.6, l.color[2] * 0.6, 1], m * 4);
    }
    const stretch = (many: Many, fx: number, fy: number, fz: number, tx: number, ty: number, tz: number, wide: number, color: readonly [number, number, number]) => {
      const dx = tx - fx, dy = ty - fy, dz = tz - fz;
      const len = Math.hypot(dx, dy, dz) || 0.01;
      const i = many.add();
      place(many.matrices, i, (fx + tx) / 2, (fy + ty) / 2, (fz + tz) / 2, Math.atan2(dx, dz), -Math.asin(dy / len), 0, wide, wide, len);
      many.colors!.set([color[0], color[1], color[2], 1], i * 4);
    };
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const t = this.tracers[i]!;
      if (now >= t.until) {
        this.tracers.splice(i, 1);
        continue;
      }
      stretch(this.tracerMesh, t.fx, t.fy, t.fz, t.tx, t.ty, t.tz, t.wide, t.color);
    }
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i]!;
      const p = (now - s.start) / s.ms;
      if (p >= 1) {
        this.shells.splice(i, 1);
        continue;
      }
      if (p < 0) continue;
      const j = this.ballMesh.add();
      const size = s.arc > 0 ? 0.9 : 0.45;
      place(this.ballMesh.matrices, j, s.fx + (s.tx - s.fx) * p, s.fy + (s.ty - s.fy) * p + Math.sin(Math.PI * p) * s.arc, s.fz + (s.tz - s.fz) * p, 0, 0, 0, size, size, size);
      this.ballMesh.colors!.set([1, 0.86, 0.45, 1], j * 4);
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i]!;
      const p = (now - f.start) / f.ms;
      if (p >= 1) {
        this.flashes.splice(i, 1);
        continue;
      }
      if (p < 0) continue;
      const many = f.ring ? this.pulseMesh : this.flashMesh;
      const j = many.add();
      // Out fast, then it fades by shrinking away.
      const s = f.ring ? f.size * (0.2 + 0.8 * p) : f.size * (p < 0.3 ? p / 0.3 : 1 - (p - 0.3) / 0.7);
      place(many.matrices, j, f.x, f.y, f.z, 0, 0, 0, s, f.ring ? Math.max(0.05, 1 - p) : s, s);
      const fade = f.ring ? 1 - p * 0.6 : 1;
      many.colors!.set([f.color[0] * fade, f.color[1] * fade, f.color[2] * fade, 1], j * 4);
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i]!;
      const t = (now - s.start) / 1000;
      if (t * 1000 >= s.ms) {
        this.sparks.splice(i, 1);
        continue;
      }
      if (t < 0) continue;
      const y = s.y + s.vy * t - 9.8 * t * t;
      if (y < 0) continue;
      const j = this.sparkMesh.add();
      const size = 0.28 * (1 - (t * 1000) / s.ms) + 0.05;
      place(this.sparkMesh.matrices, j, s.x + s.vx * t, y, s.z + s.vz * t, t * 9, t * 7, 0, size, size, size);
      this.sparkMesh.colors!.set([s.color[0], s.color[1], s.color[2], 1], j * 4);
    }
  }
}
