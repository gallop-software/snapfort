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
  /** Phones: the control it is about, which glows, with the words beside it. */
  at?: "joy" | "look" | "place" | "row";
  /** Done once this is true (`at` is the progress when the step was first shown). */
  done(now: TipProgress, at: TipProgress, shownFor: number): boolean;
}

const DESK: Step[] = [
  {
    say: "Move with <kbd>W A S D</kbd> and look around with the mouse",
    done: (now) => now.moved > 4,
  },
  {
    say: "<kbd>Click</kbd> to place a wall where the crosshair points",
    done: (now, at) => now.placed > at.placed,
  },
  {
    say: "Other pieces: <kbd>F</kbd> floor · <kbd>X</kbd> ramp · <kbd>C</kbd> roof",
    done: (now) => [...now.kinds].some((k) => k !== "wall"),
  },
  {
    say: "<b>Hold</b> the mouse button to keep placing, and build up!",
    done: (now, at) => now.placed >= at.placed + 4,
  },
  {
    say: "Pieces need support: knock out the bottom and what's above falls",
    done: (_now, _at, shownFor) => shownFor > 7000,
  },
  {
    say: "Press <kbd>Enter</kbd> to chat with other builders",
    done: (now, _at, shownFor) => now.chatted || shownFor > 9000,
  },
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
    this.paint(`<span class="tip-n">${this.step + 1}/${this.steps.length}</span><span class="tip-text">${step.say}</span><button type="button" class="tip-skip" aria-label="Hide tips">✕</button>`, step.at);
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
