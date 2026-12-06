/**
 * The iPhone and iPad app's own logic, without an iPhone: the built page
 * (npm run build first) at the app's address, with Capacitor's native parts
 * faked (files, preferences, switching to another copy of the page) and
 * snapfort.io answered by the dev server. Checks that the app joins and
 * switches worlds, sells nothing, keeps its key, and updates itself: as it
 * opens, on Restart while playing (back to the same world and spot), and not
 * at all when a file is not what it should be.
 *
 * Start the Gallop dev server first, then: npm run build && npm run qa:app
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { watchMenu } from "./_steady.mjs";
import { chromium, devices } from "playwright-core";

const dev = new URL(process.argv[2] ?? "http://localhost:5173/earth");
const dist = "dist/client";
const build = JSON.parse(readFileSync(join(dist, "app.json"), "utf8")).build;
const OLD = "20200101000000";
const NEW = "29990101000000";
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { js: "text/javascript", css: "text/css", wasm: "application/wasm", html: "text/html", json: "application/json", svg: "image/svg+xml", png: "image/png" };

/** The built page as if it had been built at another time: the same files, another build. */
function version(id) {
  const files = new Map();
  for (const name of readdirSync(join(dist, "assets"))) {
    const data = readFileSync(join(dist, "assets", name));
    files.set(`assets/${name}`, name.endsWith(".js") && data.includes(build) ? Buffer.from(data.toString("utf8").replaceAll(build, id)) : data);
  }
  return { id, html: readFileSync(join(dist, "index.html"), "utf8"), files };
}
const manifestOf = (v, change = {}) => ({ build: v.id, minShell: 1, html: v.html, files: [...v.files].map(([path, d]) => ({ path, bytes: d.length, sha256: createHash("sha256").update(d).digest("hex") })), ...change });

// ── The server lets the app's pages in, and nobody else's ────────────────
for (const [origin, ok] of [["capacitor://localhost", true], ["https://evil.example", false]]) {
  const r = await fetch(new URL("/api/store", dev), { headers: { Origin: origin } });
  check(`/api answers ${origin}: ${ok ? "readable" : "not readable"}`, (r.headers.get("access-control-allow-origin") === origin) === ok, String(r.headers.get("access-control-allow-origin")));
}
const pre = await fetch(new URL("/api/key", dev), { method: "OPTIONS", headers: { Origin: "capacitor://localhost", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
check("…and may send it JSON", pre.status === 204 && /content-type/i.test(pre.headers.get("access-control-allow-headers") ?? ""), `${pre.status} ${pre.headers.get("access-control-allow-headers")}`);
check("…without cookies", pre.headers.get("access-control-allow-credentials") === null);

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });

/** An app installed with `shipped`, on a site serving `live` (null: not reachable). */
async function install(label, shipped, options = {}) {
  const world = `app-${Date.now().toString(36)}-${label}`;
  const phone = devices["iPhone 13 landscape"];
  const context = await browser.newContext({ viewport: phone.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: `${phone.userAgent} SnapFortApp/1` });
  const app = { world, live: null, manifest: null, served: shipped, disk: new Map(), prefs: new Map(Object.entries(options.prefs ?? {})), persisted: null, path: "/bundle/public", switched: 0, got: [], api: [] };
  await context.exposeBinding("__native", async (_s, plugin, method, args) => {
    const o = args ?? {};
    if (plugin === "Preferences") {
      if (method === "get") return { value: app.prefs.get(o.key) ?? null };
      if (method === "set") app.prefs.set(o.key, o.value);
      if (method === "remove") app.prefs.delete(o.key);
      return {};
    }
    if (plugin === "Filesystem") {
      if (method === "writeFile") { app.disk.set(o.path, o.encoding ? Buffer.from(o.data) : Buffer.from(o.data, "base64")); return { uri: o.path }; }
      if (method === "rmdir") { for (const k of [...app.disk.keys()]) if (k.startsWith(`${o.path}/`)) app.disk.delete(k); return {}; }
      if (method === "getUri") return { uri: `file:///Library/NoCloud/${o.path}` };
      if (method === "readdir") return { files: [...new Set([...app.disk.keys()].filter((k) => k.startsWith(`${o.path}/`)).map((k) => k.slice(o.path.length + 1).split("/")[0]))].map((name) => ({ name, type: "directory" })) };
    }
    if (plugin === "WebView") {
      if (method === "getServerBasePath") return { path: app.path };
      if (method === "persistServerBasePath") { app.persisted = app.path; return {}; }
      if (method === "setServerBasePath") {
        app.path = o.path;
        app.switched++;
        const prefix = `${o.path.replace("/Library/NoCloud/", "")}/`;
        const files = new Map([...app.disk].filter(([k]) => k.startsWith(prefix)).map(([k, d]) => [k.slice(prefix.length), d]));
        app.served = { html: files.get("index.html")?.toString("utf8") ?? "", files };
        setTimeout(() => void app.page.goto("https://localhost/").catch(() => {}), 50);
        return {};
      }
    }
    throw new Error(`${plugin}.${method} is not faked`);
  });
  await context.addInitScript(watchMenu);
  if (options.link) await context.addInitScript(`window.__qaLink = ${JSON.stringify(options.link)};`);
  await context.addInitScript(() => {
    // As the app's own bridge introduces itself to the page.
    const listeners = [];
    const held = [];
    // A link from outside: given to the page's listener, or held until it has one (as the App plugin does).
    window.__openLink = (url) => (listeners.length ? listeners.forEach((f) => f({ url })) : held.push(url));
    if (sessionStorage.getItem("qa.link") === null && window.__qaLink) { sessionStorage.setItem("qa.link", "1"); held.push(window.__qaLink); }
    const methods = { App: ["addListener", "removeListener"], Filesystem: ["writeFile", "rmdir", "getUri", "readdir"], Preferences: ["get", "set", "remove"], WebView: ["getServerBasePath", "setServerBasePath", "persistServerBasePath"] };
    window.webkit = { messageHandlers: { bridge: { postMessage() {} } } };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: list.map((m) => ({ name: m, rtype: m === "addListener" ? "callback" : "promise" })) })),
      nativePromise: (name, method, args) => window.__native(name, method, args),
      nativeCallback: (name, method, args, callback) => {
        if (method === "addListener") { listeners.push(callback); setTimeout(() => held.splice(0).forEach((url) => callback({ url })), 0); }
        return "cb1";
      },
    };
  });
  const page = (app.page = await context.newPage());
  page.on("pageerror", (e) => errors.push(`[${label}] ${e.message.slice(0, 300)}`));
  page.on("console", (m) => m.type() === "error" && !/ERR_FAILED|Failed to load resource/.test(m.text()) && errors.push(`[${label}] ${m.text().slice(0, 200)}`));
  // The app's own files: whatever copy it is running.
  await page.route("https://localhost/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const ext = path.split(".").pop();
    if (!path.includes(".")) return route.fulfill({ body: app.served.html, contentType: "text/html" });
    const own = app.served.files.get(path) ?? (path.startsWith("assets/") || !existsSync(join(dist, path)) ? null : readFileSync(join(dist, path)));
    return own ? route.fulfill({ body: own, contentType: TYPES[ext] ?? "application/octet-stream" }) : route.abort();
  });
  // snapfort.io: its built files from the test, everything else from the dev server.
  await page.route("https://snapfort.io/**", async (route) => {
    const url = new URL(route.request().url());
    const cors = { "Access-Control-Allow-Origin": "*" };
    if (url.pathname === "/app.json") return app.manifest ? route.fulfill({ body: JSON.stringify(app.manifest), contentType: TYPES.json, headers: cors }) : route.abort();
    if (url.pathname.startsWith("/assets/")) {
      const data = app.live?.files.get(url.pathname.slice(1));
      if (!data) return route.abort();
      app.got.push(url.pathname);
      return route.fulfill({ body: data, contentType: TYPES[url.pathname.split(".").pop()] ?? "application/octet-stream", headers: cors });
    }
    app.api.push(url.pathname);
    const r = await fetch(new URL(url.pathname + url.search, dev), { method: route.request().method(), headers: { Origin: "https://localhost", "Content-Type": "application/json" }, body: route.request().postData() ?? undefined });
    return route.fulfill({ status: r.status, body: await r.text(), contentType: TYPES.json, headers: { "Access-Control-Allow-Origin": "https://localhost" } });
  });
  app.sockets = [];
  await page.routeWebSocket(/wss:\/\/snapfort\.io\/ws/, async (ws) => {
    const early = [];
    ws.onMessage((m) => void early.push(m));
    while (app.hold) await wait(50);
    const url = new URL(ws.url());
    app.sockets.push(url.searchParams.get("env"));
    url.searchParams.set("world", world);
    const server = new WebSocket(`ws://${dev.host}/ws${url.search}`);
    const waiting = early;
    server.onopen = () => waiting.splice(0).forEach((m) => server.send(m));
    server.onmessage = (e) => ws.send(e.data);
    server.onclose = () => ws.close().catch(() => {});
    ws.onMessage((m) => (server.readyState === 1 ? server.send(m) : waiting.push(m)));
    ws.onClose(() => server.close());
  });
  app.serve = (v, change) => { app.live = v; app.manifest = v && manifestOf(v, change); };
  app.open = async (path = "/earth") => { await page.goto(`https://localhost${path}`); };
  app.ready = () => page.waitForFunction(() => document.body.classList.contains("ready") && !document.getElementById("play-free").disabled, null, { timeout: 30000 });
  app.joined = () => page.waitForFunction(() => document.getElementById("net").hidden && !document.getElementById("online").hidden, null, { timeout: 20000 }).then(() => true, () => false);
  return app;
}

const shot = async (app, name) => app.page.screenshot({ path: `${process.env.SHOTS ?? "qa/shots"}/app-${name}.png` });
const stay = version(NEW);

// ── Playing ──────────────────────────────────────────────────────────────
const a = await install("play", stay);
a.serve(stay);
await a.open();
await a.ready();
check("opens in the app, with touch controls", await a.page.evaluate(() => document.body.classList.contains("app") && document.body.classList.contains("touch")));
await shot(a, "menu");
await a.page.tap("#play-free");
check("joins the live world at snapfort.io", await a.joined());
await wait(800);
await shot(a, "play");
check("asks snapfort.io for what is online and for sale", a.api.includes("/api/store") && a.api.includes("/api/worlds"));
check("nothing fetched again when it is the latest", a.got.length === 0 && a.switched === 0);
check("the terms open on the site", (await a.page.getAttribute("#menu-links a:not(.open-app)", "href")) === "https://snapfort.io/terms");
await wait(3500);
check("the app keeps its own copy of the player's device and name", a.prefs.has("snapfort.device") && a.prefs.has("snapfort.identity"));
for (const path of ["/moon", "/mars", "/snapwars"]) {
  a.sockets.length = 0;
  await a.open(path);
  await a.ready();
  await wait(1200);
  const sizes = await a.page.evaluate(() => window.__menu);
  check(`${path}: the menu is one size from the first frame`, sizes.length === 1, sizes.map((x) => `${x.at} ms: ${x.s}`).join(" | "));
  check(`${path} opens and joins`, (await a.joined()) && a.sockets[0] === path.slice(1), String(a.sockets));
  await shot(a, path.slice(1));
}
// (With the server not answering about what is for sale, so this is what the page shows before it does.)
await a.page.route("https://snapfort.io/api/store", () => {});
await a.open("/moon");
await a.ready();
const money = await a.page.evaluate(() => {
  for (const id of ["view-unlock", "settings", "paid-offer"]) document.getElementById(id).hidden = false;
  const seen = [...document.querySelectorAll("#overlay *, #hud *")].filter((e) => e.children.length === 0 && e.offsetParent !== null).map((e) => e.textContent).filter((t) => t.includes("$"));
  return { seen, buy: ["offer-buy", "unlock-buy"].every((id) => document.getElementById(id).disabled) };
});
check("no price and no Stripe button anywhere", money.seen.length === 0 && money.buy, JSON.stringify(money));
await a.page.context().close();

// ── What iOS clears comes back ───────────────────────────────────────────
const b = await install("restore", stay, { prefs: { "snapfort.identity": JSON.stringify({ name: "Kept Koala", color: "#4a8fe0" }), "snapfort.device": "abcdefghij0123456789xyz0" } });
b.serve(stay);
await b.open();
await b.ready();
check("a name and device cleared from web storage come back", (await b.page.textContent("#me-name")) === "Kept Koala" && (await b.page.evaluate(() => localStorage.getItem("snapfort.device"))) === "abcdefghij0123456789xyz0", `${await b.page.textContent("#me-name")} · ${await b.page.evaluate(() => localStorage.getItem("snapfort.device"))}`);
await b.page.context().close();

// ── Updating as it opens ─────────────────────────────────────────────────
const c = await install("opening", version(OLD));
c.serve(stay);
await c.open();
await c.page.waitForFunction(() => performance.getEntriesByType("navigation").length > 0);
for (let i = 0; i < 60 && c.switched === 0; i++) await wait(250);
await wait(300);
await c.ready();
check("an old app fetches the site's version as it opens", c.switched === 1 && c.path.endsWith(`ionic_built_snapshots/${NEW}`), c.path);
check("…only the files that changed", c.got.length > 0 && c.got.length < 12, `${c.got.length} of ${stay.files.size}`);
const whole = [...stay.files].every(([p, d]) => c.disk.get(`ionic_built_snapshots/${NEW}/${p}`)?.equals(d));
check("…every file exactly as the site has it", whole && c.disk.get(`ionic_built_snapshots/${NEW}/index.html`)?.toString() === stay.html);
check("…not kept before it has joined a world, then kept", await (async () => { const joined = await c.joined(); await wait(500); return joined && c.persisted === c.path; })(), String(c.persisted));
await c.page.context().close();

// ── A file that is not what it should be ─────────────────────────────────
const d = await install("broken", version(OLD));
d.serve(stay);
d.manifest.files.find((f) => /index-.*\.js$/.test(f.path)).sha256 = "0".repeat(64);
await d.open();
await d.ready();
check("a file that does not match is refused: nothing is switched, nothing left behind", d.switched === 0 && d.disk.size === 0, `${d.switched} ${d.disk.size}`);
await d.page.context().close();

// ── Restart while playing ────────────────────────────────────────────────
const e = await install("restart", version(OLD));
// (The world is slow to answer, so play starts before it says there is a new version.)
e.hold = true;
await e.open("/moon");
await e.ready();
await e.page.tap("#play-free");
await wait(500);
e.hold = false;
const told = await e.page.waitForSelector("#view-update:not([hidden])", { timeout: 60000 }).then(() => true, () => false);
check("while playing, an old app is told of the new version", told);
await e.page.tap("#update-restart");
await e.page.waitForFunction(() => /Could not reach/.test(document.querySelector(".update-note").textContent), null, { timeout: 15000 }).catch(() => {});
check("Restart with the site out of reach says so, and can be tried again", /Could not reach/.test(await e.page.textContent(".update-note")) && !(await e.page.isDisabled("#update-restart")), await e.page.textContent(".update-note"));
await shot(e, "update");
e.serve(stay, { minShell: 99 });
await e.page.tap("#update-restart");
await e.page.waitForFunction(() => /App Store/.test(document.querySelector(".update-note").textContent), null, { timeout: 15000 }).catch(() => {});
check("a version this app is too old for asks for the App Store", /App Store/.test(await e.page.textContent(".update-note")) && e.switched === 0);
e.serve(stay);
e.sockets.length = 0;
await e.page.tap("#update-restart");
for (let i = 0; i < 80 && e.switched === 0; i++) await wait(250);
await e.page.waitForURL("https://localhost/moon", { timeout: 15000 }).catch(() => {});
await e.ready().catch(() => {});
check("Restart updates, and comes back to the same world, playing", e.switched === 1 && e.page.url() === "https://localhost/moon" && (await e.joined()) && (await e.page.evaluate(() => document.getElementById("overlay").classList.contains("hidden") || document.getElementById("overlay").hidden || getComputedStyle(document.getElementById("overlay")).display === "none")), e.page.url());
await shot(e, "restarted");
await e.page.context().close();

// ── A link from an email ─────────────────────────────────────────────────
const aasa = await fetch(new URL("/.well-known/apple-app-site-association", dev));
check("Apple is told which links open the app, as JSON", aasa.ok && /application\/json/.test(aasa.headers.get("content-type") ?? "") && (await aasa.json()).applinks?.details?.[0]?.appIDs?.[0] === "YAJM57HB8L.io.snapfort.app");
const secret = readFileSync(".dev.vars", "utf8").match(/^ADMIN_SECRET\s*=\s*"?([^"\n]+)"?/m)?.[1];
const grant = async () => (await (await fetch(new URL("/admin/grant?email=qa-app@example.com", dev), { method: "POST", headers: { "x-admin-secret": secret } })).json()).key;
const owns = (app, key) => app.page.waitForFunction((key) => document.body.classList.contains("owned") && document.getElementById("store-key").textContent === key, key, { timeout: 15000 }).then(() => true, () => false);
const key = await grant();
const f = await install("link-cold", stay, { link: `https://snapfort.io/moon#key=${key}` });
f.serve(stay);
await f.open("/earth");
await f.ready();
check("opened by the email's link, the app unlocks", await owns(f, key));
await f.open("/moon");
await f.ready();
await wait(1500);
check("…and may build in a paid world, the link not taken up twice", (await owns(f, key)) && !(await f.page.isVisible("#visit-bar")) && (await f.page.evaluate(() => sessionStorage.getItem("snapfort.app.link"))) === null);
await f.page.context().close();

const g = await install("link-update", version(OLD), { link: `https://snapfort.io/moon#key=${key}` });
g.serve(stay);
await g.open("/earth");
for (let i = 0; i < 60 && g.switched === 0; i++) await wait(250);
await wait(300);
await g.ready();
check("…also when the app updates itself as the link opens it", g.switched === 1 && (await owns(g, key)));
await g.page.context().close();

const h = await install("link-warm", stay);
h.serve(stay);
await h.open("/moon");
await h.ready();
await h.page.tap("#play-free");
await wait(1500);
await h.page.evaluate(() => window.__openLink("https://snapfort.io/moon"));
await h.page.evaluate(() => window.__openLink("https://evil.example/#key=SNAP-AAAA-BBBB-CCCC"));
await wait(800);
check("other links change nothing", !(await h.page.evaluate(() => document.body.classList.contains("owned"))));
const key2 = await grant();
await h.page.evaluate((key) => window.__openLink(`https://snapfort.io/moon#key=${key}`), key2);
check("a link while playing unlocks there and then", (await owns(h, key2)) && (await h.page.waitForFunction(() => getComputedStyle(document.getElementById("visit-bar")).display === "none" || document.getElementById("visit-bar").hidden, null, { timeout: 10000 }).then(() => true, () => false)));
await wait(3500);
check("…and the app keeps the key", h.prefs.get("snapfort.key") === key2);
await h.page.evaluate(() => window.__openLink("https://snapfort.io/moon#key=SNAP-AAAA-BBBB-CCCC"));
await wait(1500);
check("a link whose key is no good leaves the key it has", await owns(h, key2));
await h.page.context().close();

// ── The website: a way on to the app ─────────────────────────────────────
for (const [name, device, offered] of [["iPhone", devices["iPhone 13"], true], ["iPhone held sideways", devices["iPhone 13 landscape"], true], ["Android phone", devices["Pixel 7 landscape"], false]]) {
  const ctx = await browser.newContext({ ...device });
  const p = await ctx.newPage();
  p.on("pageerror", (x) => errors.push(`[web ${name}] ${x.message.slice(0, 200)}`));
  const at = new URL("/", dev);
  at.searchParams.set("world", `web-${Date.now().toString(36)}`);
  await p.goto(at.toString());
  await p.waitForSelector("body.ready", { timeout: 30000 });
  const before = await p.evaluate(() => [...document.querySelectorAll(".open-app")].some((x) => x.checkVisibility()));
  at.hash = `key=${key}`;
  await p.goto(at.toString());
  await p.waitForFunction(() => document.body.classList.contains("owned"), null, { timeout: 15000 });
  const seen = await p.evaluate(() => [...document.querySelectorAll(".open-app")].filter((x) => x.checkVisibility()).map((x) => ({ href: x.href, r: x.getBoundingClientRect().toJSON(), top: document.elementFromPoint(x.getBoundingClientRect().x + x.getBoundingClientRect().width / 2, x.getBoundingClientRect().y + x.getBoundingClientRect().height / 2) === x })));
  // (Behind "turn your phone sideways" the menu's own link is there too, out of reach.)
  const reach = seen.filter((x) => x.top);
  const fits = reach.every(({ r }) => r.left >= 0 && r.right <= device.viewport.width && r.bottom <= device.viewport.height);
  check(`website, ${name}: ${offered ? "the email's link offers the app, in reach" : "no app offered"}`, !before && (offered ? reach.length === 1 && fits && reach[0].href === `https://www.snapfort.io/#key=${key}` : seen.length === 0), JSON.stringify(seen.map((x) => x.r)));
  await p.screenshot({ path: `${process.env.SHOTS ?? "qa/shots"}/app-web-${name.replace(/ /g, "-")}.png` });
  await ctx.close();
}

await browser.close();
if (errors.length) console.log(`\nConsole errors:\n${[...new Set(errors)].join("\n")}`);
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed || errors.length ? 1 : 0);
