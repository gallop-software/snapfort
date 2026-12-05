import { cleanColor, cleanName } from "./net/protocol";
import { COLORS, randomColor, randomName } from "./net/names";

export { COLORS, randomName };

/** How this player appears to everyone else: a name and a jacket colour, kept in this browser. */
export interface Identity {
  name: string;
  color: string;
  /** The player typed this name themselves (not one made up for them): a guest whose typed name is someone else's must type another. */
  chosen?: boolean;
}

const KEY = "snapfort.identity";
/** The saved identity, or a new random one (saved for next time). */
export function loadIdentity(): Identity {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Identity> | null;
    const name = cleanName(raw?.name);
    if (name) return { name, color: cleanColor(raw?.color), ...(raw?.chosen === true ? { chosen: true } : {}) };
  } catch {
    // Unreadable or blocked storage: make a new one.
  }
  const identity = { name: randomName(), color: randomColor() };
  saveIdentity(identity);
  return identity;
}

export function saveIdentity(identity: Identity): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // Storage blocked (private mode): it lasts for this visit only.
  }
}
