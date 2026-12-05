/**
 * Usernames and the players on a key, end to end on the dev server: every
 * seat of a key has a username of its own (the first device to play on one
 * keeps its name if nobody has it); two devices on a 2-player key play as two
 * different players and a third visits (nobody is ever sent off); "Who's
 * playing?" greys out a player someone is playing as; renaming to a name
 * someone has is refused, and a name given up is free at once; a device waiting
 * gets on when a player stops; switching to a free player in a world; and the
 * home page shows and renames the key's player.
 * Dev server running, ADMIN_SECRET in .dev.vars: npm run qa:usernames
 */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const base = (process.argv[2] ?? process.env.QA_BASE ?? "http://localhost:5173").replace(/\/$/, "");
const secret = /^ADMIN_SECRET\s*=\s*"?([^"\n]+)"?/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim();
if (!secret) throw new Error("No ADMIN_SECRET in .dev.vars");
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(250); } return false; };
const admin = (path) => fetch(base + path, { method: "POST", headers: { "x-admin-secret": secret } }).then((r) => r.json());
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const seatsOf = async (key) => (await post("/api/seats", { key })).seats ?? [];

const run = Date.now().toString(36).slice(-6);
const ALPHA = `Alpha ${run}`;
const key = (await admin(`/admin/grant?email=names-${run}@snapfort.io&seats=2`)).key;
const before = await seatsOf(key);
check("a 2-player key has two players, each with a username like \"Swift Mason 27\", nobody playing", before.length === 2 && before.every((s) => /^[A-Z][a-z]+ [A-Z][a-z]+ \d{2,5}$/.test(s.name) && !s.busy) && before[0].name !== before[1].name, before.map((s) => s.name).join(", "));

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
/** A device: its own browser, with the key and a name of its own. */
async function device(name, path, withKey = true) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([k, n]) => {
    if (k) localStorage.setItem("snapfort.key", k);
    if (!localStorage.getItem("snapfort.identity")) localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#4a8fe0" }));
    localStorage.setItem("snapfort.tips", "done");
  }, [withKey ? key : null, name]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(base + path);
  await page.waitForSelector("body.ready", { timeout: 60000 });
  return page;
}
const play = async (page) => { await page.evaluate(() => document.getElementById("play-free").click()); await wait(1500); };
const me = (page) => page.evaluate(() => ({ name: document.getElementById("me-name").textContent, builder: window.snapfort?.builder, waiting: window.snapfort?.waiting ?? null }));
const theyCall = (page) => page.evaluate(() => window.snapfort.remotes.list().map((r) => r.name));
const rename = (page, name) => page.evaluate((n) => window.snapfort.net.setIdentity({ name: n, color: "#e05fa8" }), name);
const openSettings = async (page) => { await page.evaluate(() => document.exitPointerLock()); await page.keyboard.press("Escape"); await until(() => page.isVisible("#resume")); };

// ── Two devices, two players ────────────────────────────────────────────
const a = await device(ALPHA, "/moon");
await play(a);
const aMe = await me(a);
check("the first device to play keeps its own name for its player (nobody had it)", aMe.name === ALPHA && aMe.builder === true, JSON.stringify(aMe));
const b = await device(ALPHA, "/moon");
await play(b);
const bMe = await me(b);
check("a second device with the same name and key plays as the other player, with that player's own username", bMe.builder === true && bMe.name !== ALPHA && before.some((s) => s.name === bMe.name), bMe.name);
check("…and everyone sees the two names", (await until(async () => (await theyCall(a)).includes(bMe.name))) && (await theyCall(b)).includes(ALPHA));
const busy = await seatsOf(key);
check("both players show as playing now", busy.length === 2 && busy.every((s) => s.busy));

// ── A third device visits, and nobody is sent off ───────────────────────
const c = await device("Gamma", "/moon");
await play(c);
const cMe = await me(c);
check("a third device has no player of its own (every player on the key is playing): in a free world it plays free", cMe.waiting === "full" && cMe.name === "Gamma", JSON.stringify(cMe));
check("…the bar says why, with no way to push anyone off", await c.evaluate(() => {
  const bar = document.getElementById("visit-bar");
  return /players on your key are playing/.test(bar.textContent) && document.getElementById("visit-buy").hidden;
}));
check("…and the other two still build", (await me(a)).builder === true && (await me(b)).builder === true);

// ── Who's playing ──────────────────────────────────────────────────────
await openSettings(a);
await until(() => a.isVisible("#seat-row"));
const tiles = await a.evaluate(() => [...document.querySelectorAll("#seat-tiles button")].map((t) => ({ name: t.textContent, mine: t.getAttribute("aria-checked") === "true", off: t.disabled })));
check("Who's playing shows both players: this one marked, the other greyed out (someone is playing as them)", tiles.length === 2 && tiles.some((t) => t.mine && !t.off && t.name.startsWith(ALPHA)) && tiles.some((t) => !t.mine && t.off), JSON.stringify(tiles));

// ── Renaming ───────────────────────────────────────────────────────────
await rename(a, bMe.name);
check("a name someone has is refused, and says so", await until(() => a.evaluate(() => !document.getElementById("name-note").hidden && /already has that name/.test(document.getElementById("name-note").textContent))));
check("…the name stays what it was", (await me(a)).name === ALPHA && (await a.inputValue("#player-name")) === ALPHA);
const NEW = `Zed ${run}`;
await rename(a, NEW);
check("a free name is theirs at once, and everyone sees it", (await until(async () => (await theyCall(b)).includes(NEW))) && (await me(a)).name === NEW);
check("…and it is kept with the player, not the device", (await seatsOf(key)).some((s) => s.name === NEW));
await rename(b, ALPHA.toLowerCase().replace(" ", ""));
check("the name given up is free at once (capitals and spaces do not make another name)", await until(async () => (await seatsOf(key)).some((s) => s.name === ALPHA.toLowerCase().replace(" ", ""))));
const guestKey = (await admin(`/admin/grant?email=names2-${run}@snapfort.io`)).key;
const other = (await seatsOf(guestKey))[0];
const clash = await post("/api/seats/name", { key: guestKey, seat: other.id, name: NEW.toUpperCase(), color: "#4a8fe0" });
check("another key cannot take it either, whatever the capitals", clash.status === 409 && clash.error === "taken");

// ── A player stops: the waiting device gets on ─────────────────────────
await b.context().close();
check("when a player stops, the waiting device gets on by itself, as that player", await until(async () => { const m = await me(c); return m.waiting === null && m.name !== "Gamma"; }, 25000));

// ── Switching to a free player ─────────────────────────────────────────
await c.context().close();
await until(async () => (await seatsOf(key)).filter((s) => s.busy).length === 1, 15000);
await a.evaluate(() => document.getElementById("settings").hidden = true);
await a.evaluate(() => document.getElementById("settings").hidden = false);
await until(() => a.evaluate(() => [...document.querySelectorAll("#seat-tiles button")].some((t) => !t.disabled && t.getAttribute("aria-checked") !== "true")));
const freeName = await a.evaluate(() => [...document.querySelectorAll("#seat-tiles button")].find((t) => t.getAttribute("aria-checked") !== "true").textContent);
await a.evaluate(() => [...document.querySelectorAll("#seat-tiles button")].find((t) => t.getAttribute("aria-checked") !== "true").click());
check("picking the free player switches to them, still building, with no reload", await until(async () => { const m = await me(a); return m.name === freeName && m.builder === true; }), freeName);
check("…and the player left behind is free", await until(async () => (await seatsOf(key)).find((s) => s.name === NEW)?.busy === false));

// ── The home page ──────────────────────────────────────────────────────
const h = await device("Home Device", "/");
check("the home page shows the key's free player as this device's name", await until(async () => (await h.textContent("#me-name")) === NEW), await h.textContent("#me-name"));
await h.click("#playing-as"); await wait(500);
check("…its settings have Who's playing", await until(() => h.isVisible("#seat-row")));
await h.fill("#player-name", freeName); await h.dispatchEvent("#player-name", "change");
check("…renaming there to a name someone has is refused", await until(() => h.isVisible("#name-note")));
const HOME = `Home ${run}`;
await h.fill("#player-name", HOME); await h.dispatchEvent("#player-name", "change");
check("…and to a free one works", await until(async () => (await h.textContent("#me-name")) === HOME && (await seatsOf(key)).some((s) => s.name === HOME)));

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
