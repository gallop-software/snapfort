/**
 * Riding and launching on a phone, by touch alone: the rover, the helicopter,
 * the Starship's seat and visiting a paid world. The thumbs have what the ride
 * needs and nothing for building; every offer to get on has its button.
 * Needs the Gallop dev server with Stripe test keys in .dev.vars.
 * Run: npm run qa:mobile-rides
 */
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = await paidKey(base, "/moon");
async function open(path, paid = true) {
  const ctx = await browser.newContext({ ...devices["iPhone 13 landscape"] });
  await ctx.addInitScript((k) => { if (k) localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, paid ? key : null);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  const url = new URL(path, base); url.searchParams.set("world", `ride-${Date.now().toString(36)}`); url.searchParams.set("testpay", "");
  await p.goto(url.toString()); await p.waitForSelector("body.ready", { timeout: 30000 });
  await p.tap("#play-free"); await wait(1200);
  const cdp = await ctx.newCDPSession(p);
  const points = new Map();
  const send = (type) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [...points].map(([id, [x, y]]) => ({ x, y, id })) });
  const down = async (id, x, y) => { points.set(id, [x, y]); await send("touchStart"); };
  const move = async (id, x, y) => { points.set(id, [x, y]); await send("touchMove"); };
  const up = async (id) => { points.delete(id); await send("touchEnd"); };
  const hold = async (id, sel) => { const r = await p.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, sel); await down(id, ...r); };
  const shown = () => p.evaluate(() => [...document.querySelectorAll("#touch .touch-button, #hotbar-wrap, #visit-bar")].filter((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0).map((e) => e.id));
  return { p, ctx, down, move, up, hold, shown, sf: (fn, a) => p.evaluate(fn, a) };
}
const BUILDING = ["t-place", "t-edit", "t-remove", "t-undo", "t-redo", "t-turn", "hotbar-wrap"];
const none = (shown, ids) => ids.every((id) => !shown.includes(id));

// ── The rover ────────────────────────────────────────────────────────────
{
  const g = await open("/moon");
  await g.sf(() => { const r = window.snapfort.feature.rover.rovers.get(0), s = window.snapfort; s.player.teleport(r.pose[0] - 2.5, r.pose[1] + 0.95, r.pose[2]); });
  await wait(600);
  check("by a rover, a Drive button", (await g.p.isVisible("#t-board")) && (await g.p.textContent("#t-board")) === "Drive");
  await g.p.tap("#t-board"); await wait(900);
  const s = await g.shown();
  check("driving: Get off, the menu and chat, and nothing for building", s.includes("t-board") && none(s, [...BUILDING, "t-jump", "t-down"]), s.join(" "));
  const a = await g.sf(() => [...window.snapfort.feature.rover.rovers.get(0).pose]);
  await g.down(1, 120, 230); await g.move(1, 120, 170); await wait(1500); await g.up(1);
  const b = await g.sf(() => [...window.snapfort.feature.rover.rovers.get(0).pose]);
  check("the stick drives it, flat out pushed all the way", Math.hypot(b[0] - a[0], b[2] - a[2]) > 15, `${Math.hypot(b[0] - a[0], b[2] - a[2]).toFixed(0)} m`);
  await g.p.tap("#t-board"); await wait(800);
  const after = await g.shown();
  check("off it, the building controls are back", after.includes("t-place") && after.includes("hotbar-wrap"));
  await g.ctx.close();
}
// ── The helicopter ───────────────────────────────────────────────────────
{
  const g = await open("/mars?sol=0.3&air=0.6");
  await g.sf(() => { const h = window.snapfort.feature.helicopter.helis.get(0); window.snapfort.player.teleport(h.pose[0] + 2.5, 0.95, h.pose[2]); });
  await wait(600);
  check("by a helicopter, a Fly button", (await g.p.textContent("#t-board")) === "Fly");
  await g.p.tap("#t-board"); await wait(900);
  const s = await g.shown();
  check("flying: Up, Down and Get out, and nothing for building", s.includes("t-jump") && s.includes("t-down") && s.includes("t-board") && none(s, BUILDING) && (await g.p.textContent("#t-jump")) === "Up", s.join(" "));
  check("its panel says no keys (there is no keyboard)", (await g.sf(() => document.querySelectorAll("#world-panel kbd").length)) === 0);
  const height = () => g.sf(() => window.snapfort.feature.helicopter.helis.get(0).pose[1]);
  await g.hold(1, "#t-jump"); await wait(4500); await g.up(1); await wait(1800);
  const high = await height();
  check("holding Up climbs", high > 5, `${high.toFixed(1)} m`);
  const from = await g.sf(() => [...window.snapfort.feature.helicopter.helis.get(0).pose]);
  await g.down(2, 120, 230); await g.move(2, 120, 160); await wait(2000);
  const along = await g.sf(() => [...window.snapfort.feature.helicopter.helis.get(0).pose]);
  check("pushing the stick all the way flies on, and does not sink", Math.hypot(along[0] - from[0], along[2] - from[2]) > 8 && along[1] > high - 1, `${Math.hypot(along[0] - from[0], along[2] - from[2]).toFixed(0)} m on, ${high.toFixed(1)} → ${along[1].toFixed(1)} m up`);
  await g.up(2);
  await g.hold(3, "#t-down"); await wait(1500); await g.up(3);
  check("holding Down comes down", (await height()) < along[1] - 2, `${(await height()).toFixed(1)} m`);
  await g.hold(4, "#t-jump"); await wait(300);
  await g.sf(() => window.snapfort.input.unlock()); await wait(300);
  check("opening the menu with Up held lets go of it", !(await g.sf(() => window.snapfort.input.isDown("Space"))));
  await g.ctx.close();
}
// ── Visiting ─────────────────────────────────────────────────────────────
{
  const g = await open("/moon", false);
  const s = await g.shown();
  check("visiting: walk, jump, look, and Unlock; nothing for building", s.includes("visit-bar") && s.includes("t-jump") && none(s, BUILDING), s.join(" "));
  await g.p.tap("#visit-buy"); await wait(600);
  check("Unlock opens what the Full Game is", await g.p.isVisible("#view-unlock"));
  const fits = await g.sf(() => { const o = document.getElementById("overlay"); return o.scrollHeight <= o.clientHeight + 1; });
  check("…and it fits", fits);
  await g.p.screenshot({ path: "qa/shots/mobile-unlock.png" });
  await g.p.tap("#unlock-later"); await wait(500);
  check("Keep visiting goes back", await g.sf(() => window.snapfort.input.locked));
  await g.ctx.close();
}
check("no errors", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
await browser.close();
process.exit(results.some((r) => !r.ok) ? 1 : 0);
