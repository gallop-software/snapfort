import { cleanSeatId, type WireSeat } from "./protocol";
import { site } from "./site";

/**
 * Which of the key's players this device plays as: the seat it had last (or
 * picked in "Who's playing?"). Joining asks for it; the server gives it only
 * when nobody else is on it, and says which seat this device got instead.
 */
const SEAT_KEY = "snapfort.seat";

export function loadSeat(): string | null {
  try {
    return cleanSeatId(localStorage.getItem(SEAT_KEY));
  } catch {
    return null;
  }
}

export function saveSeat(id: string | null): void {
  try {
    if (id) localStorage.setItem(SEAT_KEY, id);
    else localStorage.removeItem(SEAT_KEY);
  } catch {
    // Storage blocked: it lasts for this visit only.
  }
}

/** One of the key's players for "Who's playing?": `busy`, someone is playing as them right now. */
export interface SeatChoice extends WireSeat {
  busy: boolean;
}

/** The key's players, or [] (no key, or the server could not be asked). */
export async function fetchSeats(key: string | null): Promise<SeatChoice[]> {
  if (!key) return [];
  try {
    const response = await fetch(site("/api/seats"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    return ((await response.json()) as { seats?: SeatChoice[] }).seats ?? [];
  } catch {
    return [];
  }
}

/** Renames this device's seat from outside a world (the home page): its new name and colour, or why not. */
export async function renameSeat(key: string, seat: string, name: string, color: string): Promise<{ name: string; color: string } | { error: "taken" | "bad" }> {
  try {
    const response = await fetch(site("/api/seats/name"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat, name, color }) });
    return (await response.json()) as { name: string; color: string } | { error: "taken" | "bad" };
  } catch {
    return { error: "bad" };
  }
}
