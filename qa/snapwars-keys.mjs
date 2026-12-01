/**
 * SnapWars's keys, as someone fast uses them: how few presses each thing takes,
 * that no press is lost however quickly they come, that an order given is
 * sent as it was meant (on the run too), and said on the screen; and how soon
 * it is obeyed. Dev server with Stripe test keys: npm run qa:snapwars-keys
 */
import { chromium } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173", world = `mjkeys-${Date.now().toString(36)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
const key = await paidKey(base, "/snapwars");
await ctx.addInitScript((k) => { localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.snapwars.intro", "seen"); }, key);
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
const sf = (f, a) => p.evaluate(f, a);
await p.goto(`${base}/snapwars?world=${world}`); await p.waitForSelector("body.ready", { timeout: 60000 }); await p.click("#play-free");
await p.waitForFunction(() => window.snapfort.feature.why === "choose", null, { timeout: 15000 }); await p.keyboard.press("1");
await p.waitForFunction(() => window.snapfort.feature.slot >= 0, null, { timeout: 15000 }); await wait(900);
// Every order the page sends, as it goes.
await sf(() => { const s = window.snapfort; s.sent = []; const o = s.net.sendWorld.bind(s.net); s.net.sendWorld = (d) => { if (d.m !== "dev") s.sent.push({ ...d, t: performance.now() }); o(d); }; });
const me = await sf(() => { const q = window.snapfort.player.position; return [q.x, q.z]; });
const inX = -Math.sign(me[0]), inZ = -Math.sign(me[1]);
const dev = (d) => sf((d) => window.snapfort.net.sendWorld({ m: "dev", ...d }), d);
const at = (n) => [me[0] + inX * n, 0, me[1] + inZ * n];
await dev({ do: "spawn", kind: "trooper", n: 8, at: at(60) }); await dev({ do: "spawn", kind: "tank", n: 4, at: at(70) }); await dev({ do: "spawn", kind: "gunship", n: 3, at: at(80) });
await p.waitForFunction(() => { const f = window.snapfort.feature; return [...f.army.units.values()].filter((u) => u.owner === f.slot && u.kind !== "hauler").length === 15; }, null, { timeout: 10000 });
const home = async (yaw = 0.6, pitch = 0.18) => { await sf(([x, z, yaw, pitch]) => { const s = window.snapfort; s.player.teleport(x, 0.95, z); s.rig.yaw = yaw; s.rig.pitch = pitch; }, [me[0] + inX * 25, me[1] + inZ * 25, Math.atan2(inX, inZ) + yaw, pitch]); await wait(250); };
const take = () => sf(() => window.snapfort.sent.splice(0).filter((m) => m.m === "order"));
const sel = () => sf(() => { const f = window.snapfort.feature; const n = {}; for (const id of f.selected) { const k = f.army.units.get(id)?.kind; n[k] = (n[k] ?? 0) + 1; } return n; });
const total = async () => Object.values(await sel()).reduce((a, b) => a + b, 0);
const press = async (k, gap = 40) => { await p.keyboard.press(k); await wait(gap); };
const click = async (button = "left", gap = 90) => { await p.mouse.down({ button }); await wait(25); await p.mouse.up({ button }); await wait(gap); };
const said = () => sf(() => [document.getElementById("mj-said").textContent, document.getElementById("mj-said").className]);
const row = () => sf(() => [...document.querySelectorAll("#hotbar .slot")].map((s) => `${s.querySelector(".key").textContent}:${s.querySelector(".label").firstChild.textContent}${s.classList.contains("selected") ? "*" : ""}`));
const clear = async () => { await sf(() => window.snapfort.feature.run("desel")); await wait(60); };
const J = JSON.stringify;

// ── The army in one key ──────────────────────────────────────────────────
await home(); await press("r", 150);
check("R: the whole army, one key", (await total()) === 15, J(await sel()));
const r0 = await row();
check("…its kinds and the orders on the row at once, each with a key of its own", ["R:Everyone*", "T:Trooper", "K:Tank", "G:Gunship", "F:Attack", "X:Stop", "C:Hold", "V:Patrol"].every((t) => r0.includes(t)) && new Set((await row()).map((t) => t.split(":")[0])).size === (await row()).length, (await row()).join(" "));
check("…every order's key is under the left hand (beside W A S D)", (await row()).filter((t) => /Attack|Stop|Hold|Patrol|EMP|Unload/.test(t)).every((t) => "QWERASDFZXCVTG".includes(t[0])));
await press("k", 120);
check("then K: the Tanks only", J(await sel()) === J({ tank: 4 }), J(await sel()));
await press("g", 120);
check("then G: the gunships instead, straight from the Tanks", J(await sel()) === J({ gunship: 3 }), J(await sel()));
await p.keyboard.down("Shift"); await press("k", 60); await p.keyboard.up("Shift"); await wait(60);
check("Shift + K: the Tanks as well", J(await sel()) === J({ gunship: 3, tank: 4 }) || J(await sel()) === J({ tank: 4, gunship: 3 }), J(await sel()));
await press("r", 100);
check("R: everyone again", (await total()) === 15);
await press("k", 60); await press("r", 100);
check("from one kind, R is everyone", (await total()) === 15, J(await sel()));
const around = [];
for (let i = 0; i < 4; i++) { await press("r", 100); around.push(Object.keys(await sel()).join("+")); }
check("R again and again: each kind in turn, and round to everyone", around.slice(0, 3).join() === "trooper,tank,gunship" && around[3].split("+").length === 3, around.join(" → "));
await clear(); await press("Backquote", 120);
check("` does the same, for whoever is used to it", (await total()) === 15);

// ── How few presses ──────────────────────────────────────────────────────
await clear(); await home(); await take();
await press("r", 0); await click("right");
let sent = await take();
check("the whole army sent somewhere: R, right click (2)", sent.length === 1 && sent[0].k === "move" && sent[0].ids.length === 15 && sent[0].q === false, J(sent.map((s) => [s.k, s.ids.length])));
check("…and it says so under the crosshair", /Move · 15/.test((await said())[0]) && (await said())[1] === "go", J(await said()));
await clear(); await press("r", 0); await press("f", 0); await click();
sent = await take();
check("the whole army to attack somewhere: R, F, click (3)", sent.length === 1 && sent[0].k === "amove" && sent[0].ids.length === 15, J(sent.map((s) => [s.k, s.ids.length])));
check("…said in red", /Attack · 15/.test((await said())[0]) && (await said())[1] === "attack", J(await said()));
await wait(350); await clear(); await press("r", 0); await press("k", 0); await press("f", 0); await click("right");
sent = await take();
check("only the Tanks to attack: R, K, F, click, and the right button does as well as the left", sent.length === 1 && sent[0].k === "amove" && sent[0].ids.length === 4, J(sent.map((s) => [s.k, s.ids.length])));
await clear(); await press("r", 0); await press("c", 80);
sent = await take();
check("hold: R, C (and H still)", sent.length === 1 && sent[0].k === "hold"); await press("h", 80);
check("…H", (await take())[0]?.k === "hold"); await press("x", 80);
check("stop: X", (await take())[0]?.k === "stop"); await press("p", 80);
check("P is Patrol still", (await sf(() => window.snapfort.feature.mode?.what)) === "patrol"); await press("Backspace", 80);

// ── Meant is sent ────────────────────────────────────────────────────────
await home(); await take();
await p.keyboard.down("Shift"); await p.keyboard.down("w"); await wait(200); await click("right"); sent = await take();
check("running (Shift and W), a right click is an order now, not one to wait its turn", sent.length === 1 && sent[0].q === false, J(sent.map((s) => s.q)));
await press("f", 30); await click(); sent = await take();
check("…so is an attack, and it is not kept in hand", sent.length === 1 && sent[0].q === false && (await sf(() => window.snapfort.feature.mode)) === null);
await p.keyboard.up("w"); await p.keyboard.up("Shift"); await home(); await wait(350);
await p.keyboard.down("Shift"); await wait(40); await click("right"); await p.keyboard.up("Shift"); sent = await take();
check("standing still, Shift + right click waits its turn, and says so", sent.length === 1 && sent[0].q === true && /^Then Move/.test((await said())[0]), J(await said()));
await press("r", 60); await press("k", 60); await p.keyboard.down("Shift"); await press("2", 60); await p.keyboard.up("Shift");
await press("r", 60); await p.keyboard.down("Shift"); await p.keyboard.down("w"); await wait(80); await press("2", 80); await p.keyboard.up("w"); await p.keyboard.up("Shift");
check("Shift + 2 standing saves a group; on the run it brings it back, and does not write over it", J(await sel()) === J({ tank: 4 }), J(await sel()));
await home(); await press("r", 60); await take();
await sf(() => { window.snapfort.rig.pitch = -0.15; }); await wait(150); await press("f", 30); await click(); sent = await take();
check("aimed at the sky: nothing is sent, it says why, and the order stays in hand", sent.length === 0 && (await said())[1] === "no" && (await sf(() => window.snapfort.feature.mode?.what)) === "amove", J(await said()));
await sf(() => { window.snapfort.rig.pitch = 0.18; }); await wait(150); await click(); sent = await take();
check("…so the next click on the ground gives it", sent.length === 1 && sent[0].k === "amove" && (await total()) === 15);
await click("left", 20);
check("a double click gives one order, and the army stays selected", (await take()).length === 0 && (await total()) === 15);
await wait(400); await click(); await wait(100);
check("a click on open ground does not lose the army", (await total()) === 15);
await press("Backspace", 80);
check("…Backspace lets go of it", (await total()) === 0);
check("the order in hand is shown by the crosshair", await (async () => { await press("r", 40); await press("f", 120); const t = await sf(() => [document.getElementById("mj-armed").hidden, document.getElementById("mj-armed").textContent]); await press("Backspace", 120); return t[0] === false && t[1] === "Attack" && (await sf(() => document.getElementById("mj-armed").hidden)); })());

// ── As fast as fingers go ────────────────────────────────────────────────
await home(); await take();
let want = 0, got = 0;
for (const gap of [0, 8, 20]) for (let i = 0; i < 25; i++) {
  await sf((y) => { window.snapfort.rig.yaw = y; }, Math.atan2(inX, inZ) + (i % 5) * 0.2);
  const how = i % 3;
  await p.keyboard.press("r"); if (gap) await wait(gap);
  if (how === 0) { await p.mouse.down({ button: "right" }); await p.mouse.up({ button: "right" }); }
  else { await p.keyboard.press("f"); if (gap) await wait(gap); await p.mouse.down(); await p.mouse.up(); }
  want++; await wait(gap);
  await sf(() => window.snapfort.feature.run("desel"));
}
await wait(200); sent = await take(); got = sent.length;
check("75 orders as fast as keys can be sent (R and a click; R, F and a click): every one sent, none lost", got === want, `${got} of ${want}`);

// ── In a building's menus ────────────────────────────────────────────────
await dev({ do: "rich" }); await clear(); await press("b", 80); await press("r", 120);
check("in the build menu R is the Relay mast", (await sf(() => window.snapfort.feature.mode?.kind)) === "relay"); await press("r", 120);
check("…and while placing it, R is the army", (await sf(() => window.snapfort.feature.mode)) === null && (await total()) === 15); await clear();
await press("F3", 120);
check("a ramp in hand: R turns it, as everywhere", (await press("r", 120), (await total()) === 0 && /turned/i.test(await p.textContent("#toast")))); await press("F3", 100);

// ── Making units ─────────────────────────────────────────────────────────
const works = () => sf(() => { const f = window.snapfort.feature; const n = {}; for (const id of f.selectedBuildings) { const b = f.army.buildings.get(id); const k = f.army.buildings.get(id) ? b.kind : "?"; n[k] = (n[k] ?? 0) + 1; } return n; });
const queues = () => sf(() => { const f = window.snapfort.feature; return [...f.army.buildings.values()].filter((b) => b.o === f.slot && b.kind === "foundry").map((b) => b.q.length).sort(); });
const makes = () => sf(() => window.snapfort.sent.splice(0).filter((m) => m.m === "make" || m.m === "cancel"));
// Three Foundries and two Skyports by the Core, put down by their keys.
await dev({ do: "rich" }); await clear();
let spot = 0;
const count = (k) => sf((k) => { const f = window.snapfort.feature; return [...f.army.buildings.values()].filter((b) => b.o === f.slot && b.kind === k).length; }, k);
for (const [kind, want] of [["foundry", 3], ["relay", 5], ["skyport", 2], ["armory", 1], ["titanbay", 2]]) {
  for (let tries = 0; tries < 90 && (await count(kind)) < want; tries++) {
    const turn = spot * 0.7, r = 30 + (spot % 6) * 6; spot++;
    await sf(([x, z]) => window.snapfort.player.teleport(x, 0.95, z), [me[0] + Math.sin(turn) * (r - 14), me[1] + Math.cos(turn) * (r - 14)]); await wait(220);
    await sf(([kind, x, z]) => window.snapfort.net.sendWorld({ m: "build", kind, x, z }), [kind, Math.round((me[0] + Math.sin(turn) * r) / 5), Math.round((me[1] + Math.cos(turn) * r) / 5)]);
    await wait(320);
  }
}
check("(three Foundries, masts for supply, two Skyports and two Titan bays stand)", (await count("foundry")) === 3 && (await count("skyport")) === 2 && (await count("titanbay")) === 2, `${await count("foundry")} ${await count("relay")} ${await count("skyport")}`);
await dev({ do: "rich" }); await wait(300); await clear(); await press("q", 150);
check("Q, nothing in hand: every Foundry", J(await works()) === J({ foundry: 3 }), J(await works()));
check("…what they make is on the row, and the next kind on Q", (await row()).some((t) => t === "T:Trooper") && (await row()).some((t) => t === "Q:Skyports"), (await row()).join(" "));
await makes(); for (let i = 0; i < 6; i++) await press("t", 60); await wait(400);
let q = await queues();
check("T six times: six Troopers, two at each of three Foundries (one a press, at whichever is done soonest)", q.reduce((a, b) => a + b, 0) === 6 && q.join() === "2,2,2", q.join());
check("…all of them shown", (await p.textContent("#world-panel")).includes("6 on the way"), await p.textContent("#world-panel"));
await press("x", 400); q = await queues();
check("X takes off the last one ordered, and no other", q.reduce((a, b) => a + b, 0) === 5, q.join());
await home(); await press("q", 100); for (let i = 0; i < 6 && !(await works()).foundry; i++) await press("q", 100);
await p.keyboard.down("Shift"); await press("t", 300); await p.keyboard.up("Shift"); q = await queues();
check("Shift + T: five more, shared out", q.reduce((a, b) => a + b, 0) === 10 && Math.max(...q) - Math.min(...q) <= 1, q.join());
await press("q", 120);
check("Q again: every Skyport", J(await works()) === J({ skyport: 2 }), J(await works())); await press("q", 120);
check("…then every Titan bay", J(await works()) === J({ titanbay: 2 }) && (await row()).some((t) => /Titan walker/.test(t)), J(await works())); await press("q", 120);
check("…then the Cores", J(await works()) === J({ core: 1 }), J(await works())); await press("q", 120);
check("…the Armory", J(await works()) === J({ armory: 1 }), J(await works())); await press("q", 120);
check("…and round to the Foundries", J(await works()) === J({ foundry: 3 }), J(await works()));
await press("r", 120);
check("R from there: the army", (await total()) >= 15 && Object.keys(await works()).length === 0); await press("q", 120);
check("Q from the army: the Foundries (R and Q go to and fro)", J(await works()) === J({ foundry: 3 }) && (await total()) === 0, J(await works()));
await clear(); await sf(() => window.snapfort.sent.splice(0));

// ── Obeyed ───────────────────────────────────────────────────────────────
await home(); await press("r", 200); await take();
const times = [];
for (let i = 0; i < 14; i++) {
  await sf((y) => { window.snapfort.rig.yaw = y; }, Math.atan2(inX, inZ) + (i % 2 ? 0.9 : -0.9)); await wait(1800);
  await sf(() => { const f = window.snapfort.feature, a = f.army; const was = [...a.units.values()].filter((u) => f.selected.has(u.id)).map((u) => [u.id, u.h]); const t0 = performance.now(); window.__first = window.__all = 0; const go = () => { let n = 0; for (const [id, h] of was) { const u = a.units.get(id); if (u && Math.abs(Math.atan2(Math.sin(u.h - h), Math.cos(u.h - h))) > 0.15) n++; } if (!window.__first && n) window.__first = performance.now(); if (!window.__all && n >= was.length * 0.9) window.__all = performance.now(); if (performance.now() - t0 < 1700) requestAnimationFrame(go); }; requestAnimationFrame(go); });
  await p.mouse.down({ button: "right" }); await p.mouse.up({ button: "right" }); await wait(1700);
  const m = (await take())[0], r = await sf(() => [window.__first, window.__all]);
  if (m && r[0]) times.push([r[0] - m.t, r[1] ? r[1] - m.t : 9999]);
}
const mid = (i) => Math.round([...times].map((t) => t[i]).sort((a, b) => a - b)[Math.floor(times.length / 2)]);
check("an order is obeyed at once: the first unit turns within a quarter of a second, and the army with it", times.length >= 10 && mid(0) < 250 && mid(1) < 600, `first ${mid(0)} ms, nine in ten ${mid(1)} ms (middle of ${times.length})`);

// ── Every kind there is, on the smallest screen ───────────────────────────
await p.setViewportSize({ width: 1024, height: 600 });
for (const k of ["scout", "artillery", "missile", "transport", "emp", "titan"]) await dev({ do: "spawn", kind: k, n: 1, at: at(60) });
await p.waitForFunction(() => new Set([...window.snapfort.feature.army.units.values()].filter((u) => u.owner === window.snapfort.feature.slot && u.kind !== "hauler").map((u) => u.kind)).size === 9, null, { timeout: 10000 });
await clear(); await press("r", 400);
const fit = await sf(() => { const r = document.getElementById("hotbar").getBoundingClientRect(), c = document.getElementById("chat-chip").getBoundingClientRect(); return { left: r.left, right: r.right, w: innerWidth, n: document.querySelectorAll("#hotbar .slot").length, cut: [...document.querySelectorAll("#hotbar .slot .label")].filter((l) => l.scrollWidth > l.clientWidth + 14).length, chat: c.width > 0 && c.right > r.left && c.bottom > r.top }; });
check("all nine kinds and every order fit a 1024-wide screen, each with a key of its own", fit.left >= 0 && fit.right <= fit.w && !fit.chat && new Set((await row()).map((t) => t.split(":")[0])).size === (await row()).length, `${J(fit)} ${(await row()).join(" ")}`);
await p.screenshot({ path: "qa/shots/snapwars-keys-row.png" });

check("no errors on the page", errors.length === 0, errors.join(" | "));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
