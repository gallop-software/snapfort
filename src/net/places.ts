import { cleanChat } from "./chat";

/**
 * Private worlds ("places"): what the page and the server agree on. Anyone
 * with the Full Game can make up to MOST_PLACES of their own, each an empty
 * Earth, Moon or Mars, or a copy of any private world there is (anyone's) with
 * everything built in it. Everyone can see and
 * join every world, but in a private one only its owner (the key that made it)
 * and the keys the owner has let in may build or knock anything down; everyone
 * else visits. The public worlds (Earth, the Moon, Mars, SnapWars) are free,
 * and everyone builds there.
 *
 * A place's id carries its kind: "mars-x7k2m9qa" is a Mars, so the page loads
 * the right world straight from its address (/w/mars-x7k2m9qa) and the server
 * never has to look it up to know what it is.
 */

/** The world a private one is made from (a world id: see Environment.ownable). */
export type PlaceKind = string;

/** Most private worlds a player (a username of a key) can have at once. */
export const MOST_PLACES = 7;

/** A world's name: this many characters at most, and at least PLACE_NAME_MIN. */
export const PLACE_NAME_MAX = 24;
export const PLACE_NAME_MIN = 2;

/** What its owner says about a world, shown on its card: this many characters at most (none is fine). */
export const PLACE_ABOUT_MAX = 80;

/** A private world's picture: how often it is taken, ms (the server takes one a little sooner, so a page's timer may run early). */
export const PICTURE_EVERY_MS = 10 * 60_000;
/** Its size, and the most bytes the server takes. */
export const PICTURE_WIDTH = 960;
export const PICTURE_HEIGHT = 540;
export const PICTURE_MAX_BYTES = 250_000;

/** Where a private world's picture is in the bucket. */
export const picturePath = (id: string): string => `places/${id}.jpg`;

/** A name can be changed again this long after the last change, ms (so a name cannot flicker through rude words). */
export const RENAME_EVERY_MS = 60_000;

/** "<world id>-<8 letters and digits>". (Whether that world can be owned, and the place is there at all, the Atlas says.) */
const ID_RE = /^[a-z]{2,20}-[a-z0-9]{8}$/;

/** A private world's id, or null for anything else. */
export function cleanPlaceId(value: unknown): string | null {
  return typeof value === "string" && ID_RE.test(value) ? value : null;
}

/** What a private world is made from, from its id. */
export function kindOf(id: string): PlaceKind {
  return id.slice(0, id.indexOf("-"));
}

/** A private world's address on the site. */
export const placePath = (id: string): string => `/w/${id}`;

/** The private world at an address ("/w/mars-x7k2m9qa"), or null. */
export function placeAtPath(path: unknown): string | null {
  if (typeof path !== "string") return null;
  const m = /^\/w\/([a-z0-9-]+)\/?$/.exec(path);
  return m ? cleanPlaceId(m[1]) : null;
}

/** The name of a private world's room (its Durable Object). */
export const placeRoom = (id: string): string => `place-${id}`;

/**
 * A world name as typed, made fit to show to everyone, or why not: plain text
 * on one line, letters, digits, spaces and a little punctuation, and nothing
 * the chat filter would mask (a swear word, a link, a phone number).
 */
export function cleanPlaceName(value: unknown): { name: string } | { error: string } {
  if (typeof value !== "string") return { error: "Type a name for your world." };
  const name = [...value.replace(/[^\p{L}\p{N} _.,'!?&-]/gu, "").replace(/\s+/g, " ").trim()].slice(0, PLACE_NAME_MAX).join("").trim();
  if ([...name].length < PLACE_NAME_MIN) return { error: "Give your world a name (at least 2 letters)." };
  if (cleanChat(name) !== name) return { error: "That name is not allowed. Try another." };
  return { name };
}

/**
 * What an owner says about their world, made fit to show to everyone, or why
 * not: one line, letters, digits, spaces and everyday punctuation, nothing the
 * chat filter would mask. Empty is fine (the card then says what it is made from).
 */
export function cleanPlaceAbout(value: unknown): { about: string } | { error: string } {
  if (value === undefined || value === null) return { about: "" };
  if (typeof value !== "string") return { error: "That description is not allowed. Try another." };
  const about = [...value.replace(/[^\p{L}\p{N} _.,'!?&:;()+#/-]/gu, "").replace(/\s+/g, " ").trim()].slice(0, PLACE_ABOUT_MAX).join("").trim();
  if (about && cleanChat(about) !== about) return { error: "That description is not allowed. Try another." };
  return { about };
}

/** One world in the list of worlds: public (no `owner`) or private. */
export interface PlaceCard {
  /** A public world's id ("earth") or a private one's ("mars-x7k2m9qa"). */
  id: string;
  /** The world it is (or is made from): its picture and its rules. */
  kind: string;
  /** Its name: a public world's own, or what its owner called it. */
  name: string;
  /** How many are there now. */
  players: number;
  /** True: a private world. */
  private?: boolean;
  /** A private world: what its owner says about it, if anything. */
  about?: string;
  /** A private world: when its picture was last taken (ms), if it has one. */
  pic?: number;
  /** True: yours (a private world made with your key). */
  mine?: boolean;
  /** A SnapWars room a player made: how its colours side. */
  mode?: WarMode;
}

/**
 * A SnapWars room a player made (user, 2026-12-05): no computer, every colour
 * for people, and how the eight colours side: each against all (`ffa`), four
 * teams of two (`four`), or two teams of four (`two`). Anyone with the Full
 * Game makes one, as many as they like; anyone plays in it; nobody owns it,
 * and it is gone a minute after the last person in it leaves.
 */
export type WarMode = "ffa" | "four" | "two";
export const WAR_MODES: readonly WarMode[] = ["ffa", "four", "two"];

/** A room's mode, or null for anything else. */
export function cleanWarMode(value: unknown): WarMode | null {
  return WAR_MODES.includes(value as WarMode) ? (value as WarMode) : null;
}

/** What a room's mode is called on its card. */
export const warModeName = (mode: WarMode): string => (mode === "ffa" ? "Free for all" : mode === "four" ? "4 teams" : "2 teams");

/**
 * Which team each colour (slot 0-7) is on. The slots go round the map's ring
 * of starts (NW, N, NE, E, SE, S, SW, W), so teammates start side by side:
 * two teams are the north-west half (pink, red, blue, yellow) and the
 * south-east (green, purple, orange, teal); four are neighbouring pairs.
 * Each against all: every colour its own.
 */
export function teamOfSlot(mode: WarMode | null, slot: number): number {
  if (mode === "two") return slot === 7 || slot <= 2 ? 0 : 1;
  if (mode === "four") return Math.floor(slot / 2);
  return slot;
}

/** Worlds in one page of the list. */
export const PLACES_PAGE = 24;

/** Someone the owner of a private world has let build there. */
export interface PlaceBuilder {
  /** Stands for their key (which nobody else ever sees). */
  bid: string;
  /** Their name when they were let in. */
  name: string;
}

/** What a page in a private world is told about it (the owner hears more). */
export interface PlaceInfo {
  id: string;
  name: string;
  /** What its owner says about it ("" for nothing). */
  about: string;
  /** This page's key made it. */
  owner: boolean;
  /** This page takes the world's picture now and then (one page in the world does: its owner's, or a builder's). */
  camera?: boolean;
  /** For the owner: who they have let build. */
  builders?: PlaceBuilder[];
  /** For the owner: the players here now with the Full Game (ids), who could be let build. */
  paid?: string[];
  /** For the owner: the players here now who build because they were let in (ids). */
  letIn?: string[];
}

/** Someone on the site now, for "Who's online": their name and colour, and the world they are in (none: on the home page). */
export interface OnlinePlayer {
  name: string;
  color: string;
  world?: Pick<PlaceCard, "id" | "kind" | "name" | "private" | "mode" | "pic">;
}

/** How many are on the site now: in a world, and on the home page (choosing one). */
export interface Online {
  worlds: number;
  home: number;
}

/** A browser tab's id, as the page sends it (see tabId in seat.ts); null for anything else. */
export function cleanTab(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9]{6,24}$/.test(value) ? value : null;
}
