import type { BuildingKind, UnitKind, UpgradeKind } from "./kit";
import type { WarMode } from "../../net/places";

/**
 * What SnapWars's server half and page half say to each other, over the world
 * message every world has. Numbers are packed flat where there are many of
 * them (units move ten times a second).
 */

/** Numbers sent for each unit, in this order. */
export const UNIT_FIELDS = 9;
/**
 * id, kind × 16 + owner, x, y, z (decimetres), heading (0..255 round the
 * circle; above that, 256 × (aim + 1), where its gun points: a vehicle's
 * turret turns on its own; 0 there means along the hull), health (0..100), flags, and what it carries (a Hauler's load, a
 * transport's passengers).
 */
export const F_MOVING = 1, F_FIRING = 2, F_DEPLOYED = 4, F_STUNNED = 8, F_DOWN = 16, F_LOADED = 32, F_DIGGING = 64, F_HIT = 128;

export interface WireBuilding {
  i: number;
  /** Its kind, by place in BUILDING_KINDS. */
  k: number;
  /** Whose (a general's slot). */
  o: number;
  x: number;
  z: number;
  /** The storey it stands on, when it is a turret up on a floor (none: the ground). */
  l?: number;
  /** Health, 0..100. */
  h: number;
  /** Seconds until it has printed itself (0: finished), and how long that takes in all. */
  d: number;
  /** What it is making (kinds by place in UNIT_KINDS), and seconds left on the first. */
  q: number[];
  ql: number;
  /** An upgrade under way: its place in UPGRADES + 1 (0: none), and seconds left. */
  r: number;
  rl: number;
  /** Its rally point, when it has one. */
  rx?: number;
  rz?: number;
  /** Stopped by an EMP for this many seconds more. */
  st: number;
}

/** One of the eight armies, and who serves it now. */
export interface WireGeneral {
  slot: number;
  /** The army's name: its colour's ("blue army"). */
  name: string;
  color: string;
  /** The builder commanding it now (none, or one). */
  pids: string[];
  /** Nobody has it: anyone may take it up. */
  open?: boolean;
  /** Its general has gone: kept for them this many seconds more (as this was sent), then open. */
  held?: number;
  /** …and who that general is. */
  was?: string;
  /** The computer's (pink): nobody may serve it. */
  ai?: boolean;
  /** Its side: its team in a SnapWars room of teams (see teamOfSlot); in the public war, 0 for every colour a person plays and 1 for the computer's. */
  team?: number;
}

/** One field: id, kind (0 crystal, 1 vent), cell x, cell z, what is left, what it holds. */
export type WireField = [number, number, number, number, number, number];

export type ToPage =
  /**
   * Who you are here: the general of an army (`slot`), with where to stand on
   * arriving; or of none (-1): you have still to choose one ("choose": the
   * list of armies follows), or are a bystander, who walks about, talks, and
   * is sent what is near them.
   */
  | { m: "you"; slot: number; why?: "choose" | "bystander"; start?: [number, number]; /** Every id this army has been built under (pieces carry the id of whoever built them). */ pids?: string[] }
  | { m: "gens"; g: WireGeneral[]; /** The bystanders here. */ by?: string[]; /** A SnapWars room a player made: how its colours side (none: the public war, with its computer). */ mode?: WarMode }
  | { m: "fields"; f: WireField[] }
  /** Your bank: lithium, plasma, supply in use and the limit, upgrade levels, and seconds until a routed general's free Core (-1: not routed). */
  | { m: "res"; l: number; p: number; used: number; max: number; up: [number, number]; routed: number }
  | {
      m: "tick";
      /** Game time, seconds. */
      t: number;
      /** Units seen or changed: UNIT_FIELDS numbers each. */
      u?: number[];
      /** Units no longer seen: id, why (0 out of sight, 1 destroyed, 2 gone with their general). */
      x?: number[];
      b?: WireBuilding[];
      /** Buildings gone: id, why (1 destroyed, 2 gone with their general). */
      bx?: number[];
      /** Shots: from x y z, to x y z (decimetres), look (+ 8 × (the id of the unit that fired + 1), 0 for a building), tenths of a second in the air, owner, what was hit (a unit's id, minus a building's, or 0). */
      s?: number[];
      /** Units thrown: id, from x y z, to x y z (decimetres), tenths of a second. */
      k?: number[];
      /** Blasts: x y z (decimetres), radius (decimetres). */
      bl?: number[];
      /** EMP pulses: x, z (metres). */
      p?: number[];
      /** Shells shot down: from x y z, to x y z (decimetres). */
      z?: number[];
      /** Shields touched: where x y z (decimetres), and the shield's middle x, z and width (metres). */
      sh?: number[];
      /** Fields whose contents changed: id, what is left. */
      f?: number[];
    }
  | { m: "note"; text: string; kind: "attack" | "ready" | "info"; x?: number; z?: number }
  /** An order of yours was refused. */
  /** The public war is over: the people beat the computer. A new war begins in `s` seconds (said again every second; 0: it has begun). `by`: the colours that won. */
  | { m: "won"; s: number; by: number[] }
  | { m: "no"; text: string };

/** A spot on the ground an order is for: x, y, z in metres. */
export type WireSpot = [number, number, number];
/** What an order is aimed at: 1 a unit, 2 a building, 3 a general (by slot), 4 a built piece (by id). */
export type WireTarget = [1 | 2 | 3, number] | [4, string];

export type ToServer =
  | { m: "order"; ids: number[]; k: "stop" | "hold"; q?: boolean }
  | { m: "order"; ids: number[]; k: "move" | "amove" | "unload" | "emp"; at: WireSpot; q?: boolean }
  /** Back and forth: to `at` first, then to `back` (with no `back`, where the first of them stands now), and so on. */
  | { m: "order"; ids: number[]; k: "patrol"; at: WireSpot; back?: WireSpot; q?: boolean }
  | { m: "order"; ids: number[]; k: "attack"; on: WireTarget; q?: boolean }
  | { m: "order"; ids: number[]; k: "load"; into: number; q?: boolean }
  | { m: "build"; kind: BuildingKind; x: number; z: number; l?: number }
  /** (`ids`: among these, each by whichever is done with it soonest; `id`, one building, from a page of before.) */
  | { m: "make"; ids: number[]; id?: number; kind: UnitKind; n?: number }
  /** (`ids`: the newest thing ordered at any of these.) */
  | { m: "cancel"; ids: number[]; id?: number }
  | { m: "research"; id: number; kind: UpgradeKind }
  | { m: "rally"; ids: number[]; at: WireSpot }
  | { m: "scrap"; id: number }
  /** Take up this army: on arriving, or changing at any moment (refused unless it is open, or kept for them). */
  | { m: "serve"; slot: number }
  /** Be a bystander: no army, only looking round and talking. */
  | { m: "watch" }
  /** For checks, on a developer's own computer only. */
  | { m: "dev"; do: "rich" | "spawn" | "stress" | "kill" | "speed" | "perf" | "fresh" | "quiet" | "all" | "computer" | "versus" | "rout"; kind?: UnitKind; n?: number; at?: WireSpot; slot?: number; on?: boolean };

export const LOOKS = ["bullet", "shell", "missile", "laser"] as const;
