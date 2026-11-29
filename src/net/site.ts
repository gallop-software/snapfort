import { isAppOrigin } from "./appOrigins";

/**
 * Where the game's server is. On the website that is wherever the page came
 * from. In the iPhone and iPad app (Capacitor) the game's files are inside the
 * app, at an address of the app's own, so the server is snapfort.io.
 */

/** The live site, which the app plays on. */
export const LIVE_SITE = "https://snapfort.io";

const origin = (): string => (typeof location === "undefined" ? "" : location.origin === "null" ? `${location.protocol}//${location.host}` : location.origin);

/** This page is the game inside the app. */
export const inApp: boolean = isAppOrigin(origin());

/** A path on the game's server ("/api/store"), as an address this page can ask. */
export const site = (path: string): string => (inApp ? `${LIVE_SITE}${path}` : path);

/** The game's server, for a WebSocket. */
export function siteSocket(): string {
  const at = new URL(inApp ? LIVE_SITE : location.href);
  return `${at.protocol === "https:" ? "wss" : "ws"}://${at.host}`;
}
