/**
 * The home page (/): every world to choose from, and no world loaded. Its
 * settings (name, colour, sound, mouse speed, the Full Game), How to play,
 * the unlock panel and New world work here without one. A world's card is
 * one tap: `enter` opens that world on this same page, so the tap that chose
 * it also gives the game the mouse (a computer's browser wants a tap on the
 * page that captures it).
 *
 * Everything here stops listening once a world opens: from then on the
 * world's own menu (src/ui/hud.ts) answers the same buttons.
 */
import { COLORS, loadIdentity, saveIdentity } from "./identity";
import { loadSettings, saveSettings } from "./settings";
import { theStore } from "./ui/store";
import { NewWarPanel, NewWorldPanel } from "./ui/placeUi";
import { leftHome, reloadWorlds, showWhoOnline, whenNewWar, whenNewWorld, whenWorldChosen } from "./ui/worlds";
import { DEFAULT_WORLD } from "./worlds";
import { loadSeat, renameSeat, saveSeat } from "./net/seat";
import { seatPicker } from "./ui/seatPicker";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type View = "menu" | "settings" | "controls" | "unlock" | "newworld" | "newwar" | "online";
const VIEWS = ["menu", "paused", "captured", "controls", "settings", "unlock", "update", "players", "newworld", "newwar", "mine", "dashboard", "online"];

/** Said by a world sent home (closed, or the player banned): read once, shown under the title. */
export const NOTE_KEY = "snapfort.note";

let active = false;
let view: View = "menu";

function show(next: View): void {
  view = next;
  el("settings").hidden = next !== "settings";
  for (const name of VIEWS) el(`view-${name}`).hidden = name !== next;
  // (The page scrolls as a page: a panel opened from far down the list starts at its top.)
  if (next !== "menu") scrollTo(0, 0);
}

/** On only while the home page is up. */
function on<K extends keyof HTMLElementEventMap>(id: string, type: K, fn: (e: HTMLElementEventMap[K]) => void): void {
  el(id).addEventListener(type, (e) => active && fn(e));
}

function note(text: string | null): void {
  const box = el("touch-note");
  box.hidden = !text;
  box.textContent = text ?? "";
}

/**
 * Puts the home page up. `enter(href)`: opens the world at that address on this page (the tap that
 * chose it is still going on, so it may capture the mouse).
 */
export function startHome(enter: (href: string) => void): void {
  active = true;
  document.body.classList.add("home");
  show("menu");

  // Who you are: the chip in the corner, and the name and colour in the settings.
  const identity = loadIdentity();
  const paintMe = () => {
    el("me-name").textContent = identity.name;
    el("playing-as").classList.toggle("named", identity.name !== "");
    el("me-dot").style.background = identity.color;
  };
  paintMe();
  const name = el<HTMLInputElement>("player-name");
  name.value = identity.name;
  const nameNote = (text: string | null) => {
    el("name-note").textContent = text ?? "";
    el("name-note").hidden = !text;
  };
  /** Playing as one of the key's players: the name and colour are theirs, changed on the server (only to a name nobody has). */
  const seated = () => (theStore().key && loadSeat() ? { key: theStore().key!, seat: loadSeat()! } : null);
  const changed = async (wanted: string) => {
    const on = seated();
    if (!on) {
      if (wanted) {
        identity.name = wanted.slice(0, 20);
        identity.chosen = true;
      }
    } else {
      const done = await renameSeat(on.key, on.seat, wanted || identity.name, identity.color);
      if ("error" in done) {
        nameNote(done.error === "taken" ? "Someone already has that name. Try another." : "That name can't be used. Try another.");
      } else {
        identity.name = done.name;
        identity.color = done.color;
        nameNote(null);
        picker.setCurrent(on.seat, done.name);
      }
    }
    name.value = identity.name;
    saveIdentity(identity);
    paintMe();
  };
  on("player-name", "change", () => void changed(name.value.trim()));
  on("player-name", "keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") name.blur();
  });
  const colors = el("player-colors");
  colors.replaceChildren(
    ...COLORS.map((color) => {
      const button = document.createElement("button");
      button.type = "button";
      button.style.background = color;
      button.style.setProperty("--dot", color);
      button.title = color;
      button.dataset.color = color;
      button.classList.toggle("selected", color === identity.color);
      button.addEventListener("click", () => {
        identity.color = color;
        for (const b of colors.children) b.classList.toggle("selected", b === button);
        void changed(identity.name);
      });
      return button;
    }),
  );

  // Play as: one of the key's players nobody is playing as; their name and colour are this device's.
  const picker = seatPicker(() => theStore().key);
  const playAs = (seat: { id: string; name: string; color: string }) => {
    // (Another player: the worlds marked yours are theirs.)
    if (seat.id !== loadSeat()) {
      saveSeat(seat.id);
      reloadWorlds();
    }
    identity.name = seat.name;
    identity.color = seat.color;
    saveIdentity(identity);
    name.value = identity.name;
    for (const b of colors.children) b.classList.toggle("selected", (b as HTMLElement).dataset.color === seat.color);
    nameNote(null);
    paintMe();
  };
  picker.onPick = (seat) => active && playAs(seat);
  // With a key: the player this device plays as (the one it had, or the first nobody is playing as).
  if (theStore().key) {
    void picker.refresh().then(() => {
      if (!active) return;
      // (Never one that belongs to another device.)
      const mine = picker.seats.find((s) => s.id === loadSeat() && !s.locked) ?? picker.seats.find((s) => !s.busy && !s.locked);
      if (!mine) return;
      playAs(mine);
      picker.setCurrent(mine.id);
    });
  }

  // Sound and mouse speed, kept for when a world opens. (Graphics are chosen in a world: they need it drawn.)
  const settings = loadSettings();
  const sound = el<HTMLInputElement>("sound");
  sound.checked = !settings.muted;
  on("sound", "change", () => {
    settings.muted = !sound.checked;
    saveSettings(settings);
  });
  const slider = el<HTMLInputElement>("mouse-speed");
  const paintSpeed = () => {
    const speed = Number(slider.value);
    slider.style.setProperty("--fill", `${((speed - Number(slider.min)) / (Number(slider.max) - Number(slider.min))) * 100}%`);
    el("mouse-speed-value").textContent = `${speed.toFixed(2)}×`;
  };
  slider.value = String(settings.mouseSpeed);
  paintSpeed();
  on("mouse-speed", "input", () => {
    paintSpeed();
    settings.mouseSpeed = Number(slider.value);
    saveSettings(settings);
  });

  // The panels and the ways back.
  on("open-settings", "click", () => show("settings"));
  on("playing-as", "click", () => show("settings"));
  on("settings-back", "click", () => show("menu"));
  on("open-controls", "click", () => show("controls"));
  on("controls-back", "click", () => show("menu"));
  // Who's online: everyone on the site, and the world each is in (a tap goes there), kept up to date while open.
  on("open-online", "click", () => {
    show("online");
    showWhoOnline(() => active && view === "online");
  });
  on("online-back", "click", () => show("menu"));
  on("unlock-later", "click", () => show("menu"));
  on("newworld-back", "click", () => show("menu"));
  on("newwar-back", "click", () => show("menu"));
  window.addEventListener("keydown", (e) => {
    if (!active || e.code !== "Escape" || view === "menu") return;
    const at = e.target as HTMLElement | null;
    if (at?.closest("input, select")) return at.blur();
    show("menu");
  });

  // The Full Game: buying, a key typed in, the thanks.
  const store = theStore();
  const offer = (add: boolean) => {
    store.offer(add);
    show("unlock");
  };
  store.onHaveKey = () => {
    show("settings");
    store.showEnter(true);
  };
  store.onAddSeats = () => offer(true);
  store.onNotice = (text) => note(text);
  on("offer-more", "click", () => offer(false));
  void store.init();

  // New world: the panel to make one (with the Full Game), or the offer of it. Made, it opens at once.
  const newWorld = new NewWorldPanel(() => (store.owned ? store.key : null));
  newWorld.onMade = (path) => enter(path);
  whenNewWorld(() => {
    if (!active) return;
    if (!store.owned) return offer(false);
    newWorld.reset(DEFAULT_WORLD.id);
    show("newworld");
  });

  // New SnapWars: the three ways to start one (with the Full Game), or the offer of it. Started, it opens at once.
  const newWar = new NewWarPanel(() => (store.owned ? store.key : null));
  newWar.onMade = (path) => enter(path);
  whenNewWar(() => {
    if (!active) return;
    if (!store.owned) return offer(false);
    newWar.reset();
    show("newwar");
  });

  // A world's card: that world, here and now.
  whenWorldChosen((_id, href) => active && enter(href));

  // Up: ready to choose (the mark a world's page gets once it can be played; taken off while one loads).
  document.body.classList.add("ready");
  // Sent home from a world: why.
  const said = sessionStorage.getItem(NOTE_KEY);
  if (said) {
    sessionStorage.removeItem(NOTE_KEY);
    note(said);
  }
}

/** A world is opening on this page: the home page lets go of its buttons. */
export function leaveHome(): void {
  active = false;
  // (In a world now: counted there, not here.)
  leftHome();
  document.body.classList.remove("home", "ready");
  document.documentElement.classList.remove("home");
  // (The in-world menu knows nothing of the panel that starts a SnapWars: it is put away here.)
  el("view-newwar").hidden = true;
  note(null);
}
