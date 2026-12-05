/**
 * What goes wrong between a page and its world: a collapse of thousands of
 * pieces at once, far too many messages in a second, the connection dropped
 * while building, and no network for a while. Afterwards everyone sees the
 * same build, and nothing anybody built is lost. Dev server running: npm run
 * qa:net (about four minutes: five thousand pieces take a while to place)
 */
import { chromium } from "playwright-core";
const base = process.env.QA_BASE ?? "http://localhost:5173", results = [], wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const open = async (world, path = "/earth") => { const ctx = await b.newContext({ viewport: { width: 1000, height: 640 } }); await ctx.addInitScript(() => localStorage.setItem("snapfort.tips", "done")); const p = await ctx.newPage(); p.errs = []; p.on("pageerror", (e) => p.errs.push(e.message.slice(0, 140))); await p.goto(`${base}${path}?world=${world}`); await p.waitForSelector("body.ready", { timeout: 60000 }); await p.click("#play-free"); await wait(700); return p; };
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const size = (p) => p.evaluate(() => window.snapfort.state.size);
const dump = (p) => p.evaluate(() => [...window.snapfort.state.all()].map((x) => `${x.id}:${x.type}:${x.x},${x.y},${x.z},${x.rot}:${x.edit}:${x.material}`).sort().join("|"));
const status = (p) => p.evaluate(() => ({ online: window.snapfort.net.online, net: document.getElementById("net").hidden ? "" : document.getElementById("net").textContent, flight: window.snapfort.synced.inFlight }));
// ── collapse of N pieces hanging on one wall
for (const n of [5200]) {
  const w = `ex-col-${n}-${Date.now().toString(36)}`; const a = await open(w), c = await open(w);
  const made = await a.evaluate(async (n) => { const s = window.snapfort; const put = (type, x, y, z, rot) => s.history.do({ kind: "place", piece: { type, x, y, z, rot, id: s.nextId(), material: "wood", edit: 0 } }); let k = 0; put("wall", 0, 0, 0, 0); k++; const side = Math.ceil(Math.sqrt(n / 4)); const t0 = performance.now();
    for (let y = 1; y <= 4 && k < n; y++) for (let x = 0; x < side && k < n; x++) for (let z = 0; z < side && k < n; z++) { if (y > 1 && x === 0 && z === 0) { put("wall", 0, y - 1, 0, 0); k++; } if (put("floor", x - 0, y, z, 0)) k++; if (k % 35 === 0) await new Promise((r) => setTimeout(r, 1000)); }
    return [s.state.size, Math.round(performance.now() - t0)]; }, n).catch((e) => ["ERR " + e.message.slice(0, 80)]);
  await wait(3000); const before = [await size(a), await size(c)];
  const lost = await a.evaluate(() => { const s = window.snapfort; let opened = 0; window.__drops = 0; const ws = s.net.ws; if (ws) ws.addEventListener("close", (e) => { window.__drops++; window.__code = e.code; }); const t0 = performance.now(); const w = [...s.state.all()].find((p) => p.type === "wall" && p.y === 0); s.removePiece(w.id); return Math.round(performance.now() - t0); });
  await wait(6000);
  check(`a collapse of ${n} pieces comes down for everyone, the connection kept`, (await size(a)) === 0 && (await size(c)) === 0 && before[0] === before[1] && before[0] > 5000 && (await a.evaluate(() => window.__drops)) === 0 && (await status(a)).flight === 0, `built ${made}, ${before} before, ${await size(a)} / ${await size(c)} after, ${lost} ms on the page`);
  await a.context().close(); await c.context().close();
}
// ── a flood of actions in one second
{ const w = `ex-flood-${Date.now().toString(36)}`; const a = await open(w), c = await open(w);
  await a.evaluate(async () => { const s = window.snapfort; for (let i = 0; i < 150; i++) { s.history.do({ kind: "place", piece: { type: "floor", x: (i % 15) - 7, y: 0, z: Math.floor(i / 15) + 3, rot: 0, id: s.nextId(), material: "wood", edit: 0 } }); const act = s.synced.takeAction(); if (act) s.net.sendAction(act.seq, act.ops); await new Promise((r) => setTimeout(r, 3)); } });
  await wait(4000); check('150 actions in half a second: what was too much is refused, and both see the same', (await dump(a)) === (await dump(c)) && (await size(a)) > 40 && (await status(a)).flight === 0, `${await size(a)} / ${await size(c)}`);
  await a.context().close(); await c.context().close(); }
// ── the connection lost while building, and found
{ const w = `ex-off-${Date.now().toString(36)}`; const a = await open(w), c = await open(w);
  const put = (p, x, z) => p.evaluate(([x, z]) => { const s = window.snapfort; s.history.do({ kind: "place", piece: { type: "floor", x, y: 0, z, rot: 0, id: s.nextId(), material: "wood", edit: 0 } }); }, [x, z]);
  await put(a, 3, 3); await wait(800);
  await a.evaluate(() => window.snapfort.net.ws.close()); await put(a, 4, 3); await wait(60); await put(a, 5, 3); await wait(5000);
  check('the connection dropped while building: what was built then is there for everyone', (await size(a)) === 3 && (await dump(a)) === (await dump(c)), `${await size(a)} / ${await size(c)}`);
  await a.context().setOffline(true); await wait(300); await a.evaluate(() => window.snapfort.net.ws?.close()); await put(a, 6, 3); await wait(9000); const off = await status(a); await put(c, 7, 3); await a.context().setOffline(false); await wait(14000);
  check('nine seconds with no network: it says it is reconnecting, and what both built meanwhile is there', off.net.includes('Reconnecting') && (await size(a)) === 5 && (await dump(a)) === (await dump(c)) && (await status(a)).flight === 0, `${JSON.stringify(off)} ${await size(a)} / ${await size(c)}`);
  check("no errors on the pages", a.errs.length + c.errs.length === 0, [...a.errs, ...c.errs].join(" | ")); await a.context().close(); await c.context().close(); }
await b.close();
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
