import type { Environment } from "../game/environments";
import { server as marsServer } from "./mars/server";
import { world as mars } from "./mars/world";
import { server as earthServer } from "./earth/server";
import { world as earth } from "./earth/world";
import { server as snapwarsServer } from "./snapwars/server";
import { world as snapwars } from "./snapwars/world";
import { server as moonServer } from "./moon/server";
import { world as moon } from "./moon/world";
import type { WorldServer } from "./serverDoors";
import { kindOf, placeAtPath } from "../net/places";

/**
 * The list of worlds. This is the one shared file that names them: everything
 * else asks this list. Safe for the server to import (no drawing code): each
 * world's page half is loaded separately, and only in that world (see load.ts).
 *
 * Adding a world: copy the folder of the closest one, change it freely, and
 * add it here. Worlds never import from each other (tests/worlds.test.ts fails
 * the build if one does).
 */
export const WORLDS: readonly Environment[] = [earth, moon, mars, snapwars];

/** The worlds anyone with the Full Game can make private ones of. */
export const OWNABLE: readonly Environment[] = WORLDS.filter((w) => w.ownable);

/** The world players may start rooms of (New SnapWars), if any. */
export const ROOM_WORLD: Environment | undefined = WORLDS.find((w) => w.rooms);

/** Each world's own rules on the server, by world id. */
const SERVERS: Readonly<Record<string, WorldServer>> = { [earth.id]: earthServer, [moon.id]: moonServer, [mars.id]: marsServer, [snapwars.id]: snapwarsServer };

/** The server half of a world (nothing of its own, for a world without one). */
export function serverOf(env: Environment): WorldServer {
  return SERVERS[env.id] ?? {};
}

/** The first world: what a world is taken to be when none is named. (The site's front door, /, is the home page of worlds.) */
export const DEFAULT_WORLD: Environment = WORLDS[0]!;

/** The world with this id, or the default one for anything else. */
export function worldOf(id: unknown): Environment {
  return WORLDS.find((w) => w.id === id) ?? DEFAULT_WORLD;
}

/** The world at this address ("/moon"), or the default one for anything else. */
export function worldAtPath(path: unknown): Environment {
  return worldWithPath(path) ?? DEFAULT_WORLD;
}

/** The public world at this address ("/moon"), or null (the home page, or anything unknown). */
export function worldWithPath(path: unknown): Environment | null {
  const clean = typeof path === "string" ? path.replace(/\/+$/, "") || "/" : "/";
  return WORLDS.find((w) => w.path === clean) ?? null;
}

/** What an address opens: a world (public or private), or null for the home page (/, or anything unknown). */
export function worldPageAt(path: unknown): { env: Environment; place: string | null } | null {
  const place = placeAtPath(path);
  if (place) return { env: worldOf(kindOf(place)), place };
  const env = worldWithPath(path);
  return env ? { env, place: null } : null;
}

/**
 * What an address opens: a public world ("/moon"), or a private one
 * ("/w/mars-x7k2m9qa", with the world it is made from). Anything unknown is
 * the default world.
 */
export function hereAtPath(path: unknown): { env: Environment; place: string | null } {
  const place = placeAtPath(path);
  return place ? { env: worldOf(kindOf(place)), place } : { env: worldAtPath(path), place: null };
}

/** The first world that needs the Full Game: what buying it is shown to unlock. */
export const FIRST_PAID_WORLD: Environment | undefined = WORLDS.find((w) => w.paid);
