/**
 * Seats: how many people can build with one key at once, and who gets a seat.
 * Plain rules, apart from the Ledger that keeps them (so they can be tested).
 */

/** Where a key is being played right now: one connection (a builder in one world), on one seat of the key. */
export interface Seat {
  world: string;
  player: string;
  /** The browser tab it is (the same across reloads and world switches), when known. */
  tab: string | null;
  since: number;
  /** Which of the key's seats (its hidden id; each seat is one username). */
  seat: string;
}

/** The most seats one purchase can buy. */
export const MOST_SEATS = 10;

/** A number of seats someone asked for, as a whole number from 1 to the most, or null. */
export function cleanSeats(value: unknown): number | null {
  const n = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MOST_SEATS ? n : null;
}

/**
 * Which seat `who` gets when they start building with a key whose seats are
 * `seats` (their ids, in order), `seated` being who plays with it now, and
 * `want` the seat their device asks for (the one it had last, or one picked):
 * - already seated (the same connection): the seat it has, or the one it wants
 *   if nobody is on that (switching player);
 * - the same tab seated under an older connection (a reload, a world switch):
 *   that connection `leaves`, and its seat is free for them again;
 * - then the seat they want if nobody is on it, else the one their tab had,
 *   else the first free one;
 * - no free seat: "full". Nobody is ever sent off a seat to make room.
 */
export function seating(seated: readonly Seat[], seats: readonly string[], who: { world: string; player: string; tab: string | null }, want: string | null): { seat: string; leaves: Seat[] } | "full" {
  const same = seated.find((s) => s.world === who.world && s.player === who.player);
  if (same && seats.includes(same.seat)) {
    // Moving to another seat (picked in "Who's playing?"): only to one nobody is on.
    if (want && want !== same.seat && seats.includes(want) && !seated.some((s) => s.seat === want)) return { seat: want, leaves: [same] };
    return { seat: same.seat, leaves: [] };
  }
  const leaves = who.tab ? seated.filter((s) => s.tab === who.tab) : [];
  const busy = new Set(seated.filter((s) => !leaves.includes(s)).map((s) => s.seat));
  const free = seats.filter((id) => !busy.has(id));
  if (free.length === 0) return "full";
  const had = leaves.map((s) => s.seat).find((id) => free.includes(id));
  return { seat: want && free.includes(want) ? want : (had ?? free[0]!), leaves };
}
