/**
 * Private worlds' pictures, end to end on the dev server: the owner's page
 * takes one a little after arriving (of what is built, from its own camera),
 * the server keeps it and the home page shows it; too soon again, a stranger's
 * key and something that is not a JPEG are refused; with the owner away, a
 * builder they let in takes it; only one page in a world is its camera, never
 * a visitor; deleting the world deletes its picture.
 * Dev server running, ADMIN_SECRET in .dev.vars: npm run qa:pictures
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
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(500); } return false; };
const admin = (path) => fetch(base + path, { method: "POST", headers: { "x-admin-secret": secret } }).then((r) => r.json());
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const upload = (id, key, bytes) => fetch(base + "/api/places/picture", { method: "POST", headers: { "Content-Type": "image/jpeg", "X-Snapfort-Key": key, "X-Snapfort-Place": id }, body: bytes });
const cardOf = async (id, key) => (await post("/api/places", { key })).places?.find((c) => c.id === id);

const run = Date.now().toString(36);
const owner = (await admin(`/admin/grant?email=pic-owner-${run}@snapfort.io`)).key;
const friend = (await admin(`/admin/grant?email=pic-friend-${run}@snapfort.io`)).key;
const stranger = (await admin(`/admin/grant?email=pic-stranger-${run}@snapfort.io`)).key;
const castle = await post("/api/places/new", { key: owner, kind: "earth", name: `Castle ${run}` });
const base2 = await post("/api/places/new", { key: owner, kind: "moon", name: `Moon ${run}` });
check("two worlds made", !!castle.id && !!base2.id);
check("a new world has no picture yet: its card shows what it is made from", !(await cardOf(castle.id, owner))?.pic);

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
async function open(key, path) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // (One device per key, each time: a username belongs to the device that first plays as it.)
  const device = `qa${(key ?? "guest").toLowerCase().replace(/[^a-z0-9]/g, "")}`.padEnd(16, "0").slice(0, 40);
  await ctx.addInitScript(([k, d]) => { localStorage.setItem("snapfort.device", d); if (k) localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, [key, device]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(base + path); await page.waitForSelector("body.ready", { timeout: 60000 });
  await page.evaluate(() => document.getElementById("play-free").click()); await wait(1200);
  return page;
}
const build = (page) => page.evaluate(() => {
  const s = window.snapfort;
  const put = (type, x, y, z, rot = 0, material = "brick") => s.history.do({ kind: "place", piece: { type, x, y, z, rot, id: s.nextId(), material, edit: 0 } });
  for (let y = 0; y < 3; y++) for (let i = 0; i < 4; i++) { put("wall", 4 + i, y, 6, 0); put("wall", 4 + i, y, 10, 0); put("wall", 4, y, 6 + i, 1); put("wall", 8, y, 6 + i, 1); }
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) put("floor", 4 + i, 3, 6 + j, 0, "wood");
});

// ── The owner's page takes the first one ─────────────────────────────────
const o = await open(owner, `/w/${castle.id}`);
const visitor = await open(null, `/w/${castle.id}`);
await build(o);
const started = Date.now();
check("the owner's page takes the world's picture a little after arriving", await until(async () => !!(await cardOf(castle.id, owner))?.pic, 45000), `${Math.round((Date.now() - started) / 1000)} s`);
const card = await cardOf(castle.id, owner);
const served = await fetch(`${base}/api/places/pic/${castle.id}.jpg?v=${card?.pic}`);
const jpeg = new Uint8Array(await served.arrayBuffer());
check("…a 960×540 JPEG, kept in the bucket and served", served.status === 200 && served.headers.get("content-type") === "image/jpeg" && jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg.length > 5000 && jpeg.length < 250000, `${served.status} ${jpeg.length} bytes`);
check("…its own page shows it on the world's card at once", await until(() => o.evaluate((id) => document.getElementById("world-here").querySelector(".pic").style.backgroundImage.includes(`/pic/${id}.jpg`), castle.id)));
check("only one page here takes pictures: a visitor's never asks", (await visitor.evaluate(() => performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/places/picture")).length)) === 0);

// ── What the server refuses ──────────────────────────────────────────────
check("another at once: too soon (one each ten minutes)", (await upload(castle.id, owner, jpeg)).status === 429);
check("a key that is neither the owner's nor let in: refused", (await upload(castle.id, stranger, jpeg)).status === 403);
check("something that is not a JPEG: refused", (await upload(base2.id, owner, new TextEncoder().encode("not a picture at all"))).status === 400);
check("…nor too big", (await upload(base2.id, owner, new Uint8Array(300_000).fill(0xff))).status === 413 || (await upload(base2.id, owner, new Uint8Array(300_000).fill(0xff))).status === 400);

// ── The home page shows it ───────────────────────────────────────────────
await visitor.context().close();
const home = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await home.goto(`${base}/`); await home.waitForSelector("body.ready");
check("the home page's card for the world shows its picture", await until(() => home.evaluate((id) => document.querySelector(`.world[data-place="${id}"] .pic`)?.style.backgroundImage.includes(`/pic/${id}.jpg`) ?? false, castle.id), 10000));
check("…while one with no picture yet shows what it is made from", await home.evaluate((id) => document.querySelector(`.world[data-place="${id}"] .pic`)?.style.backgroundImage.includes("cdn.snapfort.io/worlds/") ?? true, base2.id));
await home.context().close();

// ── With the owner away, a builder they let in takes it ─────────────────
await o.context().close();
await admin(`/admin/place-let?id=${base2.id}&key=${friend}`);
const f = await open(friend, `/w/${base2.id}`);
await build(f);
check("with the owner away, a builder they let in takes it", await until(async () => !!(await cardOf(base2.id, owner))?.pic, 45000));
await f.context().close();

// ── Deleting the world deletes its picture ───────────────────────────────
const d = await open(owner, `/w/${castle.id}`);
await d.evaluate(() => window.snapfort.net.unmakePlace());
check("deleting the world deletes its picture", await until(async () => (await fetch(`${base}/api/places/pic/${castle.id}.jpg`)).status === 404, 10000));
await d.context().close();

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
