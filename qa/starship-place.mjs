/**
 * A Starship to a private world: a pilot with the Full Game builds a launch
 * site on Earth, makes a private Mars, picks it on the ship's dashboard, and
 * both riders arrive there aboard the ship; there the owner builds and the
 * passenger visits. Dev server running: npm run qa:starship-place
 */
import { chromium } from "playwright-core";
import { paidKey } from "./_paid.mjs";
import { perch, scaffold } from "./_scaffold.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const world = `toplace-${Date.now().toString(36)}`;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(label, key, path = "/earth") {
  const context = await browser.newContext({ viewport: { width: 1100, height: 680 } });
  await context.addInitScript((k) => { if (k) localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, key ?? null);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`[${label}] ${e.message.slice(0, 200)}`));
  page.on("console", (m) => { if (m.type() === "error" && !/WebSocket|ERR_/.test(m.text())) errors.push(`[${label}] ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}${path}?world=${world}`);
  await page.waitForSelector("body.ready", { timeout: 30000 });
  await page.click("#play-free");
  await wait(800);
  return page;
}
const sf = (page, fn, arg) => page.evaluate(fn, arg);
/** Brings a page to the front and makes sure it is playing. */
async function front(page) {
  await page.bringToFront();
  for (let i = 0; i < 6 && !(await page.evaluate(() => window.snapfort?.input.locked)); i++) {
    if (await page.isVisible("#resume")) await page.click("#resume"); else await page.mouse.click(550, 200);
    await wait(400);
  }
}
const star = (page) => sf(page, () => { const f = window.snapfort.feature.starship; return { pads: [...f.pads.values()].map((s) => ({ ...s.pad })), ships: [...f.ships.values()].map((s) => ({ ...s.ship })), seated: f.seated, aboard: f.aboard }; });
const me = (page) => sf(page, () => { const s = window.snapfort; const p = s.player.position; return { x: p.x, y: p.y, z: p.z, down: s.player.knockedDown, env: s.env.id, builder: s.builder, id: s.myId }; });
const panel = (page) => sf(page, () => { const el = document.getElementById("world-panel"); return el.hidden ? "" : el.textContent; });
const stand = (page, x, y, z) => sf(page, ([x, y, z]) => window.snapfort.player.teleport(x, y, z), [x, y, z]);
const click = async (page) => { await page.mouse.down(); await page.mouse.up(); };
const say = (page, msg) => sf(page, (m) => window.snapfort.net.sendWorld(m), msg);
/** A move key, held for a few frames (the game reads keys once a frame). */
const tap = async (page, code) => { await page.keyboard.down(code); await wait(120); await page.keyboard.up(code); await wait(500); };
/** A whole launch site with its tower in cell (-22, -28), built from scaffolding, part by part. */
const TX = -22, TZ = -28, FOOT = [-107.5, -137.5];
async function site(page) {
  await stand(page, FOOT[0] + 9, 0.95, FOOT[1]); await wait(300);
  await say(page, { k: "pad-new", x: TX, z: TZ, dir: 0 }); await wait(300);
  await scaffold(page, TX, TZ);
  for (let n = 2; n <= 21; n++) { await stand(page, ...perch(TX, TZ, n).at); await wait(240); await say(page, { k: "pad-part", id: 1, n }); await wait(90); }
  await wait(400);
  return Date.now();
}
const board = async (page) => { await front(page); await stand(page, FOOT[0] - 10, 0.95, FOOT[1] - 6); await wait(500); await page.keyboard.press("KeyH"); await wait(900); };

const key = await paidKey(base, "/");
const p = await open("pilot", key);
const q = await open("passenger");
await front(p); await p.keyboard.press("KeyZ"); await wait(200);
await front(q); await q.keyboard.press("KeyZ"); await wait(200);

// The pilot's own private Mars, to fly to.
const made = await fetch(`${base}/api/places/new`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, kind: "mars", name: `Rocket Base ${Date.now().toString(36)}` }) }).then((r) => r.json());
check("(the pilot has a private Mars)", !!made.id, JSON.stringify(made));

// ── From Earth to the private world ──────────────────────────────────────
await front(p);
const built = await site(p);
check("(a launch site stands on Earth)", (await star(p)).pads[0]?.parts.length === 21);
await board(p);
await board(q);
await wait(Math.max(0, 21000 - (Date.now() - built)));
await front(p);
await click(p); await wait(700);
await sf(p, () => window.__askedPlaces = true);
for (let i = 0; i < 20 && !(await sf(p, (id) => !!document.querySelector(`#dashboard-list [data-place="${id}"]`), made.id)); i++) await wait(300);
check("the dashboard lists the private world", await sf(p, (id) => !!document.querySelector(`#dashboard-list [data-place="${id}"].private`), made.id));
await p.click(`#dashboard-list [data-place="${made.id}"]`); await wait(700);
let s = await star(q);
check("picked: the countdown is for the private world, for everyone to see", s.pads[0].to === made.id && s.pads[0].count > 0, JSON.stringify({ to: s.pads[0].to, count: s.pads[0].count }));
await p.waitForURL((u) => u.pathname === `/w/${made.id}`, { timeout: 50000 }).catch(() => {});
await q.waitForURL((u) => u.pathname === `/w/${made.id}`, { timeout: 20000 }).catch(() => {});
check("both riders' pages follow the ship to the private world", new URL(p.url()).pathname === `/w/${made.id}` && new URL(q.url()).pathname === `/w/${made.id}`, `${p.url()} ${q.url()}`);
await p.waitForSelector("body.ready", { timeout: 30000 });
await wait(3500);
let a = await me(p);
s = await star(p);
check("there, both are aboard the ship as it comes in, high up", a.env === "mars" && !!s.aboard && a.y > 150 && s.ships[0]?.riders.length === 2, `y ${a.y?.toFixed(0)} ${JSON.stringify(s.ships[0])}`);
for (let i = 0; i < 300 && !(await star(p)).ships[0]?.down; i++) await wait(200);
await wait(1500);
a = await me(p);
const b = await me(q);
check("it lands and lets them out on their feet", (await star(p)).ships[0]?.down && a.y < 3 && !a.down && b.y < 3 && !b.down, `pilot y ${a.y.toFixed(1)}, passenger y ${b.y.toFixed(1)}`);
check("the owner builds there; the passenger visits", a.builder && !b.builder);
await p.screenshot({ path: "qa/shots/starship-place-landed.png" });

await browser.close();
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed in world ${world}`);
process.exit(failed ? 1 : 0);
