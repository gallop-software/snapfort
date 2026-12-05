/**
 * A look at every screen a phone or tablet shows: a picture of each, and how
 * busy it is (words, buttons, the smallest text and the smallest button).
 * Nothing passes or fails; it is for looking, and for comparing before and after.
 *
 *   node qa/mobile-look.mjs <folder> [phone|small|tablet] [only,these,screens]
 *
 * Needs the Gallop dev server with Stripe test keys in .dev.vars (for the paid worlds).
 */
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const out = process.argv[2] ?? "qa/shots/mobile-look";
const kind = process.argv[3] ?? "phone";
const only = process.argv[4]?.split(",");
mkdirSync(out, { recursive: true });
// As the app has them: the whole screen, with the notch's and home bar's margins.
const SCREENS = {
  phone: { size: { width: 844, height: 390 }, dpr: 2, insets: { left: 47, right: 47, top: 0, bottom: 21 }, ua: "iPhone" },
  small: { size: { width: 667, height: 375 }, dpr: 2, insets: { left: 0, right: 0, top: 0, bottom: 0 }, ua: "iPhone" },
  tablet: { size: { width: 1180, height: 820 }, dpr: 1.5, insets: { left: 0, right: 0, top: 24, bottom: 20 }, ua: "iPad" },
};
const screen = SCREENS[kind];
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = await paidKey(base, "/moon");
const rows = [];

async function open(path, { paid = true, tips = false } = {}) {
  const ctx = await browser.newContext({ viewport: screen.size, deviceScaleFactor: screen.dpr, hasTouch: true, isMobile: true });
  await ctx.addInitScript(({ k, tips }) => { if (k) localStorage.setItem("snapfort.key", k); if (!tips) localStorage.setItem("snapfort.tips", "done"); localStorage.setItem("snapfort.identity", localStorage.getItem("snapfort.identity") ?? JSON.stringify({ name: "Sunny Fox", color: "#ff9f43" })); }, { k: paid ? key : null, tips });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: screen.insets }).catch(() => {});
  p.on("pageerror", (e) => console.log("  page error:", e.message.slice(0, 160)));
  const url = new URL(path, base);
  url.searchParams.set("world", `look-${Date.now().toString(36)}`);
  url.searchParams.set("testpay", "");
  await p.goto(url.toString());
  await p.waitForSelector("body.ready", { timeout: 30000 });
  await wait(700);
  return { p, ctx };
}

/** What a player sees: words, buttons, the smallest writing, the smallest thing to tap. */
const measure = (p) => p.evaluate(() => {
  const shown = (el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity) > 0.05 && r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight; };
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
  const taps = [...document.querySelectorAll("button, a, input, select")].filter((e) => shown(e) && !e.disabled && getComputedStyle(e).pointerEvents !== "none" && getComputedStyle(e).display !== "contents");
  let tap = 999, tapName = "";
  let covered = 0;
  for (const e of taps) {
    const r = (e.closest("label.switch") ?? e).getBoundingClientRect(), m = Math.min(r.width, r.height);
    if (m < tap) { tap = m; tapName = e.id || e.textContent.trim().slice(0, 20) || e.className; }
    covered += r.width * r.height;
  }
  return { words, buttons: taps.length, smallText: `${small}px “${smallText}”`, smallTap: `${Math.round(tap)}px ${tapName}`, covered: Math.round((100 * covered) / (innerWidth * innerHeight)) };
});
async function shot(p, name) {
  const m = await measure(p);
  rows.push({ name, ...m });
  console.log(`${name.padEnd(26)} words ${String(m.words).padStart(3)}  buttons ${String(m.buttons).padStart(2)}  text ${m.smallText.padEnd(34)} tap ${m.smallTap}`);
  await p.evaluate(() => { const s = document.getElementById("stats"); if (s) s.style.display = "none"; });
  await p.screenshot({ path: `${out}/${kind}-${name}.png` });
}
const want = (...names) => !only || names.some((n) => only.includes(n));
const play = async (p, ms = 900) => { await p.tap("#play-free"); await wait(ms); };
const stand = (p, x, y, z, yaw = 0, pitch = 0.1) => p.evaluate(([x, y, z, yaw, pitch]) => { const s = window.snapfort; s.player.teleport(x, y, z); s.rig.yaw = yaw; s.rig.pitch = pitch; }, [x, y, z, yaw, pitch]);

// ── Earth ───────────────────────────────────────────────────────────
if (want("menu", "first", "unlock")) {
  const { p, ctx } = await open("/earth", { paid: false, tips: true });
  await shot(p, "01-menu-first-visit");
  await play(p);
  await shot(p, "02-first-play-tip");
  await ctx.close();
}
if (want("menu", "build", "edit", "treb", "settings")) {
  const { p, ctx } = await open("/earth");
  await shot(p, "03-menu-owner");
  await p.tap("#open-settings").catch(() => {}); await wait(400);
  await shot(p, "04-menu-settings");
  await p.evaluate(() => window.snapfort.hud?.show?.("menu"));
  if (await p.isVisible("#settings-back")) await p.tap("#settings-back");
  await wait(300);
  if (await p.isVisible("#open-controls")) { await p.tap("#open-controls"); await wait(300); await shot(p, "05-controls"); await p.tap("#controls-back"); await wait(300); }
  await play(p);
  await p.evaluate(() => { const s = window.snapfort; for (let x = -1; x < 3; x++) for (let y = 0; y < 2; y++) s.history.do({ kind: "place", piece: { type: "wall", x, y, z: 1, rot: 0, id: s.nextId(), material: y ? "brick" : "wood", edit: 0 } }); });
  await stand(p, 2.5, 0.95, -6); await wait(1500);
  await shot(p, "06-building");
  await p.tap("#hotbar .slot:nth-child(3)"); await wait(300);
  await shot(p, "07-building-ramp");
  await p.tap("#hotbar .slot:nth-child(1)"); await wait(200);
  if (await p.isVisible("#t-edit")) { await p.tap("#t-edit"); await wait(500); await shot(p, "08-editing"); await p.tap("#t-edit"); await wait(300); }
  await p.evaluate(() => { const s = window.snapfort; s.chat.show({ by: "x", name: "Blocky", color: "#55aaff", text: "come see my castle by the river", to: "all" }, s.myId, performance.now()); });
  await p.tap("#t-chat").catch(() => {}); await wait(500);
  await shot(p, "09-chatting");
  if (await p.isVisible("#chat-close")) await p.tap("#chat-close");
  await p.evaluate(() => { const s = window.snapfort; s.history.do({ kind: "place", piece: { type: "trebuchet", x: 4, y: 0, z: 0, rot: 0, id: s.nextId(), material: "wood", edit: 0 } }); });
  await stand(p, 22.5, 0.95, -3); await wait(700);
  await shot(p, "10-by-trebuchet");
  if (await p.isVisible("#t-board")) { await p.tap("#t-board"); await wait(700); await shot(p, "11-on-trebuchet"); await p.tap("#t-leave"); await wait(400); }
  await p.tap("#t-settings"); await wait(600);
  await shot(p, "12-paused");
  if (await p.isVisible("#paused-players")) { await p.tap("#paused-players"); await wait(500); await shot(p, "13-players"); }
  await ctx.close();
}
if (want("build", "starship")) {
  const { p, ctx } = await open("/earth");
  await play(p);
  await stand(p, 2.5, 0.95, -6, 0, 0.35);
  const n = await p.evaluate(() => [...document.querySelectorAll("#hotbar .slot")].findIndex((s) => /star/i.test(s.textContent)) + 1);
  if (n) { await p.tap(`#hotbar .slot:nth-child(${n})`); await wait(700); await shot(p, "14-starship-tool"); await p.tap("#t-place"); await wait(1200); await shot(p, "15-starship-begun"); }
  await ctx.close();
}
// ── The Moon ─────────────────────────────────────────────────────────────
if (want("unlock", "moon")) {
  const { p, ctx } = await open("/moon", { paid: false });
  await shot(p, "20-moon-menu-visitor");
  await play(p, 1500);
  await shot(p, "21-moon-visiting");
  await p.tap("#t-place").catch(() => {}); await wait(600);
  await shot(p, "22-unlock");
  await ctx.close();
}
if (want("moon", "rover")) {
  const { p, ctx } = await open("/moon");
  await play(p, 1200);
  await p.evaluate(() => { const r = window.snapfort.feature.rover.rovers.get(0); const s = window.snapfort; s.player.teleport(r.pose[0] - 2.5, r.pose[1] + 0.95, r.pose[2]); s.rig.yaw = 0.6; s.rig.pitch = 0.1; });
  await wait(900);
  await shot(p, "23-by-rover");
  if (await p.isVisible("#t-board")) { await p.tap("#t-board"); await wait(900); await shot(p, "24-driving-rover"); }
  await ctx.close();
}
if (want("moon", "railgun")) {
  const { p, ctx } = await open("/moon");
  await play(p, 1200);
  await stand(p, 2.5, 0.95, -20, Math.PI, 0.3);
  const n = await p.evaluate(() => [...document.querySelectorAll("#hotbar .slot")].findIndex((s) => /rail/i.test(s.textContent)) + 1);
  if (n) { await p.tap(`#hotbar .slot:nth-child(${n})`); await wait(700); await shot(p, "25-railgun-tool"); }
  await ctx.close();
}
// ── Mars ─────────────────────────────────────────────────────────────────
if (want("mars")) {
  const { p, ctx } = await open("/mars?sol=0.3&air=0");
  await shot(p, "30-mars-menu");
  await play(p, 1200);
  await shot(p, "31-mars-building");
  await p.evaluate(() => { const h = window.snapfort.feature.helicopter.helis.get(0); window.snapfort.player.teleport(h.pose[0] + 2.5, 0.95, h.pose[2]); window.snapfort.rig.pitch = 0.1; });
  await wait(900);
  await shot(p, "32-by-helicopter");
  if (await p.isVisible("#t-board")) { await p.tap("#t-board"); await wait(900); await shot(p, "33-flying-helicopter"); }
  await ctx.close();
}
// ── SnapWars ───────────────────────────────────────────────────────────────
if (want("snapwars")) {
  const { p, ctx } = await open("/snapwars");
  await shot(p, "40-snapwars-menu");
  await play(p, 0);
  await p.waitForFunction(() => window.snapfort.feature.why === "choose" && document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length >= 7, null, { timeout: 15000 });
  await wait(500);
  await shot(p, "41-snapwars-choose");
  await p.tap('#hotbar .slot[data-id="serve:0"]');
  await p.waitForFunction(() => window.snapfort.feature.slot >= 0 && window.snapfort.feature.army.units.size >= 4, null, { timeout: 15000 });
  await wait(2500);
  await shot(p, "42-snapwars-start");
  await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "fresh" }));
  await wait(1500);
  await p.tap("#hotbar .slot[data-tool=build]").catch(() => p.tap("#hotbar .slot:nth-child(5)")); await wait(700);
  await shot(p, "43-snapwars-build-menu");
  await p.tap('#hotbar .slot[data-id="back"]').catch(() => {}); await wait(400);
  // Tapping the base itself.
  await p.touchscreen.tap(screen.size.width / 2, screen.size.height * 0.4); await wait(700);
  await shot(p, "44-snapwars-tapped-base");
  await p.tap('[data-id="t-army"]').catch(() => {}); await wait(700);
  await shot(p, "45-snapwars-army");
  await p.tap("#mj-map", { position: { x: 30, y: 30 } }).catch(() => {}); await wait(700);
  await shot(p, "46-snapwars-map");
  await ctx.close();
}
writeFileSync(`${out}/${kind}.json`, JSON.stringify(rows, null, 1));
await browser.close();
