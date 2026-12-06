/**
 * Copying a private world: someone with the Full Game takes a copy of anyone's
 * private world as a new one of their own, with everything built in it, from
 * "Make a world" on the home page (where Earth, the Moon and Mars are the
 * empty ones). What cannot be copied is refused, and the two worlds are apart
 * afterwards.
 * Start the Gallop dev server first (ADMIN_SECRET in .dev.vars), then: npm run qa:copy
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const base = (process.argv[2] ?? process.env.QA_BASE ?? "http://localhost:5173").replace(/\/$/, "");
const secret = /^ADMIN_SECRET\s*=\s*"?([^"\n]+)"?/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim();
if (!secret) throw new Error("No ADMIN_SECRET in .dev.vars");
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(300); } return false; };
const admin = (path, method = "GET") => fetch(base + path, { method, headers: { "x-admin-secret": secret } }).then((r) => r.json());
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const pieces = async (id) => (await admin(`/admin/stats?place=${id}`)).pieces;

const run = Date.now().toString(36);
const owner = (await admin(`/admin/grant?email=copy-owner-${run}@snapfort.io`, "POST")).key;
const copier = (await admin(`/admin/grant?email=copy-copier-${run}@snapfort.io`, "POST")).key;
const NAME = `Maze ${run}`;
const source = await post("/api/places/new", { key: owner, kind: "earth", name: NAME });
check("a world to copy is made", !!source.id);

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
async function open(key, path, play = true) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const device = `qa${(key ?? "guest").toLowerCase().replace(/[^a-z0-9]/g, "")}`.padEnd(16, "0").slice(0, 40);
  await ctx.addInitScript(([k, d]) => { localStorage.setItem("snapfort.device", d); if (k) localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, [key, device]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(base + path); await page.waitForSelector("body.ready", { timeout: 60000 });
  if (play) { await page.evaluate(() => document.getElementById("play-free").click()); await wait(1200); }
  return page;
}
/** Floors on the ground, `floors` of them in the row of four that starts at z = `row` (and the rows after it). */
const build = (page, floors, row = 6) => page.evaluate(([n, z]) => {
  const s = window.snapfort;
  for (let i = 0; i < n; i++) s.history.do({ kind: "place", piece: { type: "floor", x: 4 + (i % 4), y: 0, z: z + Math.floor(i / 4), rot: 0, id: s.nextId(), material: "wood", edit: 0 } });
}, [floors, row]);

// ── Something to copy ────────────────────────────────────────────────────
const o = await open(owner, `/w/${source.id}`);
await build(o, 12);
check("its owner builds in it", await until(async () => (await pieces(source.id)) === 12), `${await pieces(source.id)} pieces`);

// ── What cannot be copied ────────────────────────────────────────────────
const room = await post("/api/wars/new", { key: owner, mode: "ffa" });
check("no key: refused", (await post("/api/places/new", { from: source.id, name: "Nope" })).status === 403);
check("a world that is not there: refused", (await post("/api/places/new", { key: copier, from: "earth-zzzzzzzz", name: "Nope" })).status === 400);
check("a public world: refused", (await post("/api/places/new", { key: copier, from: "earth", name: "Nope" })).status === 400);
check("a SnapWars room: refused", !!room.id && (await post("/api/places/new", { key: copier, from: room.id, name: "Nope" })).status === 400);
check("a rude name: refused", (await post("/api/places/new", { key: copier, from: source.id, name: "shit fort" })).status === 400);
check("…and none of those made a world", (await post("/api/places/mine", { key: copier })).places.length === 0);

// ── A copy, asked for directly ───────────────────────────────────────────
const copy = await post("/api/places/new", { key: copier, from: source.id, kind: "mars", name: `Mine ${run}` });
check("someone else copies it: a world of the same kind", copy.status === 200 && /^earth-[a-z0-9]{8}$/.test(copy.id ?? "") && copy.id !== source.id, JSON.stringify(copy));
check("the copy has everything built in the original", (await pieces(copy.id)) === 12, `${await pieces(copy.id)} pieces`);
const mine = (await post("/api/places/mine", { key: copier })).places;
check("it is the copier's own, and says what it is a copy of", mine.length === 1 && mine[0].id === copy.id && mine[0].about === `A copy of ${NAME}`, JSON.stringify(mine));
check("the original's owner does not own it", !(await post("/api/places/mine", { key: owner })).places.some((p) => p.id === copy.id));

const c = await open(copier, `/w/${copy.id}`);
check("the copier builds in the copy", await until(() => c.evaluate(() => !document.body.classList.contains("visiting"))));
await build(c, 3, 12);
check("building in the copy…", await until(async () => (await pieces(copy.id)) === 15), `${await pieces(copy.id)} pieces`);
check("…leaves the original as it was", (await pieces(source.id)) === 12);
await build(o, 2, 14);
check("and building in the original leaves the copy", (await until(async () => (await pieces(source.id)) === 14)) && (await pieces(copy.id)) === 15);
await c.context().close();

// ── From the home page: Make a world ─────────────────────────────────────
const h = await open(copier, "/", false);
await h.evaluate(() => document.querySelector("#worlds .world.new").click());
check("New world opens Make a world, the three empty ones marked so", await until(() => h.evaluate(() => {
  const tiles = [...document.querySelectorAll("#newworld-kinds .kind")];
  return !document.getElementById("view-newworld").hidden && tiles.length === 3 && tiles.every((t) => t.querySelector("small").textContent === "Empty") && tiles[0].classList.contains("on");
})));
check("the private world is there to copy", await until(() => h.evaluate((id) => !!document.querySelector(`#newworld-copies [data-from="${id}"]`) && !document.getElementById("newworld-copy").hidden, source.id)));
check("a SnapWars room is not", await h.evaluate((id) => !document.querySelector(`#newworld-copies [data-from="${id}"]`), room.id));
check("empty chosen: the button makes", await h.evaluate(() => document.getElementById("newworld-make").textContent === "Make it"));
await h.evaluate((id) => document.querySelector(`#newworld-copies [data-from="${id}"]`).click(), source.id);
check("the world chosen: it alone is marked, and the button copies", await h.evaluate(() => document.querySelectorAll("#view-newworld .kind.on").length === 1 && document.querySelector("#newworld-copies .kind.on") && document.getElementById("newworld-make").textContent === "Copy it" && document.getElementById("newworld-name").placeholder === "Name your copy"));
check("the name and the button are on screen", await h.evaluate(() => { const r = document.getElementById("newworld-make").getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; }));
await h.evaluate((name) => { document.getElementById("newworld-name").value = name; document.getElementById("newworld-make").click(); }, `Home ${run}`);
check("copied, the page opens the new world", await until(() => h.evaluate((id) => /^\/w\/earth-[a-z0-9]{8}$/.test(location.pathname) && !location.pathname.endsWith(id), source.id), 20000), await h.evaluate(() => location.pathname));
const homeCopy = (await h.evaluate(() => location.pathname)).slice(3);
check("…with the original's build in it", (await pieces(homeCopy)) === 14, `${await pieces(homeCopy)} pieces`);
check("the copier now has two worlds", (await post("/api/places/mine", { key: copier })).places.length === 2);

// ── An empty one is made as before ───────────────────────────────────────
const empty = await post("/api/places/new", { key: copier, kind: "moon", name: `Bare ${run}` });
check("an empty Moon is still empty", /^moon-/.test(empty.id ?? "") && (await pieces(empty.id)) === 0);

// ── A world that has gone ────────────────────────────────────────────────
await admin(`/admin/place-delete?id=${source.id}`, "POST");
check("a deleted world cannot be copied", (await post("/api/places/new", { key: copier, from: source.id, name: "Late" })).status === 400);
check("…and its copies are still there", (await pieces(copy.id)) === 15);

for (const id of [copy.id, homeCopy, empty.id]) await admin(`/admin/place-delete?id=${id}`, "POST");
await browser.close();
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
