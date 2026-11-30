import { caps } from "./deskKeys";

/** Where it is noted that this browser has seen all the tips. */
const KEY = "snapfort.tips";

/** What the game tells the tips each frame. */
export interface TipProgress {
  /** Metres walked since starting. */
  moved: number;
  /** How far the view has been turned since starting, in radians. */
  turned: number;
  /** Pieces placed since starting. */
  placed: number;
  /** Kinds of piece placed (wall, floor, ramp, roof, trebuchet). */
  kinds: ReadonlySet<string>;
  /** The chat line has been opened. */
  chatted: boolean;
}

interface Step {
  /** What it says (HTML). */
  say: string;
  /** What it is about: that glows, and on phones the words are beside it. */
  at?: "joy" | "walk" | "look" | "place" | "row";
  /** Computers: the keys it is about, drawn (see `caps`). */
  keys?: string;
  /** Done once this is true (`at` is the progress when the step was first shown). */
  done(now: TipProgress, at: TipProgress, shownFor: number): boolean;
}

/** Computers: the key or the mouse, drawn, and the same few words as phones. */
const DESK: Step[] = [
  { at: "walk", keys: "wasd", say: "Walk", done: (now) => now.moved > 4 },
  { at: "look", keys: "look", say: "Look around", done: (now, at) => now.turned > at.turned + 0.8 },
  { at: "place", keys: "left", say: "Click to build!", done: (now, at) => now.placed > at.placed },
  { at: "row", keys: "F X C", say: "Try another piece", done: (now, _at, shownFor) => [...now.kinds].some((k) => k !== "wall") || shownFor > 25000 },
  { at: "place", keys: "left", say: "Hold to keep building", done: (now, at, shownFor) => now.placed >= at.placed + 4 || shownFor > 25000 },
];

/** Phones: each points at the control it is about, in a few words a child can read. */
const TOUCH: Step[] = [
  { at: "joy", say: "Drag to walk", done: (now) => now.moved > 4 },
  { at: "look", say: "Drag to look around", done: (now, at) => now.turned > at.turned + 0.8 },
  { at: "place", say: "Tap to build!", done: (now, at) => now.placed > at.placed },
  { at: "row", say: "Try another piece", done: (now) => [...now.kinds].some((k) => k !== "wall") },
  { at: "place", say: "Hold to keep building", done: (now, at) => now.placed >= at.placed + 4 },
];

/**
 * A few tips for a first game, one at a time near the bottom of the screen,
 * each moving on as soon as it has been done (walk, place, try another piece,
 * hold to keep placing), then never again in this browser. Experienced
 * players see none; anyone can wave them away.
 */
export class Tips {
  private readonly el = document.getElementById("tip")!;
  private readonly steps: readonly Step[];
  private step: number;
  private at: TipProgress | null = null;
  private shownAt = 0;
  private shown = "";

  constructor(touch: boolean) {
    this.steps = touch ? TOUCH : DESK;
    this.step = localStorage.getItem(KEY) === "done" ? this.steps.length : 0;
    this.el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".tip-skip")) this.finish();
    });
  }

  /** Moves the tips along; `active` false (menu open, visiting, on a trebuchet) hides them for now. */
  update(progress: TipProgress, active: boolean, now: number): void {
    const step = this.steps[this.step];
    if (!step || !active) return this.paint("");
    if (!this.at) {
      this.at = { ...progress, kinds: new Set(progress.kinds) };
      this.shownAt = now;
    }
    if (step.done(progress, this.at, now - this.shownAt)) {
      this.step++;
      this.at = null;
      if (this.step >= this.steps.length) this.finish();
      return;
    }
    this.paint(`${step.keys ? caps(step.keys) : ""}<span class="tip-text">${step.say}</span><button type="button" class="tip-skip" aria-label="Hide tips">✕</button>`, step.at);
  }

  /** No more tips in this browser. */
  finish(): void {
    this.step = this.steps.length;
    localStorage.setItem(KEY, "done");
    this.paint("");
  }

  private paint(html: string, at?: Step["at"]): void {
    if (html === this.shown) return;
    this.shown = html;
    // (The stylesheet makes that control glow, and puts the words by it.)
    if (html && at) document.body.dataset.tip = at;
    else delete document.body.dataset.tip;
    this.el.hidden = !html;
    if (html) this.el.innerHTML = html;
  }
}
