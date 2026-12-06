import { WORLD_HALF_CELLS } from "./constants";
import { PIECE_DEFS, type MaterialId, type PieceType } from "./pieces";

/**
 * What a world is, as far as the shared rules are concerned. Every world has
 * the same building blocks and the same building rules; what it sets is how
 * things move, what its three materials and its siege engine are called and
 * how strong they are, and what its roofs look like. The worlds themselves
 * live in src/worlds/, one folder each; this file names none of them.
 *
 * Rules that depend on the world take it as an argument rather than reading a
 * "current" one: on the server, two worlds can run in the same process.
 */

/** One of a world's three materials. The slots are fixed (how builds are saved); what fills them is the world's. */
export interface MaterialRules {
  label: string;
  /** Base colour, RGB 0..1. */
  color: readonly [number, number, number];
  /** The highest storey (y, counting the ground storey as 0) it can be built on; Infinity for any. */
  maxLevel: number;
  /** Hits a piece of it takes before it breaks. */
  hits: number;
}

/** A world's siege engine (the trebuchet slot). Distances in metres, times in seconds. */
export interface SiegeRules {
  name: string;
  /** Nearer than this cannot be targeted, so nobody batters their own tower from inside. 0: no minimum. */
  minRange: number;
  /** Range from the ground... */
  baseRange: number;
  /** ...plus this many metres for every metre the engine stands higher. */
  rangePerMetre: number;
  /** Seconds between shots. */
  reload: number;
  /** Where the stone leaves, above the engine's base (also how tall the engine is to a stone). */
  launchHeight: number;
  /** Radius of the stone, for what it touches on the way. */
  stoneRadius: number;
  /** Pieces this close to the impact take a hit. */
  blastRadius: number;
  /** Builders this close to an impact are thrown. */
  throwRadius: number;
  /** How hard a builder right at the impact is thrown: sideways and upward speed, m/s. */
  throwOut: number;
  throwUp: number;
  /** How near a builder must be to get on, from the engine's centre. */
  boardReach: number;
  /** Hits the engine itself takes before it breaks. */
  hits: number;
  /**
   * Every shot takes this many seconds, however far: a fast, nearly straight
   * shot that hits the first thing in its line. Left out, shots are thrown in
   * a high arc, as a trebuchet's are.
   */
  shotSeconds?: number;
  /**
   * The shot does not fly at its target at all: it climbs straight up from
   * the engine to `apex` metres above the higher of the two, crosses level,
   * and comes straight down on the target, so it meets whatever is highest
   * above that spot (walls do not shelter from it; a roof does). It takes
   * `shotSeconds` (3 when that is left out), however far. Left out, shots fly as above.
   */
  dive?: { apex: number };
}

/** The shapes a roof can have: all on the same square base, so they attach, stand and fall alike. New ones go on the end. */
export const ROOF_SHAPES = ["pyramid", "dome"] as const;
export type RoofShape = (typeof ROOF_SHAPES)[number];

export interface Environment {
  /** Also the name of its folder in src/worlds/. */
  id: string;
  name: string;
  /** How the name is said in a sentence, when it is not "the <name>": "Mars", where the Moon is "the Moon". */
  said?: string;
  /** True: what is done there is done in it ("in SnapWars"), not on it ("on the Moon"). */
  inside?: boolean;
  /** Its address on the site: "/" or "/<something>". */
  path: string;
  /** The name its shared world is saved under. Never change it: the builds are kept by this name. */
  room: string;
  /** Needs the Full Game to build in (anyone may visit). */
  paid: boolean;
  /** Anyone with the Full Game can make private worlds of this kind (see src/net/places.ts). */
  ownable?: boolean;
  /** Its card on the menu, and what unlocking it promises. */
  /** (`closed`: said on the menu to someone without the Full Game, in a world they cannot even visit.) */
  card: { blurb: string; picture: string; perks: readonly string[]; closed?: string };

  /** Pull on builders, in m/s² (also their falls and throws). */
  gravity: number;
  /** How high a jump lifts the feet, m. */
  jumpHeight: number;
  /** Pull on stones, m/s². */
  stoneGravity: number;
  /** The shortest flights (the nearest shots) take this much longer than 1.5 s. */
  flightTime: number;
  /** Siege engines reach this much further. */
  range: number;
  /** Builders hit by a stone are thrown this much harder. */
  throwPower: number;
  /** A fall shorter than this does not knock a builder down, m. */
  knockdownDrop: number;
  /** Pull on rubble, m/s². */
  rubbleGravity: number;

  materials: Readonly<Record<MaterialId, MaterialRules>>;
  siege: SiegeRules;
  roof: RoofShape;
  /**
   * A world apart: nothing of another world's travels here or leaves from
   * here, so it is left out of what the other worlds are told of ("the other
   * worlds there are": somewhere a ship could go).
   */
  apart?: boolean;
  /**
   * Players with the Full Game may start rooms of it, as many as they like:
   * no computer, free for all or teams, gone once everyone has left (see
   * WarMode in src/net/places.ts). One world at most.
   */
  rooms?: boolean;
  /**
   * Half the width of its building area, in cells, when it is not the usual
   * one (WORLD_HALF_CELLS): cells run from -halfCells to halfCells - 1. Never
   * make a world smaller once it has builds.
   */
  halfCells?: number;
  /** Its own names for pieces ("Dome" for the roof), where they differ. */
  labels: Readonly<Partial<Record<PieceType, string>>>;
}

/** Half the width of a world's building area, in cells. */
export function halfCellsOf(env: Environment): number {
  return env.halfCells ?? WORLD_HALF_CELLS;
}

/** What a piece is called in a world. */
export function pieceLabel(type: PieceType, env: Environment): string {
  return type === "trebuchet" ? env.siege.name : (env.labels[type] ?? PIECE_DEFS[type].label);
}

/** A world's name as it goes in a sentence: "the Moon", "Mars". */
export function saidName(env: Environment): string {
  return env.said ?? `the ${env.name}`;
}

/** Where something is done, in a sentence: "on the Moon", "in SnapWars". */
export function saidPlace(env: Environment): string {
  return `${env.inside ? "in" : "on"} ${saidName(env)}`;
}
