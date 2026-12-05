import type { Identity } from "../identity";
import type { GraphicsMode } from "../render/graphics";
import type { NetStatus } from "../net/client";
import "./style.css";
import "./touch.css";
import "./desk.css";
import "./words.css";

export interface HotbarItem {
  id: string;
  label: string;
  key: string;
  /** A picture of its own (the inside of a 40 by 40 SVG), for something that is not one of the shared tools. */
  icon?: string;
}

/** A tile a world puts on the row for a while, in place of the tools. */
export interface MenuTile {
  id: string;
  label: string;
  key: string;
  icon: string;
  sub?: string;
  off?: boolean;
  on?: boolean;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export interface HudActions {
  selectTool(index: number): void;
  play(mode: "siege" | "free"): void;
  resume(): void;
  menu(): void;
  /** The mouse speed slider moved. */
  setMouseSpeed(speed: number): void;
  /** Sound was muted or unmuted on the menu. */
  setMuted(muted: boolean): void;
  /** The graphics setting was changed on the menu. */
  setGraphics(mode: GraphicsMode): void;
  /** The name or colour was changed on the menu. */
  setIdentity(identity: Identity): void;
  /** The Players panel was opened (from the settings while playing): it should show who is here. */
  players(): void;
}

export interface CapturedStats {
  seconds: number;
  waves: number;
  placed: number;
}

const ICONS: Record<string, string> = {
  wall: '<rect x="5" y="8" width="30" height="24" rx="2"/><path d="M5 20h30M20 8v12M12 20v12M28 20v12"/>',
  floor: '<path d="M20 12 36 20 20 28 4 20Z"/><path d="M12 16l16 8M28 16 12 24"/>',
  ramp: '<path d="M5 32h30V10Z"/><path d="M15 32v-7M25 32V17"/>',
  roof: '<path d="M20 6 36 32H4Z"/><path d="M20 6v26"/>',
  trebuchet: '<path d="M6 33h28M10 33l6-14M24 33l-6-14M17 19 31 7M17 19l-6 5"/><circle cx="10" cy="26" r="3"/><circle cx="31" cy="7" r="2"/>',
  remove: '<path d="M10 12h20l-2 22H12Z"/><path d="M7 12h26M16 12V7h8v5M17 18v10M23 18v10"/>',
};

/** An item's picture: the inside of a 40 by 40 SVG. */
export const pictureOf = (item: HotbarItem): string => item.icon ?? ICONS[item.id] ?? "";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** What the button to play says while the shared world cannot be reached. */
const OFFLINE = "Build offline for now";

/** The frame-rate readout shows in development, or anywhere with ?stats in the address. */
export function showStats(): boolean {
  return import.meta.env.DEV || new URLSearchParams(location.search).has("stats");
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type View = "menu" | "paused" | "captured" | "controls" | "settings" | "unlock" | "update" | "players" | "newworld" | "mine" | "dashboard";

/** The plain HTML overlay: hotbar, crosshair, readouts, messages and the menu panel. */
export class Hud {
  private readonly slots: HTMLElement[] = [];
  private readonly stats = el("stats");
  private readonly siege = el("siege");
  private readonly bannerEl = el("banner");
  private readonly toastEl = el("toast");
  private readonly overlay = el("overlay");
  private readonly views: Record<View, HTMLElement> = {
    menu: el("view-menu"),
    paused: el("view-paused"),
    captured: el("view-captured"),
    controls: el("view-controls"),
    settings: el("view-settings"),
    unlock: el("view-unlock"),
    update: el("view-update"),
    players: el("view-players"),
    newworld: el("view-newworld"),
    mine: el("view-mine"),
    dashboard: el("view-dashboard"),
  };
  /** Where Back goes from Controls (the menu, or the settings while playing). */
  private controlsFrom: View = "menu";
  /** The Players panel was opened straight from playing: Back goes back to that. */
  playersFromPlay = false;
  private toastTimer = 0;
  private bannerTimer = 0;

  constructor(items: readonly HotbarItem[], actions: HudActions) {
    // (Phones have what is looked at along the top, under the row.)
    if (document.body.classList.contains("touch")) el("words-top").append(el("world-panel"), el("edit-hint"));
    const bar = el("hotbar");
    // (What is said over the row is just over it, however tall its tiles are.)
    new ResizeObserver(() => bar.offsetHeight && document.body.style.setProperty("--over-row", `${bar.offsetHeight + 28}px`)).observe(bar);
    items.forEach((item, index) => {
      const slot = document.createElement("button");
      slot.className = "slot";
      slot.type = "button";
      slot.innerHTML =
        `<span class="key">${item.key}</span>` +
        `<svg viewBox="0 0 40 40" aria-hidden="true">${pictureOf(item)}</svg>` +
        `<span class="label">${item.label}</span>`;
      slot.dataset.tool = item.id;
      slot.setAttribute("aria-label", item.label);
      slot.addEventListener("click", () => actions.selectTool(index));
      bar.appendChild(slot);
      this.slots.push(slot);
    });
    el("play-siege").addEventListener("click", () => actions.play("siege"));
    el("play-free").addEventListener("click", () => actions.play("free"));
    el("retry").addEventListener("click", () => actions.play("siege"));
    el("resume").addEventListener("click", () => actions.resume());
    // A click beside the settings panel (on the dimmed world) also goes back to building.
    // (Pressed there too, not only let go: the finger that opened the panel lifts over it.)
    let pressedBeside = false;
    this.overlay.addEventListener("pointerdown", (e) => {
      pressedBeside = e.target === this.overlay;
    });
    this.overlay.addEventListener("click", (e) => {
      const beside = pressedBeside && e.target === this.overlay;
      pressedBeside = false;
      if (beside && (this.view === "paused" || this.view === "unlock" || this.view === "players" || this.view === "mine" || this.view === "dashboard" || (this.view === "newworld" && document.body.classList.contains("in-game")))) actions.resume();
    });
    el("captured-menu").addEventListener("click", () => actions.menu());
    // The menu's links: Controls and Settings are panels of their own, with a way back.
    el("open-controls").addEventListener("click", () => this.openControls("menu"));
    el("paused-controls").addEventListener("click", () => this.openControls("paused"));
    el("controls-back").addEventListener("click", () => this.show(this.controlsFrom));
    el("paused-players").addEventListener("click", () => {
      actions.players();
      this.playersFromPlay = false;
      this.show("players");
    });
    el("players-back").addEventListener("click", () => (this.playersFromPlay ? actions.resume() : this.show("paused")));
    el("open-settings").addEventListener("click", () => this.show("settings"));
    // The card of the world you are in plays it.
    el("world-here").addEventListener("click", () => {
      const free = el<HTMLButtonElement>("play-free");
      if (!free.disabled) free.click();
    });
    el("playing-as").addEventListener("click", () => this.show("settings"));
    // Computers: Enter presses the panel's big button, and Esc goes back.
    window.addEventListener("keydown", (e) => {
      if (this.overlay.hidden || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.body.classList.contains("touch")) return;
      const on = e.target as HTMLElement | null;
      if (e.code === "Escape") {
        // (Out of the box being typed in, or the list being chosen from, first.)
        if (on?.closest("input, select")) return on.blur();
        if (this.view === "controls") this.show(this.controlsFrom);
        else if (this.view === "settings") this.show("menu");
        else if ((this.view === "unlock" || this.view === "newworld") && !document.body.classList.contains("in-game")) this.show("menu");
        else if (this.view === "mine") this.show("paused");
        else return;
        return e.stopImmediatePropagation();
      }
      if ((e.code !== "Enter" && e.code !== "NumpadEnter") || on?.closest("input, select, textarea, button, a, summary")) return;
      const big = { menu: "play-free", paused: "resume", controls: "controls-back", settings: "settings-back", players: "players-back", captured: "retry", update: "update-restart", unlock: null, newworld: "newworld-make", mine: "mine-back", dashboard: null }[this.view as View];
      const button = big ? el<HTMLButtonElement>(big) : null;
      if (!button || button.disabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      button.click();
    });
    el("settings-back").addEventListener("click", () => this.show("menu"));
    const slider = el<HTMLInputElement>("mouse-speed");
    slider.addEventListener("input", () => {
      const speed = Number(slider.value);
      this.paintSpeed(speed);
      actions.setMouseSpeed(speed);
    });
    if (!showStats()) this.stats.hidden = true;
    this.actions = actions;
    const name = el<HTMLInputElement>("player-name");
    name.addEventListener("change", () => this.changeIdentity());
    // Typing a name must not steer the builder or pick tools.
    name.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" || e.key === "Escape") name.blur();
    });
  }

  private readonly actions: HudActions;
  /** What the overlay shows right now. */
  view: View | "playing" | "away" = "menu";
  private identity: Identity = { name: "", color: "" };

  private openControls(from: View): void {
    this.controlsFrom = from;
    this.show("controls");
  }

  /** "Playing as Name ●" on the menu. */
  private paintMe(): void {
    el("me-name").textContent = this.identity.name;
    el("playing-as").classList.toggle("named", this.identity.name !== "");
    el("me-dot").style.background = this.identity.color;
  }

  /** Shows the player's name and colour on the menu, with the colours to choose from. */
  showIdentity(identity: Identity, colors: readonly string[]): void {
    this.identity = { ...identity };
    this.paintMe();
    el<HTMLInputElement>("player-name").value = identity.name;
    const box = el("player-colors");
    box.replaceChildren(
      ...colors.map((color) => {
        const button = document.createElement("button");
        button.type = "button";
        button.style.background = color;
        button.style.setProperty("--dot", color);
        button.title = color;
        button.dataset.color = color;
        button.classList.toggle("selected", color === identity.color);
        button.addEventListener("click", () => {
          this.identity.color = color;
          for (const b of box.children) b.classList.toggle("selected", b === button);
          this.changeIdentity();
        });
        return button;
      }),
    );
  }

  /** Under the name: why a new one was not taken (null: nothing to say). */
  nameNote(text: string | null): void {
    const note = el("name-note");
    note.textContent = text ?? "";
    note.hidden = !text;
  }

  /** Settings, with the name chosen to type over and why. */
  askName(why: string): void {
    this.show("settings");
    this.nameNote(why);
    const input = el<HTMLInputElement>("player-name");
    // (Phones: no keyboard springing up by itself; the note says what to do.)
    if (!document.body.classList.contains("touch")) {
      input.focus();
      input.select();
    }
  }

  private changeIdentity(): void {
    const input = el<HTMLInputElement>("player-name");
    const name = input.value.trim();
    if (name) {
      this.identity.name = name;
      this.identity.chosen = true;
    }
    input.value = this.identity.name;
    this.paintMe();
    this.actions.setIdentity({ ...this.identity });
  }

  /** The slider's value beside it and its filled part. */
  private paintSpeed(speed: number): void {
    const slider = el<HTMLInputElement>("mouse-speed");
    const fill = ((speed - Number(slider.min)) / (Number(slider.max) - Number(slider.min))) * 100;
    slider.style.setProperty("--fill", `${fill}%`);
    el("mouse-speed-value").textContent = `${speed.toFixed(2)}×`;
  }

  /** The Sound switch: on means sound plays. */
  showMuted(muted: boolean): void {
    const box = el<HTMLInputElement>("sound");
    box.checked = !muted;
    box.onchange = () => this.actions.setMuted(!box.checked);
  }

  /** A short note under the menu's Start button (in coral); null hides it. */
  menuNote(text: string | null): void {
    const note = el("touch-note");
    note.hidden = text === null;
    if (text !== null) note.textContent = text;
  }

  /** Fills the graphics setting. `auto` says what Auto picked on this computer. */
  showGraphics(mode: GraphicsMode, auto: Exclude<GraphicsMode, "auto">): void {
    const select = el<HTMLSelectElement>("graphics");
    const label: Record<GraphicsMode, string> = {
      auto: `Auto (${auto === "saver" ? "battery saver" : "sharp"} here)`,
      sharp: "Sharp: 60 fps, shadows",
      saver: "Battery saver: cool and quiet",
    };
    select.replaceChildren(
      ...(Object.keys(label) as GraphicsMode[]).map((m) => {
        const option = document.createElement("option");
        option.value = m;
        option.textContent = label[m];
        return option;
      }),
    );
    select.value = mode;
    select.onchange = () => this.actions.setGraphics(select.value as GraphicsMode);
    select.onkeydown = (e) => e.stopPropagation();
  }

  /** How many builders are in the world, this player included; null hides it. */
  setOnline(count: number | null): void {
    const node = el("online");
    node.hidden = count === null;
    if (count === null) return;
    // (Alone, there is nothing to say: see desk.css.)
    node.classList.toggle("alone", count < 2);
    node.querySelector("b")!.textContent = String(count);
    node.title = `${count} ${count === 1 ? "builder" : "builders"} here`;
  }

  /** The trebuchet panel: a status line (the controls are buttons, or the keys in the corner); null hides it. */
  setCrew(status: { text: string; ok: boolean } | null): void {
    const node = el("crew");
    node.hidden = status === null;
    if (!status) return;
    const html = `<div class="status ${status.ok ? "ok" : "bad"}">${status.text}</div>`;
    if (node.innerHTML !== html) node.innerHTML = html;
  }

  /** A short hint under the crosshair (HTML); null hides it. `go`: something to press a key for, hard to miss. */
  setHint(html: string | null, go = false): void {
    const node = el("hint");
    node.hidden = html === null;
    if (html === null) return;
    node.classList.toggle("go", go);
    const said = go ? html.replace(/<\/kbd> (.*)$/, `</kbd><span class="say">$1</span>`) : html;
    if (said !== this.hinted) node.innerHTML = this.hinted = said;
  }

  /** Shows connection trouble at the top of the screen. */
  setNetStatus(status: NetStatus): void {
    const node = el("net");
    const text: Partial<Record<NetStatus, string>> = {
      offline: "Reconnecting…",
      full: "The world is full. Waiting for a spot…",
      outdated: "SnapFort was updated. Reload the page to keep building.",
      banned: "You've been removed from SnapFort's shared worlds for breaking the rules.",
    };
    node.hidden = !text[status];
    node.textContent = text[status] ?? "";
  }

  /** The game can start. `online` false: the world could not be reached yet (building works, but is not shared). */
  ready(online = true): void {
    document.body.classList.add("ready");
    const free = el<HTMLButtonElement>("play-free");
    free.disabled = false;
    free.textContent = online ? this.playWord : OFFLINE;
    el<HTMLButtonElement>("play-siege").disabled = false;
  }

  /** Joined the shared world after all (a slow connection): nothing is built offline now. */
  joinedLate(): void {
    const free = el<HTMLButtonElement>("play-free");
    if (free.textContent === OFFLINE) free.textContent = this.playWord;
  }

  /** What the button to play says: the shortest word there is. */
  readonly playWord = "Play";

  /** The material, as the last tile on the row (its key, or a tap, changes it). */
  addMaterialTile(key: string, change: () => void): void {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.id = "t-material";
    tile.className = "slot";
    tile.innerHTML = `<span class="key">${key}</span><span class="swatch"></span><span class="label"></span>`;
    tile.addEventListener("click", () => {
      change();
      // Its name, for a moment.
      tile.classList.add("named");
      clearTimeout(this.namedTimer);
      this.namedTimer = window.setTimeout(() => tile.classList.remove("named"), 1200);
    });
    el("hotbar").appendChild(tile);
    this.materialTile = tile;
  }
  private hinted = "";
  private materialTile: HTMLElement | null = null;
  private namedTimer = 0;

  /** Shows the material new pieces are made of. `color` is RGB 0..1; `note` is where it can go. */
  setMaterial(label: string, color: readonly [number, number, number], note = ""): void {
    const css = `rgb(${color.map((c) => Math.round(c * 255)).join(", ")})`;
    if (this.materialTile) {
      (this.materialTile.querySelector(".swatch") as HTMLElement).style.background = css;
      this.materialTile.querySelector(".label")!.textContent = label;
      this.materialTile.setAttribute("aria-label", `Made of ${label}`);
      this.materialTile.title = note;
      // (The pieces on the row are drawn in it.)
      el("hotbar").style.setProperty("--made-of", css);
    }
  }

  setEditing(editing: boolean): void {
    el("edit-hint").hidden = !editing;
  }

  select(index: number): void {
    this.slots.forEach((slot, i) => slot.classList.toggle("selected", i === index));
  }

  /** A world's own tiles are on the row. */
  get menuOnRow(): boolean {
    return this.rowHtml !== "";
  }
  /** What the row last showed in place of the tools, so it is only rebuilt when that changes. */
  private rowHtml = "";
  private rowPick: (id: string) => void = () => {};

  /**
   * Tiles of a world's own on the row in place of the tools (a menu), or the
   * tools back (null). They are the same boxes; `pick` is told which was
   * clicked or tapped.
   */
  setRow(tiles: readonly MenuTile[] | null, pick?: (id: string) => void): void {
    const bar = el("hotbar");
    this.rowPick = pick ?? (() => {});
    const html = tiles
      ? tiles
          .map(
            (t) =>
              `<button type="button" class="slot menu${t.off ? " off" : ""}${t.on ? " selected" : ""}" data-id="${escapeHtml(t.id)}">` +
              `<span class="key">${escapeHtml(t.key)}</span><svg viewBox="0 0 40 40" aria-hidden="true">${t.icon}</svg>` +
              `<span class="label">${escapeHtml(t.label)}${t.sub ? `<small>${escapeHtml(t.sub)}</small>` : ""}</span></button>`,
          )
          .join("")
      : "";
    if (html === this.rowHtml) return;
    if (!this.rowHtml && html) {
      // The first time: one listener for whatever tiles there are.
      if (!bar.dataset.menu) {
        bar.dataset.menu = "1";
        bar.addEventListener("click", (e) => {
          const slot = (e.target as HTMLElement).closest<HTMLElement>(".slot.menu");
          if (slot && !slot.classList.contains("off") && slot.dataset.id) this.rowPick(slot.dataset.id);
        });
      }
    }
    this.rowHtml = html;
    document.body.classList.toggle("row-menu", !!tiles);
    // (The tools are taken off the row while a menu is on it, not only hidden: the row is sized by how many tiles it holds.)
    for (const old of [...bar.querySelectorAll(".slot")]) old.remove();
    bar.classList.toggle("menu", !!tiles);
    if (html) bar.insertAdjacentHTML("beforeend", html);
    else for (const slot of this.slots) bar.appendChild(slot);
    if (!tiles && this.materialTile) bar.appendChild(this.materialTile);
  }

  /** A world's own buttons in the Esc menu, beside Back to building (none: the row of them hidden). `pick` is told which, by its place in the list. */
  setExtras(items: readonly { label: string; key?: string }[], pick: (index: number) => void): void {
    const box = el("paused-extras");
    box.replaceChildren(
      ...items.map((item, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "secondary";
        b.textContent = item.key ? `${item.label} (${item.key})` : item.label;
        b.addEventListener("click", () => pick(i));
        return b;
      }),
    );
    box.hidden = items.length === 0;
  }

  /** A world's own words where the material badge is (HTML), or none (null). */
  setBadge(html: string | null): void {
    const badge = el("material");
    badge.classList.add("own");
    // (Out of the row's box: in a corner of its own.)
    el("hud").appendChild(badge);
    badge.hidden = html === null;
    if (html !== null && badge.innerHTML !== html) badge.innerHTML = html;
  }

  /** Puts the mouse speed slider at a saved value. */
  showMouseSpeed(speed: number): void {
    el<HTMLInputElement>("mouse-speed").value = String(speed);
    this.paintSpeed(speed);
  }

  /**
   * Hides the panel while playing, or shows one of its views. "away" (the
   * player switched to another window) shows nothing over the game: one click
   * on it picks up where they left off.
   */
  show(view: View | "playing" | "away"): void {
    this.view = view;
    const playing = view === "playing";
    const away = view === "away";
    // The settings show in their own panel, and while playing (Esc / the gear).
    el("settings").hidden = view !== "paused" && view !== "settings";
    document.body.classList.toggle("playing", playing);
    // Stepped away (or Esc out of the chat line): the world in view, a note that a click carries on.
    document.body.classList.toggle("away", away);
    if (playing) document.body.classList.add("in-game");
    else if (view === "menu") document.body.classList.remove("in-game");
    this.overlay.hidden = playing || away;
    for (const [name, node] of Object.entries(this.views)) node.hidden = name !== view;
  }

  showCaptured(stats: CapturedStats): void {
    el("captured-stats").innerHTML =
      `<div><b>${clock(stats.seconds)}</b>held out</div>` +
      `<div><b>${stats.waves}</b>${stats.waves === 1 ? "wave" : "waves"}</div>` +
      `<div><b>${stats.placed}</b>pieces placed</div>`;
    this.show("captured");
  }

  setStats(text: string): void {
    this.stats.textContent = text;
  }


  /** The siege readout at the top; null hides it. `urgent` turns it red. */
  setSiege(text: string | null, urgent = false): void {
    this.siege.hidden = text === null;
    if (text !== null && this.siege.textContent !== text) this.siege.textContent = text;
    this.siege.classList.toggle("soon", urgent);
  }

  banner(message: string): void {
    this.bannerEl.textContent = message;
    this.bannerEl.classList.add("show");
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.bannerEl.classList.remove("show"), 2600);
  }

  toast(message: string, ms = 1100): void {
    // (One message at a time: this one takes the place of a world's own.)
    for (const said of el("words").querySelectorAll<HTMLElement>("[data-on]")) delete said.dataset.on;
    this.toastEl.textContent = message;
    this.toastEl.classList.add("show");
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove("show"), ms);
  }
}
