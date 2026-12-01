/**
 * The menu comes up at its own size and stays so: going from world to world on
 * the menu's cards, on phones, a tablet and a computer, with and without the
 * Full Game, on a slow connection. (Reported 2026-11-30: on a phone each world
 * opened on the computer's tall layout, then shrank.)
 * Needs the Gallop dev server with Stripe test keys in .dev.vars. Run: npm run qa:steady
 */
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";
import { watchMenu } from "./_steady.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const key = await paidKey(base, "/moon");
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
let bad = 0, all = 0;
for (const [name, device] of [["iPhone 13", devices["iPhone 13 landscape"]], ["iPhone SE", devices["iPhone SE landscape"]], ["iPad Mini", devices["iPad Mini landscape"]], ["a computer", { viewport: { width: 1280, height: 800 } }]]) {
  for (const who of ["with the Full Game", "without it"]) {
    const ctx = await browser.newContext({ ...device });
    await ctx.addInitScript(watchMenu);
    if (who !== "without it") await ctx.addInitScript((k) => localStorage.setItem("snapfort.key", k), key);
    const p = await ctx.newPage();
    // As slow as a phone on a poor connection: what the menu asks the server comes late.
    await p.route("**/api/**", async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue().catch(() => {}); });
    await p.goto(`${base}/?world=steady-${Date.now().toString(36)}&testpay`);
    for (const to of ["meadow", "moon", "mars", "snapwars", "meadow"]) {
      if (to !== "meadow" || (await p.evaluate(() => location.pathname)) !== "/") {
        await p.waitForSelector("body.ready", { timeout: 30000 });
        await Promise.all([p.waitForNavigation(), p.evaluate((id) => document.querySelector(`.world[data-env="${id}"]`).click(), to)]);
      }
      await p.waitForSelector("body.ready", { timeout: 30000 });
      await p.waitForTimeout(1800);
      const seen = await p.evaluate(() => window.__menu);
      all++;
      const ok = seen.length === 1;
      if (!ok) bad++;
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}, ${who}, ${to}: the menu is one size from the first frame${ok ? "" : `  — ${seen.map((x) => `${x.at} ms: ${x.s}`).join(" | ")}`}`);
    }
    await ctx.close();
  }
}
console.log(`\n${all - bad}/${all} passed`);
await browser.close();
process.exit(bad ? 1 : 0);
