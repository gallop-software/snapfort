/**
 * The game on a computer, as a player with a keyboard meets it: nothing on
 * the screen that cannot be used now, the keys for what can (in the corner),
 * the row, the panels on every size of screen, and Enter and Esc in them.
 * Dev server running (with Stripe test keys in .dev.vars): npm run qa:desk
 */
import { chromium } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const key = await paidKey(base, "/moon");
const world = `desk-${Date.now().toString(36)}`;
async function open(path, { size = { width: 1280, height: 720 }, paid = true, tips = false } = {}) {
  const ctx = await browser.newContext({ viewport: size });
  await ctx.addInitScript(({ k, tips }) => { if (k) localStorage.setItem("snapfort.key", k); if (!tips) localStorage.setItem("snapfort.tips", "done"); localStorage.setItem("snapfort.snapwars.intro", "seen"); }, { k: paid ? key : null, tips });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  const url = new URL(path, base);
  url.searchParams.set("world", world);
  url.searchParams.set("testpay", "");
  await p.goto(url.toString());
  await p.waitForSelector("body.ready", { timeout: 60000 });
  await wait(700);
  return p;
}
const sf = (p, fn, a) => p.evaluate(fn, a);
const keys = (p) => sf(p, () => (document.getElementById("keys-now").hidden ? [] : [...document.querySelectorAll("#keys-now .now")].map((n) => `${n.querySelector("span").textContent}:${[...n.querySelectorAll("kbd")].map((k) => k.textContent).join("") || n.querySelector("svg").classList[1]}`)));
const stand = (p, x, y, z, yaw = 0, pitch = 0.1) => sf(p, ([x, y, z, yaw, pitch]) => { const s = window.snapfort; s.player.teleport(x, y, z); s.rig.yaw = yaw; s.rig.pitch = pitch; }, [x, y, z, yaw, pitch]);
const visible = (p, ...ids) => sf(p, (ids) => ids.filter((id) => { const e = document.getElementById(id); return e && e.getClientRects().length > 0; }), ids);
const put = (p, type, x, y, z, rot = 0) => sf(p, ([type, x, y, z, rot]) => { const s = window.snapfort; s.history.do({ kind: "place", piece: { type, x, y, z, rot, id: s.nextId(), material: "wood", edit: 0 } }); }, [type, x, y, z, rot]);
const has = (list, ...want) => want.every((w) => list.includes(w));
/** Nothing over the game covers anything else, or leaves the screen. */
const clash = (p) => sf(p, () => {
  const ids = ["hotbar", "keys-now", "tip", "chat-chip", "online", "world-panel", "crew", "visit-bar", "edit-hint", "chat-box", "mj-map", "mj-notes", "material", "hint"];
  const boxes = ids.map((id) => [id, document.getElementById(id)]).filter(([, e]) => e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && (e.id === "hint" || e.textContent.trim() || e.tagName === "CANVAS")).map(([id, e]) => [id, e.getBoundingClientRect()]);
  const bad = [];
  boxes.forEach(([id, r], i) => {
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) bad.push(`${id} off the screen`);
    for (const [other, q] of boxes.slice(i + 1)) if (r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 1 && q.top < r.bottom - 1) bad.push(`${id} on ${other}`);
  });
  return bad;
});
/** A panel fits: whole on the screen; the menu, as long as its worlds are, scrolls with its foot always in sight. */
const overlayFits = (p) => sf(p, () => { const o = document.getElementById("overlay"), panel = document.querySelector(".panel").getBoundingClientRect(), menu = !document.getElementById("view-menu").hidden, foot = document.getElementById("menu-links").getBoundingClientRect(); const sideways = panel.left >= -0.5 && panel.right <= innerWidth + 0.5 && o.scrollWidth <= o.clientWidth + 1; return sideways && (menu ? panel.top >= -0.5 && foot.top >= -0.5 && foot.bottom <= innerHeight + 0.5 : o.scrollHeight <= o.clientHeight + 1 && panel.top >= 0 && panel.bottom <= innerHeight); });

// ── The menu ─────────────────────────────────────────────────────────────
{
  const p = await open("/", { paid: false });
  check("home: nothing of a game lies behind it (row, count, chat)", (await visible(p, "hotbar", "online", "chat-chip", "keys-now", "toast")).length === 0, (await visible(p, "hotbar", "online", "chat-chip", "keys-now")).join());
  check("home: no world locked (all free), Earth first and New world after the public worlds, one line about SnapFort, and no Play button", (await sf(p, () => [...document.querySelectorAll(".world:not(.private) .badge")].filter((b) => b.getClientRects().length).length)) === 0 && (await sf(p, () => (() => { const all = [...document.querySelectorAll("#worlds > .world")].map((w) => w.dataset.place); return all.slice(0, 5).join() === "earth,moon,mars,snapwars,new"; })())) && (await p.textContent("#world-line")).length > 10 && !(await p.isVisible("#play-free")));
  const own = await p.textContent("#world-line");
  await p.hover('.world[data-env="mars"]');
  const mars = await p.textContent("#world-line");
  await p.mouse.move(5, 5);
  check("…pointing at another world tells about that one, then back", mars !== own && (await p.textContent("#world-line")) === own, mars);
  await p.click("#open-controls"); await p.keyboard.press("Escape"); await wait(150);
  const c = await p.isVisible("#view-menu");
  await p.click("#open-settings"); await p.keyboard.press("Escape"); await wait(150);
  const s = await p.isVisible("#view-menu");
  check("Esc goes back from How to play and from Settings", c && s);
  await p.click("#open-settings");
  check("Settings say which version this is", /^Version \S+/.test(await p.textContent("#view-settings .version")) && (await p.isVisible("#view-settings .version")) && (await overlayFits(p)), await p.textContent("#view-settings .version"));
  await p.focus("#player-name"); await p.keyboard.press("Escape"); await wait(100);
  check("…out of the name box first", (await p.isVisible("#view-settings #settings-back")) && (await sf(p, () => document.activeElement.id)) !== "player-name");
  await p.keyboard.press("Escape");
  await p.click('.world[data-place="earth"]'); await p.waitForSelector("body.ready", { timeout: 60000 }); await wait(900);
  check("one click on a world plays it", await sf(p, () => window.snapfort.input.locked && document.body.classList.contains("playing")));
  await sf(p, () => document.exitPointerLock()); await wait(600);
  check("Esc: Keep playing, Leave world and the settings, all in sight, and no list of worlds", (await p.isVisible("#resume")) && (await p.isVisible("#leave-world")) && (await p.isVisible("#settings")) && (await p.isVisible("#view-paused .version")) && !(await p.isVisible("#worlds .world")) && (await overlayFits(p)));
  // Players: twenty of them scroll with the whole panel, no box of their own, Back at the very bottom.
  await p.click("#paused-players"); await wait(400);
  await sf(p, () => { document.getElementById("players-list").innerHTML = Array.from({ length: 20 }, (_, i) => `<div class="player"><div class="who"><b>Player ${i}</b></div><div class="acts"><button type="button" class="small ghost">Report</button><button type="button" class="small ghost">Block</button></div></div>`).join(""); });
  await p.mouse.move(p.viewportSize().width / 2, p.viewportSize().height / 2); await p.mouse.wheel(0, 4000); await wait(400);
  const list = await sf(p, () => { const l = document.getElementById("players-list"), o = document.getElementById("overlay"), b = document.getElementById("players-back").getBoundingClientRect(), n = document.querySelector(".panel").getBoundingClientRect(); return { own: getComputedStyle(l).overflowY !== "visible" || l.scrollHeight > l.clientHeight + 1, top: o.scrollTop, last: l.getBoundingClientRect().bottom < b.top && n.bottom - b.bottom < 60, seen: b.bottom <= innerHeight }; });
  check("twenty players: the whole panel scrolls, no box inside it, Back at the very bottom", !list.own && list.top > 50 && list.last && list.seen, JSON.stringify(list));
  await p.screenshot({ path: "qa/shots/desk-players-many.png" });
  await p.click("#players-back"); await wait(400);
  await wait(1300);
  await p.keyboard.press("Enter"); await wait(700);
  check("…Enter goes back to playing", await sf(p, () => window.snapfort.input.locked));
  await p.context().close();
  const q = await open("/earth", { paid: false });
  await q.click("#world-here"); await wait(900);
  check("a world opened by its address: its card plays it, as on phones", await sf(q, () => window.snapfort.input.locked));
  await q.context().close();
}

// ── Building ─────────────────────────────────────────────────────────────
{
  const p = await open("/earth");
  await p.click("#play-free"); await wait(900);
  await stand(p, 2.5, 0.95, -6); await wait(400);
  check("on open ground with a wall in hand: only Build", JSON.stringify(await keys(p)) === JSON.stringify(["Build:left"]), (await keys(p)).join(" "));
  check("alone: no count of players", (await visible(p, "online")).length === 0);
  await p.keyboard.press("KeyX"); await wait(200);
  check("a ramp in hand: R turns it", has(await keys(p), "Turn:R", "Build:left"));
  await p.keyboard.press("KeyX"); await wait(200);
  check("nothing in hand: nothing to press", (await keys(p)).length === 0, (await keys(p)).join(" "));
  await p.keyboard.press("KeyZ"); await wait(100);
  for (let x = -1; x < 3; x++) await put(p, "wall", x, 0, 1);
  await wait(400);
  check("facing a wall: Door, Remove and Build, the main one last", JSON.stringify(await keys(p)) === JSON.stringify(["Door:G", "Remove:right", "Build:left"]), (await keys(p)).join(" "));
  await p.keyboard.press("KeyV"); await wait(200);
  check("Remove in hand: one red key, the mouse", (await keys(p)).includes("Remove:left") && !(await keys(p)).some((k) => k.startsWith("Build")) && (await sf(p, () => !!document.querySelector("#keys-now .remove"))), (await keys(p)).join(" "));
  await p.keyboard.press("KeyZ");
  await stand(p, 2.5, 0.95, 1, 0, 0.05); await wait(400);
  await p.keyboard.press("KeyG"); await wait(300);
  check("cutting a door: Reset, Cut, Done, and no row", JSON.stringify(await keys(p)) === JSON.stringify(["Reset:right", "Cut:left", "Done:G"]) && (await visible(p, "hotbar")).length === 0, (await keys(p)).join(" "));
  await p.keyboard.press("KeyG"); await wait(300);
  check("…done: the row is back", (await visible(p, "hotbar")).length === 1);
  const made = () => sf(p, () => [document.querySelector("#t-material .label").textContent, getComputedStyle(document.querySelector('.slot[data-tool="wall"] svg')).fill]);
  const wood = await made(); await p.keyboard.press("KeyT"); await wait(150); const brick = await made();
  check("the material is the last tile (T), and the pieces are drawn in it", wood[0] === "Wood" && brick[0] === "Brick" && wood[1] !== brick[1] && (await p.textContent("#t-material .key")) === "T", JSON.stringify([wood, brick]));
  check("…and says how high brick goes", (await p.textContent("#toast")).includes("storey 30"));
  await p.keyboard.press("Enter"); await wait(300);
  check("typing to chat: no keys for building, and nothing in the way", (await visible(p, "keys-now")).length === 0 && (await clash(p)).length === 0, (await clash(p)).join());
  await p.keyboard.press("Enter"); await wait(300);
  await put(p, "trebuchet", 4, 0, 0);
  await stand(p, 22.5, 0.95, -3); await wait(700);
  check("beside a trebuchet: H, big and yellow", (await p.textContent("#hint")).replace(/\s+/g, "") === "Hgetonthetrebuchet" && (await sf(p, () => document.getElementById("hint").classList.contains("go"))));
  await p.keyboard.press("KeyH"); await wait(900);
  check("on it: Get off, Zoom and Fire; the panel only says what it aims at", (await keys(p)).join() === "Get off:H,Zoom 1×:wheel,Fire:left" && !(await p.textContent("#crew")).includes("Click") && (await visible(p, "hotbar")).length === 0, (await keys(p)).join(" "));
  await p.mouse.wheel(0, 120); await wait(300);
  check("…the wheel zooms, and it says how much", !(await keys(p)).includes("Zoom 1×:wheel"), (await keys(p)).join(" "));
  await p.keyboard.press("KeyH"); await wait(500);
  // What has been done often enough needs no telling.
  await sf(p, () => { for (let i = 0; i < 12; i++) { window.snapfort.player.teleport(-40, 0.95, -60 - i * 6); } });
  await stand(p, 2.5, 0.95, -6); await wait(400);
  await p.keyboard.press("KeyX"); for (let i = 0; i < 12; i++) { await p.keyboard.press("KeyR"); await wait(40); }
  await wait(200);
  check("a key used ten times is known, and goes (Turn); the others stay", !(await keys(p)).some((k) => /Turn/.test(k)) && (await keys(p)).some((k) => /Build/.test(k)), (await keys(p)).join(" "));
  // Company.
  const q = await open("/earth");
  await wait(800);
  check("with company: a person and how many", (await visible(p, "online")).length === 1 && (await p.textContent("#online b")) === "2");
  await q.context().close(); await p.context().close();
}

// ── Riding ───────────────────────────────────────────────────────────────
{
  const p = await open("/moon"); await p.click("#play-free"); await wait(1200);
  await sf(p, () => { const r = window.snapfort.feature.rover.rovers.get(0); window.snapfort.player.teleport(r.pose[0] - 2.5, r.pose[1] + 0.95, r.pose[2]); }); await wait(900);
  check("by a rover: H drives it", /drive the rover/.test(await p.textContent("#hint")));
  await p.keyboard.press("KeyH"); await wait(1200);
  check("driving: how to drive and get off, nothing to build with, nothing over the view", (await keys(p)).join() === "Get off:H,Drive:WASD" && (await visible(p, "hotbar", "hint", "material")).length === 0, (await keys(p)).join(" "));
  await p.keyboard.press("KeyH"); await wait(700);
  check("…off again: the row is back", (await visible(p, "hotbar")).length === 1);
  await p.context().close();
  const m = await open("/mars?sol=0.3&air=0"); await m.click("#play-free"); await wait(1200);
  await sf(m, () => { const h = window.snapfort.feature.helicopter.helis.get(0); window.snapfort.player.teleport(h.pose[0] + 2.5, 0.95, h.pose[2]); }); await wait(900);
  await m.keyboard.press("KeyH"); await wait(1200);
  check("flying the helicopter: Get out, Fly, Down, Up; the panel in one line", (await keys(m)).join() === "Get out:H,Fly:WASD,Down:Shift,Up:Space" && (await sf(m, () => document.getElementById("world-panel").getBoundingClientRect().height)) < 50, `${(await keys(m)).join(" ")} | ${await m.textContent("#world-panel")}`);
  await m.keyboard.down("Space"); await wait(1500); await m.keyboard.up("Space");
  check("…and Space does go up", await sf(m, () => window.snapfort.feature.helicopter.helis.get(0).pose[1] > 1));
  await m.context().close();
}

// ── Visiting, and SnapWars ─────────────────────────────────────────────────
{
  const v = await open("/", { paid: false });
  await v.click(".world.new"); await wait(600);
  check("New world without the Full Game: the offer, its picture beside it, all in sight", (await v.isVisible("#unlock-buy")) && (await overlayFits(v)));
  await v.keyboard.press("Escape"); await wait(400);
  await v.click('.world[data-place="moon"]'); await v.waitForSelector("body.ready", { timeout: 60000 }); await wait(1200);
  check("on the Moon without a key: the row to build with, no visiting bar", (await visible(v, "visit-bar")).length === 0 && (await visible(v, "hotbar")).length === 1);
  await v.context().close();
  const p = await open("/snapwars"); await p.click("#play-free");
  await p.waitForFunction(() => document.querySelectorAll('#hotbar .slot[data-id^="serve:"]').length >= 7, null, { timeout: 15000 }); await wait(300);
  check("SnapWars: seven colours to pick, and a few words", (await p.locator('#hotbar .slot[data-id^="serve:"]').count()) === 7 && (await p.textContent("#world-panel")).split(" ").length <= 7, await p.textContent("#world-panel"));
  await p.keyboard.press("Digit1");
  await p.waitForFunction(() => window.snapfort.feature.slot >= 0 && window.snapfort.feature.army.units.size >= 4, null, { timeout: 15000 }); await wait(1500);
  check("the bank is over the map, in pictures; nothing covers anything", (await p.locator("#material .mj-bank svg").count()) === 3 && (await clash(p)).length === 0, (await clash(p)).join());
  await p.keyboard.press("KeyB"); await wait(600);
  check("the build menu: no keys in the corner (they are on the tiles), nothing covered", (await keys(p)).length === 0 && (await clash(p)).length === 0, `${(await keys(p)).join(" ")} ${(await clash(p)).join()}`);
  await sf(p, () => document.exitPointerLock()); await wait(600);
  await p.click("#paused-controls"); await wait(200);
  check("How to play tells SnapWars's own (send, build, the map), and nothing it has not got", /Send/.test(await p.textContent("#desk-help")) && /Map/.test(await p.textContent("#desk-help")) && !/Material|Doors/.test(await p.textContent("#desk-help")) && (await overlayFits(p)));
  await p.click(".all-keys summary"); await wait(200);
  const list = await sf(p, () => [...document.querySelectorAll(".keyrow")].filter((r) => [...r.children].some((c) => c.getClientRects().length)).map((r) => r.textContent).join("|"));
  check("…no keys listed for what nobody builds here (canopy, rail battery, material)", !/Canopy|Rail battery|Material/.test(list) && /Hold position/.test(list));
  check("…every line whole, the list scrolls, Back in sight", (await sf(p, () => [...document.querySelectorAll(".keyrow span")].every((s) => s.scrollWidth <= s.clientWidth + 1))) && (await p.isVisible("#controls-back")) && (await overlayFits(p)));
  await p.context().close();
}

{
  // SnapWars is free: Play goes straight to choosing a colour, with no key.
  const p = await open(`/snapwars`, { paid: false });
  await p.click("#play-free"); await wait(1500);
  check("SnapWars without a key: Play goes straight to choosing a colour", (await p.locator('#hotbar .slot[data-id^="serve:"]').count()) === 7 && (await sf(p, () => window.snapfort.feature.why === "choose" && window.snapfort.input.locked)));
  await p.context().close();
}

// ── Every size of screen ─────────────────────────────────────────────────
for (const [name, size] of Object.entries({ "small laptop": { width: 1024, height: 600 }, "MacBook": { width: 1440, height: 789 }, "big monitor": { width: 1920, height: 1000 }, "huge": { width: 2560, height: 1300 }, "a narrow window": { width: 900, height: 700 } })) {
  const bad = [];
  const h = await open("/", { size });
  if (!(await overlayFits(h)) || !(await sf(h, () => document.querySelector(".panel").getBoundingClientRect().width >= innerWidth - 20))) bad.push("home");
  await h.context().close();
  const p = await open("/mars?sol=0.3&air=0", { size });
  const see = async (what) => { if (!(await overlayFits(p))) bad.push(what); };
  await see("menu");
  await p.click("#open-settings"); await see("settings"); await p.click("#settings-back");
  await p.click("#open-controls"); await see("how to play"); await p.click(".all-keys summary"); await see("all keys"); await p.click(".all-keys summary"); await p.click("#controls-back");
  await p.click("#play-free"); await wait(900);
  await put(p, "wall", 0, 0, 1); await stand(p, 2.5, 0.95, -3); await p.keyboard.press("KeyX"); await wait(500);
  bad.push(...(await clash(p)));
  await p.keyboard.press("KeyG"); await wait(300); bad.push(...(await clash(p)).map((c) => `cutting: ${c}`)); await p.keyboard.press("KeyG");
  await p.keyboard.press("KeyN"); await wait(500); bad.push(...(await clash(p)).map((c) => `terraformer: ${c}`));
  await sf(p, () => document.exitPointerLock()); await wait(600); await see("paused");
  await sf(p, () => document.getElementById("store-more")?.click()); await see("paused, More");
  await p.context().close();
  const v = await open("/moon", { size, paid: false });
  if (!(await overlayFits(v))) bad.push("visitor's menu");
  await v.click("#play-free"); await wait(900); bad.push(...(await clash(v)));
  await v.keyboard.press("KeyU"); await wait(500); if (!(await overlayFits(v))) bad.push("unlock");
  await v.context().close();
  const t = await open("/earth", { size, tips: true, paid: false }); await t.click("#play-free"); await wait(900);
  if (!(await t.isVisible("#tip"))) bad.push("no tip"); bad.push(...(await clash(t)).map((c) => `tip: ${c}`));
  await t.context().close();
  check(`${name} (${size.width}×${size.height}): every panel fits whole, nothing covers anything`, bad.length === 0, bad.join(", "));
}

check("no page errors", errors.length === 0, errors.join(" | "));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
