import { startGame } from "./game";
import { worldAtPath } from "./worlds";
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
  // The address says which world this is; anything unknown is the first one.
  const env = worldAtPath(location.pathname);
  // The menu's world cards and everything else on the page that names worlds, pieces or
  // materials, straight away. On a dev server the links keep the test world (?world=).
  // (Before the app's own start, which waits for its storage and for the site.)
  paintWorlds(env, new URLSearchParams(location.search).get("world"));
  paintVersion();
  waitForMargins();
  if (inApp && (await bootApp())) return;
  const canvas = document.getElementById("game") as HTMLCanvasElement;
  const { engine, api } = await createEngine(canvas);
  // Its own drawing code, fetched only now and only for this world.
  const page = await loadPage(env.id);
  await startGame(canvas, engine, api, env, page);
}

boot().catch((error: unknown) => {
  console.error(error);
  document.documentElement.classList.remove("arriving");
  const button = document.getElementById("play-free");
  if (button) button.textContent = "Could not start. Reload to try again.";
});
