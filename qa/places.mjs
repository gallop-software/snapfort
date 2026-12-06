/**
 * Private worlds, end to end on the dev server: making one (and what is
 * refused), the list, an owner who builds while a visitor and a paid friend
 * visit, letting the friend build and stopping them, renaming, a ban closing
 * the owner's worlds (everyone sent home) and lifting it, and deleting a
 * world. Dev server running, ADMIN_SECRET in .dev.vars: npm run qa:places
 */
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const base = (process.argv[2] ?? process.env.QA_BASE ?? "http://localhost:5173").replace(/\/$/, "");
const secret = /^ADMIN_SECRET\s*=\s*"?([^"\n]+)"?/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim();
if (!secret) throw new Error("No ADMIN_SECRET in .dev.vars");
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(200); } return false; };
const admin = (path, method = "GET") => fetch(base + path, { method, headers: { "x-admin-secret": secret } }).then((r) => r.json());
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

const run = Date.now().toString(36);
// (Usernames are everyone's own: names this run alone has.)
const OWNER = `Owner ${run.slice(-5)}`, FRIEND = `Friend ${run.slice(-5)}`, VISITOR = `Visitor ${run.slice(-5)}`;
const owner = (await admin(`/admin/grant?email=qa-owner-${run}@snapfort.io`, "POST")).key;
const friend = (await admin(`/admin/grant?email=qa-friend-${run}@snapfort.io`, "POST")).key;
check("two paid keys for the test", /^SNAP-/.test(owner ?? "") && /^SNAP-/.test(friend ?? ""));

// ── Making a world ───────────────────────────────────────────────────────
check("no key: refused", (await post("/api/places/new", { kind: "mars", name: "Nope" })).status === 403);
check("a rude name: refused", (await post("/api/places/new", { key: owner, kind: "mars", name: "shit fort" })).status === 400);
check("a kind that cannot be: refused", (await post("/api/places/new", { key: owner, kind: "snapwars", name: "War" })).status === 400);
const made = await post("/api/places/new", { key: owner, kind: "mars", name: `QA Base ${run}` });
check("made: a Mars world with its address", /^mars-[a-z0-9]{8}$/.test(made.id ?? "") && made.path === `/w/${made.id}`, JSON.stringify(made));
const id = made.id;
const list = await post("/api/places", { key: owner });
check("the list: the public worlds and the new one, marked as yours", ["earth", "moon", "mars", "snapwars"].every((w) => list.places.some((p) => p.id === w)) && list.places.some((p) => p.id === id && p.private && p.mine));
check("…and for someone else, not marked as theirs", (await post("/api/places", {})).places.some((p) => p.id === id && !p.mine));
const second = await post("/api/places/new", { key: owner, kind: "earth", name: `QA Two ${run}` });
const third = await post("/api/places/new", { key: owner, kind: "moon", name: `QA Three ${run}` });
// (Seven each: MOST_PLACES.)
const MOST = 7;
const more = [];
for (let i = 4; i <= MOST; i++) more.push(await post("/api/places/new", { key: owner, kind: "earth", name: `QA More ${i} ${run}` }));
check("no more than seven worlds each", (await post("/api/places/new", { key: owner, kind: "moon", name: "Eight" })).status === 400 && !!second.id && !!third.id && more.every((m) => !!m.id), JSON.stringify(more));
check("…and the panel would say so: seven of them", (await post("/api/places/mine", { key: owner })).places.length === MOST);

// ── In the world ─────────────────────────────────────────────────────────
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
async function open(path, key, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // (One person, one device: the same device id each time, so a username of theirs is still theirs.)
  const device = `qa${name.toLowerCase().replace(/[^a-z0-9]/g, "")}`.padEnd(16, "0").slice(0, 40);
  await context.addInitScript(([k, n, d]) => {
    if (k) localStorage.setItem("snapfort.key", k);
    localStorage.setItem("snapfort.device", d);
    localStorage.setItem("snapfort.identity", JSON.stringify({ name: n, color: "#3b82f6" }));
  }, [key, name, device]);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
  await page.goto(base + path);
  await page.waitForSelector("body.ready", { timeout: 60000 });
  return page;
}
const visiting = (page) => page.evaluate(() => document.body.classList.contains("visiting"));
const play = async (page) => { await tap(page, "#play-free"); await wait(800); };
const pause = async (page) => { await page.keyboard.press("Escape"); await wait(500); };
// (Panels are pressed as a script would: a headless page has no pointer lock to leave.)
const tap = (page, sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
const type = (page, sel, text) => page.evaluate(([s, t]) => { const box = document.querySelector(s); box.value = t; box.dispatchEvent(new Event("input", { bubbles: true })); }, [sel, text]);

const o = await open(`/w/${id}`, owner, OWNER);
const v = await open(`/w/${id}`, null, VISITOR);
const f = await open(`/w/${id}`, friend, FRIEND);
check("the owner builds in their world", await until(async () => !(await visiting(o))));
check("someone with no key visits", await until(() => visiting(v)));
check("a paid player not let in visits too", await until(() => visiting(f)));
check("the world's name is on the list and the menu line", await until(() => v.evaluate((n) => document.querySelector("#world-here b")?.textContent === n, `QA Base ${run}`)));

await Promise.all([play(o), play(v), play(f)]);
check("the visitor's bar says whose say it is, with nothing to buy", await v.evaluate(() => /Visiting/.test(document.querySelector("#visit-bar .what").textContent) && !document.getElementById("visit-buy").checkVisibility()));
await pause(o);
check("the owner has Your world in the menu", await o.evaluate(() => !document.getElementById("paused-mine").hidden));
check("the visitor does not", !(await v.evaluate(() => !document.getElementById("paused-mine").hidden)));
await tap(o, "#paused-players");
await wait(400);
const friendRow = o.locator(".player", { hasText: FRIEND });
const visitorRow = o.locator(".player", { hasText: VISITOR });
check("Players: Let build for the paid friend, not for the visitor with no key", (await friendRow.locator("[data-act=let]").count()) === 1 && (await visitorRow.locator("[data-act=let]").count()) === 0);
await friendRow.locator("[data-act=let]").evaluate((b) => b.click());
check("let in: the friend builds now", await until(async () => !(await visiting(f))));
check("…and the owner sees it", await until(() => friendRow.locator("[data-act=let]").evaluate((b) => /Builds here/.test(b.textContent))));

await tap(o, "#players-back");
await tap(o, "#paused-mine");
check("Your world lists the friend", await until(() => o.evaluate((n) => document.getElementById("mine-builders").textContent.includes(n), FRIEND)));
check("Your world: Save waits until something is changed", await o.evaluate(() => document.getElementById("mine-rename").disabled));
await type(o, "#mine-name", `Renamed ${run}`);
await type(o, "#mine-about", "A crater base with a ramp to the stars");
await tap(o, "#mine-rename");
check("renamed: everyone in the world sees the new name", await until(() => v.evaluate((n) => document.querySelector("#world-here b")?.textContent === n || document.querySelector("#visit-bar .what").textContent.includes(n), `Renamed ${run}`)));
check("…and its description, on its card", await until(() => v.evaluate(() => document.querySelector("#world-here small")?.textContent === "A crater base with a ramp to the stars")));
check("…and on the list of worlds", await until(async () => ((await post("/api/places", { key: owner })).places ?? []).some((c) => c.about === "A crater base with a ramp to the stars")));
await type(o, "#mine-name", "Again");
await tap(o, "#mine-rename");
check("renaming again straight away: wait a minute", await until(() => o.evaluate(() => /minute/.test(document.getElementById("mine-message").textContent))));
await o.locator("#mine-builders [data-bid]").first().evaluate((b) => b.click());
check("Stop: the friend visits again", await until(() => visiting(f)));

// ── A ban closes the owner's worlds ──────────────────────────────────────
const overview = await admin("/admin/overview");
const ownerUid = overview.worlds.flatMap((w) => w.players).find((p) => p.name === OWNER)?.uid;
check("the owner's device has a public id", !!ownerUid);
const banned = await admin(`/admin/ban?uid=${ownerUid}&why=qa`, "POST");
check("banned: all of the owner's worlds closed", banned.closed === MOST, JSON.stringify(banned));
check("…the visitor is sent home, with why", await until(() => v.evaluate(() => location.pathname === "/" && /closed/.test(document.getElementById("touch-note").textContent)), 15000));
check("…the friend too", await until(() => f.evaluate(() => location.pathname === "/"), 15000));
check("…and the worlds are off the list", !(await post("/api/places", {})).places.some((p) => [id, second.id, third.id].includes(p.id)));
check("…and nobody can go back in", await (async () => { const p = await open(`/w/${id}`, null, "Late"); const home = await until(() => p.evaluate(() => location.pathname === "/"), 15000); await p.context().close(); return home; })());
const lifted = await admin(`/admin/unban?uid=${ownerUid}`, "POST");
check("ban lifted: the worlds are back on the list", lifted.reopened === MOST && (await post("/api/places", { limit: 24 })).places.some((p) => p.id === id));

// ── Deleting a world ─────────────────────────────────────────────────────
const o2 = await open(`/w/${second.id}`, owner, OWNER);
const v2 = await open(`/w/${second.id}`, null, VISITOR);
await until(async () => !(await visiting(o2)));
await play(o2);
await pause(o2);
await tap(o2, "#paused-mine");
await tap(o2, "#mine-delete");
await tap(o2, "#mine-delete-yes");
check("deleted: everyone in it is sent home", await until(() => v2.evaluate(() => location.pathname === "/"), 15000) && (await until(() => o2.evaluate(() => location.pathname === "/"), 15000)));
check("…it is gone from the list and from the owner's worlds", !(await post("/api/places", {})).places.some((p) => p.id === second.id) && (await post("/api/places/mine", { key: owner })).places.length === MOST - 1);
check("…so the owner can make another", !!(await post("/api/places/new", { key: owner, kind: "earth", name: `QA Again ${run}` })).id);
const gone = await admin(`/admin/place-delete?id=${third.id}`, "POST");
check("the site's owner deletes a world: gone from its owner's worlds", gone.ok === true && !(await post("/api/places/mine", { key: owner })).places.some((p) => p.id === third.id));
check("…and not twice", (await admin(`/admin/place-delete?id=${third.id}`, "POST")).ok === false);

await browser.close();
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
