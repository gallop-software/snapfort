/**
 * The home page and a first game, on a computer: the home page's world
 * cards (one click into a world, playing), Controls and Settings there, New
 * world's unlock, a world's own card when opened by its address, Leave
 * world, and the first-game tips stepping along as they are done.
 * Dev server running: npm run qa:menu
 */
import { chromium, devices } from "playwright-core";

const base = new URL(process.argv[2] ?? (process.env.QA_BASE ?? (process.env.QA_BASE ?? "http://localhost:5173")) + "/");
const world = `menu-${Date.now().toString(36)}`;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const results = [];
const errors = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(path) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  const url = new URL(path, base);
  url.searchParams.set("world", world);
  await page.goto(url.toString());
  await page.waitForSelector("body.ready", { timeout: 60000 });
  await wait(500);
  return page;
}
const sf = (page, fn, arg) => page.evaluate(fn, arg);
/** A panel fits: whole on the screen; the menu, as long as its worlds are, scrolls with its foot always in sight. */
const fits = (page) => sf(page, () => { const o = document.getElementById("overlay"), panel = document.querySelector(".panel").getBoundingClientRect(), menu = !document.getElementById("view-menu").hidden, foot = document.getElementById("menu-links").getBoundingClientRect(); const sideways = panel.left >= -0.5 && panel.right <= innerWidth + 0.5 && o.scrollWidth <= o.clientWidth + 1; return sideways && (menu ? panel.top >= -0.5 && foot.top >= -0.5 && foot.bottom <= innerHeight + 0.5 : o.scrollHeight <= o.clientHeight + 1 && panel.top >= 0 && panel.bottom <= innerHeight); });
const tip = (page) => sf(page, () => { const t = document.getElementById("tip"); return t.hidden ? "" : t.querySelector(".tip-text").textContent; });

// ── The home page ────────────────────────────────────────────────────────
const p = await open("/");
check("the home page: New world, New SnapWars and a card with a picture for each public world (four), three or more to a row, no world loaded, no Play button, no settings", (await p.locator(".world:not(.private) .pic").count()) === 6 && (await p.isVisible(".world.new")) && (await p.isVisible(".world.make-war")) && (await sf(p, () => { const tops = [...document.querySelectorAll("#worlds > .world")].slice(0, 6).map((w) => Math.round(w.getBoundingClientRect().top)); return tops[0] === tops[2] && getComputedStyle(document.getElementById("worlds")).gridTemplateColumns.split(" ").length >= 3 && !window.snapfort; })) && !(await p.isVisible("#play-free")) && !(await p.isVisible("#settings")) && !(await p.isVisible(".keys")) && (await fits(p)));
check("…it fills the window (no panel floating over a world)", await sf(p, () => { const r = document.querySelector(".panel").getBoundingClientRect(); return r.width >= innerWidth - 20 && document.documentElement.classList.contains("home"); }));
check("…no world is locked (they are all free)", await sf(p, () => document.querySelectorAll(".world:not(.private) .badge").length === 0));
check("…and the pictures load", await sf(p, () => Promise.all(["meadow", "moon", "mars", "mojave"].map((w) => new Promise((done) => { const i = new Image(); i.onload = () => done(i.naturalWidth === 960); i.onerror = () => done(false); i.src = `https://cdn.snapfort.io/worlds/${w}.jpg`; }))).then((a) => a.every(Boolean))));
check("'Playing as' shows your name and colour", (await p.textContent("#me-name")) === (await p.inputValue("#player-name")) && !!(await sf(p, () => document.getElementById("me-dot").style.background)));
await p.click("#open-controls");
check("How to play opens the pictures, and fits", (await p.locator("#desk-help .how").count()) === 12 && (await p.isVisible("#desk-help")) && !(await p.isVisible(".keys")) && (await fits(p)));
await p.click(".all-keys summary"); await wait(200);
check("…every key is a click away, none of the words cut off, and Back stays in sight", (await p.isVisible(".keys")) && (await p.isVisible("#controls-back")) && (await fits(p)) && (await sf(p, () => [...document.querySelectorAll(".keyrow span")].every((s) => s.scrollWidth <= s.clientWidth + 1))));
await p.click(".all-keys summary");
await p.click("#controls-back");
await p.click("#playing-as");
check("'Playing as' opens Settings, with your name and colour to change (no graphics: no world is drawn)", (await p.isVisible("#settings")) && (await p.isVisible("#player-name")) && !(await p.isVisible("#graphics")) && (await fits(p)));
await p.fill("#player-name", "Captain Menu"); await p.press("#player-name", "Enter");
await p.click("#settings-back");
check("…and the new name shows on the home page", (await p.textContent("#me-name")) === "Captain Menu" && (await p.isVisible("#worlds")));
check("the Moon card is a link to the Moon (keeping the test world)", (await p.getAttribute('.world[data-place="moon"]', "href")).startsWith("/moon?world="));

// ── One click into a world ───────────────────────────────────────────────
await p.click('.world[data-place="earth"]');
await p.waitForSelector("body.ready", { timeout: 60000 }); await wait(800);
check("one click on Earth: Earth opens on the same page, playing, with the mouse captured", (await sf(p, () => location.pathname === "/earth" && document.body.classList.contains("playing") && !!document.pointerLockElement && window.snapfort.env.id === "earth")) && new URL(p.url()).searchParams.get("world") === world, p.url());
check("…with the name chosen on the home page", (await sf(p, () => window.snapfort.net.identity?.name ?? JSON.parse(localStorage.getItem("snapfort.identity")).name)) === "Captain Menu");

// ── First-game tips ──────────────────────────────────────────────────────
check("a first game starts with a tip: how to move", (await tip(p)) === "Walk" && (await sf(p, () => [...document.querySelectorAll("#tip kbd")].map((k) => k.textContent).join(""))) === "WASD", await tip(p));
await p.keyboard.down("KeyW"); await wait(700); await p.keyboard.up("KeyW"); await wait(300);
check("…walking moves it on: look around", (await tip(p)) === "Look around", await tip(p));
for (let i = 0; i < 24; i++) { await sf(p, () => window.snapfort.input.addLook(45, 0)); await wait(25); }
await wait(300);
check("…looking moves it on: click to build", (await tip(p)) === "Click to build!", await tip(p));
await sf(p, () => { window.snapfort.rig.pitch = 0.35; }); await wait(200);
await p.mouse.down(); await p.mouse.up(); await wait(400);
check("…placing moves it on: other pieces", (await tip(p)) === "Try another piece", await tip(p));
await p.keyboard.press("KeyF"); await wait(200);
await p.mouse.down(); await p.mouse.up(); await wait(400);
check("…a floor moves it on: hold to keep placing", (await tip(p)).includes("Hold"), await tip(p));
await p.keyboard.press("KeyZ"); await wait(100);
await p.keyboard.down("KeyA"); await p.mouse.down(); await wait(1600); await p.mouse.up(); await p.keyboard.up("KeyA"); await wait(400);
check("…holding to place finishes the tips", (await tip(p)) === "" && (await sf(p, () => localStorage.getItem("snapfort.tips"))) === "done", await tip(p));
check("a chat chip (Enter) is in the corner while playing", (await p.isVisible("#chat-chip")) && (await p.textContent("#chat-chip")).includes("Enter"));
await p.keyboard.press("Slash"); await wait(300);
check("'/' opens the chat line too, with nothing typed in it", (await sf(p, () => !document.getElementById("chat-box").hidden && document.getElementById("chat-input").value === "")));
await p.keyboard.press("Enter"); await wait(300);
// Someone else talks: the chip glows, and the first time a hint says how to reply.
const other = await open("/earth");
await other.click("#play-free"); await wait(600);
await sf(other, () => window.snapfort.net.say("hello from the other builder", "all", null));
await wait(600);
check("when someone else talks, the chip glows and a hint says to press Enter to reply", (await sf(p, () => document.getElementById("chat-chip").classList.contains("ping"))) && (await sf(p, () => document.getElementById("toast").textContent)).includes("press Enter to reply"));
await wait(4300); // the first hint shows for 4 s
await sf(other, () => window.snapfort.net.say("and again", "all", null));
await wait(500);
check("…the hint only once (the glow each time)", (await sf(p, () => document.getElementById("chat-chip").classList.contains("ping"))) && !(await sf(p, () => document.getElementById("toast").classList.contains("show") && document.getElementById("toast").textContent.includes("reply"))));
await other.context().close();
await p.reload(); await p.waitForSelector("body.ready"); await p.click("#play-free"); await wait(800);
check("a returning player sees no tips", (await tip(p)) === "");
await p.context().close();

// ── A world opened by its address: its own card and Play ────────────────
const m = await open("/moon?testpay");
check("the Moon by its address: its picture and name, and Play, with no offer to unlock it, and no list of worlds", (await m.isVisible("#world-here")) && (await m.textContent("#world-here b")) === "Moon" && (await m.isVisible("#play-free")) && (await m.textContent("#play-free")) !== "Visit the Moon" && !(await m.isVisible("#offer-buy")) && (await m.locator("#worlds .world").count()) === 0 && (await fits(m)));
await m.click("#world-here"); await wait(800);
check("…its card plays it too: everyone builds (no visiting bar)", (await sf(m, () => document.body.classList.contains("playing"))) && !(await m.isVisible("#visit-bar")) && !(await sf(m, () => document.body.classList.contains("visiting"))));
await sf(m, () => document.exitPointerLock()); await wait(1500);
check("in a world, the settings show no list of worlds, but Leave world", (await m.isVisible("#leave-world")) && (await m.locator("#worlds .world, .mini-world").count()) === 0 && (await fits(m)));
await m.click("#leave-world"); await m.waitForURL((u) => u.pathname === "/"); await wait(800);
check("…Leave world goes to the home page (same test world)", (await m.isVisible('#worlds .world[data-place="earth"]')) && new URL(m.url()).searchParams.get("world") === world, m.url());
await m.context().close();

// ── New world without the Full Game ──────────────────────────────────────
const h = await open("/?testpay");
await h.click(".world.new"); await wait(600);
check("New world without the Full Game: the unlock panel, about worlds of your own, Unlock · $7", (await h.isVisible("#view-unlock")) && (await h.textContent("#unlock-title")) === "Make your own worlds" && (await h.locator(".perks li").count()) === 4 && (await h.textContent("#unlock-buy")) === "Unlock · $7" && (await fits(h)));
await h.click("#unlock-key"); await wait(500);
check("'Have a key?' on the panel opens the key box in the settings", (await h.isVisible("#store-key-input")) && (await sf(h, () => document.getElementById("full-game").classList.contains("entering"))));
await h.click("#settings-back"); await wait(300);
check("…and Done is the home page again", await h.isVisible("#worlds"));
await h.context().close();

// ── Leaving on a phone: the gear, Leave world, then another world in one tap ─
{
  const ctx = await browser.newContext({ ...devices["iPhone 13 landscape"] });
  const ph = await ctx.newPage();
  ph.on("pageerror", (e) => errors.push(e.message.slice(0, 200)));
  const url = new URL("/moon", base); url.searchParams.set("world", world);
  await ph.goto(url.toString()); await ph.waitForSelector("body.ready", { timeout: 60000 });
  await ph.tap("#play-free"); await wait(800);
  await ph.tap("#t-settings"); await wait(600);
  check("playing on the Moon, the gear's panel has Leave world and no list of worlds", (await ph.isVisible("#leave-world")) && (await ph.locator(".mini-world, #worlds .world").count()) === 0 && (await fits(ph)));
  await ph.tap("#leave-world"); await ph.waitForURL((u) => u.pathname === "/"); await wait(1200);
  await ph.tap('.world[data-place="earth"]');
  await ph.waitForSelector("body.ready", { timeout: 60000 }); await wait(800);
  check("…home, then one tap on Earth: playing on Earth (same test world)", (await sf(ph, () => window.snapfort.env.id === "earth" && document.body.classList.contains("playing"))) && new URL(ph.url()).searchParams.get("world") === world, ph.url());
  await ctx.close();
}

// ── How many builders are in each world ──────────────────────────────────
{
  const counts = (page, sel) => sf(page, (sel) => Object.fromEntries([...document.querySelectorAll(`${sel} [data-builders]`)].map((el) => [el.dataset.builders, el.textContent])), sel);
  const one = await open("/moon"); await one.click("#play-free");
  const two = await open("/moon"); await two.click("#play-free");
  const three = await open("/earth"); await three.click("#play-free");
  const home = await open("/");
  const truth = await sf(home, (w) => fetch(`/api/worlds?world=${w}`).then((r) => r.json()), world);
  const moon = truth.worlds.find((w) => w.id === "moon").builders, earth = truth.worlds.find((w) => w.id === "earth").builders;
  check("the server knows how many builders are in each world", moon >= 2 && earth >= 1, JSON.stringify(truth.worlds));
  await home.reload(); await home.waitForSelector("body.ready"); await wait(2600);
  const cards = await counts(home, "#worlds");
  check("each world's card on the home page says how many builders are there", cards.moon === `${moon} builders` && cards.earth === `${earth} ${earth === 1 ? "builder" : "builders"}`, JSON.stringify(cards));
  check("…and the home page still fits", await fits(home));
  await two.context().close(); await wait(14000);
  const later = await counts(home, "#worlds");
  check("…and notices when someone leaves", later.moon === `${moon - 1} ${moon - 1 === 1 ? "builder" : "builders"}`, JSON.stringify(later));
  await three.context().close(); await home.context().close(); await one.context().close();
}

check("no errors", errors.length === 0, errors.slice(0, 3).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
