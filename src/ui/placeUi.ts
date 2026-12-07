import { deviceId, loadSeat, saveSeat } from "../net/seat";
import { OWNABLE, ROOM_WORLD, worldOf } from "../worlds";
import { herePicture, pictureOf } from "./worlds";
import { site } from "../net/site";
import { kindOf, MOST_PLACES, PLACE_ABOUT_MAX, PLACES_PAGE, teamOfSlot, WAR_MODES, warModeName, type PlaceCard, type PlaceInfo, type PlaceKind, type WarMode } from "../net/places";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Typing in these boxes must not steer the builder or pick tools; Enter does what the box is for. */
function quietBox(input: HTMLInputElement, enter: () => void): void {
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      enter();
    } else if (e.key === "Escape") input.blur();
  });
}

/**
 * The panel that makes a private world: a picture for each world that can be
 * owned (empty), then one for each private world there is (anyone's: a copy of
 * it, with everything built in it), a name, and one button. Made, the page
 * goes to the new world.
 */
export class NewWorldPanel {
  /** Made: where it is. (The home page opens it there and then.) */
  onMade: (path: string) => void = (path) => location.assign(path);
  private kind: PlaceKind = OWNABLE[0]?.id ?? "";
  /** The private world chosen to copy (its id), in place of an empty `kind`. */
  private from: string | null = null;
  private busy = false;
  /** The worlds to copy: how far down the list they have been read, and whether there are more. (`asked` tells a new reading from an old one.) */
  private copies = { offset: 0, more: false, loading: false, asked: 0 };

  constructor(private readonly key: () => string | null) {
    const kinds = el("newworld-kinds");
    kinds.innerHTML = OWNABLE.map((w) => {
      return `<button type="button" class="kind" role="radio" data-kind="${w.id}" aria-label="${escape(w.name)}, empty"><span class="pic" style="background-image: url(${escape(w.card.picture)})"></span><b>${escape(w.name)}</b><small>Empty</small></button>`;
    }).join("");
    kinds.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>("[data-kind]");
      if (!button) return;
      this.kind = button.dataset.kind as PlaceKind;
      this.from = null;
      this.paintKinds();
    });
    const copies = el("newworld-copies");
    copies.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>("[data-from]");
      if (!button) return;
      this.from = button.dataset.from!;
      this.paintKinds();
    });
    // The page scrolls (as the home page does): near its end, the next worlds to copy.
    const page = el("overlay");
    page.addEventListener("scroll", () => {
      if (!el("view-newworld").hidden && page.scrollTop + page.clientHeight > page.scrollHeight - 400) void this.loadCopies();
    }, { passive: true });
    el("newworld-form").addEventListener("submit", (e) => {
      e.preventDefault();
      void this.make();
    });
    quietBox(el<HTMLInputElement>("newworld-name"), () => void this.make());
  }

  /** Ready to make one: the kind of world you are in, if it can be one. */
  reset(current: string): void {
    this.kind = OWNABLE.some((w) => w.id === current) ? current : (OWNABLE[0]?.id ?? "");
    this.from = null;
    this.paintKinds();
    this.resetCopies();
    el<HTMLInputElement>("newworld-name").value = "";
    this.say("");
    el("newworld-count").textContent = `Up to ${MOST_PLACES} worlds each`;
    void this.count();
  }

  /** Marks the one chosen, empty or a copy, and has the name box and the button say which it is. */
  private paintKinds(): void {
    for (const b of el("view-newworld").querySelectorAll<HTMLElement>("[data-kind], [data-from]")) {
      const on = this.from ? b.dataset.from === this.from : b.dataset.kind === this.kind;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    }
    el<HTMLInputElement>("newworld-name").placeholder = this.from ? "Name your copy" : "Name your world";
    el("newworld-make").textContent = this.from ? "Copy it" : "Make it";
  }

  /** The worlds to copy, read afresh from the top of the list. */
  private resetCopies(): void {
    this.copies = { offset: 0, more: true, loading: false, asked: this.copies.asked + 1 };
    el("newworld-copies").innerHTML = "";
    el("overlay").scrollTop = 0;
    el("newworld-copy").hidden = true;
    void this.loadCopies();
  }

  /** The next page of the list of worlds: its private ones (not SnapWars rooms) are added as worlds to copy. */
  private async loadCopies(): Promise<void> {
    const c = this.copies;
    if (c.loading || !c.more) return;
    c.loading = true;
    try {
      const response = await fetch(site("/api/places"), { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ offset: c.offset, limit: PLACES_PAGE, key: this.key(), seat: loadSeat(), device: deviceId() }) });
      const page = (await response.json()) as { places?: PlaceCard[]; more?: boolean };
      if (c !== this.copies) return;
      const places = page.places ?? [];
      c.offset += places.length;
      c.more = page.more === true && places.length > 0;
      const tiles = places.filter((p) => p.private && !p.mode && OWNABLE.some((w) => w.id === p.kind)).map((p) => {
        const kind = worldOf(p.kind).name;
        return `<button type="button" class="kind" role="radio" data-from="${escape(p.id)}" aria-label="Copy ${escape(p.name)}"><span class="pic" style="background-image: url(${escape(pictureOf(p))})"></span><b>${escape(p.name)}</b><small>${escape(kind)}</small></button>`;
      });
      if (tiles.length > 0) {
        el("newworld-copies").insertAdjacentHTML("beforeend", tiles.join(""));
        el("newworld-copy").hidden = false;
        this.paintKinds();
      }
    } catch {
      c.more = false;
    } finally {
      c.loading = false;
    }
    // Not enough to fill the page yet (a page of the list with nothing to copy in it: the public worlds, rooms): on to the next.
    const page = el("overlay");
    if (c === this.copies && c.more && page.scrollHeight <= page.clientHeight + 400) void this.loadCopies();
  }

  private say(text: string): void {
    const m = el("newworld-message");
    m.textContent = text;
    m.hidden = !text;
    m.classList.toggle("bad", !!text);
  }

  /** "You have 1 of 7 worlds". */
  private async count(): Promise<void> {
    const key = this.key();
    if (!key) return;
    try {
      const response = await fetch(site("/api/places/mine"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat: loadSeat(), device: deviceId() }) });
      const { places } = (await response.json()) as { places?: unknown[] };
      if (places) el("newworld-count").textContent = `You have ${places.length} of ${MOST_PLACES} worlds`;
    } catch {
      // The line stays as it was.
    }
  }

  private async make(): Promise<void> {
    if (this.busy) return;
    const key = this.key();
    const name = el<HTMLInputElement>("newworld-name").value;
    if (!key) return this.say("Making a world comes with the Full Game.");
    if (name.trim().length < 2) {
      el("newworld-name").focus();
      return this.say("Give your world a name.");
    }
    this.busy = true;
    const button = el<HTMLButtonElement>("newworld-make");
    button.disabled = true;
    try {
      const response = await fetch(site("/api/places/new"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(this.from ? { key, seat: loadSeat(), device: deviceId(), from: this.from, name } : { key, seat: loadSeat(), device: deviceId(), kind: this.kind, name }) });
      const data = (await response.json()) as { path?: string; seat?: string; error?: string };
      // (Made as this player: the one this page goes in as.)
      if (data.path && data.seat) saveSeat(data.seat);
      if (data.path) return this.onMade(data.path);
      this.say(data.error ?? "That did not work. Try again.");
      // The world to copy has gone: the ones that are there, again.
      if (this.from && response.status === 400 && data.error?.includes("cannot be copied")) {
        this.from = null;
        this.paintKinds();
        this.resetCopies();
      }
    } catch {
      this.say("Could not reach SnapFort. Try again in a moment.");
    } finally {
      this.busy = false;
      button.disabled = false;
    }
  }
}

/** The armies' eight colours, in slot order (as src/worlds/snapwars/sim.ts ARMY_COLORS: copied, so the home page does not load the war). */
const WAR_COLORS = ["#e8463a", "#3a7be8", "#f2c230", "#3fbf5f", "#b455e0", "#f08a2a", "#27c4c4", "#f06aa8"];
const WAR_SAYS: Record<WarMode, string> = { ffa: "8 generals, everyone against everyone", four: "2 generals on each team", two: "4 generals on each team" };

/**
 * The panel that starts a SnapWars of your own (the Full Game's): three
 * tiles, free for all, 4 teams, 2 teams, each showing its sides; one tap
 * starts it, and the page goes there.
 */
export class NewWarPanel {
  /** Started: where it is. (The home page opens it there and then.) */
  onMade: (path: string) => void = (path) => location.assign(path);
  private busy = false;

  constructor(private readonly key: () => string | null) {
    const modes = el("newwar-modes");
    const picture = ROOM_WORLD?.card.picture ?? "";
    el("newwar-title").textContent = `New ${ROOM_WORLD?.name ?? ""}`;
    modes.innerHTML = WAR_MODES.map((mode) => {
      // Each team's colours together, in a pill of their own.
      const teams = new Map<number, string[]>();
      WAR_COLORS.forEach((color, slot) => {
        const team = teamOfSlot(mode, slot);
        teams.set(team, [...(teams.get(team) ?? []), color]);
      });
      const sides = [...teams.values()].map((colors) => `<span class="side">${colors.map((c) => `<i class="dot" style="background:${c}"></i>`).join("")}</span>`).join("");
      return `<button type="button" class="kind war" data-mode="${mode}"><span class="pic" style="background-image: url(${escape(picture)})"><span class="sides">${sides}</span></span><b>${escape(warModeName(mode))}</b><small>${escape(WAR_SAYS[mode])}</small></button>`;
    }).join("");
    modes.addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]");
      if (button) void this.make(button.dataset.mode as WarMode);
    });
  }

  reset(): void {
    this.say("");
  }

  private say(text: string): void {
    const m = el("newwar-message");
    m.textContent = text;
    m.hidden = !text;
    m.classList.toggle("bad", !!text);
  }

  private async make(mode: WarMode): Promise<void> {
    if (this.busy) return;
    const key = this.key();
    if (!key) return this.say(`Starting a ${ROOM_WORLD?.name ?? "room"} comes with the Full Game.`);
    this.busy = true;
    const buttons = [...el("newwar-modes").querySelectorAll<HTMLButtonElement>("button")];
    for (const b of buttons) b.disabled = true;
    try {
      const response = await fetch(site("/api/wars/new"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, seat: loadSeat(), device: deviceId(), mode }) });
      const data = (await response.json()) as { path?: string; seat?: string; error?: string };
      // (Made as this player: the one this page goes in as.)
      if (data.path && data.seat) saveSeat(data.seat);
      if (data.path) return this.onMade(data.path);
      this.say(data.error ?? "That did not work. Try again.");
    } catch {
      this.say("Could not reach SnapFort. Try again in a moment.");
    } finally {
      this.busy = false;
      for (const b of buttons) b.disabled = false;
    }
  }
}

/**
 * The owner's panel in their own world: its name (and Rename), who they have
 * let build (each with Stop), and Delete, which asks once more first.
 */
export class MinePanel {
  /** Save: its name, and what it says about itself. */
  onRename: (name: string, about: string) => void = () => {};
  onStop: (bid: string) => void = () => {};
  onDelete: () => void = () => {};
  private info: PlaceInfo | null = null;

  constructor() {
    const name = el<HTMLInputElement>("mine-name");
    const about = el<HTMLTextAreaElement>("mine-about");
    el("mine-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.save();
    });
    quietBox(name, () => this.save());
    // (Typing the description must not steer the builder either; Enter saves, as a line has no breaks.)
    about.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        this.save();
      } else if (e.key === "Escape") about.blur();
    });
    for (const box of [name, about]) box.addEventListener("input", () => this.paintSave());
    el("mine-builders").addEventListener("click", (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>("[data-bid]");
      if (button) this.onStop(button.dataset.bid!);
    });
    el("mine-delete").addEventListener("click", () => this.asking(true));
    el("mine-delete-no").addEventListener("click", () => this.asking(false));
    el("mine-delete-yes").addEventListener("click", () => {
      this.asking(false);
      this.onDelete();
    });
  }

  private typed(): { name: string; about: string } {
    return { name: el<HTMLInputElement>("mine-name").value.trim(), about: el<HTMLTextAreaElement>("mine-about").value.replace(/\s+/g, " ").trim() };
  }

  private save(): void {
    const { name, about } = this.typed();
    if (!this.info || (name === this.info.name && about === this.info.about)) return;
    this.say("Saving…");
    this.onRename(name, about);
  }

  /** Save is pressable once something is changed; the count of what is left to type. */
  private paintSave(): void {
    const { name, about } = this.typed();
    el<HTMLButtonElement>("mine-rename").disabled = !this.info || (name === this.info.name && about === this.info.about) || name.length < 2;
    const left = PLACE_ABOUT_MAX - el<HTMLTextAreaElement>("mine-about").value.length;
    el("mine-about-count").textContent = left <= 20 ? String(left) : "";
  }

  private asking(on: boolean): void {
    el("mine-delete-ask").hidden = on;
    el("mine-delete-sure").hidden = !on;
  }

  /** What the world says about itself now. */
  show(info: PlaceInfo): void {
    const before = this.info;
    this.info = info;
    const name = el<HTMLInputElement>("mine-name");
    const about = el<HTMLTextAreaElement>("mine-about");
    if (document.activeElement !== name || before?.name !== info.name) name.value = info.name;
    if (document.activeElement !== about || before?.about !== info.about) about.value = info.about;
    const kind = worldOf(kindOf(info.id));
    el("mine-pic").style.backgroundImage = `url(${herePicture() ?? kind.card.picture})`;
    el("mine-kind").textContent = `A private ${kind.name} · anyone can visit, you choose who builds`;
    const list = info.builders ?? [];
    el("mine-builders").innerHTML =
      list.length === 0
        ? `<p class="players-empty">Only you, for now.</p>`
        : list.map((b) => `<div class="player"><div class="who"><b>${escape(b.name)}</b></div><div class="acts"><button type="button" class="small ghost" data-bid="${escape(b.bid)}">Stop</button></div></div>`).join("");
    this.paintSave();
  }

  /** Opening it: nothing left over from last time. */
  reset(): void {
    this.asking(false);
    this.say("");
    if (this.info) {
      el<HTMLInputElement>("mine-name").value = this.info.name;
      el<HTMLTextAreaElement>("mine-about").value = this.info.about;
    }
    this.paintSave();
  }

  /** What became of a save. */
  renamed(error?: string): void {
    this.say(error ?? "Saved.", !!error);
    this.paintSave();
  }

  private say(text: string, bad = false): void {
    const m = el("mine-message");
    m.textContent = text;
    m.hidden = !text;
    m.classList.toggle("bad", bad);
  }
}
