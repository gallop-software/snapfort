/**
 * Nothing said on the screen lies over anything else there: every message at
 * once, over every box of every state, on computers and phones, short windows
 * too. Dev server with Stripe test keys: npm run qa:overlap
 */
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173", world = `lap-${Date.now().toString(36)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [], errors = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const key = await paidKey(base, "/snapwars");
const only = process.argv[2];

/** Everything that can be said at once, said (and kept there). `more`: boxes only some moments have. */
const sayAll = (p, more = []) => p.evaluate((more) => {
  const $ = (id) => document.getElementById(id), style = document.createElement("style");
  style.id = "say-all";
  style.textContent = `#mj-said, #mj-notes div { animation: none !important; } #toast.show { opacity: 1 !important; }`;
  // (Shown, whatever the game says of them every frame.)
  for (const id of more) { const e = $(id); if (!e) continue; e.removeAttribute("hidden"); Object.defineProperty(e, "hidden", { configurable: true, get: () => false, set: () => {} }); }
  document.head.append(style);
  const t = $("toast"); t.textContent = "Not enough lithium to make another of those"; t.classList.add("show");
  // (One message at a time: a long one, whichever box it is in.)
  const said = $("mj-said"); if (said) delete said.dataset.on;
  const notes = $("mj-notes");
  if (notes) { const n = document.body.classList.contains("touch") ? 1 : 2; notes.innerHTML = ""; for (let i = 0; i < n; i++) { const d = document.createElement("div"); d.className = "attack"; d.textContent = "Your Command Core is being attacked"; notes.append(d); } }
  const feed = $("chat-feed"); feed.innerHTML = "";
  for (const [c, s] of [["news", "Sunny Fox commands Red"], ["news", "Blue Bear joined"], ...Array.from({ length: 12 }, (_, i) => ["", i % 3 ? "On my way over there now" : "This is a message of exactly eighty characters, to see the whole of it on screen"])]) { const d = document.createElement("div"); d.className = `chat-line ${c}`; d.innerHTML = `<b>Sunny Fox</b><span>${s}</span>`; feed.append(d); }
  // (A flood of it, as the page itself would show it.)
  const chat = window.snapfort.chat, lines = [...feed.children].map((e) => ({ el: e, until: performance.now() + 1e6, by: "x", news: e.classList.contains("news") }));
  chat.lines.splice(0, chat.lines.length, ...lines); chat.fit();
  const online = $("online"); online.hidden = false; online.classList.remove("alone"); online.querySelector("b").textContent = "12";
  const net = $("net"); net.hidden = more.includes("world-panel") || more.includes("connected"); net.textContent = "Reconnecting…";
  if (more.includes("hint")) { $("hint").innerHTML = "<kbd>H</kbd><span class=say>get on the trebuchet</span>"; $("hint").classList.add("go"); }
  if (more.includes("crew")) $("crew").innerHTML = `<div class="status ok">46 m: the wall</div>`;
  if (more.includes("tip")) $("tip").innerHTML = `<kbd>W</kbd><span class="tip-text">Walk about</span>`;
  if (more.includes("world-panel")) $("world-panel").innerHTML = "<b>Rail gun</b> · charging 40 %<small>Space fires it</small>";
  if (more.includes("mj-armed")) { t.classList.remove("show"); $("mj-armed").textContent = "Attack: click where"; }
}, more);
const laps = (p) => p.evaluate(() => {
  const ids = ["hotbar", "keys-now", "tip", "chat-chip", "online", "world-panel", "crew", "visit-bar", "edit-hint", "chat-box", "chat-feed", "mj-map", "mj-notes", "mj-bank", "mj-status", "mj-armed", "mj-said", "mj-maphint", "material", "hint", "toast", "net", "crosshair", "t-chat", "t-ping", "t-players", "t-settings", "t-jump", "t-place", "t-remove", "t-edit", "t-turn", "t-board", "joy-rest"];
  const seen = (e) => e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && (e.textContent.trim() || e.querySelector("svg") || e.tagName === "CANVAS" || e.id === "crosshair" || e.id === "joy-rest");
  const boxes = [...ids.map((id) => [id, document.getElementById(id)]), ["army button", document.querySelector("#mj-touch button")]].filter(([, e]) => seen(e)).map(([id, e]) => [id, e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height);
  const bad = [];
  boxes.forEach(([id, r], i) => {
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push(`${id} off the screen`);
    for (const [other, q] of boxes.slice(i + 1)) if (!(id === "chat-feed" && other === "joy-rest") && r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 1 && q.top < r.bottom - 1) bad.push(`${id} on ${other} (${Math.round(Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top))} px)`);
  });
  // (What is said is whole: none of it cut off, and the newest of it there.)
  const lines = [...document.querySelectorAll(".chat-line")].filter((l) => l.getClientRects().length);
  for (const l of lines) if (l.scrollWidth > l.clientWidth + 1 || l.scrollHeight > l.clientHeight + 1) bad.push("a line of chat cut off");
  const feed = document.getElementById("chat-feed");
  if (feed.getClientRects().length && feed.lastElementChild.hidden) bad.push("the newest line hidden");
  return bad;
});
const until = async (p, fn, arg, ms = 12000) => { const end = Date.now() + ms; for (;;) { const v = await p.evaluate(fn, arg); if (v || Date.now() > end) return v; await wait(120); } };

const DESK = [[1288, 657], [1440, 900], [1024, 620], [1280, 560], [1280, 549], [1920, 1080]];
const PHONES = ["iPhone SE landscape", "Galaxy S9+ landscape", "iPhone 13 landscape", "iPad Mini landscape"];
const screens = [...DESK.map(([width, height]) => [`${width} × ${height}`, { viewport: { width, height } }, false]), ...PHONES.map((n) => [n, { ...devices[n] }, true])];

for (const [name, opts, touch] of screens) {
  if (only && !name.includes(only)) continue;
  const open = async (path, paid) => {
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript((k) => { if (k) localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.snapwars.intro", "seen"); localStorage.setItem("snapfort.tips", "done"); }, paid ? key : null);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
    await p.goto(`${base}${path}?world=${world}${screens.findIndex((x) => x[0] === name)}`); await p.waitForSelector("body.ready", { timeout: 60000 });
    await (touch ? p.tap("#play-free") : p.click("#play-free")); await wait(1200);
    return p;
  };
  const look = async (p, what, more = []) => {
    await sayAll(p, more); await wait(250);
    if (await p.isVisible("#overlay")) check(`${name}, ${what}: on the game, not its menu`, false);
    const bad = await laps(p);
    check(`${name}, ${what}: nothing on anything`, bad.length === 0, bad.join(", "));
    await p.screenshot({ path: `qa/shots/overlap-${name.replace(/\W+/g, "-")}-${what.replace(/\W+/g, "-")}.png` });
    await p.evaluate((more) => { document.getElementById("say-all").remove(); for (const id of more) { const e = document.getElementById(id); if (!e) continue; delete e.hidden; e.hidden = true; } document.getElementById("toast").classList.remove("show"); document.getElementById("net").hidden = true; }, more);
  };
  const chat = async (p, on) => { if (on) await (touch ? p.tap("#t-chat") : p.keyboard.press("Enter")); else await (touch ? p.tap("#chat-close") : p.keyboard.press("Escape")); await wait(400);
    // (Escape may pause the game too: back to it.)
    if (!on && (await p.isVisible("#resume"))) { await wait(1300); await (touch ? p.tap("#resume") : p.click("#resume")); await wait(700); }
  };

  const v = await open("/snapwars", false); await until(v, () => window.snapfort.feature.why === "bystander"); await wait(700);
  await look(v, "visiting SnapWars"); await v.context().close();

  const g = await open("/snapwars", true); await until(g, () => window.snapfort.feature.why === "choose"); await wait(500);
  await look(g, "choosing an army");
  await (touch ? g.tap('#hotbar .slot[data-id="serve:6"]') : g.keyboard.press("7")); await until(g, () => window.snapfort.feature.slot >= 0); await wait(900);
  await look(g, "a general");
  await g.evaluate(() => window.snapfort.net.sendWorld({ m: "dev", do: "rich" })); await wait(600);
  await until(g, () => { const f = window.snapfort.feature; return [...f.army.buildings.values()].some((b) => b.o === f.slot && b.kind === "core"); });
  await g.evaluate(() => { const f = window.snapfort.feature, a = f.army; a.selectedBuildings.add([...a.buildings.values()].find((b) => b.o === f.slot && b.kind === "core").i); for (let i = 0; i < 5; i++) f.run("make:hauler"); });
  await until(g, () => document.querySelectorAll(".mjq .q i").length >= 4); await wait(200);
  await look(g, "a Core making Haulers"); await look(g, "a Core, connected", ["connected"]);
  // One message at a time, the last thing said: an order, what there was to say of it, the next order.
  const heard = () => g.evaluate(() => ["toast", "mj-said", "mj-armed", "hint", "mj-notes"].slice(0, document.body.classList.contains("touch") ? 5 : 4).map((id) => document.getElementById(id)).filter((e) => e && e.getClientRects().length && +getComputedStyle(e).opacity > 0 && e.textContent).map((e) => e.textContent));
  if (touch) {
    const told = (m) => g.evaluate((m) => window.snapfort.feature.message(m), m);
    await wait(300); await told({ m: "note", text: "Your Core is being attacked", kind: "attack" }); await wait(300); const one = await heard();
    await told({ m: "no", text: "Not enough lithium" }); await wait(300); const two = await heard();
    await wait(1500); const back = await heard();
    await told({ m: "no", text: "Not enough lithium" }); await wait(100); await told({ m: "note", text: "Tank ready", kind: "ready" }); await wait(300); const three = await heard();
    check(`${name}: one message at a time, the last, and the note again`, JSON.stringify([one, two, back, three]) === JSON.stringify([["Your Core is being attacked"], ["Not enough lithium"], ["Your Core is being attacked"], ["Tank ready"]]), JSON.stringify([one, two, back, three]));
    await g.screenshot({ path: `qa/shots/overlap-${name.replace(/\W+/g, "-")}-one-message.png` });
  }
  if (!touch) {
    await wait(1500); await g.evaluate(() => window.snapfort.feature.run("make:hauler")); await wait(150); const one = await heard();
    await g.keyboard.press("Shift+5"); await wait(150); const two = await heard();
    await g.evaluate(() => window.snapfort.feature.run("make:hauler")); await wait(150); const three = await heard();
    check(`${name}: one message at a time, the last`, one.length === 1 && two.length === 1 && three.length === 1 && one[0] !== two[0] && two[0] !== three[0], JSON.stringify([one, two, three]));
    await g.screenshot({ path: `qa/shots/overlap-${name.replace(/\W+/g, "-")}-one-message.png` });
  }
  await g.evaluate(() => { const s = window.snapfort, q = s.player.position; for (const kind of ["trooper", "tank", "gunship"]) s.net.sendWorld({ m: "dev", do: "spawn", kind, n: 3, at: [q.x * 0.9, 0, q.z * 0.9] }); });
  await wait(1200); await g.evaluate(() => { window.snapfort.feature.run("desel"); window.snapfort.feature.run("army"); }); if (!touch) await g.keyboard.press("r"); await wait(500);
  await look(g, "the army"); await look(g, "the army, connected", ["connected"]);
  if (!touch) { await g.keyboard.press("f"); await wait(300); await look(g, "an order in hand", ["mj-armed"]); await g.keyboard.press("Backspace"); }
  await chat(g, true); await look(g, "general, chatting"); await chat(g, false);
  await g.evaluate(() => { window.snapfort.feature.run("desel"); window.snapfort.feature.run("menu:0"); }); await wait(400);
  await look(g, "the build menu"); await g.evaluate(() => window.snapfort.feature.run("menu:0"));
  await (touch ? g.tap("#mj-map") : g.keyboard.press("Tab")); await wait(400); await look(g, "the big map"); if (!touch) await g.keyboard.press("Tab");
  await g.context().close();

  const m = await open("/moon", true);
  await look(m, "the Moon"); await look(m, "the Moon, by a ride", ["hint"]); await look(m, "the Moon, a panel", ["world-panel"]);
  await chat(m, true); await look(m, "the Moon, chatting"); await chat(m, false); await m.context().close();
  const mv = await open("/moon", false); await look(mv, "visiting the Moon"); await mv.context().close();
}
check("no errors on any page", errors.length === 0, errors.join(" | "));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
