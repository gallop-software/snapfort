import { startGame } from "./game";
import { worldAtPath } from "./worlds";
import { loadPage } from "./worlds/load";
import { paintWorlds } from "./ui/worlds";
import { createEngine } from "./render/engine";
import { inApp } from "./net/site";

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
  if (inApp && (await bootApp())) return;
  // The address says which world this is; anything unknown is the first one.
  const env = worldAtPath(location.pathname);
  // The menu's world cards and everything else on the page that names worlds, pieces or
  // materials, straight away. On a dev server the links keep the test world (?world=).
  paintWorlds(env, new URLSearchParams(location.search).get("world"));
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
