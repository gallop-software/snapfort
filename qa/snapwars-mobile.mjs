/**
 * SnapWars on phones and tablets: its own controls (the bank, the map, the row
 * with its menus, the line of what is selected, and the five buttons by the
 * right thumb) fit every screen with nothing covering anything else, and a
 * general can do everything by touch: select, order a unit made, put a
 * building down, pick the army, send it.
 * Needs the Gallop dev server with Stripe test keys in .dev.vars.
 * Run: npm run qa:snapwars-mobile
 */
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const world = `mojm-${Date.now().toString(36)}`;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = await paidKey(base, "/snapwars");

/** What did not fit while each page was choosing its army. */
const choosing = [];
async function open(device, n) {
  const ctx = await browser.newContext({ ...device });
  await ctx.addInitScript((k) => { localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, key);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  p.on("console", (m) => m.type() === "error" && !m.text().includes("WebSocket") && errors.push(m.text().slice(0, 200)));
  await p.goto(`${base}/snapwars?world=${world}${n}`);
  await p.waitForSelector("body.ready", { timeout: 30000 });
  await p.tap("#play-free");
  // Arriving: the seven armies there are to choose from (the computer's is not), as tiles along the top. A tap on one serves it.
  await p.waitForFunction(() => window.snapfort.feature.why === "choose" && document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length === 7, null, { timeout: 15000 });
  await wait(300);
  choosing.push(await layoutProblems(p));
  await p.tap('#hotbar .slot[data-id="serve:0"]');
  await p.waitForFunction(() => window.snapfort.feature.slot >= 0 && window.snapfort.feature.army.units.size >= 4, null, { timeout: 15000 });
  // (For the checks: this army as a war begins it.)
  const old = await p.evaluate(() => [...window.snapfort.feature.army.buildings.keys()]);
  await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "fresh" }));
  await p.waitForFunction((old) => { const f = window.snapfort.feature; const mine = [...f.army.buildings.values()].filter((b) => b.o === f.slot); return mine.length === 1 && !old.includes(mine[0].i) && [...f.army.units.values()].filter((u) => u.owner === f.slot).length === 4; }, old, { timeout: 15000 });
  await wait(600);
  return { p, ctx };
}
const frames = (p, n = 3) => p.evaluate((n) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const until = async (p, fn, arg, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await p.evaluate(fn, arg); if (v || Date.now() > end) return v; await wait(120); } };
async function aim(p, spot) {
  for (let i = 0; i < 4; i++) {
    await frames(p, 3);
    await p.evaluate(([x, y, z]) => { const s = window.snapfort, c = s.rig.pivot; const dx = x - c.x, dy = y - c.y, dz = z - c.z; s.rig.yaw = Math.atan2(dx, dz); s.rig.pitch = Math.atan2(-dy, Math.hypot(dx, dz)); }, spot);
  }
  await frames(p, 3);
}

/** Everything shown that goes off the screen, and shown controls that overlap. */
const layoutProblems = (p) => p.evaluate(() => {
  const W = innerWidth, H = innerHeight, problems = [];
  const shown = (el) => { if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0 && (el.closest("[hidden]") === null || s.display === "flex" && /^t-(players|ping)$/.test(el.id)); };
  for (const el of document.querySelectorAll("#hud *, #touch *")) {
    if (!shown(el) || el.closest("#toast, #banner, #joy-base, #mj-notes")) continue;
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1) problems.push(`${el.id || el.dataset.id || el.className || el.tagName} off screen (${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)})`);
  }
  const ids = ["hotbar-wrap", "online", "t-chat", "t-ping", "t-players", "t-settings", "t-jump", "t-place", "t-remove", "t-edit", "t-turn", "t-board", "joy-rest", "mj-bank", "mj-status", "mj-map", "world-panel"];
  const boxes = [...ids.map((id) => [id, document.getElementById(id)]), ["the big button", document.querySelector("#mj-touch button")]].filter(([, el]) => shown(el)).map(([id, el]) => [id, el.getBoundingClientRect()]);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, ra] = boxes[i], [b, rb] = boxes[j];
    if (ra.left < rb.right - 1 && rb.left < ra.right - 1 && ra.top < rb.bottom - 1 && rb.top < ra.bottom - 1) problems.push(`${a} overlaps ${b}`);
  }
  if (document.documentElement.scrollWidth > W + 1) problems.push(`page is ${document.documentElement.scrollWidth}px wide`);
  return problems;
});

// ── 1. Fit on many screens, in every state the row has ───────────────────
const screens = ["iPhone 13 landscape", "iPhone SE landscape", "iPhone 14 Pro Max landscape", "Pixel 5 landscape", "Galaxy S9+ landscape", "iPad Mini landscape", "iPad Pro 11 landscape"];
let n = 0;
for (const name of screens) {
  const device = devices[name];
  if (!device) { check(`(${name} is known to the browser)`, false); continue; }
  const { p, ctx } = await open(device, n++);
  check(`${name}: it is a phone or tablet to the game, playing`, await p.evaluate(() => document.body.classList.contains("touch") && document.body.classList.contains("playing")));
  const states = [];
  // (As it is with company: the count of players and Ping there all along.)
  await p.addStyleTag({ content: "#t-players[hidden], #t-ping[hidden] { display: flex !important; }" });
  states.push(["choosing an army", choosing[choosing.length - 1]]);
  states.push(["nothing selected", await layoutProblems(p)]);
  check(`${name}: there is no material button (one material), and the bank is on screen`, await p.evaluate(() => !document.getElementById("t-material") && /Lithium/.test(document.getElementById("mj-bank").textContent) && document.getElementById("mj-bank").getBoundingClientRect().width > 50));
  await p.evaluate(() => window.snapfort.feature.run("menu:0"));
  await wait(700);
  states.push(["the build menu", await layoutProblems(p)]);
  const most = await p.evaluate(() => document.querySelectorAll("#hotbar .slot").length);
  check(`${name}: the build menu's eight tiles fit across the top`, most === 8 && await p.evaluate(() => { const b = document.getElementById("hotbar").getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), `${most} tiles`);
  // (Troopers: Haulers are never selected.)
  await p.evaluate(() => { const s = window.snapfort, f = s.feature, at = s.player.position; s.net.sendWorld({ m: "dev", do: "spawn", kind: "trooper", n: 3, slot: f.slot, at: [at.x + 6, 0, at.z + 6] }); });
  await until(p, () => { const f = window.snapfort.feature; return [...f.army.units.values()].some((u) => u.kind === "trooper" && u.owner === f.slot) ? true : null; });
  await p.evaluate(() => { const f = window.snapfort.feature; const mine = () => [...f.army.units.values()].filter((u) => u.owner === f.slot && u.kind !== "hauler"); f.run("desel"); for (const u of mine()) f.selected.add(u.id); f.run("o:move"); f.run("desel"); for (const u of mine()) f.selected.add(u.id); });
  await wait(700);
  states.push(["Troopers selected", await layoutProblems(p)]);
  await p.evaluate(() => { const f = window.snapfort.feature; f.run("desel"); f.selectedBuildings.add([...f.army.buildings.keys()][0]); });
  await wait(700);
  states.push(["the Core selected", await layoutProblems(p)]);
  await p.evaluate(() => { const f = window.snapfort.feature; f.run("desel"); f.run("menu:army"); });
  await wait(700);
  states.push(["Change army", await layoutProblems(p)]);
  await p.evaluate(() => window.snapfort.feature.run("b:foundry"));
  await wait(700);
  states.push(["placing a building", await layoutProblems(p)]);
  check(`${name}: the row's tiles are all on the screen, none under another`, await p.evaluate(() => { const r = [...document.querySelectorAll("#hotbar .slot")].map((x) => x.getBoundingClientRect()); return r.length >= 2 && r.every((b, i) => b.width > 20 && b.left >= 0 && b.right <= innerWidth && (i === 0 || b.left >= r[i - 1].right - 1)); }));
  const bad = states.filter(([, list]) => list.length > 0);
  check(`${name}: everything fits, nothing covers anything else`, bad.length === 0, bad.map(([s, list]) => `${s}: ${list.slice(0, 3).join("; ")}`).join(" | "));
  if (name === "iPhone 13 landscape") await p.screenshot({ path: "qa/shots/snapwars-phone.png" });
  await ctx.close();
}

// ── 2. Playing by touch, on an iPhone held sideways ──────────────────────
const { p, ctx } = await open(devices["iPhone 13 landscape"], "play");
const core = await p.evaluate(() => { const b = [...window.snapfort.feature.army.buildings.values()][0]; return { id: b.i, x: (b.x + 1.5) * 5, z: (b.z + 1.5) * 5 }; });
await aim(p, [core.x, 3, core.z]);
/** Where a spot of the world is on the screen. */
const onScreen = (spot) => p.evaluate(([X, Y, Z]) => { const s = window.snapfort, c = s.rig.camera, e = c.globalPosition, f = s.rig.forward; const d = { x: X - e.x, y: Y - e.y, z: Z - e.z }; const r = { x: Math.cos(s.rig.yaw), z: -Math.sin(s.rig.yaw) }; const u = { x: f.y * r.z, y: f.z * r.x - f.x * r.z, z: -f.y * r.x }; const along = d.x * f.x + d.y * f.y + d.z * f.z, k = Math.tan(c.fov / 2) * along; return [innerWidth * (0.5 + (d.x * r.x + d.z * r.z) / (2 * k * (innerWidth / innerHeight))), innerHeight * (0.5 - (d.x * u.x + d.y * u.y + d.z * u.z) / (2 * k))]; }, spot);
const tapSpot = async (spot) => { const [x, y] = await onScreen(spot); await p.touchscreen.tap(x, y); await frames(p, 3); return [Math.round(x), Math.round(y)]; };
// (The crosshair beside the Core, not on it: what is tapped is what counts.)
await p.evaluate(() => { window.snapfort.rig.yaw += 0.12; }); await frames(p, 4);
await tapSpot([core.x, 3, core.z]);
check("a tap on the Core, off the crosshair, selects it", await until(p, (id) => window.snapfort.feature.selectedBuildings.has(id), core.id));
await until(p, () => window.snapfort.feature.bank.l >= 50, null, 20000);
await frames(p, 30);
await p.tap('#hotbar .slot[data-id="make:hauler"]');
check("a tap on the row's Hauler tile orders one", await until(p, (id) => window.snapfort.feature.army.buildings.get(id).q.length === 1, core.id));
await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "rich" }));
await until(p, () => window.snapfort.feature.bank.l > 10000);
await p.tap('#hotbar .slot[data-id="back"]'); await wait(400);
check("Done lets go of it", await p.evaluate(() => window.snapfort.feature.selectedBuildings.size === 0));
await p.tap('#hotbar .slot[data-tool="build"]');
await frames(p, 4);
await wait(600);
check("Build, on the row, opens the build menu on the row", await p.evaluate(() => !!document.querySelector('#hotbar .slot[data-id="b:foundry"]')));
await p.tap('#hotbar .slot[data-id="b:foundry"]');
await frames(p, 4);
check("picking a building turns the big button into Put here", await p.evaluate(() => document.querySelector("#mj-touch button").textContent === "Put here"));
const site = [core.x - Math.sign(core.x || 1) * 30, core.z - Math.sign(core.z || 1) * 30];
await p.evaluate(([x, z]) => window.snapfort.player.teleport(x, 0.95, z), [site[0] + Math.sign(core.x || 1) * 14, site[1] + Math.sign(core.z || 1) * 14]);
await aim(p, [site[0], 0, site[1]]);
await p.tap('[data-id="t-go"]');
check("Put here puts the Foundry down", await until(p, () => [...window.snapfort.feature.army.buildings.values()].some((b) => b.kind === "foundry")));
// An army, picked with one button and sent with another.
await p.evaluate(([x, z]) => window.snapfort.net.sendWorld({ m: "dev", do: "spawn", kind: "trooper", n: 8, at: [x, 0, z] }), [site[0] - Math.sign(core.x || 1) * 30, site[1]]);
await until(p, () => [...window.snapfort.feature.army.units.values()].filter((u) => u.kind === "trooper").length >= 8);
await p.tap('[data-id="t-army"]');
check("Army picks every fighting unit", await until(p, () => window.snapfort.feature.selected.size === 8));
await wait(600);
check("the row shows their orders as tiles to tap, and what is selected is said under the bank", await p.evaluate(() => ["o:move", "o:amove", "o:stop", "o:hold"].every((id) => document.querySelector(`#hotbar .slot[data-id="${id}"]`)) && /8 selected/.test(document.getElementById("mj-status").textContent)));
const from = await p.evaluate(() => { const f = window.snapfort.feature; const us = [...f.army.units.values()].filter((u) => f.selected.has(u.id)); return [us.reduce((s, u) => s + u.x, 0) / us.length, us.reduce((s, u) => s + u.z, 0) / us.length]; });
const dest = [from[0], from[1] - Math.sign(core.z || 1) * 30];
await p.evaluate(([x, z]) => window.snapfort.player.teleport(x, 0.95, z), [from[0] + 12, from[1] + Math.sign(core.z || 1) * 14]);
await aim(p, [dest[0], 0, dest[1]]);
await p.evaluate(() => { window.snapfort.rig.yaw += 0.1; }); await frames(p, 4);
await tapSpot([dest[0], 0, dest[1]]);
const moved = await until(p, ([x, z]) => { const f = window.snapfort.feature; const us = [...f.army.units.values()].filter((u) => f.selected.has(u.id)); const cx = us.reduce((s, u) => s + u.x, 0) / us.length, cz = us.reduce((s, u) => s + u.z, 0) / us.length; return Math.hypot(cx - x, cz - z) < 10; }, dest, 12000);
check("a tap on the ground sends them there", moved === true);
await p.tap('#hotbar .slot[data-id="back"]');
check("Deselect lets go, and the pieces are back on the row", await until(p, () => window.snapfort.feature.selected.size === 0) && await until(p, () => [...document.querySelectorAll("#hotbar .slot .label")].some((l) => l.textContent === "Wall")));
await p.tap('#hotbar .slot[data-tool="select"]');
check("a tap on Select (on the row) opens the select menu", await until(p, () => window.snapfort.feature.mode?.k === "menu" && window.snapfort.feature.mode.page === "sel" ? true : null));
await p.tap('#hotbar .slot[data-id="back"]');
await p.tap("#mj-map");
check("a tap on the little map opens it big", await until(p, () => document.getElementById("mj").classList.contains("big")));
await p.tap('[data-id="t-map"]');
check("Close closes it", await until(p, () => !document.getElementById("mj").classList.contains("big")));
// One Trooper, tapped, then sent by tapping the big map.
await p.evaluate(() => { const f = window.snapfort.feature, u = [...f.army.units.values()].find((u) => u.kind === "trooper" && u.owner === f.slot); window.__u = u.id; window.snapfort.player.teleport(u.x, 0.95, u.z - 12); });
await frames(p, 6);
{ const u = await p.evaluate(() => { const u = window.snapfort.feature.army.units.get(window.__u); return [u.x, u.y + 0.9, u.z]; }); await aim(p, u); await p.evaluate(() => { window.snapfort.rig.yaw += 0.08; }); await frames(p, 4); await tapSpot(u); }
check("a tap on a Trooper selects it", await until(p, () => window.snapfort.feature.selected.size === 1 ? true : null));
await p.evaluate(() => { const u = window.snapfort.feature.army.units.get(window.__u); window.__from = [u.x, u.z]; });
await p.tap("#mj-map"); await wait(400);
await p.tap("#mj-map", { position: { x: 150, y: 150 } }); await wait(2500);
check("a tap on the big map sends it, and closes the map", await p.evaluate(() => { const u = window.snapfort.feature.army.units.get(window.__u); return !document.getElementById("mj").classList.contains("big") && Math.hypot(u.x - window.__from[0], u.z - window.__from[1]) > 3; }));
check("the walking joystick still works", await (async () => {
  const p0 = await p.evaluate(() => [window.snapfort.player.position.x, window.snapfort.player.position.z]);
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 120, y: 240, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 120, y: 180, id: 1 }] });
  await wait(700);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const p1 = await p.evaluate(() => [window.snapfort.player.position.x, window.snapfort.player.position.z]);
  return Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 2;
})());

// ── Make: round every kind of building that makes things, by the tile on the row ──
await p.evaluate(() => window.snapfort.feature.run("desel"));
await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "rich" }));
const countOf = (k) => p.evaluate((k) => { const f = window.snapfort.feature; return [...f.army.buildings.values()].filter((b) => b.o === f.slot && b.kind === k).length; }, k);
let spot = 0;
for (const [kind, want] of [["foundry", 2], ["relay", 4], ["armory", 1], ["skyport", 2], ["titanbay", 2]]) {
  for (let tries = 0; tries < 90 && (await countOf(kind)) < want; tries++) {
    const turn = spot * 0.7, r = 30 + (spot % 6) * 6; spot++;
    await p.evaluate(([x, z]) => window.snapfort.player.teleport(x, 0.95, z), [core.x + Math.sin(turn) * (r - 14), core.z + Math.cos(turn) * (r - 14)]); await wait(220);
    await p.evaluate(([kind, x, z]) => window.snapfort.net.sendWorld({ m: "build", kind, x, z }), [kind, Math.round((core.x + Math.sin(turn) * r) / 5), Math.round((core.z + Math.cos(turn) * r) / 5)]);
    await wait(320);
  }
}
await p.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "rich" })); await wait(700);
const picked = () => p.evaluate(() => { const f = window.snapfort.feature, n = {}; for (const id of f.selectedBuildings) { const k = f.army.buildings.get(id)?.kind ?? "?"; n[k] = (n[k] ?? 0) + 1; } return JSON.stringify(n); });
const rowFits = () => p.evaluate(() => { const r = [...document.querySelectorAll("#hotbar .slot")].map((x) => x.getBoundingClientRect()); return r.every((b, i) => b.left >= 0 && b.right <= innerWidth && b.width >= 34 && r.every((c, j) => i === j || c.right <= b.left + 1 || b.right <= c.left + 1)); });
await p.tap('#hotbar .slot[data-tool="works"]'); await wait(700);
check("Make, on a phone: every Foundry, and the next kind on the row", (await picked()) === '{"foundry":2}' && (await p.textContent('#hotbar .slot[data-id="works"]')).includes("Skyports"), `${await picked()} ${await p.textContent("#hotbar")}`);
check("…all of the row fits", await rowFits());
const round = [];
for (let i = 0; i < 5; i++) { await p.tap('#hotbar .slot[data-id="works"]'); await wait(700); round.push(await picked()); if (round.at(-1).includes("titanbay")) { check("…every Titan bay: a Titan walker to make", !!(await p.$('#hotbar .slot[data-id="make:titan"]')) && (await rowFits())); await p.screenshot({ path: "qa/shots/snapwars-phone-titans.png" }); } }
check("…the tile goes on to every Skyport, every Titan bay, the Core, the Armory, and round", round.join(" ") === '{"skyport":2} {"titanbay":2} {"core":1} {"armory":1} {"foundry":2}', round.join(" "));
for (let i = 0; i < 2; i++) { await p.tap('#hotbar .slot[data-id="works"]'); await wait(700); }
await p.tap('#hotbar .slot[data-id="make:titan"]'); await wait(700);
check("a tap makes a Titan walker from there", await until(p, () => { const f = window.snapfort.feature; return [...f.army.buildings.values()].some((b) => b.o === f.slot && b.kind === "titanbay" && b.q.length > 0); }));
await ctx.close();

check("no errors on any page", errors.length === 0, errors.slice(0, 4).join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
