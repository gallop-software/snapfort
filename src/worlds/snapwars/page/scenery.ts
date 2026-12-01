import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import { Scene } from "@babylonjs/core/scene";
import { CELL } from "../../../game/constants";
import { rng } from "../../../render/paint";
import type { Scenery } from "../../pageDoors";
import { groundTexture, landTexture, skyTexture, sunTexture } from "./textures";

/**
 * SnapWars's scenery: a dry lakebed under a hard blue sky, the sun high and
 * white, shadows crisp. The building area is 960 m square and dead flat, with
 * nothing on it but its texture (the war draws its own things on the ground).
 * Everything else stands outside it, on the horizon: low mountains all round,
 * fields of solar panels, two launch towers with their rockets, a spaceport
 * (towers, domes, landing decks with ships on them) and a launch track. All
 * of that is one mesh that never moves.
 *
 * Copied from Earth (2026-11-25) and changed from there; the two share no code.
 */

const HAZE = new Color3(0.92, 0.9, 0.85);
// The area is twice as wide as other worlds', and a general wants to see across it.
const FOG_START = 320, FOG_END = 2500;
const SHADOW_REACH = 150;
/** The ground runs out under the mountains' feet, well past the building area. */
const GROUND_SIZE = 3200;
/** Which way the sunlight travels. */
const SUNLIGHT = new Vector3(-0.42, -1, 0.34).normalize();

type RGB = readonly [number, number, number];

/**
 * Collects flat-coloured triangles for one mesh. Every face is shaded here,
 * once, by how it faces the sun, so the mesh needs no lighting when drawn.
 */
class Solid {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  readonly indices: number[] = [];

  /** A flat face of three or four corners in one colour (or one colour per corner). `lit` false leaves the colour as given. */
  face(points: readonly (readonly [number, number, number])[], color: RGB | readonly RGB[], lit = true): void {
    const [a, b, c] = [points[0]!, points[1]!, points[2]!];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    // Faces are seen from both sides, so a sloping face is taken to look upward; an upright one
    // could look either way, and gets the light of whichever side is sunnier. The sky fills in the rest.
    const toSun = -(nx * SUNLIGHT.x + ny * SUNLIGHT.y + nz * SUNLIGHT.z);
    const facing = ny > 0.05 ? Math.max(0, toSun) : ny < -0.05 ? Math.max(0, -toSun) : Math.abs(toSun);
    const shade = lit ? 0.55 + 0.55 * facing : 1;
    const base = this.positions.length / 3;
    points.forEach((p, i) => {
      this.positions.push(p[0], p[1], p[2]);
      const [r, g, b] = (typeof color[0] === "number" ? color : color[i]) as RGB;
      this.colors.push(Math.min(1, r * shade), Math.min(1, g * shade), Math.min(1, b * shade), 1);
    });
    for (let i = 1; i < points.length - 1; i++) this.indices.push(base, base + i, base + i + 1);
  }

  /** An upright box on the ground plan, turned `yaw` about the vertical. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: RGB, yaw = 0): void {
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const at = (dx: number, dy: number, dz: number): [number, number, number] => [x + dx * cos + dz * sin, y + dy, z - dx * sin + dz * cos];
    const a = w / 2, e = d / 2;
    const low = [at(-a, 0, -e), at(a, 0, -e), at(a, 0, e), at(-a, 0, e)];
    const high = [at(-a, h, -e), at(a, h, -e), at(a, h, e), at(-a, h, e)];
    for (let i = 0; i < 4; i++) this.face([low[i]!, low[(i + 1) % 4]!, high[(i + 1) % 4]!, high[i]!], color);
    this.face(high, color);
  }

  /** An upright tube of `sides` flat sides, from radius `r0` at the bottom to `r1` at the top (0 for a point). */
  tube(x: number, y: number, z: number, r0: number, r1: number, h: number, sides: number, color: RGB): void {
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
      const low0: [number, number, number] = [x + Math.cos(a0) * r0, y, z + Math.sin(a0) * r0];
      const low1: [number, number, number] = [x + Math.cos(a1) * r0, y, z + Math.sin(a1) * r0];
      const high0: [number, number, number] = [x + Math.cos(a0) * r1, y + h, z + Math.sin(a0) * r1];
      const high1: [number, number, number] = [x + Math.cos(a1) * r1, y + h, z + Math.sin(a1) * r1];
      if (r1 > 0) this.face([low0, low1, high1, high0], color);
      else this.face([low0, low1, high0], color);
    }
  }

  mesh(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    data.positions = this.positions;
    data.colors = this.colors;
    data.indices = this.indices;
    data.applyToMesh(mesh);
    return mesh;
  }
}

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * A range of low desert mountains in a ring round the lakebed: bare faceted
 * rock, banded, paler and bluer toward its foot where the haze lies. `inner`
 * is how far out its foot starts; the ridge is `depth` further.
 */
function mountains(solid: Solid, seed: number, inner: number, depth: number, low: number, high: number, rock: RGB): void {
  const r = rng(seed);
  const columns = 120;
  const phases = [r() * 6.3, r() * 6.3, r() * 6.3, r() * 6.3];
  const foot: RGB = mix(rock, [HAZE.r, HAZE.g, HAZE.b], 0.5);
  const dark: RGB = [rock[0] * 0.8, rock[1] * 0.78, rock[2] * 0.8];
  // Rows from the foot to the ridge: an apron of fans, a shoulder, then the crest.
  const rows: [number, number, number][][] = [];
  for (let i = 0; i < columns; i++) {
    const a = (i / columns) * Math.PI * 2;
    // Peaks and saddles: slow swells with sharper teeth on top, never quite down to the ground.
    const swell = 0.5 + 0.28 * Math.sin(a * 3 + phases[0]!) + 0.16 * Math.sin(a * 7 + phases[1]!) + 0.1 * Math.sin(a * 17 + phases[2]!);
    const top = low + (high - low) * Math.max(0.04, Math.min(1, swell + (r() - 0.5) * 0.22));
    const out = 40 * Math.sin(a * 5 + phases[3]!) + (r() - 0.5) * 30;
    // Each point is nudged sideways too, so the slopes do not line up in panels like a fence.
    const at = (d: number, y: number): [number, number, number] => {
      const b = a + ((r() - 0.5) * 0.7 * Math.PI * 2) / columns;
      return [Math.cos(b) * (inner + out + d), y, Math.sin(b) * (inner + out + d)];
    };
    rows.push([at(0, -1), at(depth * 0.3, top * (0.1 + r() * 0.06)), at(depth * (0.6 + r() * 0.12), top * (0.5 + r() * 0.2)), at(depth, top), at(depth * 1.9, top * 0.5)]);
  }
  const colours: RGB[] = [foot, mix(foot, rock, 0.5), rock, dark, dark];
  for (let i = 0; i < columns; i++) {
    const a = rows[i]!, b = rows[(i + 1) % columns]!;
    for (let j = 0; j < 4; j++) {
      // Two triangles a square, split the same way every time, each with the colours of its own corners.
      const tint = 0.94 + r() * 0.12;
      const c0 = colours[j]!.map((v) => v * tint) as unknown as RGB, c1 = colours[j + 1]!.map((v) => v * tint) as unknown as RGB;
      solid.face([a[j]!, b[j]!, a[j + 1]!], [c0, c0, c1]);
      solid.face([b[j]!, b[j + 1]!, a[j + 1]!], [c0, c1, c1]);
    }
  }
}

/** A field of solar panels: long rows tilted to the south (-z), dark blue, on a pale service pad. */
function solarField(solid: Solid, x: number, z: number, yaw: number, rows: number, length: number): void {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const at = (dx: number, y: number, dz: number): [number, number, number] => [x + dx * cos + dz * sin, y, z - dx * sin + dz * cos];
  const glass: RGB = [0.1, 0.16, 0.3], back: RGB = [0.25, 0.27, 0.3], rim: RGB = [0.82, 0.86, 0.9];
  const pitch = 13;
  for (let i = 0; i < rows; i++) {
    const dz = (i - (rows - 1) / 2) * pitch;
    const a = length / 2;
    // The panel leans back: its low edge to the front, its high edge behind, with a bright rim along the top.
    solid.face([at(-a, 1.2, dz - 3.2), at(a, 1.2, dz - 3.2), at(a, 6.6, dz + 3.2), at(-a, 6.6, dz + 3.2)], glass, false);
    solid.face([at(-a, 6.6, dz + 3.2), at(a, 6.6, dz + 3.2), at(a, 7.1, dz + 3.4), at(-a, 7.1, dz + 3.4)], rim, false);
    // What holds it up, seen from behind and from the ends.
    solid.face([at(-a, 0, dz + 3.3), at(a, 0, dz + 3.3), at(a, 6.6, dz + 3.3), at(-a, 6.6, dz + 3.3)], back, false);
  }
  // The inverter house at one end.
  solid.box(...at(length / 2 + 14, 0, 0), 10, 6, 16, [0.86, 0.87, 0.86], yaw);
}

/** Lights that are on by day: seen at their own colour, whichever way they face. */
const GLOW: RGB = [0.42, 0.93, 1], AMBER: RGB = [1, 0.72, 0.3];
const HULL: RGB = [0.9, 0.92, 0.95], STEEL: RGB = [0.8, 0.83, 0.87], PANEL: RGB = [0.6, 0.64, 0.69], DARK: RGB = [0.17, 0.19, 0.23];
type Point = readonly [number, number, number];

/** A place turned `yaw` about the vertical: its own sideways, height and forward, as the world's. */
const placed = (x: number, z: number, yaw: number) => {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  return (dx: number, y: number, dz: number): [number, number, number] => [x + dx * cos + dz * sin, y, z - dx * sin + dz * cos];
};

/** A tube of light round something upright. */
function band(solid: Solid, x: number, y: number, z: number, radius: number, h: number, sides: number, color: RGB): void {
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2, b = ((i + 1) / sides) * Math.PI * 2;
    const at = (t: number, up: number): Point => [x + Math.cos(t) * radius, y + up, z + Math.sin(t) * radius];
    solid.face([at(a, 0), at(b, 0), at(b, h), at(a, h)], color, false);
  }
}

/** A slim tower of the spaceport: a tall body drawn in and let out again, seams of light, a round deck near its top, and a mast. */
function spire(solid: Solid, x: number, z: number, h: number, deck: number): void {
  const w = h * 0.054;
  solid.tube(x, 0, z, w * 1.9, w * 1.15, h * 0.12, 10, PANEL);
  solid.tube(x, h * 0.12, z, w * 1.15, w * 0.72, h * 0.4, 10, HULL);
  solid.tube(x, h * 0.52, z, w * 0.72, w * 0.95, h * 0.24, 10, HULL);
  band(solid, x, h * 0.3, z, w * 0.99, 1.5, 10, GLOW);
  band(solid, x, h * 0.52, z, w * 0.8, 1.5, 10, GLOW);
  // The deck: a dish with a lit rim, and a glass crown over it.
  const y = h * 0.76;
  solid.tube(x, y, z, w * 0.95, deck, h * 0.035, 14, PANEL);
  band(solid, x, y + h * 0.035, z, deck, 1.7, 14, GLOW);
  solid.tube(x, y + h * 0.035 + 1.7, z, deck, w * 0.8, h * 0.03, 14, HULL);
  solid.tube(x, y + h * 0.065 + 1.7, z, w * 0.8, w * 0.36, h * 0.13, 10, [0.34, 0.52, 0.64]);
  solid.tube(x, h * 0.95, z, w * 0.16, 0.1, h * 0.16, 5, DARK);
}

/** A dome of glass in white ribs, on a collar with lights round it. */
function dome(solid: Solid, x: number, z: number, radius: number): void {
  const sides = 15, rings = 5, foot = radius * 0.16;
  solid.tube(x, 0, z, radius * 1.1, radius * 1.04, foot, sides, PANEL);
  band(solid, x, foot * 0.62, z, radius * 1.085, 1.2, sides, AMBER);
  const at = (i: number, j: number): Point => {
    const a = (i / sides) * Math.PI * 2, up = (j / rings) * Math.PI * 0.5;
    return [x + Math.cos(a) * Math.cos(up) * radius, foot + Math.sin(up) * radius * 0.82, z + Math.sin(a) * Math.cos(up) * radius];
  };
  for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) {
    const color: RGB = j === rings - 1 || i % 3 === 0 ? HULL : [0.5, 0.68, 0.79];
    solid.face(j === rings - 1 ? [at(i, j), at(i + 1, j), at(i, j + 1)] : [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)], color);
  }
}

/** A steel ship standing on its tail: a round body, a black band, a pointed nose and four fins. */
function ship(solid: Solid, x: number, y: number, z: number, yaw: number, size: number): void {
  const r = 5.4 * size;
  solid.tube(x, y, z, r * 1.04, r * 1.04, 3.4 * size, 10, DARK);
  solid.tube(x, y + 3.4 * size, z, r, r, 30 * size, 10, STEEL);
  solid.tube(x, y + 33.4 * size, z, r, r * 0.08, 19 * size, 10, STEEL);
  const at = placed(x, z, yaw);
  for (const side of [-1, 1]) {
    const out = (d: number) => side * d * size;
    for (const [low, high, w] of [[2, 15, 6.5], [32, 41, 3.8]] as const) {
      solid.face([at(out(5), y + low * size, 0), at(out(5.3 + w), y + low * size, 0), at(out(5.3 + w * 0.45), y + high * size, 0), at(out(low > 10 ? 3.6 : 5), y + high * size, 0)], DARK);
    }
  }
}

/** A round landing deck up on legs, lights round its edge, and perhaps a ship on it. */
function landingPad(solid: Solid, x: number, z: number, yaw: number, h: number, radius: number, standing: number): void {
  const at = placed(x, z, yaw);
  for (const [dx, dz] of [[-0.6, -0.6], [0.6, -0.6], [0.6, 0.6], [-0.6, 0.6]] as const) solid.box(...at(dx * radius, 0, dz * radius), 3.4, h, 3.4, DARK, yaw);
  solid.tube(x, h - 5, z, radius * 0.72, radius, 5, 14, PANEL);
  band(solid, x, h, z, radius, 1.8, 14, AMBER);
  solid.face(Array.from({ length: 14 }, (_, i): Point => [x + Math.cos((i / 14) * Math.PI * 2) * radius, h + 1.8, z + Math.sin((i / 14) * Math.PI * 2) * radius]), [0.3, 0.33, 0.37]);
  // The way up to it: a leaning gangway.
  solid.face([at(-2.5, 0, radius * 2.3), at(2.5, 0, radius * 2.3), at(2.5, h, radius * 0.9), at(-2.5, h, radius * 0.9)], PANEL);
  if (standing > 0) ship(solid, x, h + 1.8, z, yaw, standing);
}

/**
 * A launch track: a long trough that rises in a curve from the ground and ends
 * pointing at the sky, held up on leaning legs, with rings of light round it
 * that would throw a ship along it. A ship waits at its foot.
 */
function launchTrack(solid: Solid, x: number, z: number, yaw: number, length: number, rise: number): void {
  const at = placed(x, z, yaw);
  // How far along (0 to 1), as a spot on the track's bed, and its slope there.
  const high = (t: number) => 9 + rise * t * t * t;
  const slope = (t: number) => Math.atan2(3 * rise * t * t, length);
  const steps = 22;
  for (let i = 0; i < steps; i++) {
    const t = i / steps, u = (i + 1) / steps;
    const spot = (v: number, side: number, up: number): Point => at(side, high(v) + up, (v - 0.5) * length);
    solid.face([spot(t, -7, 0), spot(t, 7, 0), spot(u, 7, 0), spot(u, -7, 0)], DARK);
    for (const side of [-1, 1]) {
      solid.face([spot(t, side * 7, -3.4), spot(u, side * 7, -3.4), spot(u, side * 8.4, 4.4), spot(t, side * 8.4, 4.4)], HULL);
      solid.face([spot(t, side * 8.4, 4.4), spot(u, side * 8.4, 4.4), spot(u, side * 8.4, 5.4), spot(t, side * 8.4, 5.4)], GLOW, false);
    }
  }
  const rings = 8;
  for (let k = 0; k < rings; k++) {
    const t = 0.12 + (k / (rings - 1)) * 0.86, lean = slope(t), y = high(t) + 5;
    // Round the track and square to it: leaning back as it climbs.
    const on = (a: number, radius: number, along: number): Point => {
      const up = Math.sin(a) * radius;
      return at(Math.cos(a) * radius, y + up * Math.cos(lean) + along * Math.sin(lean), (t - 0.5) * length - up * Math.sin(lean) + along * Math.cos(lean));
    };
    const sides = 14;
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2, b = ((i + 1) / sides) * Math.PI * 2;
      solid.face([on(a, 21, -3.2), on(b, 21, -3.2), on(b, 21, 3.2), on(a, 21, 3.2)], HULL);
      solid.face([on(a, 16.5, -3.2), on(b, 16.5, -3.2), on(b, 21, -3.2), on(a, 21, -3.2)], PANEL);
      solid.face([on(a, 16.5, 3.2), on(b, 16.5, 3.2), on(b, 21, 3.2), on(a, 21, 3.2)], PANEL);
      solid.face([on(a, 16.5, -3.2), on(b, 16.5, -3.2), on(b, 16.5, 3.2), on(a, 16.5, 3.2)], GLOW, false);
    }
    // Its legs, spread to the ground.
    for (const side of [-1, 1]) {
      const top = on(side > 0 ? 0 : Math.PI, 20.5, 0), foot = at(side * (25 + y * 0.16), 0, (t - 0.5) * length);
      for (const along of [0, 1]) {
        const wide = 2.2, [ux, uz] = along ? [Math.sin(yaw), Math.cos(yaw)] : [Math.cos(yaw), -Math.sin(yaw)];
        solid.face([[foot[0] - ux * wide, 0, foot[2] - uz * wide], [foot[0] + ux * wide, 0, foot[2] + uz * wide], [top[0] + ux * wide * 0.7, top[1], top[2] + uz * wide * 0.7], [top[0] - ux * wide * 0.7, top[1], top[2] - uz * wide * 0.7]], PANEL);
      }
    }
  }
  // The sheds its ships are readied in, at its foot.
  for (const side of [-1, 1]) {
    solid.box(...at(side * 46, 0, -length * 0.42), 34, 24, 58, HULL, yaw);
    solid.box(...at(side * 46, 24, -length * 0.42), 24, 6, 46, PANEL, yaw);
    solid.box(...at(side * 28.8, 5, -length * 0.42), 0.8, 3, 48, GLOW, yaw);
  }
}

/**
 * A launch site: a tall black lattice tower with two catch arms, a stainless
 * rocket standing beside it on its mount (booster, black-banded ship, pointed
 * nose and fins), and white tanks in a row.
 */
function launchSite(solid: Solid, x: number, z: number, yaw: number, stacked: boolean): void {
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const at = (dx: number, dz: number): [number, number] => [x + dx * cos + dz * sin, z - dx * sin + dz * cos];
  const black: RGB = [0.13, 0.14, 0.16], steel: RGB = [0.8, 0.83, 0.87], white: RGB = [0.94, 0.95, 0.95], grey: RGB = [0.5, 0.52, 0.55];
  // The tower: four dark corner posts with platforms between (it reads as open work from far off).
  const [tx, tz] = at(0, 0);
  const tall = 148;
  for (const [dx, dz] of [[-5, -5], [5, -5], [5, 5], [-5, 5]] as const) {
    const [px, pz] = at(dx, dz);
    solid.box(px, 0, pz, 2.2, tall, 2.2, black, yaw);
  }
  for (let y = 10; y < tall; y += 11.5) solid.box(tx, y, tz, 12.4, 2.6, 12.4, black, yaw);
  solid.box(tx, tall, tz, 14, 3, 14, grey, yaw);
  solid.tube(tx, tall + 3, tz, 0.9, 0.2, 22, 4, grey);
  // The catch arms, reaching toward the rocket.
  for (const side of [-1, 1]) {
    const [ax, az] = at(20, side * 6.5);
    solid.box(ax, stacked ? 104 : 78, az, 34, 4.2, 2.4, black, yaw);
  }
  // The launch mount and the rocket on it.
  const [rx, rz] = at(22, 0);
  solid.tube(rx, 0, rz, 9.5, 8, 16, 8, grey);
  const booster = 62;
  solid.tube(rx, 16, rz, 5.4, 5.4, booster, 10, steel);
  solid.tube(rx, 16, rz, 5.7, 5.7, 4, 10, black);
  if (stacked) {
    solid.tube(rx, 16 + booster, rz, 5.55, 5.55, 3.5, 10, black);
    solid.tube(rx, 19.5 + booster, rz, 5.4, 5.4, 28, 10, steel);
    solid.tube(rx, 47.5 + booster, rz, 5.4, 0.4, 18, 10, steel);
    // The ship's fins: two below, two smaller by the nose.
    for (const side of [-1, 1]) {
      const fin = (y: number, h: number, w: number) => {
        const [fx, fz] = at(22, side * (5.2 + w / 2));
        solid.box(fx, y, fz, 0.8, h, w, black, yaw);
      };
      fin(19.5 + booster, 13, 5.5);
      fin(45 + booster, 9, 3.6);
    }
  } else {
    // A booster alone, back from a flight: its grid fins out at the top.
    solid.tube(rx, 16 + booster, rz, 5.55, 5.55, 3, 10, black);
    for (const side of [-1, 1]) {
      const [fx, fz] = at(22, side * 7.8);
      solid.box(fx, 12 + booster, fz, 3.4, 1, 5, grey, yaw);
    }
  }
  // The tank farm: white upright tanks in a row behind.
  for (let i = 0; i < 5; i++) {
    const [fx, fz] = at(-34 - i * 13, 26);
    solid.tube(fx, 0, fz, 5, 5, 30 + (i % 2) * 6, 8, white);
    solid.tube(fx, 30 + (i % 2) * 6, fz, 5, 1.2, 3.5, 8, white);
  }
}

/** Everything on the horizon, outside the building area, as one mesh. */
function horizon(scene: Scene): Mesh {
  const solid = new Solid();
  // Two ranges: a nearer, lower, redder one, and a higher, bluer one behind that shows through its gaps.
  mountains(solid, 61, 880, 110, 14, 120, [0.6, 0.5, 0.44]);
  mountains(solid, 97, 1010, 150, 60, 230, [0.56, 0.52, 0.55]);

  solarField(solid, -330, 640, 0.12, 9, 300);
  solarField(solid, 690, -250, 1.5, 8, 260);
  solarField(solid, -150, -690, 3.2, 7, 340);

  const r = rng(733);
  // The spaceport, to the west: towers close together in the middle and lower toward its ends, domes at their feet, and decks with ships standing.
  for (const [x, z, h, deck] of [[-700, -60, 176, 25], [-668, 22, 128, 19], [-742, 40, 148, 21], [-690, -150, 116, 18], [-746, -128, 92, 15], [-676, 118, 98, 16], [-736, 176, 78, 13]] as const) spire(solid, x, z, h, deck);
  for (const [x, z, radius] of [[-672, -104, 30], [-664, 76, 24], [-700, -226, 27], [-690, 200, 30], [-652, -22, 15]] as const) dome(solid, x, z, radius + r() * 2);
  landingPad(solid, -622, -318, 1.57, 24, 27, 0.95);
  landingPad(solid, -690, -380, 1.2, 34, 24, 0);
  landingPad(solid, -634, 300, 1.57, 30, 27, 1.05);
  for (let i = 0; i < 3; i++) ship(solid, -688 - i * 10, 0, 262 + i * 52, 1.57, 1.15);
  // The launch track, to the north, climbing to the east.
  launchTrack(solid, 150, 716, 1.45, 520, 168);
  dome(solid, -190, 742, 30);
  spire(solid, -232, 700, 104, 16);

  launchSite(solid, 560, 545, 0.8, true);
  launchSite(solid, -590, -515, 4.0, false);

  const mesh = solid.mesh("snapwars-horizon", scene);
  const material = new StandardMaterial("snapwars-horizon", scene);
  // Its faces were shaded as they were built: drawn at their own colours, hazed only by the fog.
  material.disableLighting = true;
  material.emissiveColor = Color3.White();
  material.diffuseColor = Color3.Black();
  material.specularColor = Color3.Black();
  material.backFaceCulling = false;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.freezeWorldMatrix();
  material.freeze();
  return mesh;
}

/** SnapWars: a white lakebed, a ring of mountains, a blue sky and a hot high sun. */
export function scenery(scene: Scene, camera: Camera): Scenery {
  scene.clearColor = new Color4(HAZE.r, HAZE.g, HAZE.b, 1);
  scene.ambientColor = new Color3(0, 0, 0);
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = HAZE;
  scene.fogStart = FOG_START;
  scene.fogEnd = FOG_END;

  // Less light from the sky and more from the sun than on Earth, and the two together only
  // just reach full brightness on the ground, so a shadow is plainly darker: hard light, crisp shadows.
  const ambient = new HemisphericLight("ambient", new Vector3(0.2, 1, 0.1), scene);
  ambient.intensity = 0.54;
  ambient.diffuse = new Color3(0.9, 0.95, 1);
  // The pale ground throws a lot of warm light back up.
  ambient.groundColor = new Color3(0.86, 0.78, 0.66);
  ambient.specular = Color3.Black();

  const sun = new DirectionalLight("sun", SUNLIGHT.clone(), scene);
  sun.intensity = 0.54;
  sun.diffuse = new Color3(1, 0.985, 0.94);
  sun.specular = new Color3(1, 0.98, 0.92);

  // Two 1024 cascades: crisp near the builder at a sixth of the cost of three 2048 ones.
  const shadows = new CascadedShadowGenerator(1024, sun, undefined, camera);
  shadows.numCascades = 2;
  shadows.shadowMaxZ = SHADOW_REACH;
  shadows.lambda = 0.85;
  shadows.stabilizeCascades = true;
  shadows.cascadeBlendPercentage = 0.08;
  shadows.bias = 0.004;
  shadows.normalBias = 0.02;
  shadows.setDarkness(0.22);
  shadows.usePercentageCloserFiltering = true;
  shadows.filteringQuality = CascadedShadowGenerator.QUALITY_MEDIUM;

  // Sky dome: wide enough that the mountains stand in front of it.
  const sky = CreateSphere("sky", { diameter: 3900, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
  const skyMat = new StandardMaterial("sky", scene);
  skyMat.disableLighting = true;
  skyMat.emissiveTexture = skyTexture(scene);
  skyMat.diffuseColor = Color3.Black();
  skyMat.specularColor = Color3.Black();
  skyMat.fogEnabled = false;
  sky.material = skyMat;
  sky.infiniteDistance = true;
  sky.isPickable = false;
  sky.applyFog = false;

  // The sun itself, where the light comes from: a disc and its glare, added to the sky behind.
  const disc = CreatePlane("sun-disc", { size: 620 }, scene);
  const discMat = new StandardMaterial("sun-disc", scene);
  discMat.disableLighting = true;
  discMat.diffuseColor = Color3.Black();
  discMat.specularColor = Color3.Black();
  discMat.emissiveColor = new Color3(1, 0.97, 0.86);
  discMat.opacityTexture = sunTexture(scene);
  discMat.alphaMode = Constants.ALPHA_ADD;
  discMat.disableDepthWrite = true;
  discMat.fogEnabled = false;
  disc.material = discMat;
  disc.position.copyFrom(SUNLIGHT.scale(-1700));
  disc.billboardMode = Mesh.BILLBOARDMODE_ALL;
  disc.infiniteDistance = true;
  disc.isPickable = false;
  disc.applyFog = false;

  horizon(scene);

  // Ground: dead flat at y = 0. The small cracked tile repeats every two cells; the lie of the land is laid once over all of it.
  const ground = new Mesh("ground", scene);
  const h = GROUND_SIZE / 2;
  const uv = h / (CELL * 2);
  const data = new VertexData();
  data.positions = [-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h];
  data.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
  data.uvs = [-uv, -uv, uv, -uv, uv, uv, -uv, uv];
  data.uvs2 = [0, 0, 1, 0, 1, 1, 0, 1];
  data.indices = [0, 1, 2, 0, 2, 3];
  data.applyToMesh(ground);
  const groundMat = new StandardMaterial("ground", scene);
  groundMat.diffuseTexture = groundTexture(scene);
  const land = landTexture(scene);
  land.coordinatesIndex = 1;
  groundMat.ambientTexture = land;
  groundMat.specularColor = Color3.Black();
  ground.material = groundMat;
  ground.receiveShadows = true;
  ground.isPickable = false;
  const groundShape = new PhysicsShapeBox(new Vector3(0, -1, 0), Quaternion.Identity(), new Vector3(GROUND_SIZE, 2, GROUND_SIZE), scene);
  const groundBody = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
  groundBody.shape = groundShape;
  groundBody.disableSync = true;

  // Up a tall tower the ground is further away: push the fog and the shadows'
  // reach out with height, so the view down stays clear and shadowed.
  let lastHeight = 0;
  const followHeight = () => {
    const h = Math.max(0, camera.globalPosition.y);
    if (Math.abs(h - lastHeight) < 2) return;
    lastHeight = h;
    scene.fogStart = FOG_START + h;
    scene.fogEnd = FOG_END + h * 1.5;
    shadows.shadowMaxZ = SHADOW_REACH + h * 0.9;
  };

  return {
    shadows,
    setShadows(on) {
      sun.shadowEnabled = on;
    },
    update() {
      followHeight();
    },
  };
}
