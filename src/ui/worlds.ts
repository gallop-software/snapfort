import { deviceId, loadSeat, tabId } from "../net/seat";
import type { Environment } from "../game/environments";
import { MATERIALS, type MaterialId } from "../game/pieces";
import { pieceLabel } from "../game/environments";
import { DEFAULT_WORLD, OWNABLE, ROOM_WORLD, WORLDS, worldOf } from "../worlds";
import { inApp, site } from "../net/site";
import { MOST_PLACES, placePath, PLACES_PAGE, picturePath, warModeName, type Online, type OnlinePlayer, type PlaceCard } from "../net/places";
import { loadIdentity } from "../identity";
import { STORE_KEY } from "./store";

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** "storeys 1–10", or "any storey": where a material can be built. */
export function reachOf(env: Environment, material: MaterialId): string {
  const top = env.materials[material].maxLevel;
  return top === Infinity ? "any storey" : `storeys 1–${top + 1}`;
}

/**
 * Everything on the page that depends on which worlds there are and which one
 * this is. `env` null: the home page, with every world to choose from (the
 * public ones first, a card to make a new one, then the private ones, the busiest first); a world: its
 * name and picture on the card that starts it. Also the unlock panel, and the
 * names of the pieces and materials in the controls. `place`: the private
 * world this is, if it is one. `testWorld` (a dev server's ?world=) is kept on
 * every link to a public world. Called again when a world is chosen on the
 * home page and opens in it.
 */
export function paintWorlds(env: Environment | null, testWorld: string | null, place: string | null = null): void {
  here = { env, place, testWorld };
  const shown = env ?? DEFAULT_WORLD;
  if (env) document.body.dataset.env = env.id;
  else delete document.body.dataset.env;
  document.body.classList.toggle("paid-world", !!env?.paid);
  document.body.classList.toggle("private-world", !!place);
  document.body.classList.add("painted");

  // The public worlds straight away (the list from the server, with private worlds and how many are where, follows).
  if (cards.length === 0) cards = WORLDS.map((w) => ({ id: w.id, kind: w.id, name: w.name, players: -1 }));
  else cards = keepHere(cards);
  paintCards();
  paintHere();
  if (!wired) {
    wired = true;
    more = true;
    watchPlaces();
    const list = document.getElementById("worlds")!;
    // The page scrolls; nearing its foot brings the next worlds.
    window.addEventListener("scroll", () => {
      if (!here?.env && innerHeight + scrollY > document.documentElement.scrollHeight - innerHeight) void loadMore();
    }, { passive: true });
    document.getElementById("overlay")!.addEventListener("scroll", (e) => {
      const box = e.currentTarget as HTMLElement;
      if (!here?.env && box.scrollTop + box.clientHeight > box.scrollHeight - box.clientHeight) void loadMore();
    }, { passive: true });
    // A world's card is one tap: it opens, playing. "New world" opens the panel to make one.
    list.addEventListener("click", (e) => {
      const card = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.world[data-place]");
      if (!card || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      if (card.classList.contains("new")) return onNewWorld();
      if (card.classList.contains("make-war")) return onNewWar();
      if (document.querySelector(".world.going")) return;
      card.classList.add("going");
      onChoose(card.dataset.place!, card.getAttribute("href")!);
    });
    // Computers: one line about the world pointed at.
    for (const event of ["pointerover", "focusin"]) list.addEventListener(event, (e) => tell((e.target as HTMLElement).closest<HTMLElement>(".world")?.dataset.place));
    for (const event of ["pointerleave", "focusout"]) list.addEventListener(event, () => tell());
  }
  tell();
  document.getElementById("paid-offer")!.hidden = true;
  const offer = document.getElementById("offer-buy") as HTMLButtonElement;
  offer.disabled = offer.hidden = inApp;
  document.getElementById("touch-note")!.hidden = true;

  // What the Full Game is now: worlds of your own.
  (document.getElementById("unlock-pic") as HTMLElement).style.backgroundImage = `url(${shown.card.picture})`;
  document.getElementById("unlock-title")!.textContent = "Make your own worlds";
  document.getElementById("unlock-perks")!.innerHTML = [`Up to ${MOST_PLACES} worlds of your own: ${OWNABLE.map((w) => w.name).join(", ")}`, "You choose who builds there", "Name them, and rename them any time", "Everyone can come and look"]
    .map((p) => `<li>${escape(p)}</li>`)
    .join("");
  document.getElementById("thanks-go")!.hidden = true;

  for (const el of document.querySelectorAll<HTMLElement>("[data-piece]")) {
    const label = pieceLabel(el.dataset.piece as "roof" | "trebuchet", shown);
    el.textContent = el.dataset.verb ? `${el.dataset.verb} ${label.toLowerCase()}` : label;
  }
  document.getElementById("material-names")!.textContent = [...new Set(MATERIALS.map((m) => shown.materials[m].label))].join(", ");
  // "Metal builds up to storey 10, brick to 30, wood all the way up."
  const limited = MATERIALS.filter((m) => shown.materials[m].maxLevel !== Infinity).sort((a, b) => shown.materials[a].maxLevel - shown.materials[b].maxLevel);
  const free = MATERIALS.filter((m) => shown.materials[m].maxLevel === Infinity);
  const parts = [
    ...limited.map((m, i) => `${shown.materials[m].label.toLowerCase()} ${i === 0 ? "builds up to storey" : "to"} ${shown.materials[m].maxLevel + 1}`),
    ...free.map((m) => `${shown.materials[m].label.toLowerCase()} all the way up`),
  ].join(", ");
  document.getElementById("materials-note")!.textContent = parts ? `${parts[0]!.toUpperCase()}${parts.slice(1)}.` : "";
}

/** One line on the world pointed at (computers), or on this one; on the home page, what SnapFort is. */
function tell(id?: string): void {
  const line = document.getElementById("world-line")!;
  const card = cards.find((c) => c.id === id);
  if (id === "new") line.textContent = "Make a world of your own, and choose who builds in it.";
  else if (id === "newwar") line.textContent = `Start a ${ROOM_WORLD?.name} of your own: no computer, every general a player. Free for all, 4 teams or 2 teams.`;
  else if (card?.mode) line.textContent = `${card.name}: ${kindName(card.kind)}, ${warModeName(card.mode).toLowerCase()}. No computer; anyone can play. It ends when everyone has left.`;
  else if (card?.private) line.textContent = card.about ? `${card.name}: ${card.about}` : `${card.name}: a private ${kindName(card.kind)}. Anyone can visit; its owner chooses who builds.`;
  else if (card) line.textContent = worldOf(card.kind).card.blurb;
  else if (!here?.env) line.textContent = "Build castles, fly rockets, and play with everyone. Pick a world to start.";
  else line.textContent = here.place ? placeAbout || `${placeName ?? "A private world"}: anyone can visit; its owner chooses who builds.` : here.env.card.blurb;
}

/** The world this is, on the card that starts it: its picture and its name. */
function paintHere(): void {
  const box = document.getElementById("world-here")!;
  if (!here?.env) return void (box.hidden = true);
  box.hidden = false;
  const mine = here.place ? cards.find((c) => c.id === here!.place) : undefined;
  (box.querySelector(".pic") as HTMLElement).style.backgroundImage = `url(${mine ? pictureOf(mine) : here.env.card.picture})`;
  box.querySelector("b")!.textContent = here.place ? (placeName ?? "A private world") : here.env.name;
  box.querySelector("small")!.textContent = here.place ? placeAbout || `A private ${here.env.name} · its owner chooses who builds` : here.env.card.blurb;
}

let wired = false;

/**
 * A world's picture: a private world's own (taken in it now and then) once it has one, or else
 * the picture of the world it is made from. (Its time is on the address, so a new one is fetched.)
 */
export function pictureOf(c: Pick<PlaceCard, "id" | "kind" | "pic">): string {
  if (!c.pic) return worldOf(c.kind).card.picture;
  return import.meta.env.DEV ? site(`/api/places/pic/${c.id}.jpg?v=${c.pic}`) : `https://cdn.snapfort.io/${picturePath(c.id)}?v=${c.pic}`;
}

/** This private world was just pictured (by this page): its cards show it at once. */
export function setPlacePicture(pic: number): void {
  const card = cards.find((c) => c.id === here?.place);
  if (card) card.pic = pic;
  paintCards();
  paintHere();
  const mine = herePicture();
  if (mine) document.getElementById("mine-pic")!.style.backgroundImage = `url(${mine})`;
}

/** The picture of the private world this is, once the list of worlds has said; null before that, or in a public world. */
export function herePicture(): string | null {
  const card = here?.place ? cards.find((c) => c.id === here!.place) : undefined;
  return card ? pictureOf(card) : null;
}

/** Said when a world's card is chosen on the home page: its id and address. */
let onChoose: (id: string, href: string) => void = (_id, href) => location.assign(href);
export function whenWorldChosen(fn: (id: string, href: string) => void): void {
  onChoose = fn;
}

/** Asks for the list of worlds again now (after joining a world: the count then includes this builder). */
export let askBuilders: () => void = () => {};

/** Said when "New SnapWars" is chosen: the home page opens the panel to start one (or, without the Full Game, the offer of it). */
let onNewWar: () => void = () => {};
export function whenNewWar(fn: () => void): void {
  onNewWar = fn;
}

/** Said when "New world" is chosen: the game opens the panel to make one (or, without the Full Game, the offer of it). */
let onNewWorld: () => void = () => {};
export function whenNewWorld(fn: () => void): void {
  onNewWorld = fn;
}

/** The name of the private world this is, once known (the world says it on joining). */
let placeName: string | null = null;
/** What its owner says about this private world ("" for nothing). */
let placeAbout = "";
export function setPlaceName(name: string, about = ""): void {
  placeName = name;
  placeAbout = about;
  const card = cards.find((c) => c.id === here?.place);
  if (card) {
    card.name = name;
    card.about = about || undefined;
  } else if (here?.place && here.env) cards.unshift({ id: here.place, kind: here.env.id, name, players: -1, private: true, ...(about ? { about } : {}) });
  paintCards();
  paintHere();
  tell();
}

/** The other worlds this page knows of, to fly to: public ones (not one that is a world apart) and private ones, the busiest first. */
export function destinations(): PlaceCard[] {
  return cards.filter((c) => !isHere(c) && !worldOf(c.kind).apart && (c.private || worldOf(c.id).id === c.id));
}

/**
 * The ship's dashboard: a picture card for every world to fly to, the busiest
 * first, with more as it is scrolled; `pick` hears which one is chosen. The
 * list is asked for again as it opens.
 */
export function paintDashboard(pick: (id: string) => void): void {
  const list = document.getElementById("dashboard-list")!;
  const paint = () => {
    const shown = destinations();
    const dest = (c: PlaceCard) => {
      return `<button type="button" class="dest${c.private ? " private" : ""}" data-place="${escape(c.id)}"><span class="pic" style="background-image: url(${escape(pictureOf(c))})">${c.private ? `<span class="badge own${c.mine ? " mine" : ""}">${FLAG}</span>` : ""}</span><span class="info"><b>${escape(c.name)}</b><i class="builders" data-builders="${escape(c.id)}"></i></span></button>`;
    };
    // The public worlds, then the private ones, each under its heading.
    const groups = (["public", "private"] as const).map((kind) => [kind, shown.filter((c) => !!c.private === (kind === "private"))] as const).filter(([, some]) => some.length > 0);
    list.innerHTML = shown.length === 0
      ? `<p class="players-empty">There is nowhere to fly to yet.</p>`
      : groups.map(([kind, some]) => groupHead(kind) + some.map(dest).join("")).join("");
    for (const el of list.querySelectorAll<HTMLElement>("[data-builders]")) paintCount(el, cards.find((c) => c.id === el.dataset.builders)?.players ?? -1);
  };
  repaintDashboard = paint;
  list.onclick = (e) => {
    const button = (e.target as HTMLElement).closest<HTMLElement>("[data-place]");
    if (button) pick(button.dataset.place!);
  };
  list.onscroll = () => {
    if (list.scrollTop + list.clientHeight > list.scrollHeight - list.clientHeight) void loadMore();
  };
  paint();
  void reload();
}
let repaintDashboard: () => void = () => {};

/** How often the list is asked for while a panel with it is showing, ms. */
const BUILDERS_EVERY = 12_000;

let here: { env: Environment | null; place: string | null; testWorld: string | null } | null = null;
/** The worlds as last given, in order (players -1: not known yet). */
let cards: PlaceCard[] = [];
/** More worlds after these. */
let more = false;
/** How many of the cards came from the server (the next page starts after them). */
let fetched = 0;
let loading = false;

const kindName = (kind: string) => worldOf(kind).name;
const isHere = (c: PlaceCard) => (here?.place ? c.id === here.place : !c.private && !!here?.env && c.id === here.env.id);
const hrefOf = (c: PlaceCard) => (c.private ? placePath(c.id) : here?.testWorld ? `${worldOf(c.id).path}?world=${encodeURIComponent(here.testWorld)}` : worldOf(c.id).path);

function savedKey(): string | null {
  try {
    return localStorage.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

/** Whether this is the home page on screen (it counts as someone on the site). */
const onHome = () => !!here && !here.env && !document.hidden;

/** A page of the list from the server. (From the home page on screen, with this tab's id: it counts it as on the site.) */
async function fetchPlaces(offset: number, limit = PLACES_PAGE): Promise<{ places: PlaceCard[]; more: boolean; online?: Online } | null> {
  try {
    const query = here?.testWorld ? `?world=${encodeURIComponent(here.testWorld)}` : "";
    const response = await fetch(site(`/api/places${query}`), { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ offset, limit, key: savedKey(), seat: loadSeat(), device: deviceId(), ...(onHome() ? { tab: tabId(), name: loadIdentity().name, color: loadIdentity().color } : {}) }) });
    if (!response.ok) return null;
    const page = (await response.json()) as { places: PlaceCard[]; more: boolean; online?: Online };
    if (page.online) paintOnline(page.online);
    return page;
  } catch {
    return null;
  }
}

/**
 * The foot of the home page: the button to "Who's online", its chip saying
 * how many are on SnapFort now (in a world or on the home page, this one too).
 */
function paintOnline({ worlds, home }: Online): void {
  const button = document.getElementById("open-online");
  if (!button) return;
  // (This page is on the site, even before the server has heard from it.)
  const all = Math.max(worlds + home, onHome() ? 1 : 0);
  button.querySelector(".chip")!.textContent = String(all);
  button.title = `Who's online: ${all} on SnapFort now`;
  button.hidden = false;
}

/** How often "Who's online" is asked again while it is open, ms. */
const WHO_EVERY = 5_000;
let whoTimer = 0;
/** Asks "Who's online" again now, if it is open (on coming back to the page). */
let askWho = (): void => {};

/**
 * "Who's online": everyone on the site now, each with the world they are in
 * (its picture and name: a tap goes there), or on the home page. Asked again
 * every few seconds while `open()` says it is still open.
 */
export function showWhoOnline(open: () => boolean): void {
  const list = document.getElementById("online-list")!;
  if (!list.dataset.wired) {
    list.dataset.wired = "1";
    list.addEventListener("click", (e) => {
      const go = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.where");
      if (!go) return;
      e.preventDefault();
      onChoose(go.dataset.place!, go.getAttribute("href")!);
    });
  }
  const paint = (players: OnlinePlayer[]) => {
    // (This page's own player: the first on a home page with its name. The
    // server may not have heard from it yet, as just after it was hidden:
    // it is here all the same.)
    const me = loadIdentity();
    let mine = players.findIndex((p) => !p.world && p.name === me.name);
    if (mine < 0 && onHome() && me.name) {
      players = [...players, { name: me.name, color: me.color }];
      mine = players.length - 1;
    }
    list.innerHTML = players.length
      ? players
          .map((p, i) => {
            const where = p.world
              ? `<a class="where" data-place="${escape(p.world.id)}" href="${escape(hrefOf(p.world as PlaceCard))}"><span class="pic" style="background-image: url(${escape(pictureOf(p.world))})"></span><span>${escape(p.world.name)}</span></a>`
              : `<span class="where home">Picking a world</span>`;
            return `<div class="player"><span class="who"><i class="dot" style="background: ${escape(p.color)}"></i><b>${escape(p.name)}</b>${i === mine ? `<span class="you">You</span>` : ""}</span>${where}</div>`;
          })
          .join("")
      : `<p class="none">Nobody else right now.</p>`;
  };
  const ask = async () => {
    if (!open() || document.hidden) return;
    try {
      const response = await fetch(site(`/api/online${here?.testWorld ? `?world=${encodeURIComponent(here.testWorld)}` : ""}`), { cache: "no-store" });
      if (response.ok && open()) paint(((await response.json()) as { players: OnlinePlayer[] }).players);
    } catch {
      // Asked again in a moment.
    }
  };
  askWho = ask;
  void ask();
  clearInterval(whoTimer);
  whoTimer = window.setInterval(() => (open() ? void ask() : clearInterval(whoTimer)), WHO_EVERY);
}

/** This home page is gone (closed, hidden, or a world opened in it): it stops counting at once. */
export function leftHome(): void {
  try {
    navigator.sendBeacon(site("/api/home/left"), JSON.stringify({ tab: tabId() }));
  } catch {
    // It drops out by itself in half a minute.
  }
}

/** The private world this is stays on the list (first) even when it is not among the busiest. */
function keepHere(list: PlaceCard[]): PlaceCard[] {
  if (!here?.place || !here.env || list.some((c) => c.id === here!.place)) return list;
  return [{ id: here.place, kind: here.env.id, name: placeName ?? "Private world", players: -1, private: true }, ...list];
}

/** The list again, from the top: after switching player, whose worlds are marked yours changes. */
export function reloadWorlds(): void {
  void reload();
}

/** The list from the top again, in its new order. */
async function reload(): Promise<void> {
  if (loading) return;
  loading = true;
  const page = await fetchPlaces(0, Math.max(PLACES_PAGE, Math.min(cards.length, PLACES_PAGE)));
  loading = false;
  if (!page) return;
  cards = keepHere(page.places);
  fetched = page.places.length;
  more = page.more;
  paintCards();
}

/** The next worlds, after the last row. */
async function loadMore(): Promise<void> {
  if (loading || !more) return;
  loading = true;
  const page = await fetchPlaces(fetched);
  loading = false;
  if (!page) return;
  fetched += page.places.length;
  const known = new Set(cards.map((c) => c.id));
  cards.push(...page.places.filter((c) => !known.has(c.id)));
  more = page.more;
  paintCards();
}

/** Only the numbers, where they are: the order stays as it is while someone is looking at it. */
async function refreshCounts(): Promise<void> {
  const page = await fetchPlaces(0);
  if (!page) return;
  const counts = new Map(page.places.map((c) => [c.id, c.players]));
  for (const card of cards) if (counts.has(card.id)) card.players = counts.get(card.id)!;
  for (const el of document.querySelectorAll<HTMLElement>("[data-builders]")) {
    const n = counts.get(el.dataset.builders!);
    if (n !== undefined) paintCount(el, n);
  }
}

function paintCount(el: HTMLElement, n: number): void {
  if (n < 0) {
    el.textContent = "";
    return;
  }
  el.textContent = el.dataset.short !== undefined ? String(n) : `${n} ${n === 1 ? "builder" : "builders"}`;
  el.title = `${n} ${n === 1 ? "builder" : "builders"} there now`;
  el.classList.toggle("none", n === 0);
}

const PLUS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const FLAG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4M6 4h11l-2.5 4L17 12H6"/></svg>`;
const GLOBE = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>`;

/** The heading over each group of worlds: the public ones, open to everyone, and the private ones players made (marked with the flag their cards wear). */
const groupHead = (kind: "public" | "private") =>
  kind === "public"
    ? `<div class="worlds-head public"><span class="ico">${GLOBE}</span><b>Public worlds</b><small>Everyone builds together</small></div>`
    : `<div class="worlds-head private"><span class="ico">${FLAG}</span><b>Private worlds</b><small>Made by players. Anyone can visit; the owner chooses who builds.</small></div>`;

/** Draws the cards on the home page. */
function paintCards(): void {
  if (!document.getElementById("view-dashboard")!.hidden) repaintDashboard();
  if (here?.env) return;
  const list = document.getElementById("worlds")!;
  const card = (c: PlaceCard) => {
    const w = worldOf(c.kind);
    const badge = c.private ? `<span class="badge own${c.mine ? " mine" : ""}" title="${c.mine ? "Your world" : "A private world"}">${FLAG}</span>` : "";
    return (
      `<a class="world${c.private ? " private" : ""}${c.mine ? " mine" : ""}" data-place="${escape(c.id)}" data-env="${escape(c.kind)}" href="${escape(hrefOf(c))}">` +
      `<span class="pic" style="background-image: url(${escape(pictureOf(c))})">${badge}<span class="go" aria-hidden="true"></span></span>` +
      `<span class="info"><span class="name"><b>${escape(c.name)}</b><i class="builders" data-builders="${escape(c.id)}"></i></span><small>${escape(c.mode ? `${w.name} · ${warModeName(c.mode)}` : c.private ? c.about || `A private ${w.name}` : w.card.blurb)}</small></span></a>`
    );
  };
  const make = `<a class="world new" data-place="new" href="#new-world" role="button"><span class="pic">${PLUS}</span><span class="info"><span class="name"><b>New world</b></span><small>Make your own</small></span></a>`;
  // Then a SnapWars of your own: no computer, free for all or teams. (Its picture is SnapWars', with the same plus.)
  const war = ROOM_WORLD ? `<a class="world make-war" data-place="newwar" href="#new-room" role="button"><span class="pic" style="background-image: url(${escape(ROOM_WORLD.card.picture)})">${PLUS}</span><span class="info"><span class="name"><b>New ${escape(ROOM_WORLD.name)}</b></span><small>No computer · teams or free for all</small></span></a>` : "";
  const going = list.querySelector<HTMLElement>(".world.going")?.dataset.place;
  // Earth, Moon, Mars and SnapWars always first, in that order; then "New world", then the private worlds.
  const publics = cards.filter((c) => !c.private).sort((a, b) => WORLDS.findIndex((w) => w.id === a.id) - WORLDS.findIndex((w) => w.id === b.id));
  list.innerHTML = groupHead("public") + publics.map(card).join("") + groupHead("private") + make + war + cards.filter((c) => c.private).map(card).join("");
  if (going) list.querySelector(`.world[data-place="${CSS.escape(going)}"]`)?.classList.add("going");
  for (const el of document.querySelectorAll<HTMLElement>("[data-builders]")) paintCount(el, cards.find((c) => c.id === el.dataset.builders)?.players ?? -1);
}

/**
 * Keeps the list of worlds: asked for now, in its order (the busiest first)
 * each time a panel with it opens, and its numbers every few seconds while
 * it is on screen.
 */
function watchPlaces(): void {
  const showing = () => !here?.env || !document.getElementById("view-dashboard")!.hidden;
  void reload();
  askBuilders = () => void reload();
  setInterval(() => showing() && !document.hidden && void refreshCounts(), BUILDERS_EVERY);
  // The home page counts as someone on the site only while it is on screen.
  document.addEventListener("visibilitychange", () => {
    if (here?.env) return;
    if (document.hidden) leftHome();
    else {
      void refreshCounts();
      void askWho();
    }
  });
  window.addEventListener("pagehide", () => !here?.env && leftHome());
  let shown = showing();
  new MutationObserver(() => {
    const now = showing();
    if (now && !shown) void reload();
    shown = now;
  }).observe(document.getElementById("overlay")!, { attributes: true, subtree: true, attributeFilter: ["hidden", "class", "style"] });
}
