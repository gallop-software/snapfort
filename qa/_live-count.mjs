/**
 * How true the "playing now" numbers are on the live site: every world's count
 * on the home page (/api/places, the Atlas) against who is really connected
 * (/admin/overview, each world's own list), sampled for a while. No browser.
 *   node qa/_live-count.mjs [seconds]
 */
import { readFileSync } from "node:fs";
const base = process.env.QA_BASE ?? "https://snapfort.io";
const secret = readFileSync("secrets/admin-secret.txt", "utf8").trim();
const seconds = Number(process.argv[2] ?? 60);
const truth = async () => {
  const o = await fetch(`${base}/admin/overview`, { headers: { "x-admin-secret": secret } }).then((r) => r.json());
  return new Map(o.worlds.map((w) => [w.room.startsWith("place-") ? w.room.slice(6) : w.id, { n: w.players.length, names: w.players.map((p) => p.name) }]));
};
const shown = async () => {
  const l = await fetch(`${base}/api/places`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: 60 }) }).then((r) => r.json());
  const w = await fetch(`${base}/api/worlds`).then((r) => r.json());
  return { places: new Map(l.places.map((p) => [p.id, p.players])), worlds: new Map(w.worlds.map((x) => [x.id, x.builders])) };
};
const end = Date.now() + seconds * 1000;
let samples = 0, off = 0;
while (Date.now() < end) {
  const [t, s] = await Promise.all([truth(), shown()]);
  const ids = new Set([...t.keys(), ...[...s.places].filter(([, n]) => n > 0).map(([id]) => id)]);
  const rows = [];
  for (const id of ids) {
    const real = t.get(id)?.n ?? 0, card = s.places.get(id) ?? "-", pub = s.worlds.get(id);
    if (real === 0 && (card === 0 || card === "-")) continue;
    const bad = card !== real || (pub !== undefined && pub !== real);
    if (bad) off++;
    rows.push(`${bad ? "≠" : " "} ${id.padEnd(20)} connected ${real}  home card ${card}${pub !== undefined ? `  /api/worlds ${pub}` : ""}${t.get(id)?.names.length ? `  (${t.get(id).names.join(", ")})` : ""}`);
  }
  samples++;
  console.log(`— ${new Date().toISOString().slice(11, 19)}\n${rows.join("\n") || "  nobody anywhere"}`);
  await new Promise((r) => setTimeout(r, 5000));
}
console.log(`${samples} samples, ${off} mismatched rows`);
