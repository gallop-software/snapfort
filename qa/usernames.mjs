/**
 * Usernames and the players on a key, end to end on the dev server: every
 * seat of a key has a username of its own (the first device to play on one
 * keeps its name if nobody has it); two devices on a 2-player key play as two
 * different players and a third visits (nobody is ever sent off); "Play as"
 * greys out a player someone is playing as; renaming to a name
 * someone has is refused, and a name given up is free at once; a device waiting
 * gets on when a player stops; switching to a free player in a world; and the
 * home page shows and renames the key's player. Each username belongs to the
 * device that first played as it (user, 2026-12-05): no other device on the
 * key can play as it, rename it, or switch to it, until that device lets it
 * go (or the buyer frees it: an emailed link, or support). Worlds belong to players:
 * seven each, kept through a rename; only the one who made it builds in them
 * (another player on the same key visits until let in, like anyone) and owns
 * it, and another key visits. Guests'
 * names are unique too: one someone has (a guest online, or a player of a key)
 * is refused, and they cannot play until they type another.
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
/** A page's device id (its browser's, as the game keeps it). */
const deviceOf = (page) => page.evaluate(() => localStorage.getItem("snapfort.device"));
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const seatsOf = async (key) => (await post("/api/seats", { key })).seats ?? [];

const run = Date.now().toString(36).slice(-6);
const ALPHA = `Alpha ${run}`;
// (Guest names are held a while after a run: one of this run's own.)
const GAMMA = `Gamma ${run}`;
const key = (await admin(`/admin/grant?email=names-${run}@snapfort.io&seats=2`)).key;
const before = await seatsOf(key);
check("a 2-player key has two players, each with a username like \"Swift Mason 27\", nobody playing", before.length === 2 && before.every((s) => /^[A-Z][a-z]+ [A-Z][a-z]+ \d{2,5}$/.test(s.name) && !s.busy) && before[0].name !== before[1].name, before.map((s) => s.name).join(", "));

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
/** A device: its own browser, with the key and a name of its own. */
async function device(name, path, withKey = true, seat = null, useKey = key, chosen = false) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([k, n, s, typed]) => {
    if (k) localStorage.setItem("snapfort.key", k);
    if (s && !sessionStorage.getItem("qa.seated")) { localStorage.setItem("snapfort.seat", s); sessionStorage.setItem("qa.seated", "1"); }
    if (!localStorage.getItem("snapfort.identity")) localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#4a8fe0", ...(typed ? { chosen: true } : {}) }));
    localStorage.setItem("snapfort.tips", "done");
  }, [withKey ? useKey : null, name, seat, chosen]);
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
const c = await device(GAMMA, "/moon");
await play(c);
const cMe = await me(c);
check("a third device has no player of its own (every player on the key is playing): in a free world it plays free", cMe.waiting === "full" && cMe.name === GAMMA, JSON.stringify(cMe));
check("…the bar says why, with no way to push anyone off", await c.evaluate(() => {
  const bar = document.getElementById("visit-bar");
  return /players on your key are playing or on other devices/.test(bar.textContent) && document.getElementById("visit-buy").hidden;
}));
check("…and the other two still build", (await me(a)).builder === true && (await me(b)).builder === true);

// ── Play as ─────────────────────────────────────────────────────────────
await openSettings(a);
await until(() => a.isVisible("#seat-row"));
const tiles = await a.evaluate(() => [...document.querySelectorAll("#seat-select option")].map((t) => ({ name: t.textContent, mine: t.selected, off: t.disabled })));
check("Play as lists both players: this one chosen, the other locked (it belongs to the other device)", tiles.length === 2 && tiles.some((t) => t.mine && !t.off && t.name.startsWith(ALPHA)) && tiles.some((t) => !t.mine && /^🔒 .* · another device$/.test(t.name)), JSON.stringify(tiles));
check("…and under it, this device's name stays here, with a way to let it go", await a.evaluate((n) => { const note = document.getElementById("seat-note"); return !note.hidden && note.textContent.includes(`${n} stays on this device`) && !!note.querySelector("[data-act=let-go]"); }, ALPHA));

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

// ── A player stops: their username stays theirs ────────────────────────
const bDevice = await deviceOf(b);
const bSeat = (await seatsOf(key)).find((s) => s.name !== NEW).id;
await b.context().close();
await wait(20000);
check("when a player stops, the waiting device does not get their username: it belongs to their device", (await me(c)).waiting === "full");
check("another device cannot rename it from outside a world either", (await post("/api/seats/name", { key, seat: bSeat, name: `Thief ${run}`, color: "#4a8fe0", device: await deviceOf(c) })).status === 400);
check("only its own device can let it go", !(await post("/api/seats/let-go", { key, seat: bSeat, device: await deviceOf(c) })).ok && (await post("/api/seats/let-go", { key, seat: bSeat, device: bDevice })).ok);
check("let go, the waiting device gets on by itself, as that player", await until(async () => { const m = await me(c); return m.waiting === null && m.name !== GAMMA; }, 25000));

// ── Switching to a free player ─────────────────────────────────────────
await c.context().close();
await until(async () => (await seatsOf(key)).filter((s) => s.busy).length === 1, 15000);
await a.evaluate(() => document.getElementById("settings").hidden = true);
await a.evaluate(() => document.getElementById("settings").hidden = false);
// (The other player is C's device's now: picking it changes nothing, and offers the link that frees it.)
const lockedName = (await seatsOf(key)).find((s) => s.name !== NEW).name;
await until(() => a.evaluate((n) => [...document.querySelectorAll("#seat-select option")].some((t) => !t.selected && t.textContent === `🔒 ${n} · another device`), lockedName));
const pickOther = () => a.evaluate(() => { const sel = document.getElementById("seat-select"); sel.value = [...sel.options].find((t) => !t.selected).value; sel.dispatchEvent(new Event("change")); });
await pickOther();
check("picking another device's player does not switch: it says whose it is, with a link to free it (a lost device)", await until(() => a.evaluate((n) => { const note = document.getElementById("seat-note"); return note.textContent.includes(`${n} belongs to another device`) && !!note.querySelector("[data-act=free]"); }, lockedName)) && (await me(a)).name === NEW);
await a.evaluate(() => document.querySelector("#seat-note [data-act=free]").click());
check("…the link goes to the buyer's email (masked)", await until(() => a.evaluate(() => /on its way to .*@/.test(document.getElementById("seat-note").textContent))));
const freePage = await fetch(`${base}/api/seats/freed?t=${"0".repeat(48)}`).then(async (r) => ({ status: r.status, text: await r.text() }));
check("…the emailed link asks first (one button: a mail scanner opening it frees nothing)", freePage.status === 200 && /Yes, free it/.test(freePage.text) && /method="post"/.test(freePage.text));
check("…and a link that is no good frees nothing", (await fetch(`${base}/api/seats/freed?t=${"0".repeat(48)}`, { method: "POST" })).status === 410);
const cSeat = (await seatsOf(key)).find((s) => s.name === lockedName).id;
await admin(`/admin/seat-free?id=${cSeat}`);
await a.evaluate(() => document.getElementById("settings").hidden = true);
await a.evaluate(() => document.getElementById("settings").hidden = false);
await until(() => a.evaluate(() => [...document.querySelectorAll("#seat-select option")].some((t) => !t.disabled && !t.selected && !t.textContent.startsWith("🔒"))));
const freeName = lockedName;
await pickOther();
check("freed (support), picking it switches to it, still building, with no reload", await until(async () => { const m = await me(a); return m.name === freeName && m.builder === true; }), freeName);
check("…and the player left behind is free", await until(async () => (await seatsOf(key)).find((s) => s.name === NEW)?.busy === false));

// ── The home page ──────────────────────────────────────────────────────
const stranger0 = await device("Home Device", "/");
check("on a new device, the home page has no player of the key's (both belong to the other device)", (await wait(3000), (await stranger0.textContent("#me-name")) === "Home Device"));
await stranger0.context().close();
// (The same device as A: a second tab.)
const h = await a.context().newPage();
await h.goto(base + "/"); await h.waitForSelector("body.ready", { timeout: 60000 });
check("the home page in another tab of the same device shows the player this device plays as", await until(async () => (await h.textContent("#me-name")) === freeName), await h.textContent("#me-name"));
await h.click("#playing-as"); await wait(500);
check("…its settings have Play as", await until(() => h.isVisible("#seat-row")));
await h.fill("#player-name", NEW); await h.dispatchEvent("#player-name", "change");
check("…renaming there to a name someone has is refused", await until(() => h.isVisible("#name-note")));
const HOME = `Home ${run}`;
await h.fill("#player-name", HOME); await h.dispatchEvent("#player-name", "change");
check("…and to a free one works", await until(async () => (await h.textContent("#me-name")) === HOME && (await seatsOf(key)).some((s) => s.name === HOME)));

// ── Worlds belong to players ───────────────────────────────────────────
await h.context().close();
await a.context().close();
await until(async () => (await seatsOf(key)).every((s) => !s.busy), 15000);
const [s0, s1] = (await seatsOf(key)).map((s) => s.id);
// (Both players are A's device's: freed, so the devices below can be them.)
for (const id of [s0, s1]) await admin(`/admin/seat-free?id=${id}`);
const make = (seat, name, kind = "earth") => post("/api/places/new", { key, seat, kind, name });
const w1 = await make(s0, `First ${run}`), w2 = await make(s0, `Second ${run}`, "moon"), w3 = await make(s0, `Third ${run}`, "mars");
// (Seven each: MOST_PLACES.)
const rest = [];
for (let i = 4; i <= 7; i++) rest.push(await make(s0, `More ${i} ${run}`));
check("a player makes seven worlds of their own", [w1, w2, w3, ...rest].every((w) => !!w.id), JSON.stringify(w1));
check("…an eighth is refused", (await make(s0, `Eighth ${run}`)).status === 400);
const theirs = await make(s1, `Sister ${run}`);
check("the other player on the same key still makes their own (seven each, not seven a key)", !!theirs.id, JSON.stringify(theirs));
const mine = async (seat) => ((await post("/api/places/mine", { key, seat })).places ?? []).map((c) => c.id).sort();
check("each player's worlds are their own", JSON.stringify(await mine(s0)) === JSON.stringify([w1, w2, w3, ...rest].map((w) => w.id).sort()) && JSON.stringify(await mine(s1)) === JSON.stringify([theirs.id]));
check("the list marks only that player's worlds as yours", ((await post("/api/places", { key, seat: s1, limit: 60 })).places ?? []).filter((c) => c.mine).map((c) => c.id).join() === theirs.id);
const RENAMED = `Renamed ${run}`;
await post("/api/seats/name", { key, seat: s0, name: RENAMED, color: "#4a8fe0" });
check("renaming the player keeps their worlds", (await seatsOf(key)).find((s) => s.id === s0)?.name === RENAMED && (await mine(s0)).length === 7);

const ownerPage = await device("x", `/w/${w1.id}`, true, s0);
const sisterPage = await device("y", `/w/${w1.id}`, true, s1);
const strangerKey = (await admin(`/admin/grant?email=names3-${run}@snapfort.io`)).key;
const stranger = await device(`Stranger ${run}`, `/w/${w1.id}`, true, null, strangerKey);
await Promise.all([play(ownerPage), play(sisterPage), play(stranger)]);
check("the one who made it builds in it, as themselves", await until(async () => { const m = await me(ownerPage); return m.builder === true && m.name === RENAMED; }), JSON.stringify(await me(ownerPage)));
check("the other player on the same key only visits: a world is its player's, not its key's", await until(async () => (await me(sisterPage)).builder === false), JSON.stringify(await me(sisterPage)));
check("a player on another key visits", await until(async () => (await me(stranger)).builder === false));
const pause = async (page) => { await page.evaluate(() => document.exitPointerLock()); await page.keyboard.press("Escape"); await until(() => page.isVisible("#resume")); };
await pause(ownerPage); await pause(sisterPage);
check("only the one who made it has Your world (rename, let in, delete)", await until(() => ownerPage.evaluate(() => !document.getElementById("paused-mine").hidden)) && (await sisterPage.evaluate(() => document.getElementById("paused-mine").hidden)));
const sisterName = (await seatsOf(key)).find((s) => s.id === s1)?.name;
await ownerPage.evaluate(() => document.getElementById("paused-players").click());
const sisterRow = ownerPage.locator(".player", { hasText: sisterName });
check("the owner can let the other player on their key build, like anyone", await until(async () => (await sisterRow.locator("[data-act=let]").count()) === 1), sisterName);
await sisterRow.locator("[data-act=let]").evaluate((b) => b.click());
check("…and then they build there", await until(async () => (await me(sisterPage)).builder === true), JSON.stringify(await me(sisterPage)));
const sisterDevice = await deviceOf(sisterPage);
// A world is made by the player its device plays as, whoever the page remembers (a device that still remembers
// another device's username once made worlds for that player, and then could only visit them).
const asOther = await post("/api/places/new", { key, seat: s0, device: sisterDevice, kind: "earth", name: `Hers ${run}` });
check("a device that remembers another device's player makes a world as its own player", asOther.seat === s1 && (await mine(s1)).includes(asOther.id) && !(await mine(s0)).includes(asOther.id), JSON.stringify(asOther));
check("…and its list and its count are its own player's too", ((await post("/api/places/mine", { key, seat: s0, device: sisterDevice })).places ?? []).length === 2 && ((await post("/api/places", { key, seat: s0, device: sisterDevice, limit: 60 })).places ?? []).filter((c) => c.mine).length === 2);
const nobody = await post("/api/places/new", { key, seat: s0, device: "qanobodysdevice0000", kind: "earth", name: `Nobody ${run}` });
check("a device with no player it may be on the key makes none", nobody.status === 403 && /another device/.test(nobody.error ?? ""), JSON.stringify(nobody));
if (asOther.id) await admin(`/admin/place-delete?id=${asOther.id}`);
for (const p of [ownerPage, sisterPage, stranger]) await p.context().close();

const moved = await admin("/admin/migrate-seats");
const again = await admin("/admin/migrate-seats");
check("worlds from before players go to their key's first player, once", Number.isInteger(moved.moved) && again.moved === 0, `${JSON.stringify(moved)} then ${JSON.stringify(again)}`);

// ── Guests' names are their own too ───────────────────────────────────
const GUEST = `Guesty ${run}`;
const g1 = await device(GUEST, "/moon", false);
check("a guest plays with the name they chose (nobody has it)", await until(async () => (await me(g1)).name === GUEST));
await play(g1);
const g3 = await device(GUEST, "/moon", false);
check("a guest whose made-up name someone has gets another quietly, with nothing to type", await until(async () => { const n = (await me(g3)).name; return n !== GUEST && /\d/.test(n); }) && (await g3.evaluate(() => document.getElementById("settings").hidden)), (await me(g3)).name);
await g3.context().close();
const g2 = await device(GUEST.toUpperCase(), "/moon", false, null, key, true);
const g2Name = await until(async () => { const n = (await me(g2)).name; return n !== GUEST.toUpperCase() && /\d/.test(n); });
check("a second guest who typed the same name (whatever the capitals) gets another, held for them", g2Name, (await me(g2)).name);
check("…and is asked to type a new name, saying why", await until(() => g2.evaluate(() => !document.getElementById("settings").hidden && /already called/.test(document.getElementById("name-note").textContent))));
await g2.evaluate(() => document.getElementById("settings-back").click());
await g2.evaluate(() => document.getElementById("play-free").click()); await wait(800);
check("…Play does not start the game until they do: it asks again", await g2.evaluate(() => !document.getElementById("settings").hidden && !document.body.classList.contains("in-game")));
check("…everyone sees the first guest by the name, and the second by another", (await until(async () => (await theyCall(g1)).length > 0)) && !(await theyCall(g1)).some((n) => n.toLowerCase() === GUEST.toLowerCase()));
await rename(g2, GUEST);
check("typing a name another guest has is refused", await until(() => g2.evaluate(() => /already has that name/.test(document.getElementById("name-note").textContent))));
await rename(g2, RENAMED);
check("…and so is a player's name (a key's)", await until(() => g2.evaluate(() => /already has that name/.test(document.getElementById("name-note").textContent))));
const G2 = `Second ${run}`;
await rename(g2, G2);
check("a free name is theirs, and now Play plays", await until(async () => (await me(g2)).name === G2) && await (async () => { await g2.evaluate(() => document.getElementById("settings-back").click()); await play(g2); return g2.evaluate(() => document.body.classList.contains("in-game") || document.getElementById("settings").hidden); })());
check("…everyone sees the new name", await until(async () => (await theyCall(g1)).includes(G2)));
check("a player of a key cannot take a guest's name while they are online", (await post("/api/seats/name", { key, seat: s1, name: GUEST, color: "#4a8fe0", device: sisterDevice })).status === 409);
await g1.reload(); await g1.waitForSelector("body.ready", { timeout: 60000 });
check("the guest reloading keeps their name (it is held for their tab)", await until(async () => (await me(g1)).name === GUEST), (await me(g1)).name);
for (const p of [g1, g2]) await p.context().close();

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
