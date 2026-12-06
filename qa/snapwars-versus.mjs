/**
 * SnapWars, the public war's rules (turned on here in a test room): every
 * colour a person plays is on one side, against the computer's pink. They see
 * what each other sees; pink beaten (its last Core gone), the war is over:
 * a card counts down to the new one, and then everyone begins afresh, pink
 * too. On a computer and on a phone. Needs the Gallop dev server with Stripe
 * test keys in .dev.vars. Run: npm run qa:snapwars-versus
 */
import { mkdirSync } from "node:fs";
import { chromium, devices } from "playwright-core";
import { paidKey } from "./_paid.mjs";

const base = process.env.QA_BASE ?? "http://localhost:5173";
const world = `versus-${Date.now().toString(36)}`;
mkdirSync("qa/shots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sf = (page, fn, arg) => page.evaluate(fn, arg);
const dev = (page, d) => sf(page, (d) => window.snapfort.net.sendWorld({ m: "dev", ...d }), d);
const until = async (page, fn, arg, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await sf(page, fn, arg); if (v || Date.now() > end) return v; await wait(120); } };

async function open(label, key, device) {
  const context = await browser.newContext(device ?? { viewport: { width: 1280, height: 760 } });
  await context.addInitScript((k) => { localStorage.setItem("snapfort.key", k); localStorage.setItem("snapfort.tips", "done"); }, key);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`[${label}] ${e.message.slice(0, 200)}`));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("WebSocket")) errors.push(`[${label}] ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}/snapwars?world=${world}`);
  await page.waitForSelector("body.ready", { timeout: 30000 });
  await (device ? page.tap("#play-free") : page.click("#play-free"));
  await until(page, () => window.snapfort.feature.why === "choose" && window.snapfort.feature.generals.length === 8);
  return page;
}
const serve = async (page, slot, touch = false) => {
  await until(page, (slot) => !!document.querySelector(`#hotbar .slot[data-id="serve:${slot}"]`), slot);
  await (touch ? page.tap(`#hotbar .slot[data-id="serve:${slot}"]`) : page.keyboard.press(`${slot + 1}`));
  return until(page, (slot) => window.snapfort.feature.slot === slot && window.snapfort.feature.army.units.size >= 4, slot);
};
/** The card, as a page shows it (null: not up). */
const card = (page) => sf(page, () => {
  const el = document.getElementById("mj-won");
  if (!el || el.hidden) return null;
  const r = el.getBoundingClientRect();
  return { n: Number(el.querySelector(".ring b").textContent), flags: el.querySelectorAll(".flags svg").length, title: el.querySelector("h2").textContent, box: [r.left, r.top, r.right, r.bottom], view: [innerWidth, innerHeight], events: getComputedStyle(el).pointerEvents };
});

const keys = [await paidKey(base, "/snapwars"), await paidKey(base, "/snapwars"), await paidKey(base, "/snapwars")];
const a = await open("A", keys[0]);
await serve(a, 0);
// The public war's sides, and its computer (a test room has neither until asked).
await dev(a, { do: "versus", on: true });
await dev(a, { do: "computer", on: true });
const b = await open("B", keys[1]);
check("choosing a colour, they are told who it is against", /Everyone against Pink/.test(await until(b, () => { const t = document.getElementById("world-panel").textContent; return /Pick your colour/.test(t) ? t : null; }) ?? ""), await sf(b, () => document.getElementById("world-panel").textContent));
const tiles = await sf(b, () => [...document.querySelectorAll('#hotbar .slot[data-id^="serve:"]')].map((x) => x.textContent));
check("seven colours to choose, pink not among them, and none named a team", tiles.length === 7 && tiles.every((t) => !/Team|Pink/.test(t)), tiles.join(" | "));
await serve(b, 1);
const c = await open("C", keys[2], { ...devices["iPhone 13 landscape"] });
await serve(c, 3, true);

check("every colour a person plays is on one side, the computer's pink on the other", JSON.stringify(await until(a, () => { const g = window.snapfort.feature.generals; return g[7]?.ai && g.every((x) => x.team !== undefined) ? g.map((x) => x.team) : null; })) === "[0,0,0,0,0,0,0,1]");
const shared = await until(a, () => { const f = window.snapfort.feature; const n = (o) => [...f.army.units.values()].filter((u) => u.owner === o).length; return n(1) >= 4 && n(3) >= 4 ? [n(1), n(3), n(7)] : null; });
check("red sees what blue and green see (their Haulers, far away), and nothing of pink's", !!shared && shared[2] === 0, JSON.stringify(shared));
// (Whatever a page sends: the server will not have anyone shoot their own side.)
await dev(a, { do: "spawn", kind: "trooper", n: 1 });
const trooper = await until(a, () => [...window.snapfort.feature.army.units.values()].find((u) => u.owner === 0 && u.kind === "trooper")?.id ?? null);
await sf(a, (id) => { const f = window.snapfort.feature; const core = [...f.army.buildings.values()].find((x) => x.o === 1 && x.kind === "core"); window.snapfort.net.sendWorld({ m: "order", ids: [id], k: "attack", on: [2, core.i] }); }, trooper);
check("told to attack blue's Core, red's Trooper is not: they are on one side", await until(a, () => /on your side/.test(document.getElementById("mj-said").textContent) ? true : null, null, 4000) === true, await sf(a, () => document.getElementById("mj-said").textContent));

// ── Pink is beaten ───────────────────────────────────────────────────────
check("no card while the war goes on", (await card(a)) === null);
await dev(a, { do: "rout", slot: 7 });
const up = await until(a, () => { const el = document.getElementById("mj-won"); return el && !el.hidden ? Number(el.querySelector(".ring b").textContent) : null; });
const first = await card(a);
check("pink's last Core falls: the card comes up, counting down from a minute", up >= 57 && up <= 60 && /Pink is beaten/.test(first.title), JSON.stringify(first));
check("it shows the three colours that won, and takes no taps or clicks", first.flags === 3 && first.events === "none");
check("it is all on the screen, in the upper middle", first.box[0] > 0 && first.box[2] < first.view[0] && first.box[1] > 0 && first.box[3] < first.view[1] * 0.6 && Math.abs((first.box[0] + first.box[2]) / 2 - first.view[0] / 2) < 2, JSON.stringify(first.box));
check("pink is gone at once: no army, nothing of it", await until(a, () => { const f = window.snapfort.feature; const g = f.generals[7]; return g.pids.length === 0 && ![...f.army.units.values()].some((u) => u.owner === 7) && ![...f.army.buildings.values()].some((x) => x.o === 7) ? true : null; }) === true);
await wait(1500);
await a.screenshot({ path: "qa/shots/snapwars-won.png" });
const phone = await until(c, () => { const el = document.getElementById("mj-won"); return el && !el.hidden ? true : null; });
const pc = await card(c);
check("on a phone too: all of it on the screen", phone === true && pc.box[0] > 0 && pc.box[1] > 0 && pc.box[2] < pc.view[0] && pc.box[3] < pc.view[1], JSON.stringify(pc));
await c.screenshot({ path: "qa/shots/snapwars-won-phone.png" });
await wait(3000);
const later = await card(a);
check("it counts down", later.n < up - 2 && later.n > up - 12, `${up} → ${later.n}`);
check("meanwhile the game goes on: red still commands its army", await sf(a, () => window.snapfort.feature.slot === 0 && window.snapfort.feature.army.units.size >= 4));
// (The rest of the minute, quickly.)
await dev(a, { do: "speed", n: 8 });
await until(a, () => Number(document.querySelector("#mj-won .ring b").textContent) <= 5 ? true : null, null, 15000);
check("the last five seconds stand out", await sf(a, () => document.getElementById("mj-won").classList.contains("last")));
await a.screenshot({ path: "qa/shots/snapwars-won-last.png" });
check("time up: the card goes", await until(a, () => document.getElementById("mj-won").hidden ? true : null, null, 15000) === true);
await dev(a, { do: "speed", n: 1 });
check("a new war: pink is back, and everyone has the colour they had, with an army as it begins", await until(a, () => { const f = window.snapfort.feature; const g = f.generals; return f.slot === 0 && g[7].ai && g[0].pids.length === 1 && g[1].pids.length === 1 && g[3].pids.length === 1 && [...f.army.units.values()].filter((u) => u.owner === 0).length === 4 ? true : null; }) === true);
check("the others too", (await until(b, () => window.snapfort.feature.slot === 1 ? true : null)) === true && (await until(c, () => window.snapfort.feature.slot === 3 ? true : null)) === true);
check("and no card comes back", await (async () => { await wait(2500); return (await card(a)) === null && (await card(c)) === null; })());

check("no errors on any page", errors.length === 0, errors.slice(0, 4).join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
