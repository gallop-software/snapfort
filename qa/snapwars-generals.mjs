/**
 * SnapWars, one general to a colour: choosing, what is taken, bystanders (owners
 * and not), J to change, a colour opening before the eyes of whoever waits,
 * and what everyone is told of it; and, on Earth, who joins and leaves.
 * Dev server with Stripe test keys: npm run qa:snapwars-generals
 */
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173", world = `mjgen-${Date.now().toString(36)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const keys = [await paidKey(base, "/snapwars"), await paidKey(base, "/snapwars"), await paidKey(base, "/snapwars")];
// (Usernames are everyone's own: names this run alone has.)
const TAG = Date.now().toString(36).slice(-4);
const SUN = `Sunny ${TAG}`, BLUE = `Blue ${TAG}`;
// (Guests later, while the two above are still players of their keys: names of their own.)
const GSUN0 = `Sunny ${TAG}g`, GBLUE0 = `Blue ${TAG}g`;
async function open(name, key, path = "/snapwars", opts = {}) {
  const ctx = await browser.newContext(opts.phone ? { ...devices["iPhone 13 landscape"] } : { viewport: { width: 1200, height: 700 } });
  await ctx.addInitScript(({ name, key }) => { localStorage.setItem("snapfort.identity", JSON.stringify({ name, color: "#ff9f43" })); if (key) localStorage.setItem("snapfort.key", key); localStorage.setItem("snapfort.tips", "done"); localStorage.setItem("snapfort.snapwars.intro", "seen"); }, { name, key });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${name}: ${e.message.slice(0, 160)}`));
  await p.goto(`${base}${path}?world=${world}`); await p.waitForSelector("body.ready", { timeout: 60000 });
  p.news = [];
  await p.exposeFunction("heardNews", (t) => p.news.push(t));
  await p.evaluate(() => new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.classList?.contains("news")) window.heardNews(n.textContent.trim() ? [...n.children].filter((c) => !c.hidden).map((c) => c.textContent).join(" ") : ""); }).observe(document.getElementById("chat-feed"), { childList: true }));
  return p;
}
const play = async (p) => { if (p.viewportSize().width < 900) await p.tap("#play-free"); else await p.click("#play-free"); await until(p, () => window.snapfort.input.locked); await wait(900); };
const sf = (p, f, a) => p.evaluate(f, a);
const until = async (p, f, a, ms = 12000) => { const end = Date.now() + ms; for (;;) { const v = await sf(p, f, a); if (v || Date.now() > end) return v; await wait(120); } };
const row = (p) => sf(p, () => [...document.querySelectorAll("#hotbar .slot")].map((s) => `${s.querySelector(".key").textContent}:${s.querySelector(".label").firstChild.textContent}${s.querySelector("small") ? `(${s.querySelector("small").textContent})` : ""}${s.classList.contains("off") ? "-" : ""}${s.classList.contains("selected") ? "*" : ""}`));
const me = (p) => sf(p, () => ({ slot: window.snapfort.feature.slot, why: window.snapfort.feature.why, mode: window.snapfort.feature.mode }));
const J = JSON.stringify;

// ── Choosing ─────────────────────────────────────────────────────────────
const a = await open(SUN, keys[0]), b = await open(BLUE, keys[1]);
await play(a); await play(b);
await until(a, () => document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length === 7);
let r = await row(a);
check("arriving: seven colours, all open, and 8, a bystander", r.length === 8 && r.slice(0, 7).every((t) => /\(open\)$/.test(t)) && r[7].startsWith("8:Bystander"), r.join(" "));
await a.keyboard.press("1");
check("1: Red is theirs", await until(a, () => window.snapfort.feature.slot === 0));
await wait(1200); r = await row(b);
check("at once, to whoever is choosing, Red is faded and says who has it", new RegExp(`^1:Red\\(${SUN}\\)-$`).test(r[0]) && /\(open\)$/.test(r[1]), r.join(" "));
check(`…and they are told: ${SUN} commands Red`, b.news.includes(`${SUN} commands Red`), J(b.news));
await b.keyboard.press("1"); await wait(800);
check("1 does not take it: it says who has it", (await me(b)).slot === -1 && new RegExp(`${SUN} has it`).test(await b.textContent("#toast")), await b.textContent("#toast"));
await sf(b, () => window.snapfort.net.sendWorld({ m: "serve", slot: 0 })); await wait(700);
check("…nor does asking the server straight", (await me(b)).slot === -1 && (await sf(a, () => window.snapfort.feature.slot)) === 0);
await a.screenshot({ path: "qa/shots/snapwars-general-a.png" }); await b.screenshot({ path: "qa/shots/snapwars-choose-taken.png" });

// ── A bystander ──────────────────────────────────────────────────────────
await b.keyboard.press("8");
check("8: a bystander", await until(b, () => window.snapfort.feature.why === "bystander"));
await wait(1200); r = await row(b);
check("…one tile: J, to join an army; no pieces, no bank", r.length === 1 && r[0] === "J:Join an army" && (await sf(b, () => document.getElementById("material").hidden)), r.join(" "));
check(`…the general is told: ${BLUE} is a bystander`, a.news.includes(`${BLUE} is a bystander`), J(a.news));
check("…in grey", (await sf(b, () => window.snapfort.player.avatar.jacket.diffuseColor.toHexString().toLowerCase())) === "#9aa0a6", await sf(b, () => window.snapfort.player.avatar.jacket.diffuseColor.toHexString()));
const walked = await sf(b, () => window.snapfort.player.position.asArray()); await b.keyboard.down("w"); await wait(900); await b.keyboard.up("w");
check("…walks about", (await sf(b, (w) => Math.hypot(window.snapfort.player.position.x - w[0], window.snapfort.player.position.z - w[2]), walked)) > 3);
const size0 = await sf(b, () => window.snapfort.state.size), sent0 = await sf(b, () => { const s = window.snapfort; s.sent = []; const o = s.net.sendWorld.bind(s.net); s.net.sendWorld = (d) => { s.sent.push(d.m); o(d); }; return 0; });
for (const k of ["z", "f", "x", "b", "r", "q", "v", "g", "t", "1", "F1"]) { await b.keyboard.press(k); await wait(40); await b.mouse.down(); await b.mouse.up(); await b.mouse.down({ button: "right" }); await b.mouse.up({ button: "right" }); await wait(40); }
check("…builds, removes and commands nothing, whatever is pressed", (await sf(b, () => window.snapfort.state.size)) === size0 && (await sf(b, () => window.snapfort.sent.length)) === 0 && (await me(b)).why === "bystander" && !(await b.isVisible("#view-unlock")), J(await sf(b, () => window.snapfort.sent)));
// By the base: what is near is seen; far off, nothing.
check("…far from anything, sees no army", (await sf(b, () => window.snapfort.feature.army.units.size)) === 0 && sent0 === 0);
const home = await sf(a, () => { const p = window.snapfort.player.position; return [p.x, p.z]; });
await sf(b, ([x, z]) => { window.snapfort.player.teleport(x + 6, 0.95, z + 6); }, home);
check("…by a base, sees what is near: its Haulers and its Core", await until(b, () => window.snapfort.feature.army.units.size >= 4 && [...window.snapfort.feature.army.buildings.values()].some((x) => x.kind === "core")));
check("…and the general sees them, in grey", await until(a, () => { const s = window.snapfort, o = s.remotes.list()[0]; return o && !s.remotes.isConcealed(o.id) && s.remotes.worn.get(o.id) === "#9aa0a6"; }));
await b.keyboard.press("Enter"); await wait(300); await b.keyboard.type("hello general"); await b.keyboard.press("Enter"); await wait(900);
check("…and they talk", await sf(a, () => [...document.querySelectorAll(".chat-bubble span, .chat-line span")].some((s) => s.textContent === "hello general")));
// Nothing can be kept from being built by standing there.
const spot = await sf(b, () => { const p = window.snapfort.player.position; return [Math.floor(p.x / 5), Math.floor(p.z / 5)]; });
const put = await sf(a, ([x, z]) => { const s = window.snapfort; const id = s.nextId(); return s.history.do({ kind: "place", piece: { type: "floor", x, y: 0, z, rot: 0, id, material: "brick", edit: 0 } }) ? id : null; }, spot); await wait(1500);
check("…and are in nobody's way: a floor goes where they stand", !!put && (await sf(a, (id) => !!window.snapfort.state.get(id), put)), `${put}`);
await b.screenshot({ path: "qa/shots/snapwars-bystander.png" });

// ── J, waiting, and a colour that opens ──────────────────────────────────
await b.keyboard.press("j"); await wait(500); r = await row(b);
check("J: the colours again, with who has what", r.length === 9 && new RegExp(`^1:Red\\(${SUN}\\)-$`).test(r[0]) && /8:Bystander\(you\)\*/.test(r[7]), r.join(" "));
a.news.length = 0; b.news.length = 0;
await a.keyboard.press("j"); await wait(300); await a.keyboard.press("4");
check("the general presses J, then 4: Green", await until(a, () => window.snapfort.feature.slot === 3));
await wait(1200); r = await row(b);
check("…before the bystander's eyes: Green taken, Red kept a minute, counting down", new RegExp(`^4:Green\\(${SUN}\\)-$`).test(r[3]) && /^1:Red\(opens 5\d s\)-$/.test(r[0]), r.join(" "));
check(`…and told: ${SUN} left Red for Green`, b.news.includes(`${SUN} left Red for Green`), J(b.news));
await a.keyboard.press("j"); await wait(400); r = await row(a);
check("to whoever left it, Red says they may go back", /^1:Red\(back in 5\d s\)$/.test(r[0]), r.join(" "));
await a.keyboard.press("1");
check("…and 1 takes them back to it, as it stood", await until(a, () => window.snapfort.feature.slot === 0 && window.snapfort.feature.army.units.size >= 4));
await a.keyboard.press("j"); await wait(300); await a.keyboard.press("8");
check("8: the general is a bystander", await until(a, () => window.snapfort.feature.why === "bystander") && (await until(b, () => true)) && (await wait(800), b.news.includes(`${SUN} left Red and is a bystander`)), J(b.news));
const t0 = Date.now();
const opened = await until(b, () => { const s = document.querySelector('#hotbar .slot[data-id="serve:0"]'); return s && !s.classList.contains("off") && /open/.test(s.textContent) && !/opens/.test(s.textContent); }, null, 75000);
check("waiting on J, with nobody playing at all: Red opens by itself, and is told of", opened && b.news.includes("Red is open"), `${Math.round((Date.now() - t0) / 1000)} s ${J(b.news)}`);
await b.keyboard.press("1");
check("…and is taken", await until(b, () => window.snapfort.feature.slot === 0 && window.snapfort.feature.army.units.size >= 4));
check("…the other told so", (await wait(900), a.news.includes(`${BLUE} commands Red`)), J(a.news));

// ── Without the Full Game ────────────────────────────────────────────────
const v = await open("Free Frog", null);
check("without the Full Game: SnapWars is played, free", !/Visit/.test(await v.textContent("#play-free")) && !(await v.isVisible("#touch-note")));
check("…on the menu, nothing is said of them", !b.news.some((n) => n.startsWith("Free Frog")));
await play(v);
check("…Play goes to choosing a colour, as for anyone, with no visiting bar", (await until(v, () => window.snapfort.feature.why === "choose")) && !(await v.isVisible("#visit-bar")));
await v.keyboard.press("3"); await wait(900);
check("…a colour is theirs, and everyone is told", (await me(v)).slot !== -1 && (await wait(600), b.news).some((n) => n.startsWith("Free Frog commands")), J(b.news));
await v.screenshot({ path: "qa/shots/snapwars-free.png" });
b.news.length = 0;
await v.reload(); await v.waitForSelector("body.ready"); await v.click("#play-free"); await wait(2500);
check("a quick reload is not told of", !b.news.some((n) => n.startsWith("Free Frog")), J(b.news));
await v.context().close(); await wait(10500);
check("leaving for good is: Free Frog left", b.news.includes("Free Frog left"), J(b.news));

// ── A phone ──────────────────────────────────────────────────────────────
const ph = await open("Tiny Tiger", keys[2], "/snapwars", { phone: true });
await play(ph); await until(ph, () => document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length === 7);
const fits = () => sf(ph, () => { const h = document.getElementById("hotbar").getBoundingClientRect(); return h.left >= 0 && h.right <= innerWidth; });
check("a phone: the colours and Bystander fit", (await row(ph)).length === 8 && (await fits()), (await row(ph)).join(" "));
await ph.tap('#hotbar .slot[data-id="watch"]');
check("…a tap on Bystander", await until(ph, () => window.snapfort.feature.why === "bystander")); await wait(900);
check("…no button to show others a spot", !(await ph.isVisible("#t-ping")) && (await ph.isVisible("#t-chat")));
await ph.screenshot({ path: "qa/shots/snapwars-bystander-phone.png" });
await ph.tap('#hotbar .slot[data-id="menu:army"]'); await wait(500);
check("…a tap on Join an army, and the colours", (await row(ph)).length === 9 && (await fits()), (await row(ph)).join(" "));
await ph.tap('#hotbar .slot[data-id="serve:5"]');
check("…and one of them is theirs", await until(ph, () => window.snapfort.feature.slot === 5));
for (const p of [a, b, ph]) await p.context().close();
for (const d of ["iPhone SE landscape", "Galaxy S9+ landscape", "iPhone 13 landscape", "iPad Mini landscape"]) {
  const ctx = await browser.newContext({ ...devices[d] }); await ctx.addInitScript(() => localStorage.setItem("snapfort.tips", "done"));
  const p = await ctx.newPage(); await p.goto(`${base}/snapwars?world=${world}`); await p.waitForSelector("body.ready"); await p.tap("#play-free"); await until(p, () => window.snapfort.feature.why === "choose"); await wait(900);
  const bad = () => sf(p, () => { const box = (id) => { const e = document.getElementById(id); if (!e || e.checkVisibility?.() === false) return null; const r = e.getBoundingClientRect(); return r.width ? { id, l: r.left, t: r.top, r: r.right, b: r.bottom } : null; }; const all = ["hotbar", "visit-bar", "t-settings", "t-chat", "t-stick", "t-jump", "t-up", "world-panel", "mj-map"].map(box).filter(Boolean), out = []; for (const x of all) { if (x.l < -1 || x.r > innerWidth + 1 || x.b > innerHeight + 1) out.push(`${x.id} off`); for (const y of all) if (x.id < y.id && x.l < y.r - 1 && y.l < x.r - 1 && x.t < y.b - 1 && y.t < x.b - 1) out.push(`${x.id}/${y.id}`); } return out; });
  const one = await bad(); const bright = await sf(p, () => getComputedStyle(document.getElementById("hotbar")).opacity);
  const two = [];
  await p.screenshot({ path: `qa/shots/snapwars-visitor-${d.replace(/ /g, "-")}.png` });
  check(`${d}: without the Full Game, choosing a colour, everything fits, nothing covers anything, the row is bright`, one.length + two.length === 0 && bright === "1", J([one, two, bright]));
  await ctx.close();
}

// ── Everywhere else: who joins and leaves ────────────────────────────────
for (const path of ["/earth", "/moon"]) {
  // (A guest's name is held a moment after they go: each world its own.)
  const GSUN = `${GSUN0}${path[1]}`, GBLUE = `${GBLUE0}${path[1]}`;
  const x = await open(GSUN, null, path); await play(x); await wait(600);
  const y = await open(GBLUE, null, path); await wait(1800);
  const before = [...x.news];
  await play(y); await wait(1800);
  check(`${path}: told when somebody plays, not while they are on the menu`, before.length === 0 && x.news.includes(`${GBLUE} joined`) && !y.news.includes(`${GBLUE} joined`), J([before, x.news, y.news]));
  await y.context().setOffline(true); await sf(y, () => window.snapfort.net.ws.close()); await wait(2500); await y.context().setOffline(false); await wait(5000);
  check(`${path}: a connection lost and found is not told of`, x.news.length === 1, J(x.news));
  await y.context().close(); await wait(11000);
  check(`${path}: told when they leave`, x.news.includes(`${GBLUE} left`) && x.news.length === 2, J(x.news));
  const crowd = []; for (let i = 0; i < 5; i++) crowd.push(await open(`Crowd ${i}`, null, path));
  x.news.length = 0; await Promise.all(crowd.map((c) => c.evaluate(() => window.snapfort.startMode("free")))); await wait(2200);
  check(`${path}: five at once are told of in one line`, x.news.join() === "5 players joined", J(x.news));
  for (const c of [...crowd, x]) await c.context().close();
}
check("no errors on any page", errors.length === 0, errors.join(" | "));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
