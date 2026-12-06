/**
 * SnapWars rooms players make, end to end on the dev server: the New SnapWars
 * card (after New world; the Full Game's offer without a key), starting a
 * 2-teams room from it, the room on someone else's list, a guest playing in
 * it (all eight colours, grouped in teams, no computer), the room going on
 * after its maker leaves, and gone a minute after the last one leaves. Also:
 * as many rooms as anyone likes, and none of them counting as one of the
 * maker's three worlds. Dev server running, ADMIN_SECRET in .dev.vars:
 *   node qa/wars.mjs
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
const admin = (path, method = "GET") => fetch(base + path, { method, headers: { "x-admin-secret": secret } }).then((r) => r.json());
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const listed = async (id) => (await post("/api/places", { limit: 24 })).places.find((p) => p.id === id);

const run = Date.now().toString(36);
const MAKER = `Maker ${run.slice(-5)}`, GUEST = `Guest ${run.slice(-5)}`;
const key = (await admin(`/admin/grant?email=qa-wars-${run}@snapfort.io`, "POST")).key;
check("a paid key for the test", /^SNAP-/.test(key ?? ""));

// ── The server ───────────────────────────────────────────────────────────
check("no key: refused", (await post("/api/wars/new", { mode: "two" })).status === 403);
check("a mode that is not one: refused", (await post("/api/wars/new", { key, mode: "three" })).status === 400);
const many = [];
for (let i = 0; i < 5; i++) many.push(await post("/api/wars/new", { key, mode: ["ffa", "four", "two"][i % 3] }));
check("as many as anyone likes: five in a row", many.every((m) => /^snapwars-[a-z0-9]{8}$/.test(m.id ?? "") && m.path === `/w/${m.id}`), JSON.stringify(many.map((m) => m.id ?? m.error)));
check("…each on the list with its mode, nobody's", (await Promise.all(many.map((m) => listed(m.id)))).every((c, i) => c && c.mode === ["ffa", "four", "two"][i % 3] && !c.mine));
check("…and none counts as one of the maker's three worlds", (await post("/api/places/mine", { key })).places.length === 0 && (await post("/api/places/new", { key, kind: "mars", name: `QA ${run}` })).id);

// ── The home page ────────────────────────────────────────────────────────
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
async function open(path, k, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(([k, n]) => {
    if (k) localStorage.setItem("snapfort.key", k);
    localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#3b82f6", chosen: true }));
    localStorage.setItem("snapfort.tips", "done");
  }, [k, name]);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
  await page.goto(base + path);
  await page.waitForSelector("body.ready", { timeout: 60000 });
  return page;
}
const tap = (page, sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
const order = (page) => page.evaluate(() => [...document.querySelectorAll("#worlds > .world")].map((w) => w.dataset.place));

const g = await open("/", null, GUEST);
check("New SnapWars sits right after New world", await until(async () => (await order(g)).slice(4, 6).join() === "new,newwar"), JSON.stringify((await order(g)).slice(0, 7)));
await tap(g, '.world[data-place="newwar"]');
check("with no key, it offers the Full Game", await until(() => g.evaluate(() => !document.getElementById("view-unlock").hidden)));

const m = await open("/", key, MAKER);
await until(async () => (await order(m)).includes("newwar"));
await tap(m, '.world[data-place="newwar"]');
check("with the Full Game: three ways to start one", await until(() => m.evaluate(() => !document.getElementById("view-newwar").hidden && document.querySelectorAll("#newwar-modes [data-mode]").length === 3)));
check("…each showing its sides (2 teams: two groups of four)", await m.evaluate(() => [...document.querySelectorAll('#newwar-modes [data-mode="two"] .side')].map((s) => s.children.length).join() === "4,4"));
await tap(m, '#newwar-modes [data-mode="two"]');
check("2 teams: started, and the maker is in it at once", await until(() => m.evaluate(() => /^\/w\/snapwars-/.test(location.pathname) && !!window.snapfort), 30000), await m.evaluate(() => location.pathname));
const id = await m.evaluate(() => location.pathname.slice(3));
check("the maker plays (no visitor bar)", await until(() => m.evaluate(() => !document.body.classList.contains("visiting")), 15000));

// ── Someone else joins ───────────────────────────────────────────────────
check("it is on everyone's list: SnapWars · 2 teams", await until(async () => {
  await g.reload(); await g.waitForSelector("body.ready");
  return g.evaluate((id) => /SnapWars · 2 teams/.test(document.querySelector(`.world[data-place="${id}"] small`)?.textContent ?? ""), id);
}, 40000));
await g.goto(`${base}/w/${id}`);
await g.waitForSelector("body.ready", { timeout: 60000 });
await tap(g, "#play-free");
check("the guest (no key) plays here", await until(() => g.evaluate(() => !document.body.classList.contains("visiting") && window.snapfort?.feature?.why === "choose"), 20000));
const gens = await g.evaluate(() => window.snapfort.feature.generals.map((x) => ({ slot: x.slot, team: x.team, ai: !!x.ai })));
check("all eight colours are people's: no computer", gens.length === 8 && gens.every((x) => !x.ai), JSON.stringify(gens));
check("…in two teams of four, neighbours together", gens.map((x) => x.team).join() === "0,0,0,1,1,1,1,0");
check("the colour tiles show their teams", await g.evaluate(() => /Team 1/.test(document.getElementById("hotbar")?.textContent ?? document.body.textContent)));
await g.evaluate(() => window.snapfort.net.sendWorld({ m: "serve", slot: 7 }));
check("the guest takes pink (the computer's colour elsewhere)", await until(() => g.evaluate(() => window.snapfort.feature.slot === 7)));

// ── The maker leaves; the room goes on ───────────────────────────────────
await m.context().close();
await wait(75_000);
check("the maker gone a minute and more: the room goes on, still listed", !!(await listed(id)) && (await g.evaluate(() => window.snapfort.feature.slot === 7 && /^\/w\//.test(location.pathname))));

// ── The last one leaves; the room is gone ────────────────────────────────
await g.context().close();
check("everyone gone: a minute later the room is off the list", await until(async () => !(await listed(id)), 120_000));
const late = await open(`/w/${id}`, null, `Late ${run.slice(-5)}`);
check("…and its address sends you home", await until(() => late.evaluate(() => location.pathname === "/" || document.body.classList.contains("home")), 20000));

await browser.close();
for (const e of errors) console.log("page error:", e);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
