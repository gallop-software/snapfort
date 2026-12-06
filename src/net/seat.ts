import { cleanSeatId, type WireSeat } from "./protocol";
import { site } from "./site";

/**
 * Which of the key's players this device plays as: the seat it had last (or
 * picked in "Play as"). Joining asks for it; the server gives it only
 * when nobody else is on it, and says which seat this device got instead.
 */
const SEAT_KEY = "snapfort.seat";

/**
 * This browser tab's id: the same across reloads and world switches (it lives
 * in sessionStorage), different in every other tab. Joining again from the
 * same tab replaces the old connection, so nobody is ever seen twice.
 */
export function tabId(): string {
  let id = sessionStorage.getItem("snapfort.tab");
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join("");
    sessionStorage.setItem("snapfort.tab", id);
  }
  return id;
}

/**
 * This browser's device id: the same every visit (it lives in localStorage),
 * so a block or a ban lasts (see moderation.ts). Where storage is blocked, one
 * for this visit.
 */
let visitDevice = "";
export function deviceId(): string {
  try {
    const saved = localStorage.getItem("snapfort.device");
    if (saved && /^[a-z0-9]{16,40}$/.test(saved)) return saved;
  } catch {
    // Storage blocked: one for this visit.
  }
  visitDevice ||= Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => (b % 36).toString(36)).join("");
  try {
    localStorage.setItem("snapfort.device", visitDevice);
  } catch {
    // Kept for this visit only.
  }
  return visitDevice;
}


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

/** One of the key's players for "Play as": `busy`, someone is playing as them right now; `locked`, the username belongs to another device. */
export interface SeatChoice extends WireSeat {
  busy: boolean;
  locked?: boolean;
}

/** The key's players, or [] (no key, or the server could not be asked). */
export async function fetchSeats(key: string | null): Promise<SeatChoice[]> {
  if (!key) return [];
  try {
    const response = await fetch(site("/api/seats"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, device: deviceId() }) });
    return ((await response.json()) as { seats?: SeatChoice[] }).seats ?? [];
  } catch {
    return [];
  }
}

/** Renames this device's seat from outside a world (the home page): its new name and colour, or why not. */
export async function renameSeat(key: string, seat: string, name: string, color: string): Promise<{ name: string; color: string } | { error: "taken" | "bad" }> {
  try {
    const response = await fetch(site("/api/seats/name"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat, name, color, device: deviceId() }) });
    return (await response.json()) as { name: string; color: string } | { error: "taken" | "bad" };
  } catch {
    return { error: "bad" };
  }
}

/** This device lets its username go, for another device to play as. True when it was this device's. */
export async function letGoSeat(key: string, seat: string): Promise<boolean> {
  try {
    const response = await fetch(site("/api/seats/let-go"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat, device: deviceId() }) });
    return ((await response.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

/** A username on a lost device: a link that frees it is emailed to the key's buyer. Where it went (masked), or null. */
export async function askToFreeSeat(key: string, seat: string): Promise<string | null> {
  try {
    const response = await fetch(site("/api/seats/free"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat }) });
    return ((await response.json()) as { to?: string }).to ?? null;
  } catch {
    return null;
  }
}
