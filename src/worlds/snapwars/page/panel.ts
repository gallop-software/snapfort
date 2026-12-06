import { CELL } from "../../../game/constants";
import { RESET_WAIT } from "../kit";
import { SIGHT_GRID } from "../sim";
import { HALF_CELLS } from "../world";

/**
 * SnapWars's own things on the screen, over the game: the map, notes from the
 * war, and on phones the bank, a line of what is selected and the thumbs'
 * buttons. (On a computer the bank is beside the row of tiles, and what is
 * selected is said above it: the shared page shows both.) Plain HTML made
 * here: the shared page knows nothing of it.
 */

const CSS = `
#mj { position: absolute; inset: 0; pointer-events: none; font-weight: 700; color: #fff8ea; }
body:not(.playing):not(.away) #mj { display: none; }
/* (These stand among what else is said on the page.) */
#mj-bank, #mj-status, #mj-notes { font-weight: 700; color: #fff8ea; pointer-events: none; }
body.scoped #mj-map { display: none; }
#mj-bank { display: none; gap: 9px; align-items: center; padding: 3px 10px; border-radius: 999px; background: rgba(24, 30, 38, 0.82); font-size: 11px; white-space: nowrap; }
#mj-bank[hidden], #mj-status[hidden], body:not(.playing):not(.away) :is(#mj-bank, #mj-status, #mj-armed, #mj-said) { display: none !important; }
/* The line over the row (the shared page's own element): never wider than is easy to read, wrapping when it is long. */
#world-panel { max-width: min(92vw, 640px); white-space: normal; text-align: center; line-height: 1.35; }
/* What a building is making: its name, a line of the units queued (the first with a bar that fills), and how long is left. */
.mjq { display: inline-flex; flex-direction: column; align-items: center; gap: 4px; }
@media (max-height: 640px) { body:not(.touch) .mjq { gap: 3px; } }
@media (max-height: 480px) { body.touch .mjq { flex-direction: row; gap: 10px; } }
.mjq .q { display: flex; gap: 5px; }
.mjq .q i { position: relative; display: block; font-style: normal; width: 34px; height: 34px; border-radius: 8px; background: rgba(255, 248, 234, 0.14); }
.mjq .q i.now { background: rgba(255, 248, 234, 0.92); box-shadow: 0 0 0 2px #ffb347; }
.mjq .q svg { width: 28px; height: 28px; margin: 3px; fill: none; stroke: #fff8ea; stroke-width: 2.4; stroke-linejoin: round; stroke-linecap: round; }
.mjq .q i.now svg { stroke: #1f2a37; margin-top: 0; }
.mjq .q em { position: absolute; left: 3px; right: 3px; bottom: 3px; height: 5px; border-radius: 3px; background: rgba(31, 42, 55, 0.25); overflow: hidden; }
.mjq .q u { display: block; height: 100%; background: #2f8f8a; transition: width 0.2s linear; }
/* What is selected: a light tile for each kind, how many on a badge at its corner, and their health on a bar under the icon. */
.mjq .q.sel { gap: 11px; padding: 6px 6px 0 0; }
.mjq .q i.sel { background: rgba(255, 248, 234, 0.92); }
.mjq .q i.sel svg { stroke: #1f2a37; margin-top: 0; }
.mjq .q i.sel > b { position: absolute; right: -8px; top: -8px; min-width: 19px; height: 19px; padding: 0 5px; box-sizing: border-box; border-radius: 10px; background: #1f2a37; color: #fff8ea; font-size: 11px; font-weight: 900; line-height: 19px; text-align: center; font-variant-numeric: tabular-nums; box-shadow: 0 0 0 2px #fff8ea; }
.mjq .q u.hp { background: #3fae5a; }
.mjq .q u.hp.mid { background: #e0a030; }
.mjq .q u.hp.low { background: #d9483b; }
body.touch .mjq .q.sel { gap: 9px; padding: 5px 5px 0 0; }
body.touch .mjq .q i.sel > b { min-width: 15px; height: 15px; line-height: 15px; font-size: 9px; padding: 0 3px; right: -6px; top: -6px; }
.mjq small { font-weight: 600; opacity: 0.85; }
.mjq small.bad { color: #ffb0a2; opacity: 1; }
body.touch .mjq .q i { width: 24px; height: 24px; border-radius: 6px; }
body.touch .mjq .q svg { width: 20px; height: 20px; margin: 2px; }
body.touch .mjq small { display: none; }
.mj-bank .sw { width: 18px; height: 18px; border-radius: 6px; border: 2px solid #fff8ea; flex: none; }
body.touch .mj-bank .sw { width: 11px; height: 11px; border-radius: 4px; border-width: 1.5px; }
/* Beside the row (a computer): each number under its name, so the bank is narrow enough to stay on the screen beside a long row of tiles. */
#material .mj-bank { font-size: 16px; }
#material .mj-bank > span:not(.sw) { display: flex; align-items: center; gap: 5px; }
#material .mj-bank svg { width: 17px; height: 17px; }
#material .mj-bank i { display: none; }
#material .mj-bank .up { font-size: 12px; }
/* (Over the map.) */
body:not(.touch) #material.own { left: auto; right: 12px; top: 10px; bottom: auto; }
body:not(.touch):not(.playing):not(.away) #material.own { display: none; }
body:not(.touch)[data-env="snapwars"] #online { right: 198px; top: 54px; }
.mj-bank b { font-weight: 900; font-variant-numeric: tabular-nums; }
.mj-bank .li b { color: #8fe8e0; }
.mj-bank .pl b { color: #c9a2ff; }
.mj-bank .su.low b { color: #ff9c8a; }
.mj-bank .up { opacity: 0.75; font-size: 12px; }
.mj-bank i { font-style: normal; opacity: 0.7; font-weight: 600; margin-right: 5px; }
#mj-status { display: none; padding: 3px 10px; border-radius: 10px; background: rgba(24, 30, 38, 0.82); font-size: 11px; white-space: nowrap; max-width: 70vw; overflow: hidden; text-overflow: ellipsis; }
#mj-map { position: absolute; right: 12px; top: 54px; width: 172px; height: 172px; border-radius: 10px; background: #000; box-shadow: 0 0 0 2px rgba(255, 248, 234, 0.35); }
#mj.big #mj-map { right: auto; top: 50%; left: 50%; width: min(76vh, 76vw); height: min(76vh, 76vw); transform: translate(-50%, -50%); box-shadow: 0 0 0 3px #fff8ea, 0 0 0 100vmax rgba(0, 0, 0, 0.45); }
#mj-maphint { position: absolute; left: 50%; bottom: calc(50% + min(38vh, 38vw) + 10px); transform: translateX(-50%); font-size: 13px; padding: 5px 12px; border-radius: 10px; background: rgba(24, 30, 38, 0.85); white-space: nowrap; }
#mj:not(.big) #mj-maphint { display: none; }
/* (Computers, the map up: the one message is under it, trouble with the connection over it, and what cannot be used meanwhile is away.) */
body:not(.touch):has(#mj.big) :is(#words > .gap, #hotbar-wrap, #crosshair, #chat-feed, #siege, #hint, #tip, #world-panel) { display: none; }
body:not(.touch):has(#mj.big) :is(#words, #words-top) { z-index: 1; }
body:not(.touch):has(#mj.big) #words { bottom: 3vh; }
body:not(.touch):has(#mj.big):has(#net:not([hidden])) #mj-maphint { display: none; }
body:not(.touch):has(#mj.big) #mj-notes div { max-width: max(160px, min(340px, 50vw - 38vh - 24px)); }
#mj-notes { position: absolute; left: 12px; top: 52px; display: grid; gap: 5px; justify-items: start; }
#mj-notes div { max-width: 340px; line-height: 1.3; padding: 8px 14px; border-radius: 12px; background: rgba(24, 30, 38, 0.82); font-size: 15px; animation: mj-note 7s forwards; }
#mj-notes div.attack { background: rgba(196, 52, 44, 0.9); }
#mj-notes div.ready { background: rgba(34, 120, 84, 0.9); }
/* Computers, by the crosshair: the order in hand, and what was just ordered (and to how many), or why not. */
#mj-said, #mj-armed { padding: 5px 15px; border-radius: 999px; background: rgba(24, 33, 46, 0.95); color: #fff8ea; font-size: 16px; font-weight: 900; white-space: nowrap; pointer-events: none; }
#mj-said:not([data-on]), #mj-armed[hidden], body.touch :is(#mj-said, #mj-armed) { display: none; }
#mj-said.go { background: rgb(34, 120, 84); }
#mj-said.attack, #mj-armed.attack { background: rgb(196, 52, 44); }
#mj-said.no { background: rgba(31, 42, 55, 0.95); color: #ffb0a2; }
@keyframes mj-said { 0% { opacity: 0; scale: 0.8; } 12%, 70% { opacity: 1; scale: 1; } 100% { opacity: 0; } }
@keyframes mj-note { 0%, 85% { opacity: 1; } 100% { opacity: 0; } }
/* Phones: the bank under the row, what is selected under that, the map under the chat button, one big button by the right thumb. Units and ground are tapped. */
body.touch #mj-bank { display: flex; gap: 14px; padding: 3px 14px; font-size: calc(14px * var(--u)); }
body.touch #mj-bank .up, body.touch #mj-bank i { display: none; }
body.touch #mj-bank svg { width: 1.15em; height: 1.15em; margin-right: 4px; vertical-align: -0.2em; }
body.touch #mj-status { display: block; font-size: calc(13px * var(--u)); padding: 4px 14px; max-width: min(54vw, 440px, 100vw - 2 * (var(--r) + 160px * var(--u))); white-space: normal; text-align: center; line-height: 1.25; }
body.touch #mj-map { --m: calc(min(92px, 100vh - 270px) * var(--u)); top: calc(var(--t) + 70px * var(--u)); right: calc(var(--r) - 2px); width: var(--m); height: var(--m); pointer-events: auto; }
body.touch #mj.big #mj-map { top: 50%; right: auto; width: calc(100vh - 36px); height: calc(100vh - 36px); }
body.touch #mj-maphint { display: none; }
body.touch.playing:has(#mj.big) #hotbar-wrap, body.touch.playing:has(#mj.big) #mj-notes { display: none; }
/* (The map up, which a tap closes: nothing else in the middle, and what is said waits for it.) */
body.touch:has(#mj.big) :is(#mj-bank, #mj-status, #words, #words-top, #crosshair) { display: none; }
@media (max-aspect-ratio: 3/2) { body.touch:has(#mj.big) #joy-rest { display: none; } }
body[data-env="snapwars"] #t-players { right: calc(var(--r) + 100px * var(--u)); top: calc(var(--t) + 72px * var(--u)); }
body[data-env="snapwars"] #t-ping { right: calc(var(--r) + 100px * var(--u)); top: calc(var(--t) + 117px * var(--u)); }
body.touch #mj-notes { position: static; justify-items: center; }
body.touch #mj-notes:empty { display: none; }
body.touch #mj-notes div { background: rgba(31, 42, 55, 0.94); }
body.touch #mj-notes div.attack { background: rgb(196, 52, 44); }
body.touch #mj-notes div.ready { background: rgb(34, 120, 84); }
body.touch #mj-notes div { max-width: 44vw; font-size: calc(14px * var(--u)); padding: 6px 16px; text-align: center; }
/* The public war, won: who beat pink, and a ring that empties until the new war. Nothing to tap, and nothing under it is held up. */
#mj-won { position: absolute; left: 50%; top: 13%; translate: -50% 0; display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 20px 34px 18px; border-radius: 24px; background: linear-gradient(180deg, rgba(38, 46, 58, 0.94), rgba(20, 25, 32, 0.94)); box-shadow: 0 0 0 3px var(--pink, #ff7ab8), 0 16px 44px rgba(0, 0, 0, 0.5); text-align: center; white-space: nowrap; animation: mj-won-in 0.55s cubic-bezier(0.2, 1.5, 0.4, 1) both; }
#mj-won[hidden] { display: none; }
#mj-won.out { animation: mj-won-out 0.4s ease-in both; }
#mj-won h2 { margin: 0; font-size: 32px; line-height: 1.1; font-weight: 900; }
#mj-won h2 em { font-style: normal; color: var(--pink, #ff7ab8); }
#mj-won .flags { display: flex; gap: 4px; justify-content: center; }
#mj-won .flags svg { width: 30px; height: 30px; animation: mj-won-flag 1.6s ease-in-out infinite; }
#mj-won .flags svg:nth-child(2n) { animation-delay: -0.8s; }
#mj-won .ring { position: relative; width: 116px; height: 116px; }
#mj-won .ring svg { display: block; width: 100%; height: 100%; rotate: -90deg; }
#mj-won .ring circle { fill: none; stroke-width: 9; }
#mj-won .ring .track { stroke: rgba(255, 248, 234, 0.16); }
#mj-won .ring .left { stroke: #ffd166; stroke-linecap: round; transition: stroke-dashoffset 1s linear; }
#mj-won .ring b { position: absolute; inset: 0; display: grid; place-items: center; font-size: 48px; font-weight: 900; font-variant-numeric: tabular-nums; }
#mj-won.last .ring b { animation: mj-won-beat 1s ease-out infinite; color: #ffd166; }
#mj-won small { font-size: 15px; font-weight: 700; opacity: 0.85; }
#mj-won .side { display: grid; gap: 10px; justify-items: center; }
#mj.big #mj-won { display: none; }
@keyframes mj-won-in { from { opacity: 0; scale: 0.6; } to { opacity: 1; scale: 1; } }
@keyframes mj-won-out { to { opacity: 0; scale: 0.9; } }
@keyframes mj-won-beat { 0% { scale: 1.25; } 100% { scale: 1; } }
@keyframes mj-won-flag { 0%, 100% { translate: 0 0; } 50% { translate: 0 -4px; } }
/* (Phones, held sideways: the ring beside the words, in the middle, small enough to play round.) */
body.touch #mj-won { top: 56%; translate: -50% -50%; flex-direction: row; gap: calc(16px * var(--u)); padding: calc(12px * var(--u)) calc(22px * var(--u)); border-radius: calc(20px * var(--u)); }
body.touch #mj-won h2 { font-size: calc(22px * var(--u)); }
body.touch #mj-won .flags svg { width: calc(22px * var(--u)); height: calc(22px * var(--u)); }
body.touch #mj-won .ring { width: calc(78px * var(--u)); height: calc(78px * var(--u)); }
body.touch #mj-won .ring b { font-size: calc(32px * var(--u)); }
body.touch #mj-won small { font-size: calc(12px * var(--u)); }
@media (prefers-reduced-motion: reduce) { #mj-won, #mj-won.out, #mj-won .flags svg, #mj-won.last .ring b { animation: none; } #mj-won .ring .left { transition: none; } }
#mj-touch { display: none; }
body.touch #mj-touch { display: block; }
body.touch.scoped #mj-touch, #mj-touch button[hidden] { display: none; }
#mj-touch button { pointer-events: auto; right: var(--r); bottom: calc(var(--b) + 80px * var(--u)); width: calc(84px * var(--u)); height: calc(84px * var(--u)); border-color: #fff; background: #f0a02f; color: #1f2a37; box-shadow: 0 4px 0 #a96a12; font-size: calc(13px * var(--u)); }
#mj-touch button svg { width: calc(38px * var(--u)); height: calc(38px * var(--u)); fill: rgba(255, 255, 255, 0.3); stroke: currentColor; stroke-width: 2.6; stroke-linejoin: round; stroke-linecap: round; }
#mj-touch button.go { background: #2fa35a; color: #fff; box-shadow: 0 4px 0 #1c6b39; }
`;

export interface MapDot {
  x: number;
  z: number;
  color: string;
  /** Side of the square drawn, in map pixels at the small size. */
  size: number;
  /** A report, not a sighting: how much of it is left (1 just seen, fading with age). Drawn as an outline. */
  report?: number;
}

const HALF = HALF_CELLS * CELL;
/** The radius of the ring that counts down to a new war (in its own 120 square). */
const WON_R = 52;

/** Pictures in place of the bank's words (see setBank). */
const gem = (color: string) => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1 17 8 10 19 3 8Z" fill="${color}"/></svg>`;
const person = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="6" r="4" fill="currentColor"/><path d="M2 19c0-5 3.500-8 8-8s8 3 8 8Z" fill="currentColor"/></svg>`;

export class Panel {
  /** The phone's own button was tapped ("t-army", "t-go" or "t-map"). */
  onButton: (id: string) => void = () => {};
  /** Phones: the map was tapped, and where (metres), when it is big. */
  onMap: (at: { x: number; z: number } | null) => void = () => {};
  /** Where the bank goes on a computer: beside the row (the shared page's badge). */
  badge: (html: string | null) => void = () => {};

  private readonly root: HTMLDivElement;
  private readonly bank: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly notes: HTMLDivElement;
  private readonly map: HTMLCanvasElement;
  private readonly fog: HTMLCanvasElement;
  private readonly fogImage: ImageData;
  private readonly saidEl: HTMLElement;
  private readonly armedEl: HTMLElement;
  private armedText: string | null = null;
  private bankHtml = "\u0000";
  big = false;

  constructor() {
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    this.root = document.createElement("div");
    this.root.id = "mj";
    this.root.innerHTML =
      `<div id="mj-bank" class="mj-bank" hidden></div><div id="mj-status" hidden></div><div id="mj-notes"></div><canvas id="mj-map" width="344" height="344"></canvas>` +
      `<div id="mj-armed" hidden></div><div id="mj-said"></div><div id="mj-maphint"><b>Right click</b> sends your army · <b>Tab</b> closes</div>` +
      `<div id="mj-won" hidden><div class="side"><h2><em>Pink</em> is beaten!</h2><div class="flags"></div><small>New war in</small></div><div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="${WON_R}"/><circle class="left" cx="60" cy="60" r="${WON_R}"/></svg><b></b></div></div>` +
      `<div id="mj-touch"><button type="button" class="touch-button" data-id="t-army"></button></div>`;
    (document.getElementById("hud") ?? document.body).appendChild(this.root);
    this.bank = this.root.querySelector("#mj-bank")!;
    this.status = this.root.querySelector("#mj-status")!;
    this.notes = this.root.querySelector("#mj-notes")!;
    this.map = this.root.querySelector("#mj-map")!;
    this.saidEl = this.root.querySelector("#mj-said")!;
    this.armedEl = this.root.querySelector("#mj-armed")!;
    // What is said stands in the page's two columns, among whatever else is said there.
    document.getElementById("words-top")!.append(this.bank, this.status);
    document.getElementById("words")!.append(this.armedEl, this.saidEl);
    if (document.body.classList.contains("touch")) document.getElementById("words")!.append(this.notes);
    this.saidEl.addEventListener("animationend", () => delete this.saidEl.dataset.on);
    this.fog = document.createElement("canvas");
    this.fog.width = this.fog.height = SIGHT_GRID;
    this.fogImage = new ImageData(SIGHT_GRID, SIGHT_GRID);
    // Taps (phones; on a computer the mouse is the game's while playing).
    this.root.addEventListener("pointerdown", (e) => {
      if (e.target === this.map) {
        e.preventDefault();
        e.stopPropagation();
        const r = this.map.getBoundingClientRect();
        return this.onMap(this.big ? { x: ((e.clientX - r.left) / r.width) * HALF * 2 - HALF, z: HALF - ((e.clientY - r.top) / r.height) * HALF * 2 } : null);
      }
      const button = (e.target as HTMLElement).closest("button");
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      const id = (button as HTMLElement).dataset.id;
      if (id) this.onButton(id);
    });
  }

  /** The bank: beside the row on a computer, under it on a phone. Null: none (not a general). */
  setBank(bank: { color: string; lithium: number; plasma: number; used: number; max: number; upkeep: number } | null): void {
    const html = bank
      ? `<span class="sw" style="background:${/^#[0-9a-f]{6}$/i.test(bank.color) ? bank.color : "#888888"}" title="Your army's colour"></span><span class="li">${gem("#8fe8e0")}<i>Lithium</i><b>${bank.lithium}</b></span><span class="pl">${gem("#c9a2ff")}<i>Plasma</i><b>${bank.plasma}</b></span>` +
        `<span class="su${bank.used >= bank.max ? " low" : ""}">${person}<i>Supply</i><b>${bank.used} / ${bank.max}</b></span>` +
        (bank.upkeep < 1 ? `<span class="up">income ×${bank.upkeep}</span>` : "")
      : "";
    if (html === this.bankHtml) return;
    this.bankHtml = html;
    this.bank.hidden = !bank;
    this.bank.innerHTML = html;
    this.badge(bank ? `<span class="mj-bank" id="mj-bank-row" style="display:flex;gap:12px;align-items:center">${html}</span>` : null);
  }

  /** A line of what is selected or being done, on phones (a computer has it above the row). Null: none. */
  setStatus(text: string | null, html: string | null = null): void {
    this.status.hidden = !text && !html;
    if (html) {
      if (this.status.innerHTML !== html) this.status.innerHTML = html;
    } else if (text && this.status.textContent !== text) this.status.textContent = text;
  }

  /** The phone's one big button: what it does (an id for `onButton`), its picture and its word. Null: none. */
  setTouch(main: { id: string; icon: string; word: string; go?: boolean } | null): void {
    const b = this.root.querySelector<HTMLButtonElement>("#mj-touch button")!;
    b.hidden = !main;
    if (!main || (b.dataset.id === main.id && b.dataset.word === main.word)) return;
    b.dataset.id = main.id;
    b.dataset.word = main.word;
    b.classList.toggle("go", !!main.go);
    b.setAttribute("aria-label", main.word);
    b.innerHTML = `<svg viewBox="0 0 40 40" aria-hidden="true">${main.icon}</svg><span class="word">${main.word}</span>`;
  }

  /** Computers: what was just ordered (or why not), by the crosshair for a moment. */
  said(text: string, kind: "go" | "attack" | "no"): void {
    // (In place of whatever was being said.)
    document.getElementById("toast")!.classList.remove("show");
    const el = this.saidEl;
    el.textContent = text;
    el.className = kind;
    el.dataset.on = "";
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = `mj-said ${kind === "no" ? 1.6 : 1}s forwards`;
  }

  /** Computers: the order waiting for its click, by the crosshair. Null: none. */
  armed(text: string | null, attack = false): void {
    const el = this.armedEl;
    el.hidden = text === null;
    if (text === this.armedText) return;
    this.armedText = text;
    if (text === null) return;
    // (A new order in hand is said at once, over what was said before it.)
    delete this.saidEl.dataset.on;
    el.textContent = text;
    el.classList.toggle("attack", attack);
  }

  private wonTimer = 0;
  private wonFlags = "";

  /**
   * The public war is won: `s` seconds until the new one (said every second), by these colours, over the computer's.
   * 0: it has begun, and the card goes. Returns true when the card has just come up.
   */
  won(s: number, colors: readonly string[], pink: string): boolean {
    const el = this.root.querySelector<HTMLElement>("#mj-won")!;
    clearTimeout(this.wonTimer);
    if (s <= 0) {
      if (!el.hidden) {
        el.classList.add("out");
        this.wonTimer = window.setTimeout(() => (el.hidden = true), 400);
      }
      return false;
    }
    const fresh = !!el.hidden || el.classList.contains("out");
    el.hidden = false;
    el.classList.remove("out");
    el.classList.toggle("last", s <= 5);
    el.style.setProperty("--pink", pink);
    const flags = colors.join();
    if (flags !== this.wonFlags) {
      this.wonFlags = flags;
      el.querySelector(".flags")!.innerHTML = colors.map((c) => `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 36V5" fill="none" stroke="#fff8ea" stroke-width="3.4" stroke-linecap="round"/><path d="M11 7h21l-5 7 5 7H11Z" fill="${/^#[0-9a-f]{6}$/i.test(c) ? c : "#888888"}" stroke="#fff8ea" stroke-width="2" stroke-linejoin="round"/></svg>`).join("");
    }
    el.querySelector("b")!.textContent = `${s}`;
    const ring = el.querySelector<SVGCircleElement>(".left")!;
    const round = 2 * Math.PI * WON_R;
    ring.style.strokeDasharray = `${round}`;
    // (Drawn a second ahead: it is there as the number changes.)
    ring.style.strokeDashoffset = `${round * (1 - Math.max(0, s - 1) / RESET_WAIT)}`;
    // (Nothing more said, the connection gone or the war stopped: it does not stand there for ever.)
    this.wonTimer = window.setTimeout(() => (el.hidden = true), 4000);
    return fresh;
  }

  /** A note from the war: it shows for a few seconds. */
  note(text: string, kind: "attack" | "ready" | "info"): void {
    const line = document.createElement("div");
    line.className = kind;
    // Only what happened (the rest of it is on the row, or plain to see), and one at a time on phones, two on computers.
    line.textContent = text.split(/[:;.]\s/)[0]!;
    this.notes.appendChild(line);
    // (Phones have the notes and the toasts in one place: one at a time, the last.)
    if (document.body.classList.contains("touch")) document.getElementById("toast")!.classList.remove("show");
    while (this.notes.children.length > (document.body.classList.contains("touch") ? 1 : 2)) this.notes.firstElementChild!.remove();
    setTimeout(() => line.remove(), 7000);
  }

  /** The map at the size of most of the screen, with a pointer on it (or back to the corner). */
  setBig(on: boolean): void {
    this.big = on;
    this.root.classList.toggle("big", on);
  }

  /**
   * Draws the map: the land (all of it, always: brighter where this general
   * sees now), then fields, buildings and units as dots, reports of what was
   * last seen as fading outlines, pings, this player (an arrow the way they
   * face), and the pointer when the map is big.
   */
  drawMap(view: {
    visible: Uint8Array | null;
    dots: readonly MapDot[];
    me: { x: number; z: number; yaw: number } | null;
    pings: readonly { x: number; z: number; age: number; color: string }[];
    cursor: { x: number; z: number } | null;
  }): void {
    const ctx = this.map.getContext("2d");
    if (!ctx) return;
    const S = this.map.width;
    const N = SIGHT_GRID;
    const data = this.fogImage.data;
    for (let gx = 0; gx < N; gx++) {
      for (let gz = 0; gz < N; gz++) {
        const i = gx * N + gz, o = ((N - 1 - gz) * N + gx) * 4;
        // Sand: bright where it is in sight now, a little shaded everywhere else.
        const k = view.visible && !view.visible[i] ? 0.78 : 1;
        data[o] = 205 * k;
        data[o + 1] = 190 * k;
        data[o + 2] = 160 * k;
        data[o + 3] = 255;
      }
    }
    this.fog.getContext("2d")!.putImageData(this.fogImage, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fog, 0, 0, S, S);
    const px = (x: number) => ((x + HALF) / (HALF * 2)) * S, pz = (z: number) => (1 - (z + HALF) / (HALF * 2)) * S;
    const scale = S / 172;
    for (const d of view.dots) {
      const s = Math.max(2, d.size * scale);
      if (d.report === undefined) {
        ctx.fillStyle = d.color;
        ctx.fillRect(px(d.x) - s / 2, pz(d.z) - s / 2, s, s);
        continue;
      }
      // A report: an outline with a faint fill, fainter the older it is.
      ctx.globalAlpha = 0.25 + 0.6 * d.report;
      ctx.strokeStyle = d.color;
      ctx.lineWidth = Math.max(1, scale);
      ctx.strokeRect(px(d.x) - s / 2, pz(d.z) - s / 2, s, s);
      ctx.globalAlpha *= 0.35;
      ctx.fillStyle = d.color;
      ctx.fillRect(px(d.x) - s / 2, pz(d.z) - s / 2, s, s);
      ctx.globalAlpha = 1;
    }
    for (const p of view.pings) {
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 2 * scale;
      ctx.globalAlpha = Math.max(0, 1 - p.age);
      ctx.beginPath();
      ctx.arc(px(p.x), pz(p.z), (4 + p.age * 14) * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (view.me) {
      ctx.save();
      ctx.translate(px(view.me.x), pz(view.me.z));
      ctx.rotate(view.me.yaw);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#1f2a37";
      ctx.lineWidth = 1.5 * scale;
      ctx.beginPath();
      ctx.moveTo(0, -7 * scale);
      ctx.lineTo(5 * scale, 6 * scale);
      ctx.lineTo(0, 3 * scale);
      ctx.lineTo(-5 * scale, 6 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    if (view.cursor) {
      const x = px(view.cursor.x), z = pz(view.cursor.z);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - 9, z);
      ctx.lineTo(x + 9, z);
      ctx.moveTo(x, z - 9);
      ctx.lineTo(x, z + 9);
      ctx.stroke();
    }
  }

  /** How far the map's pointer moves for a pixel of mouse, in metres (the big map is this many pixels across). */
  metresPerPixel(): number {
    return (HALF * 2) / Math.max(200, this.map.getBoundingClientRect().width);
  }
}
