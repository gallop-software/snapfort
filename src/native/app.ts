import { App } from "@capacitor/app";
import { WebView } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { APP_LINK_EVENT, APP_LINK_KEY, appLink } from "../net/appLinks";
import { pageBuild } from "../net/client";
import { LIVE_SITE } from "../net/site";
import { worldOf } from "../worlds";
import { decide, readManifest, shellOf, type BundleFile, type BundleManifest } from "./bundle";

/**
 * The iPhone and iPad app's own part of the page. Loaded only inside the app
 * (src/main.ts), so the website never fetches it.
 *
 * Updates: the app holds a whole copy of the game, and fetches the site's
 * newer one as it opens and when the world says there is one. Every file is
 * checked against its SHA-256 before anything is switched. The new copy is
 * kept for good only once it has joined a world (`keep`), so a copy that will
 * not start is gone the next time the app opens.
 */

/** Where Capacitor looks for replacement copies of the page (under Library/NoCloud). */
const COPIES = "ionic_built_snapshots";
/** The version last switched to in this session: never tried twice in a row by itself. */
const TRIED = "snapfort.app.tried";
/** How long opening the app waits to hear which version the site has, ms. */
const ASK_WITHIN = 4_000;
/** How long one file may take, ms. */
const FILE_WITHIN = 30_000;
const AT_ONCE = 6;

/** What must outlive iOS clearing web storage: the key above all. */
const KEPT = ["snapfort.key", "snapfort.device", "snapfort.identity", "snapfort.settings", "snapfort.blocked"] as const;

/** Puts back anything iOS cleared from web storage, then keeps the app's own copy up to date. */
export async function restoreStorage(): Promise<void> {
  for (const key of KEPT) {
    try {
      if (localStorage.getItem(key) !== null) continue;
      const { value } = await Preferences.get({ key });
      if (value !== null) localStorage.setItem(key, value);
    } catch {
      // Without the app's copy: the page starts as new.
    }
  }
  void copyStorage();
  document.addEventListener("visibilitychange", () => void copyStorage());
  window.addEventListener("pagehide", () => void copyStorage());
  setInterval(() => void copyStorage(), 3_000);
}

const copied = new Map<string, string | null>();
async function copyStorage(): Promise<void> {
  for (const key of KEPT) {
    const value = localStorage.getItem(key);
    if (copied.has(key) && copied.get(key) === value) continue;
    try {
      if (value === null) await Preferences.remove({ key });
      else await Preferences.set({ key, value });
      copied.set(key, value);
    } catch {
      // The next time, then.
    }
  }
}

/**
 * After an update the app opens at its first page. A builder who was in
 * another world goes back there (the game then puts them where they were).
 * True when the page is on its way to another world.
 */
export function backToWorld(): boolean {
  try {
    const resume = JSON.parse(sessionStorage.getItem("snapfort.resume") ?? "null") as { env?: string } | null;
    if (!resume?.env) return false;
    const { path } = worldOf(resume.env);
    if (path === location.pathname) return false;
    location.replace(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A link in one of our emails opened the app (or came to it while it was
 * open): kept for the game's store to take up, also across the page being
 * replaced by an update as the app opens.
 */
export async function listenForLinks(): Promise<void> {
  try {
    await App.addListener("appUrlOpen", ({ url }) => {
      const link = appLink(url);
      if (!link) return;
      sessionStorage.setItem(APP_LINK_KEY, link);
      window.dispatchEvent(new Event(APP_LINK_EVENT));
    });
  } catch {
    // An app from before it had links: the key can still be typed in.
  }
}

/** The terms are a page of the site, not of the app: they open in the browser. */
export function pointLinksAtSite(): void {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href="/terms"]')) a.href = `${LIVE_SITE}/terms`;
}

/** What the site is serving now, and what to do about it; null when it could not be asked. */
async function ask(within: number): Promise<{ what: "current" | "fetch" | "store"; manifest: BundleManifest } | null> {
  try {
    const response = await fetch(`${LIVE_SITE}/app.json`, { cache: "no-store", signal: AbortSignal.timeout(within) });
    const manifest = response.ok ? readManifest(await response.json()) : null;
    return manifest && { manifest, what: decide(pageBuild(), manifest, shellOf(navigator.userAgent)) };
  } catch {
    return null;
  }
}

/** As the app opens, before the game loads: moves to the site's version if it is newer. True when the page is being replaced. */
export async function updateOnOpening(say: (text: string) => void): Promise<boolean> {
  const found = await ask(ASK_WITHIN);
  if (found?.what !== "fetch" || sessionStorage.getItem(TRIED) === found.manifest.build) return false;
  say("Updating…");
  try {
    await install(found.manifest);
    return true;
  } catch (error) {
    // Play on with this copy: the world says whether it is too old.
    console.warn("Update failed", error);
    return false;
  }
}

/** "Restart" for a new version. Resolves only if it could not be done: what to tell the player. */
export async function updateNow(): Promise<string> {
  const found = await ask(10_000);
  if (!found) return "Could not reach snapfort.io. Check your connection and try again.";
  if (found.what === "store") return "Update SnapFort from the App Store to keep building.";
  if (found.what === "current") return "The update is still on its way. Try again in a minute.";
  try {
    await install(found.manifest);
  } catch (error) {
    console.warn("Update failed", error);
    return "The update did not finish. Check your connection and try again.";
  }
  // (The page is being replaced.)
  return new Promise<string>(() => {});
}

/** Fetches a version into a folder of its own, checks every file, and switches to it. */
async function install(manifest: BundleManifest): Promise<void> {
  const folder = `${COPIES}/${manifest.build}`;
  const directory = Directory.LibraryNoCloud;
  await Filesystem.rmdir({ path: folder, directory, recursive: true }).catch(() => {});
  const queue = [...manifest.files];
  const work = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const data = await fetchFile(file);
      await Filesystem.writeFile({ path: `${folder}/${file.path}`, directory, data: await base64(data), recursive: true });
    }
  };
  // (All of them end before this does, so a failed try is not still writing when the next begins.)
  const done = await Promise.allSettled(Array.from({ length: AT_ONCE }, work));
  const failed = done.find((d) => d.status === "rejected");
  if (failed) {
    await Filesystem.rmdir({ path: folder, directory, recursive: true }).catch(() => {});
    throw failed.reason;
  }
  await Filesystem.writeFile({ path: `${folder}/index.html`, directory, data: manifest.html, encoding: Encoding.UTF8, recursive: true });
  const { uri } = await Filesystem.getUri({ path: folder, directory });
  sessionStorage.setItem(TRIED, manifest.build);
  await copyStorage();
  await WebView.setServerBasePath({ path: decodeURIComponent(new URL(uri).pathname).replace(/\/$/, "") });
}

/** One file, from this copy of the game when it is already here unchanged, else from the site; its SHA-256 checked either way. */
async function fetchFile(file: BundleFile): Promise<ArrayBuffer> {
  for (const address of [`/${file.path}`, `${LIVE_SITE}/${file.path}`]) {
    try {
      const response = await fetch(address, { cache: address.startsWith("/") ? "default" : "no-cache", signal: AbortSignal.timeout(FILE_WITHIN) });
      if (!response.ok) continue;
      const data = await response.arrayBuffer();
      if (data.byteLength === file.bytes && (await sha256(data)) === file.sha256) return data;
    } catch {
      // Not in this copy, or not reached.
    }
  }
  throw new Error(`Could not get ${file.path}`);
}

async function sha256(data: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(data: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsDataURL(new Blob([data]));
  });
}

let kept = false;
/** This copy works (it joined a world): the app opens with it from now on, and older copies are removed. */
export async function keep(): Promise<void> {
  if (kept) return;
  kept = true;
  try {
    const { path } = await WebView.getServerBasePath();
    // (The copy that came with the app is not one of ours.)
    if (!path.includes(COPIES)) return;
    await WebView.persistServerBasePath();
    const now = path.replace(/\/$/, "").split("/").pop();
    const { files } = await Filesystem.readdir({ path: COPIES, directory: Directory.LibraryNoCloud });
    for (const f of files) {
      if (f.name !== now) await Filesystem.rmdir({ path: `${COPIES}/${f.name}`, directory: Directory.LibraryNoCloud, recursive: true }).catch(() => {});
    }
  } catch (error) {
    console.warn("Could not keep the update", error);
  }
}
