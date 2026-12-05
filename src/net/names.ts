import { cleanEnoughName } from "./chat";
import { cleanName } from "./protocol";

/**
 * Usernames: every player's name is theirs alone, across the whole game.
 * Shared by the game and the server. A key's seats each have one (kept by the
 * Ledger, the same wherever they play); a guest's is held while they are online.
 * Two names are the same name when they differ only in capitals, spaces or
 * punctuation ("Swift Mason 27", "swiftmason27").
 */

/** Jacket colours to pick from: bright enough to spot across the world. */
export const COLORS = ["#f07356", "#f2b134", "#5cb85c", "#2fa4a0", "#4a8fe0", "#8a6be0", "#e05fa8", "#8c5a3c", "#3d4a5c", "#f5f0e6"] as const;

const ADJECTIVES = ["Brave", "Busy", "Clever", "Dizzy", "Eager", "Fuzzy", "Happy", "Jolly", "Lucky", "Mighty", "Nimble", "Plucky", "Quick", "Rusty", "Sunny", "Swift", "Tiny", "Witty", "Zippy", "Bold"];
const NOUNS = ["Beaver", "Badger", "Builder", "Falcon", "Fox", "Gecko", "Hammer", "Llama", "Mason", "Otter", "Panda", "Penguin", "Rabbit", "Raccoon", "Tiger", "Turtle", "Walrus", "Wombat", "Yak", "Zebra"];

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

/** Two words, like "Swift Mason" (not unique: see freshName). */
export function randomName(): string {
  return `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
}

export function randomColor(): string {
  return pick(COLORS);
}

/** What makes a name the same name: letters and digits only, in lower case. */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** A name someone typed, made safe (see cleanName) and passed by the chat filter; "" when nothing usable is left. */
export function usableName(raw: unknown): string {
  const name = cleanEnoughName(cleanName(raw));
  return nameKey(name) ? name : "";
}

/** A new name nobody has (`taken` says whether a nameKey is someone's): "Swift Mason 27", with more digits if those run out. */
export function freshName(taken: (key: string) => boolean): string {
  for (const digits of [2, 3, 4, 5]) {
    for (let tries = 0; tries < 40; tries++) {
      const n = 10 ** (digits - 1) + Math.floor(Math.random() * 9 * 10 ** (digits - 1));
      const name = `${randomName()} ${n}`;
      if (!taken(nameKey(name))) return name;
    }
  }
  return `Builder ${Date.now().toString().slice(-8)}`;
}
