/**
 * A look at every screen a computer shows: a picture of each, and how busy it
 * is (words, the smallest text). Nothing passes or fails; it is for looking,
 * and for comparing before and after.
 *
 *   node qa/desk-look.mjs <folder> [laptop|small|wide] [only,these,screens]
 *
 * Needs the Gallop dev server with Stripe test keys in .dev.vars (for the paid worlds).
 */
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const out = process.argv[2] ?? "qa/shots/desk-look";
const kind = process.argv[3] ?? "laptop";
const only = process.argv[4]?.split(",");
mkdirSync(out, { recursive: true });
const SCREENS = { laptop: { width: 1280, height: 720 }, small: { width: 1024, height: 600 }, wide: { width: 1920, height: 1080 } };
const size = SCREENS[kind];
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = await paidKey(base, "/moon");
const rows = [];

async function open(path, { paid = true, tips = false } = {}) {
  const ctx = await browser.newContext({ viewport: size });
  await ctx.addInitScript(({ k, tips }) => { if (k) localStorage.setItem("snapfort.key", k); if (!tips) localStorage.setItem("snapfort.tips", "done"); localStorage.setItem("snapfort.identity", localStorage.getItem("snapfort.identity") ?? JSON.stringify({ name: "Sunny Fox", color: "#ff9f43" })); }, { k: paid ? key : null, tips });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("  page error:", e.message.slice(0, 160)));
  const url = new URL(path, base);
  url.searchParams.set("world", `desk-${Date.now().toString(36)}`);
  url.searchParams.set("testpay", "");
  await p.goto(url.toString());
  await p.waitForSelector("body.ready", { timeout: 30000 });
  await wait(700);
  return { p, ctx };
}
const measure = (p) => p.evaluate(() => {
  let words = 0, small = 99, smallText = "";
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const t = walk.currentNode.textContent.trim(), el = walk.currentNode.parentElement;
    if (!t || !el || ["SCRIPT", "STYLE", "OPTION"].includes(el.tagName) || el.closest("#stats")) continue;
    let up = el, ok = true;
    while (up && up !== document.body) { const s = getComputedStyle(up); if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) < 0.05 || s.fontSize === "0px") { ok = false; break; } up = up.parentElement; }
    if (!ok) continue;
    words += t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
    const f = parseFloat(getComputedStyle(el).fontSize);
    if (f < small) { small = f; smallText = t.slice(0, 24); }
  }
  return { words, smallText: `${small}px “${smallText}”` };
});
async function shot(p, name) {
  const m = await measure(p);
  rows.push({ name, ...m });
  console.log(`${name.padEnd(26)} words ${String(m.words).padStart(3)}  text ${m.smallText}`);
  await p.evaluate(() => { const s = document.getElementById("stats"); if (s) s.style.display = "none"; });
  await p.screenshot({ path: `${out}/${kind}-${name}.png` });
}
const want = (...names) => !only || names.some((n) => only.includes(n));
const play = async (p, ms = 900) => { await p.click("#play-free"); await wait(ms); };
const stand = (p, x, y, z, yaw = 0, pitch = 0.1) => p.evaluate(([x, y, z, yaw, pitch]) => { const s = window.snapfort; s.player.teleport(x, y, z); s.rig.yaw = yaw; s.rig.pitch = pitch; }, [x, y, z, yaw, pitch]);
const toolKey = async (p, re) => { const n = await p.evaluate((r) => [...document.querySelectorAll("#hotbar .slot")].findIndex((s) => new RegExp(r, "i").test(s.textContent)), re); if (n >= 0) await p.evaluate((n) => document.querySelectorAll("#hotbar .slot")[n].click(), n); return n >= 0; };

if (want("menu", "first")) {
  const { p, ctx } = await open("/earth", { paid: false, tips: true });
  await shot(p, "01-menu-first-visit");
  await play(p); await shot(p, "02-first-play-tip");
  await ctx.close();
}
if (want("menu", "build")) {
  const { p, ctx } = await open("/earth");
  await shot(p, "03-menu-owner");
  await p.click("#open-settings"); await wait(300); await shot(p, "04-menu-settings"); await p.click("#settings-back");
  await p.click("#open-controls"); await wait(300); await shot(p, "05-controls"); await p.click("#controls-back");
  await play(p);
  await p.evaluate(() => { const s = window.snapfort; for (let x = -1; x < 3; x++) for (let y = 0; y < 2; y++) s.history.do({ kind: "place", piece: { type: "wall", x, y, z: 1, rot: 0, id: s.nextId(), material: y ? "brick" : "wood", edit: 0 } }); });
  await stand(p, 2.5, 0.95, -6); await wait(1300);
  await shot(p, "06-building");
  await p.keyboard.press("KeyX"); await wait(300); await shot(p, "07-ramp");
  await p.keyboard.press("KeyT"); await p.keyboard.press("KeyZ"); await wait(300); await shot(p, "07b-stone");
  await p.evaluate(() => { const b = window.snapfort; b.rig.pitch = 0.05; }); await wait(300);
  await stand(p, 2.5, 0.95, 1, 0, 0.05); await wait(500);
  await p.keyboard.press("KeyG"); await wait(500); await shot(p, "08-editing"); await p.keyboard.press("KeyG"); await wait(300);
  await p.keyboard.press("Backspace"); await wait(200);
  await p.mouse.down({ button: "right" }); await p.mouse.up({ button: "right" }); await wait(200);
  await p.evaluate(() => { const s = window.snapfort; s.chat.show({ by: "x", name: "Blocky", color: "#55aaff", text: "come see my castle by the river", to: "all" }, s.myId, performance.now()); });
  await p.keyboard.press("Enter"); await wait(500); await shot(p, "09-chatting");
  await p.keyboard.press("Enter"); await wait(300);
  await p.evaluate(() => { const s = window.snapfort; s.history.do({ kind: "place", piece: { type: "trebuchet", x: 4, y: 0, z: 0, rot: 0, id: s.nextId(), material: "wood", edit: 0 } }); });
  await stand(p, 22.5, 0.95, -3); await wait(700); await shot(p, "10-by-trebuchet");
  await p.keyboard.press("KeyH"); await wait(900); await shot(p, "11-on-trebuchet"); await p.keyboard.press("KeyH"); await wait(400);
  await p.evaluate(() => document.exitPointerLock()); await wait(600); await shot(p, "12-paused");
  if (await p.isVisible("#paused-players")) { await p.click("#paused-players"); await wait(400); await shot(p, "13-players"); }
  await ctx.close();
}
if (want("build", "starship")) {
  const { p, ctx } = await open("/earth"); await play(p);
  await stand(p, 2.5, 0.95, -6, 0, 0.35);
  if (await toolKey(p, "star")) { await wait(700); await shot(p, "14-starship-tool"); await p.mouse.down(); await p.mouse.up(); await wait(1200); await shot(p, "15-starship-begun"); }
  await ctx.close();
}
if (want("unlock", "moon")) {
  const { p, ctx } = await open("/moon", { paid: false });
  await shot(p, "20-moon-menu-visitor"); await play(p, 1500); await shot(p, "21-moon-visiting");
  await p.keyboard.press("KeyU"); await wait(600); await shot(p, "22-unlock");
  await ctx.close();
}
if (want("moon", "rover")) {
  const { p, ctx } = await open("/moon"); await play(p, 1200);
  await shot(p, "23a-moon-building");
  await p.evaluate(() => { const r = window.snapfort.feature.rover.rovers.get(0); const s = window.snapfort; s.player.teleport(r.pose[0] - 2.5, r.pose[1] + 0.95, r.pose[2]); s.rig.yaw = 0.6; s.rig.pitch = 0.1; });
  await wait(900); await shot(p, "23-by-rover");
  await p.keyboard.press("KeyH"); await wait(1200); await shot(p, "24-driving-rover");
  await ctx.close();
}
if (want("moon", "railgun")) {
  const { p, ctx } = await open("/moon"); await play(p, 1200);
  await stand(p, 2.5, 0.95, -20, Math.PI, 0.3);
  if (await toolKey(p, "rail")) { await wait(700); await shot(p, "25-railgun-tool"); }
  await ctx.close();
}
if (want("mars")) {
  const { p, ctx } = await open("/mars?sol=0.3&air=0");
  await shot(p, "30-mars-menu"); await play(p, 1200); await shot(p, "31-mars-building");
  await p.evaluate(() => { const h = window.snapfort.feature.helicopter.helis.get(0); window.snapfort.player.teleport(h.pose[0] + 2.5, 0.95, h.pose[2]); window.snapfort.rig.pitch = 0.1; });
  await wait(900); await shot(p, "32-by-helicopter");
  await p.keyboard.press("KeyH"); await wait(1200); await shot(p, "33-flying-helicopter");
  await ctx.close();
}
if (want("snapwars")) {
  const { p, ctx } = await open("/snapwars"); await shot(p, "40-snapwars-menu");
  await play(p, 0);
  await p.waitForFunction(() => window.snapfort.feature.why === "choose" && document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length >= 7, null, { timeout: 15000 });
  await wait(500); await shot(p, "41-snapwars-choose");
  await p.keyboard.press("Digit1");
  await p.waitForFunction(() => window.snapfort.feature.slot >= 0 && window.snapfort.feature.army.units.size >= 4, null, { timeout: 15000 });
  await wait(2500); await shot(p, "42-snapwars-start");
  await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "fresh" })); await wait(1500);
  await p.keyboard.press("KeyB"); await wait(700); await shot(p, "43-snapwars-B");
  await p.keyboard.press("KeyB"); await wait(400);
  await p.evaluate(() => document.exitPointerLock()); await wait(600); await shot(p, "44-snapwars-paused");
  if (await p.isVisible("#paused-controls")) { await p.click("#paused-controls"); await wait(300); await shot(p, "45-snapwars-controls"); }
  await ctx.close();
}
writeFileSync(`${out}/${kind}.json`, JSON.stringify(rows, null, 1));
await browser.close();
