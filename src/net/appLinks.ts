/**
 * The links in our emails that open the iPhone and iPad app when it is there
 * (Apple's universal links): the key to unlock a device with, and the one-time
 * link that replaces a key. Every other link to the site stays in the browser.
 */

/** The app, as Apple names it: the team, then the app's id. */
const APP_ID = "YAJM57HB8L.io.snapfort.app";

/** Where iPhones look for which links are whose. */
export const APP_LINKS_PATH = "/.well-known/apple-app-site-association";

/** What they find there: only links with a key or a replacement after the #. */
export const APP_LINKS = {
  applinks: { details: [{ appIDs: [APP_ID], components: [{ "#": "key=*" }, { "#": "replace=*" }] }] },
} as const;

/** Where the app keeps a link that opened it until the game takes it up (sessionStorage), and what it says when one arrives. */
export const APP_LINK_KEY = "snapfort.app.link";
export const APP_LINK_EVENT = "snapfort:link";

/** The part after the # of a link of ours that the app should act on; null for any other address. */
export function appLink(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || (url.hostname !== "snapfort.io" && url.hostname !== "www.snapfort.io") || url.port) return null;
  const hash = url.hash.slice(1);
  return hash.length <= 300 && /^(key|replace)=./.test(hash) ? hash : null;
}

/** An iPhone or iPad (an iPad's browser says it is a Mac, but a Mac has no touch screen). */
export const isAppleTouch = (userAgent: string, touchPoints: number): boolean => /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);

/**
 * A link on the website that opens the app with a key ("Open in the app"), for
 * email apps that opened the email's link in a browser. It goes to our other
 * address: an iPhone never opens an app for a link to the site it is on.
 * Without the app, that address is the same game.
 */
export const openInApp = (host: string, key: string): string => `https://${host === "www.snapfort.io" ? "snapfort.io" : "www.snapfort.io"}/#key=${encodeURIComponent(key)}`;
