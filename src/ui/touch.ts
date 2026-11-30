import type { Input } from "../input";
import type { Thumbs } from "../worlds/pageDoors";

/** What the on-screen buttons do (wired up by the game). */
export interface TouchActions {
  /** The big action button, held (place pieces, cut edit tiles). */
  place(down: boolean): void;
  remove(): void;
  /** A key's job (G edit, R turn ramp, Q undo, E redo, H get on/off). */
  key(code: string): void;
  fire(): void;
  zoom(): void;
  settings(): void;
  /** Opens the chat line (on the finger lifting, so the phone shows its keyboard). */
  chat(): void;
  /** Marks the spot under the crosshair. */
  ping(): void;
  /** Shows who is here. */
  players(): void;
  /** A quick tap on the world itself (CSS pixels). */
  tap(x: number, y: number): void;
}

/** What the controls are showing: building, editing a piece, on a siege engine, or riding something of the world's own. */
export type TouchMode = "build" | "edit" | "crew" | "ride";

/** What the controls show now: only what can be used at this moment is on the screen. */
export interface TouchState {
  mode: TouchMode;
  /** What the big button does with what is in hand (null: nothing is in hand, no button): its picture is the inside of a 40 by 40 SVG. */
  action: { icon: string; word: string; kind: "build" | "remove" } | null;
  /** There is something to undo, or to do again. */
  undo: boolean;
  redo: boolean;
  /** The crosshair is on something doors and windows can be cut in. */
  cut: boolean;
  /** A ramp is in hand: it can be turned. */
  turn: boolean;
  /** How many are here, this player included: with company there is someone to show a spot to, and who is here to look at. */
  here: number;
  /** Something to get on (or off), as its button says. */
  board: string | null;
  /** On a siege engine: whether it can fire now. */
  ready: boolean;
  /** Riding: what the thumbs have besides the stick (see WorldFeature.thumbs). */
  thumbs: Thumbs | null;
}

/** Joystick reach from its centre to its edge, in CSS pixels. */
const STICK = 56;
/** Touches starting in this share of the screen's width (from the left) move; the rest look. */
const MOVE_ZONE = 0.42;
/** Screen pixels of drag per pixel of mouse movement, for the same look speed setting. */
const LOOK_GAIN = 1.5;
/** A touch this short (ms) that moved no more than this (px) is a tap on the world. */
const TAP_MS = 260;
const TAP_MOVE = 10;

/**
 * On-screen controls for phones and tablets, laid out like Fortnite's mobile
 * controls: a joystick that appears wherever the left thumb lands (pushed to
 * its edge, the builder runs), dragging anywhere else to look, and buttons on
 * the right. The hotbar (in the HUD) picks pieces as usual. Made for children:
 * pictures before words, and nothing on the screen that cannot be used now.
 */
export class TouchControls {
  private readonly root: HTMLElement;
  private readonly rest: HTMLElement;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private stickId: number | null = null;
  private stickX = 0;
  private stickY = 0;
  private readonly lookers = new Map<number, { x: number; y: number }>();
  /** Touches on the open screen that may still turn out to be taps. */
  private readonly taps = new Map<number, { x: number; y: number; at: number }>();
  private current: TouchMode = "build";

  constructor(
    private readonly input: Input,
    actions: TouchActions,
  ) {
    document.body.classList.add("touch");
    blockPageZoom();
    this.root = div("touch", "");
    const layer = div("touch-layer", "");
    // Where the left thumb goes, faint, until it is there.
    this.rest = div("joy-rest", `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="m15 9 5-5 5 5M15 31l5 5 5-5M9 15l-5 5 5 5M31 15l5 5-5 5"/></svg><i></i>`);
    this.base = div("joy-base", "");
    this.knob = div("joy-knob", "");
    this.base.appendChild(this.knob);
    this.base.hidden = true;
    this.root.append(layer, this.rest, this.base);

    /** A button: its picture (or a word in its place), and what it is called aloud. */
    const add = (id: string, name: string, icon: string, down: () => void, up?: () => void) => {
      const el = document.createElement("button");
      el.id = id;
      el.type = "button";
      el.className = "touch-button";
      el.setAttribute("aria-label", name);
      el.innerHTML = `${icon}<span class="word"></span>`;
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.setPointerCapture(e.pointerId);
        el.classList.add("pressed");
        down();
      });
      const release = (e: PointerEvent) => {
        if (!el.classList.contains("pressed")) return;
        e.stopPropagation();
        el.classList.remove("pressed");
        up?.();
      };
      el.addEventListener("pointerup", release);
      el.addEventListener("pointercancel", release);
      el.addEventListener("lostpointercapture", release);
      el.addEventListener("contextmenu", (e) => e.preventDefault());
      this.root.appendChild(el);
      this.buttons.set(id, el);
      return el;
    };
    add("t-settings", "Menu", line(PICTURES.menu), () => actions.settings());
    add("t-undo", "Undo", line(PICTURES.undo), () => actions.key("KeyQ"));
    add("t-redo", "Redo", line(PICTURES.redo), () => actions.key("KeyE"));
    add("t-jump", "Jump", line(PICTURES.jump), () => input.press("Space", true), () => input.press("Space", false));
    add("t-down", "Down", line(PICTURES.down), () => input.press("ShiftLeft", true), () => input.press("ShiftLeft", false));
    add("t-place", "Build", "", () => actions.place(true), () => actions.place(false));
    add("t-remove", "Put every tile back", line(PICTURES.reset), () => actions.remove());
    add("t-edit", "Cut a door or window", line(PICTURES.door), () => actions.key("KeyG"));
    add("t-turn", "Turn the ramp", line(PICTURES.turn), () => actions.key("KeyR"));
    add("t-fire", "Fire", line(PICTURES.target), () => actions.fire());
    add("t-zoom", "Zoom", line(PICTURES.zoom), () => actions.zoom());
    add("t-leave", "Get off", line(PICTURES.leave), () => actions.key("KeyH"));
    add("t-board", "Get on", line(PICTURES.board), () => actions.key("KeyH"));
    // Phones only show the keyboard for a text field focused as a finger lifts.
    add("t-chat", "Chat", chatIcon, () => {}, () => actions.chat());
    add("t-ping", "Show everyone this spot", pingIcon, () => actions.ping());
    add("t-players", "Players here", personIcon, () => actions.players());
    this.word("t-leave", "Get off");
    this.word("t-fire", "Fire");

    // Thumbs on the open screen: the left one moves, the others look.
    layer.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      layer.setPointerCapture(e.pointerId);
      this.taps.set(e.pointerId, { x: e.clientX, y: e.clientY, at: performance.now() });
      const moveOk = this.current !== "crew";
      if (moveOk && this.stickId === null && e.clientX < innerWidth * MOVE_ZONE) {
        this.stickId = e.pointerId;
        this.stickX = e.clientX;
        this.stickY = e.clientY;
        this.base.hidden = false;
        this.rest.hidden = true;
        this.base.style.left = `${e.clientX}px`;
        this.base.style.top = `${e.clientY}px`;
        this.moveStick(e.clientX, e.clientY);
      } else this.lookers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    layer.addEventListener("pointermove", (e) => {
      if (e.pointerId === this.stickId) return this.moveStick(e.clientX, e.clientY);
      const last = this.lookers.get(e.pointerId);
      if (!last) return;
      this.input.addLook((e.clientX - last.x) * LOOK_GAIN, (e.clientY - last.y) * LOOK_GAIN);
      last.x = e.clientX;
      last.y = e.clientY;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.stickId) this.releaseStick();
      this.lookers.delete(e.pointerId);
      const tap = this.taps.get(e.pointerId);
      this.taps.delete(e.pointerId);
      if (tap && e.type === "pointerup" && performance.now() - tap.at < TAP_MS && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= TAP_MOVE) actions.tap(e.clientX, e.clientY);
    };
    layer.addEventListener("pointerup", end);
    layer.addEventListener("pointercancel", end);
    document.body.insertBefore(this.root, document.getElementById("hud"));
    this.show({ mode: "build", action: null, undo: false, redo: false, cut: false, turn: false, here: 1, board: null, ready: false, thumbs: null });
    this.visible = false;
  }

  /** Shown while playing, hidden behind the menu. */
  set visible(on: boolean) {
    this.root.hidden = !on;
    if (!on) {
      // A button pressed to open the menu never sees the finger lift: clear its look.
      for (const el of this.buttons.values()) el.classList.remove("pressed");
      this.releaseStick();
      this.lookers.clear();
      this.taps.clear();
    }
  }

  /** Puts on the screen what can be used now, and nothing else. Called every frame. */
  show(s: TouchState): void {
    const { mode, thumbs } = s;
    if (mode !== this.current) {
      // (A finger on the stick stays there getting on and off things, except a siege engine, which has none.)
      if (mode === "crew") this.releaseStick();
      this.current = mode;
    }
    if (this.root.dataset.mode !== mode) this.root.dataset.mode = mode;
    const build = mode === "build", edit = mode === "edit", crew = mode === "crew", ride = mode === "ride";
    const act = ride ? (thumbs?.act ?? null) : build ? s.action : edit ? { icon: CUT, word: "Cut", kind: "build" as const } : null;
    this.on("t-undo", build && s.undo);
    this.on("t-redo", build && s.redo);
    this.on("t-turn", build && s.turn);
    this.on("t-edit", edit || (build && s.cut));
    this.on("t-remove", edit);
    this.on("t-jump", build || (ride && !!thumbs?.up));
    this.on("t-down", ride && !!thumbs?.down);
    this.on("t-place", !!act);
    this.on("t-board", (build || ride) && s.board !== null);
    this.on("t-ping", s.here > 1 && !edit);
    this.on("t-players", s.here > 1);
    if (s.here > 1) {
      this.word("t-players", String(s.here));
      this.buttons.get("t-players")!.setAttribute("aria-label", `${s.here} players here`);
    }
    for (const id of ["t-fire", "t-zoom", "t-leave"]) this.on(id, crew);
    if (act) {
      const el = this.buttons.get("t-place")!;
      const key = `${act.word}|${act.icon}`;
      if (el.dataset.shows !== key) {
        el.dataset.shows = key;
        el.innerHTML = `<svg class="piece" viewBox="0 0 40 40" aria-hidden="true">${act.icon}</svg><span class="word">${act.word}</span>`;
        el.setAttribute("aria-label", act.word);
      }
      el.classList.toggle("remove", "kind" in act && act.kind === "remove");
    }
    this.word("t-jump", ride ? (thumbs?.up ?? "") : "Jump");
    this.word("t-down", thumbs?.down ?? "");
    this.word("t-edit", edit ? "Done" : "");
    this.word("t-remove", "Reset");
    const pen = this.buttons.get("t-edit")!;
    if (pen.classList.toggle("done", edit) !== (pen.dataset.done === "1")) {
      pen.dataset.done = edit ? "1" : "";
      pen.querySelector("svg")!.outerHTML = line(edit ? PICTURES.tick : PICTURES.door);
      pen.setAttribute("aria-label", edit ? "Done" : "Cut a door or window");
    }
    this.buttons.get("t-fire")!.classList.toggle("waiting", !s.ready);
    if (s.board !== null) {
      this.word("t-board", s.board);
      this.buttons.get("t-board")!.classList.toggle("off", ride);
      const icon = ride ? "leave" : "board";
      const el = this.buttons.get("t-board")!;
      if (el.dataset.icon !== icon) {
        el.dataset.icon = icon;
        el.querySelector("svg")!.outerHTML = line(PICTURES[icon]);
      }
    }
  }

  /** The Turn button: lit, with the direction, while the next ramp is turned. */
  setTurn(turn: number, name: string): void {
    const el = this.buttons.get("t-turn")!;
    el.classList.toggle("on", turn !== 0);
    this.word("t-turn", turn === 0 ? "" : `${name[0]!.toUpperCase()}${name.slice(1)}`);
  }

  private on(id: string, shown: boolean): void {
    const el = this.buttons.get(id)!;
    if (el.hidden === !shown) return;
    el.hidden = !shown;
    // Going away under a finger: whatever it was holding is let go of.
    if (!shown && el.classList.contains("pressed")) el.dispatchEvent(new PointerEvent("pointercancel"));
  }

  private word(id: string, text: string): void {
    const el = this.buttons.get(id)!.querySelector(".word")!;
    if (el.textContent !== text) el.textContent = text;
  }

  private moveStick(x: number, y: number): void {
    let dx = x - this.stickX, dy = y - this.stickY;
    const len = Math.hypot(dx, dy);
    if (len > STICK) {
      dx = (dx / len) * STICK;
      dy = (dy / len) * STICK;
    }
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // A small dead zone so a resting thumb does not creep.
    const k = len < 6 ? 0 : 1;
    this.input.axis.x = (dx / STICK) * k;
    this.input.axis.y = (-dy / STICK) * k;
    this.input.axis.run = len >= STICK * 0.98;
  }

  private releaseStick(): void {
    this.stickId = null;
    this.base.hidden = true;
    this.rest.hidden = false;
    this.knob.style.transform = "";
    this.input.axis.x = this.input.axis.y = 0;
    this.input.axis.run = false;
  }
}

/**
 * Pinching the page zooms the whole game on iPhone, and Safari ignores
 * user-scalable=no, so the gestures are cancelled here: Safari's pinch events
 * and any two-finger touch move. (Double-tap zoom is off through touch-action
 * in the stylesheet, which leaves quick taps on the hotbar alone.)
 */
function blockPageZoom(): void {
  const stop = (e: Event) => e.preventDefault();
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(type, stop, { passive: false });
  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
}

function div(id: string, html: string): HTMLDivElement {
  const el = document.createElement("div");
  el.id = id;
  el.innerHTML = html;
  return el;
}

const chatIcon =
  '<svg viewBox="0 0 24 24" aria-label="Chat"><path fill="currentColor" d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.6 3.7c-.5.4-1.4.1-1.4-.6V16h-.5A2.5 2.5 0 0 1 2 13.5Z" transform="translate(1 1)"/></svg>';
const personIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="4.5" fill="currentColor"/><path fill="currentColor" d="M3 21c0-5 4-8 9-8s9 3 9 8Z"/></svg>';
const pingIcon =
  '<svg viewBox="0 0 24 24" aria-label="Ping"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z"/></svg>';

/** Pictures drawn in lines, 24 by 24. */
const PICTURES = {
  menu: '<path d="M5 7h14M5 12h14M5 17h14"/>',
  undo: '<path d="M8 4 3.5 8.5 8 13"/><path d="M4 8.5h9.5a6 6 0 0 1 0 12H9"/>',
  redo: '<path d="m16 4 4.5 4.5L16 13"/><path d="M20 8.5h-9.5a6 6 0 0 0 0 12H15"/>',
  jump: '<path d="m6 12 6-6 6 6M6 19l6-6 6 6"/>',
  down: '<path d="m6 12 6 6 6-6M6 5l6 6 6-6"/>',
  reset: '<path d="M4 5v5h5"/><path d="M4.6 10a8 8 0 1 1-.4 4.5"/>',
  door: '<path d="M4 20V4h16v16H4Z"/><path d="M9 20v-9h6v9"/>',
  tick: '<path d="m4.5 12.5 5 5L19.5 7"/>',
  turn: '<path d="M20 5v5h-5"/><path d="M19.4 10a8 8 0 1 0 .4 4.5"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>',
  zoom: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5.5 5.5M8 10.5h5M10.5 8v5"/>',
  leave: '<path d="M10 4H5v16h5"/><path d="M10 12h10M16 8l4 4-4 4"/>',
  board: '<path d="M14 4h5v16h-5"/><path d="M4 12h10M10 8l4 4-4 4"/>',
} as const;
const line = (inner: string) => `<svg class="line" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
/** What the big button shows while tiles are being cut out of a wall. */
const CUT = '<path d="M6 6h28v28H6Z"/><path d="M6 15h28M6 25h28M15 6v28M25 6v28"/><path d="M15 15h10v10H15Z" style="fill:currentColor"/>';
