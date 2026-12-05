import { startGame } from "./game";
import { worldPageAt } from "./worlds";
import { leaveHome, startHome } from "./home";
import { loadPage } from "./worlds/load";
import { paintWorlds } from "./ui/worlds";
import { paintVersion } from "./ui/version";
import { createEngine } from "./render/engine";
import { inApp } from "./net/site";

/** An iPhone tells a page of the app just opened where its notch is only after a moment: the menu waits for that. (Those with no notch, the ones with less than long screens, are not waited for; nor is any iPad.) */
function waitForMargins(): void {
  const root = document.documentElement;
  if (!root.classList.contains("opening")) return;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;width:calc(env(safe-area-inset-left, 0px) + env(safe-area-inset-right, 0px));height:0";
  document.body.appendChild(probe);
  const notched = /iPhone/.test(navigator.userAgent) && Math.max(screen.width, screen.height) > 2 * Math.min(screen.width, screen.height);
  const until = performance.now() + (notched ? 4000 : 0);
  const look = () => {
    if (probe.offsetWidth === 0 && performance.now() < until) return void requestAnimationFrame(look);
    probe.remove();
    root.classList.remove("opening");
    try {
      sessionStorage.setItem("snapfort.opened", "1");
    } catch {
      // Then the next page waits too.
    }
  };
  look();
}

/** In the app, before anything else. True when this page is being replaced (an update, or the world to go back to). */
async function bootApp(): Promise<boolean> {
  document.body.classList.add("app");
  const app = await import("./native/app");
  await app.restoreStorage();
  await app.listenForLinks();
  if (app.backToWorld()) return true;
  app.pointLinksAtSite();
  return app.updateOnOpening((text) => {
    const button = document.getElementById("play-free");
    if (button) button.textContent = text;
  });
}

async function boot(): Promise<void> {
  // The address says what this is: the home page (/), or a world (/moon; a private one, /w/<id>).
  const at = worldPageAt(location.pathname);
  const testWorld = new URLSearchParams(location.search).get("world");
  // The world cards and everything else on the page that names worlds, pieces or materials,
  // straight away. On a dev server the links keep the test world (?world=).
  // (Before the app's own start, which waits for its storage and for the site.)
  paintWorlds(at?.env ?? null, testWorld, at?.place ?? null);
  paintVersion();
  waitForMargins();
  if (inApp && (await bootApp())) return;
  const canvas = document.getElementById("game") as HTMLCanvasElement;
  if (!at) {
    // Nothing loaded until a world is chosen. Its drawing starts warming up meanwhile.
    const engine = createEngine(canvas);
    engine.catch(() => {});
    return startHome((href) => void openWorld(href, canvas, engine, testWorld));
  }
  const { engine, api } = await createEngine(canvas);
  // Its own drawing code, fetched only now and only for this world.
  const page = await loadPage(at.env.id);
  await startGame(canvas, engine, api, at.env, page, at.place);
}

/**
 * A world chosen on the home page, opened on it: its address in the bar, "Loading" while it comes, and
 * then straight into playing. Called during the tap that chose it, so the mouse is captured now.
 */
async function openWorld(href: string, canvas: HTMLCanvasElement, engine: ReturnType<typeof createEngine>, testWorld: string | null): Promise<void> {
  const url = new URL(href, location.href);
  const at = worldPageAt(url.pathname);
  if (!at) return location.assign(href);
  if (!document.body.classList.contains("touch")) {
    void canvas.requestPointerLock?.()?.catch?.(() => {});
  }
  leaveHome();
  history.pushState(null, "", url.pathname + url.search);
  shownPath = url.pathname;
  document.getElementById("loading-name")!.textContent = `Loading ${at.place ? "" : at.env.name}`.trim();
  document.documentElement.classList.add("arriving");
  scrollTo(0, 0);
  paintWorlds(at.env, testWorld, at.place);
  const [{ engine: made, api }, page] = await Promise.all([engine, loadPage(at.env.id)]);
  await startGame(canvas, made, api, at.env, page, at.place, true);
}

// Back from a world opened on the home page (the browser's Back), or Forward to it again: that page,
// fresh. (Only when the path changes: a link's #key=… or #replace=… changes the address too.)
let shownPath = location.pathname;
addEventListener("popstate", () => {
  if (location.pathname !== shownPath) location.reload();
});

boot().catch((error: unknown) => {
  console.error(error);
  document.documentElement.classList.remove("arriving");
  const button = document.getElementById("play-free");
  if (button) button.textContent = "Could not start. Reload to try again.";
});
