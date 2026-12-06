/**
 * "Who's online" on the home page: a round button at the foot (like How to
 * play and Settings) whose chip says how many are on SnapFort now, everyone
 * in a world and everyone on the home page. Two home pages count two; one
 * opening a world still counts (in a world now, not twice); a page closed
 * stops counting at once. The button opens the list of everyone online, each
 * with the world they are in, and tapping that world goes there.
 * Dev server running: node qa/online.mjs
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
const chip = async (page) => Number(await page.evaluate(() => document.getElementById("open-online").checkVisibility() ? document.querySelector("#open-online .chip").textContent : "-1"));
const rows = (page) => page.evaluate(() => [...document.querySelectorAll("#online-list .player")].map((r) => ({ name: r.querySelector("b").textContent, you: !!r.querySelector(".you"), where: r.querySelector(".where").textContent, link: r.querySelector("a.where")?.getAttribute("href") ?? null })));

// (A home page from an earlier run, closed without saying so, drops out within half a minute.)
await until(async () => (await server()).home === 0, 40000);
const start = await server();
const total0 = start.worlds + start.home;
const run = Date.now().toString(36).slice(-4);
const A = `Online A ${run}`, B = `Online B ${run}`;
const a = await open("/", A);
check("the foot has a round Who's online button, like How to play and Settings, its chip counting this page too", await until(async () => (await chip(a)) >= 1) && (await a.evaluate(() => { const b = document.getElementById("open-online").getBoundingClientRect(), c = document.getElementById("open-controls").getBoundingClientRect(); return Math.abs(b.width - c.width) < 1 && Math.abs(b.height - c.height) < 1 && Math.abs(b.top - c.top) < 1; })), String(await chip(a)));
check("…in the page's own font", await a.evaluate(() => getComputedStyle(document.querySelector("#open-online .chip")).fontFamily === getComputedStyle(document.getElementById("open-controls")).fontFamily));
const b = await open("/", B);
check("a second home page: one more on the site", await until(async () => (await server()).home >= start.home + 2), JSON.stringify(await server()));
check("…and the chip says so (within a poll)", await until(async () => (await chip(a)) >= total0 + 2, 20000), String(await chip(a)));
await b.evaluate(() => document.querySelector('.world[data-place="moon"]').click());
check("one opens the Moon: counted in a world now, not on the home page, and not twice", await until(async () => { const o = await server(); return o.worlds >= start.worlds + 1 && o.home === start.home + 1; }), JSON.stringify(await server()));
check("…and the in-world menu has no Who's online", await until(() => b.evaluate(() => !document.getElementById("open-online").checkVisibility())));

await a.evaluate(() => document.getElementById("open-online").click());
check("the button opens Who's online: this page's player, marked You, picking a world", await until(async () => (await rows(a)).some((r) => r.name === A && r.you && r.where === "Picking a world")), JSON.stringify(await rows(a)));
check("…and the other in the Moon, with the Moon to tap", await until(async () => (await rows(a)).some((r) => r.name === B && r.where === "Moon" && r.link?.startsWith("/moon"))), JSON.stringify(await rows(a)));
// Hidden (another tab, or covered): this page stops counting; back on screen, it counts again at once, and its list never loses it.
const hide = (page, hidden) => page.evaluate((h) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
await hide(a, true);
check("hidden, this page stops counting on the home page", await until(async () => (await server()).home === start.home, 8000), JSON.stringify(await server()));
await hide(a, false);
check("back on screen: still in its own list, marked You, at once", (await rows(a)).some((r) => r.name === A && r.you), JSON.stringify(await rows(a)));
check("…and counted again within moments", await until(async () => (await server()).home === start.home + 1, 4000), JSON.stringify(await server()));
await a.evaluate((n) => [...document.querySelectorAll("#online-list .player")].find((r) => r.querySelector("b").textContent === n).querySelector("a.where").click(), B);
check("tapping their world goes there", await until(() => a.evaluate(() => location.pathname === "/moon" && !document.body.classList.contains("home")), 30000), await a.evaluate(() => location.pathname));
await b.context().close();
check("the one who left is gone from the count at once", await until(async () => (await server()).worlds === start.worlds + 1, 8000), JSON.stringify(await server()));
await a.context().close();
check("everyone gone: back to where it started", await until(async () => { const o = await server(); return o.worlds === start.worlds && o.home === start.home; }), JSON.stringify(await server()));

await browser.close();
for (const e of errors) console.log("page error:", e);
check("no page errors", errors.length === 0);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
