/**
 * The foot of the home page: how many are on SnapFort now, everyone in a
 * world and everyone on the home page. Two home pages count two; one opening
 * a world still counts (in worlds now, not twice); a page closed stops
 * counting at once. Dev server running: node qa/online.mjs
 */
import { chromium } from "playwright-core";

const base = (process.argv[2] ?? process.env.QA_BASE ?? "http://localhost:5173").replace(/\/$/, "");
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(300); } return false; };
const server = async () => (await fetch(`${base}/api/places`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: 4 }) }).then((r) => r.json())).online;

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
async function open(path, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((n) => { localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#4a8fe0", chosen: true })); localStorage.setItem("snapfort.tips", "done"); }, name);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(base + path); await page.waitForSelector("body.ready", { timeout: 60000 });
  return page;
}
const foot = (page) => page.evaluate(() => { const el = document.getElementById("site-online"); return { shown: el.checkVisibility(), text: [...el.querySelectorAll("b, span")].map((e) => e.textContent).join(" "), title: el.title }; });

// (A home page from an earlier run, closed without saying so, drops out within half a minute.)
await until(async () => (await server()).home === 0, 40000);
const start = await server();
const total0 = start.worlds + start.home;
const run = Date.now().toString(36).slice(-4);
const a = await open("/", `Online A ${run}`);
check("the home page's foot says how many are on SnapFort, this page included", await until(async () => { const f = await foot(a); return f.shown && /^\d+ online · \d+ in worlds$/.test(f.text) && Number(f.text.split(" ")[0]) >= 1; }), JSON.stringify(await foot(a)));
const b = await open("/", `Online B ${run}`);
check("a second home page: one more on the site", await until(async () => { const o = await server(); return o.home >= start.home + 2; }), JSON.stringify(await server()));
check("…and both feet say so (within a poll)", await until(async () => Number((await foot(a)).text.split(" ")[0]) >= total0 + 2, 20000), (await foot(a)).text);
await b.evaluate(() => document.querySelector('.world[data-place="moon"]').click());
check("one opens the Moon: counted in worlds now, not on the home page, and not twice", await until(async () => { const o = await server(); return o.worlds >= start.worlds + 1 && o.home === start.home + 1; }), JSON.stringify(await server()));
check("…the foot shows the world's share", await until(async () => { const t = (await foot(a)).text; return Number(t.split(" · ")[1].split(" ")[0]) >= start.worlds + 1; }), (await foot(a)).text);
check("…and the in-world menu has no count", await b.evaluate(() => !document.getElementById("site-online").checkVisibility()));
await a.context().close();
check("a home page closed stops counting at once", await until(async () => (await server()).home === start.home, 8000), JSON.stringify(await server()));
await b.context().close();
check("the one in the Moon leaving: back to where it started", await until(async () => { const o = await server(); return o.worlds === start.worlds && o.home === start.home; }), JSON.stringify(await server()));

await browser.close();
for (const e of errors) console.log("page error:", e);
check("no page errors", errors.length === 0);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
