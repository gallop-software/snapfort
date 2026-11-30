/**
 * Computers: the keys and clicks that do something right now, in the corner
 * by the row (the same things phones have buttons for, and no others): a
 * picture of the key or of the mouse, and one word. A building key used often
 * enough is known, and goes; what riding and cutting need always shows.
 */
export interface KeyNow {
  /** The key as it is written on it, or a mouse: "left", "right", "wheel", "look". */
  cap: string;
  word: string;
  /** Its look: the big one, taking away, finishing, or not just now. */
  kind?: "main" | "remove" | "done" | "off";
  /** A key to be learned, by name: shown until it has been used enough (see `used`). */
  learn?: string;
}

const MICE = new Set(["left", "right", "wheel", "look"]);

/** A key cap, or the mouse with what to press on it filled in. */
export const cap = (what: string): string =>
  MICE.has(what)
    ? `<svg class="mouse ${what}" viewBox="0 0 24 32" aria-hidden="true"><rect x="3" y="2" width="18" height="28" rx="9"/><path class="l" d="M12 2.5v11H3.5V11A8.5 8.5 0 0 1 12 2.5Z"/><path class="r" d="M12 2.5v11h8.5V11A8.5 8.5 0 0 0 12 2.5Z"/><path class="w" d="M12 7v4"/></svg>`
    : `<kbd>${what}</kbd>`;
/** Several: "Z F X C", or "wasd" laid out as on the keyboard. */
export const caps = (what: string): string =>
  what === "wasd" ? `<span class="caps wasd"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></span>` : `<span class="caps">${what.split(" ").map(cap).join("")}</span>`;

const STORE = "snapfort.keysKnown";
/** Uses after which a key is known. */
const KNOWN = 10;
let counts: Record<string, number> = {};
try {
  counts = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, number>;
} catch {
  // No storage: they are shown every time.
}

/** A key that was being taught was used. */
export function used(name: string): void {
  const n = counts[name] ?? 0;
  if (n >= KNOWN) return;
  counts[name] = n + 1;
  try {
    localStorage.setItem(STORE, JSON.stringify(counts));
  } catch {
    // (As above.)
  }
}

export class DeskKeys {
  private readonly el = document.getElementById("keys-now")!;
  private shown = "";

  show(keys: readonly KeyNow[]): void {
    const html = keys
      .filter((k) => !k.learn || (counts[k.learn] ?? 0) < KNOWN)
      .map((k) => `<div class="now${k.kind ? ` ${k.kind}` : ""}"><span>${k.word}</span>${k.cap === "wasd" ? caps("wasd") : cap(k.cap)}</div>`)
      .join("");
    if (html === this.shown) return;
    this.shown = html;
    this.el.innerHTML = html;
    this.el.hidden = !html;
  }
}
