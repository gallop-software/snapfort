/**
 * Live: how fast the "playing now" numbers follow one guest on the Moon:
 * joining, reloading, closing the tab, losing the network, and a tab left in
 * the background. Watches the admin overview (each world's own list), the
 * home page's numbers (/api/worlds) and a home page on screen.
 *   node qa/_live-count-browser.mjs
 */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
const base = process.env.QA_BASE ?? "https://snapfort.io";
const secret = readFileSync("secrets/admin-secret.txt", "utf8").trim();
const NAME = `QA Count ${Date.now().toString(36).slice(-4)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });

const admin = async () => {
  const o = await fetch(`${base}/admin/overview`, { headers: { "x-admin-secret": secret }, cache: "no-store" }).then((r) => r.json());
  const moon = o.worlds.find((w) => w.id === "moon");
  return { mine: moon?.players.filter((p) => p.name === NAME).length ?? 0, all: moon?.players.length ?? 0 };
};
const api = async () => (await fetch(`${base}/api/worlds`, { cache: "no-store" }).then((r) => r.json())).worlds.find((w) => w.id === "moon").builders;
// A home page left open, as a player would see it.
const homeCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const home = await homeCtx.newPage();
await home.goto(base + "/"); await home.waitForSelector("body.ready", { timeout: 60000 });
const card = () => home.evaluate(() => document.querySelector('[data-builders="moon"]')?.textContent?.trim() ?? "");

async function sample() {
  const [a, n, c] = await Promise.all([admin(), api(), card()]);
  return { ours: a.mine, admin: a.all, api: n, card: c };
}
/** Polls until `ok`, returning seconds taken (or null after `ms`), printing changes. */
async function until(label, ok, ms = 200_000) {
  const t0 = Date.now(); let last = "";
  while (Date.now() - t0 < ms) {
    const s = await sample();
    const line = `admin: ${s.admin} on the Moon (${s.ours} of them us) · /api/worlds ${s.api} · home card "${s.card}"`;
    if (line !== last) console.log(`  ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${line}`), (last = line);
    if (ok(s)) return (Date.now() - t0) / 1000;
    await wait(1000);
  }
  return null;
}
async function guest() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((n) => { localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#4a8fe0", chosen: true })); localStorage.setItem("snapfort.tips", "done"); }, NAME);
  const page = await ctx.newPage();
  await page.goto(base + "/moon"); await page.waitForSelector("body.ready", { timeout: 60000 });
  await page.evaluate(() => document.getElementById("play-free")?.click());
  return page;
}

const before = await sample();
console.log(`Before: ${JSON.stringify(before)}`);
const results = {};

console.log("\n1. A guest joins the Moon");
let g = await guest();
results.join = await until("join", (s) => s.ours === 1 && s.api >= before.api + 1);
results.joinCard = await until("card", (s) => s.card.includes(String(before.api + 1)) || Number(s.card) === s.api, 30_000);

console.log("\n2. The guest reloads the page");
await g.reload(); await g.waitForSelector("body.ready", { timeout: 60000 }); await g.evaluate(() => document.getElementById("play-free")?.click());
results.reloadPeak = 0;
{ const t0 = Date.now(); while (Date.now() - t0 < 20_000) { const s = await sample(); results.reloadPeak = Math.max(results.reloadPeak, s.ours); console.log(`  ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  us ${s.ours} · /api/worlds ${s.api}`); if (s.ours === 1 && (Date.now() - t0) > 6000) break; await wait(1000); } }

console.log("\n3. The guest closes the tab");
await g.context().close();
results.close = await until("close", (s) => s.ours === 0 && s.api <= before.api);
results.closeCard = await until("card", (s) => s.card === before.card, 30_000);

console.log("\n4. A guest loses the network (Wi-Fi off, phone in a tunnel)");
g = await guest();
await until("join", (s) => s.ours === 1, 60_000);
await g.context().setOffline(true);
results.offline = await until("offline", (s) => s.ours === 0 && s.api <= before.api, 240_000);
await g.context().close();

console.log("\n5. A guest's tab left open in the background (another tab in front) for 4 minutes");
g = await guest();
await until("join", (s) => s.ours === 1, 60_000);
const other = await g.context().newPage(); await other.goto(base + "/terms"); await other.bringToFront();
console.log(`  the game tab says hidden: ${await g.evaluate(() => document.hidden)}`);
const t0 = Date.now(); let stayed = true;
while (Date.now() - t0 < 240_000) { const s = await sample(); if (s.ours === 0) { stayed = false; break; } await wait(15_000); console.log(`  ${((Date.now() - t0) / 1000).toFixed(0).padStart(6)}s  still counted: us ${s.ours} · /api/worlds ${s.api}`); }
results.backgroundStillCounted = stayed;
await g.context().close();
await until("gone", (s) => s.ours === 0, 60_000);

console.log("\nResults (seconds):", JSON.stringify(results));
await browser.close();
