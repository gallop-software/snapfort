import type { Environment } from "../src/game/environments";
import { DEFAULT_WORLD, OWNABLE, ROOM_WORLD, worldOf, worldWithPath, WORLDS } from "../src/worlds";
import { cleanPlaceId, cleanTab, cleanWarMode, kindOf, PICTURE_HEIGHT, PICTURE_MAX_BYTES, PICTURE_WIDTH, picturePath, placeAtPath, placePath, placeRoom, PLACES_PAGE } from "../src/net/places";
import { cleanKey } from "../src/net/keys";
import { BUILD_ID, cleanColor, cleanSeatId } from "../src/net/protocol";
import { usableName } from "../src/net/names";
import { APP_LINKS, APP_LINKS_PATH } from "../src/net/appLinks";
import { isAppOrigin } from "../src/net/appOrigins";
import { ban, overview, unban } from "./admin";
import { cleanDevice, cleanUid, uidOf } from "../src/net/moderation";
import type { Paid } from "./ledger";
import { cleanSeats, MOST_SEATS } from "./seats";
import { looksLikeEmail, maskEmail, sendFreeSeatEmail, sendKeyEmail, sendReplaceEmail, sendSeatsEmail } from "./mail";
import { stripe, stripeLive, stripeReady, verifyWebhook, type CheckoutSession } from "./stripe";
import type { Env } from "./world";

export { AdminApi } from "./admin";
export { Atlas } from "./atlas";
export { Ledger } from "./ledger";
export { Moderation } from "./moderation";
export { World } from "./world";

/**
 * SnapFort.io on Cloudflare: the game's files are served as static assets; /ws
 * joins a shared world (?env=<world id>; the first world when none is named; or
 * ?place=<id>, a private world: see src/net/places.ts), each its own World
 * Durable Object; /api/* sells and checks the Full Game (Stripe Checkout
 * and the Ledger of keys); /admin/* lets the owner reset or roll back a world
 * and look up keys, with the ADMIN_SECRET. The owner's admin panel (a project
 * of its own, admin.snapfort.io) calls AdminApi instead, through a service
 * binding: see worker/admin.ts.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      return forward(world(env, request), request);
    }
    // Which links open the iPhone and iPad app: Apple asks for this, not players.
    if (url.pathname === APP_LINKS_PATH) return Response.json(APP_LINKS, { headers: { "Cache-Control": "public, max-age=3600" } });
    if (url.pathname.startsWith("/api/")) {
      // (A browser asks first whether the app's page may send JSON here.)
      if (request.method === "OPTIONS") return forApp(request, new Response(null, { status: 204, headers: { Allow: "GET, POST" } }));
      try {
        return forApp(request, await api(url, request, env, ctx));
      } catch (error) {
        console.error(error);
        return forApp(request, Response.json({ error: "Something went wrong. Try again in a moment." }, { status: 502 }));
      }
    }
    if (url.pathname.startsWith("/admin/")) {
      if (!(await isAdmin(request, env))) return new Response("Forbidden", { status: 403 });
      // Who is in each world now, who is paid, and the totals (what the admin panel shows).
      if (url.pathname === "/admin/overview") return Response.json(await overview(env), { headers: { "Cache-Control": "no-store" } });
      if (url.pathname === "/admin/keys") {
        const email = url.searchParams.get("email") ?? "";
        const book = ledger(env);
        const keys = await book.findByEmail(email);
        // Each with its players: the seats' usernames (and hidden ids, to rename one).
        return Response.json(await Promise.all(keys.map(async (k) => ({ ...k, players: await book.seatsFor(k.key) }))));
      }
      // Who has a username: GET /admin/seat-find?name=… → their seat (id, key, slot, name, colour), or null.
      if (url.pathname === "/admin/seat-find") return Response.json(await ledger(env).seatByName(url.searchParams.get("name") ?? ""));
      // Frees a username from the device it belongs to (support): POST /admin/seat-free?id=…
      if (url.pathname === "/admin/seat-free") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        return Response.json({ ok: await ledger(env).adminFreeSeat(cleanSeatId(url.searchParams.get("id")) ?? "") });
      }
      // Gives a private world to a player (support): POST /admin/place-give?id=…&seat=…
      if (url.pathname === "/admin/place-give") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const id = cleanPlaceId(url.searchParams.get("id"));
        const seat = await ledger(env).seat(cleanSeatId(url.searchParams.get("seat")) ?? "");
        return Response.json({ ok: !!id && !!seat && (await atlas(env).give(id, seat.key, seat.id)) });
      }
      // A username renamed by the owner (a rude one): POST /admin/seat-name?id=…&name=…
      if (url.pathname === "/admin/seat-name") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        return Response.json(await ledger(env).adminRenameSeat(url.searchParams.get("id") ?? "", url.searchParams.get("name") ?? ""));
      }
      // A key given away: POST /admin/grant?email=…, and &send=1 to email it to them as well.
      if (url.pathname === "/admin/grant") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const email = url.searchParams.get("email")?.trim().toLowerCase();
        if (!looksLikeEmail(email)) return Response.json({ error: "That does not look like an email address." }, { status: 400 });
        // (&seats=3: a key several can build with at once.)
        const seats = cleanSeats(url.searchParams.get("seats") ?? "1");
        if (!seats) return Response.json({ error: "seats must be a number from 1 to 10." }, { status: 400 });
        const key = await ledger(env).grant(email, stripeLive(env), seats);
        const emailed = url.searchParams.get("send") === "1" && (await sendKeyEmail(env.EMAIL, email, [{ key, seats }], "given", siteOf(url)));
        return Response.json({ key, email, seats, emailed });
      }
      // A key's seats set by hand (after refunding some, or as a gift): POST /admin/seats?key=…&seats=…
      if (url.pathname === "/admin/seats") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const key = cleanKey(url.searchParams.get("key"));
        const seats = cleanSeats(url.searchParams.get("seats") ?? "");
        if (!key || !seats) return Response.json({ error: "Give a key and seats from 1 to 10." }, { status: 400 });
        const record = await ledger(env).setSeats(key, seats);
        return record ? Response.json(record) : Response.json({ error: "No such key." }, { status: 404 });
      }
      // Reports from players: GET /admin/reports (&all=1 for closed ones too). Dealt with:
      // POST /admin/dismiss?id=…, POST /admin/ban?uid=…&why=…, POST /admin/unban?uid=…, GET /admin/bans.
      if (url.pathname === "/admin/reports") return Response.json(await moderation(env).reports(url.searchParams.get("all") === "1" ? "all" : "open", 200));
      if (url.pathname === "/admin/bans") return Response.json(await moderation(env).bans());
      if (url.pathname === "/admin/dismiss" || url.pathname === "/admin/ban" || url.pathname === "/admin/unban") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        if (url.pathname === "/admin/dismiss") return Response.json({ ok: await moderation(env).dismiss(Number(url.searchParams.get("id"))) });
        if (url.pathname === "/admin/ban") {
          const done = await ban(env, url.searchParams.get("uid") ?? "", url.searchParams.get("why") ?? "");
          return Response.json(done, { status: "error" in done ? 400 : 200 });
        }
        const uid = cleanUid(url.searchParams.get("uid"));
        return Response.json(uid ? await unban(env, uid) : { ok: false });
      }
      // Private worlds: GET /admin/places (newest first, with owners' keys); a name that should not have got
      // past the filter: POST /admin/place-name?id=…&name=…
      // Lets a key build in a private world, as its owner could (support, and the browser QA): POST /admin/place-let?id=…&key=…
      if (url.pathname === "/admin/place-let") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const id = cleanPlaceId(url.searchParams.get("id"));
        const key = cleanKey(url.searchParams.get("key"));
        return Response.json({ ok: !!id && !!key && (await atlas(env).adminLetIn(id, key)) });
      }
      // Worlds made before worlds belonged to players go to their key's first player (once, after the deploy that brought players): POST /admin/migrate-seats
      if (url.pathname === "/admin/migrate-seats") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const book = atlas(env);
        const keys = await book.unseated();
        const seats = await ledger(env).firstSeats(keys);
        return Response.json({ keys: keys.length, moved: await book.ownerSeats(seats), left: keys.filter((k) => !seats[k]).length });
      }
      if (url.pathname === "/admin/places") return Response.json(await atlas(env).all(Number(url.searchParams.get("limit") ?? 200)));
      // One private world's record, with who may build there (keys and seats): GET /admin/place?id=…
      if (url.pathname === "/admin/place") return Response.json(await atlas(env).place(url.searchParams.get("id") ?? ""));
      // Delete a private world for good, whoever owns it: POST /admin/place-delete?id=…
      if (url.pathname === "/admin/place-delete") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const id = cleanPlaceId(url.searchParams.get("id"));
        return Response.json({ ok: !!id && (await atlas(env).removeAny(id)) });
      }
      if (url.pathname === "/admin/place-unpicture") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const id = cleanPlaceId(url.searchParams.get("id"));
        if (id) await atlas(env).unpicture(id);
        return Response.json({ ok: !!id });
      }
      if (url.pathname === "/admin/place-name") {
        if (request.method !== "POST") return new Response("Use POST", { status: 405 });
        const id = cleanPlaceId(url.searchParams.get("id"));
        return Response.json({ ok: !!id && (await atlas(env).setName(id, url.searchParams.get("name") ?? "")) });
      }
      return forward(world(env, request), request);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

const ledger = (env: Env) => env.LEDGER.get(env.LEDGER.idFromName("keys"));
const moderation = (env: Env) => env.MODERATION.get(env.MODERATION.idFromName("moderation"));
const atlas = (env: Env) => env.ATLAS.get(env.ATLAS.idFromName("atlas"));

/** Passes a request on to a world, telling it which environment it is (and which private world, for one). */
function forward(target: { stub: DurableObjectStub; name: string; place: string | null }, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.set("x-snapfort-env", target.place ? kindOf(target.place) : worldOf(url.searchParams.get("env")).id);
  // Its own name, so the key ledger can reach it (one player at a time per key).
  headers.set("x-snapfort-world", target.name);
  if (target.place) headers.set("x-snapfort-place", target.place);
  return target.stub.fetch(new Request(request, { headers }));
}

/**
 * The world to join: a private world's room (?place=), or the room of the
 * world named by ?env= (see Environment.room), except on a local dev server,
 * where ?world=<name> opens a separate one (the browser QA uses a fresh world
 * per run).
 */
function world(env: Env, request: Request) {
  const url = new URL(request.url);
  const place = cleanPlaceId(url.searchParams.get("place"));
  const id = place ? placeRoom(place) : roomOf(url, worldOf(url.searchParams.get("env")));
  return { stub: env.WORLD.get(env.WORLD.idFromName(id)), name: id, place };
}

/** The name of a world's room for this request: its own, or on a dev server with ?world=<name>, that test world's. */
function roomOf(url: URL, place: Environment): string {
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const name = url.searchParams.get("world");
  return local && name && /^[a-z0-9-]{1,40}$/.test(name) ? `test-${name}${place === DEFAULT_WORLD ? "" : `-${place.id}`}` : place.room;
}

/** Where links in emails go: the real site, or this dev server. */
/** A device id a page sent, as the uid the server keeps for it (see moderation.ts); null for none. */
/** Said to a device with a good key and no username it may play as: nothing can be made as nobody. */
const NO_USERNAME = "Every username on this key belongs to another device.";

/** The device a page says it is, for playerOf: its uid; undefined when it sent none (a page from before they were sent). */
const deviceOf = async (value: unknown): Promise<string | null | undefined> => (value === undefined || value === null ? undefined : await deviceUid(value));

const deviceUid = async (value: unknown): Promise<string | null> => {
  const device = cleanDevice(value);
  return device ? await uidOf(device) : null;
};

/** The page a free link opens: asking (one button), done (the username, free for any device now), or a used or expired link. */
function freedPage(state: "ask" | "done" | null, name: string | null, site: string, token: string): Response {
  const safe = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const heading = state === "ask" ? "Free this username?" : state === "done" ? `${safe(name!)} is free` : "That link has been used or has expired";
  const line = state === "ask"
    ? `It will no longer belong to the device it is on now. The next device to play as it gets it.</p><form method="post" action="/api/seats/freed?t=${safe(token)}" style="margin:0 0 14px;"><button type="submit" style="padding:13px 26px;border:0;border-radius:14px;background:#2f8f8a;color:#fff;font:inherit;font-weight:800;cursor:pointer;">Yes, free it</button></form><p style="margin:0 0 20px;">`
    : state === "done" ? `The next device to play as ${safe(name!)} gets it. Open SnapFort on that device and pick ${safe(name!)} in Settings, under Play as.` : "Ask for a new one from Settings, under Play as.";
  name = state === null ? null : (name ?? "");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · SnapFort</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fbe9c8;font-family:ui-rounded,'SF Pro Rounded',system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1f2a37;">
<main style="max-width:440px;margin:24px;padding:28px 30px;border-radius:24px;background:#fff6e4;box-shadow:0 6px 0 rgba(31,42,55,0.45);text-align:center;">
<div style="font-size:34px;font-weight:900;">Snap<span style="color:#f0765a;">Fort</span><span style="font-size:17px;color:#2f8f8a;">.io</span></div>
<h1 style="font-size:22px;margin:16px 0 8px;">${heading}</h1><p style="margin:0 0 20px;font-weight:600;color:#4a5562;line-height:1.5;">${line}</p>
<a href="${site}/" style="display:inline-block;padding:13px 26px;border-radius:14px;background:#f0765a;color:#fff;font-weight:800;text-decoration:none;box-shadow:0 4px 0 #c95a41;">Open SnapFort</a></main></body></html>`;
  return new Response(html, { status: name !== null ? 200 : 410, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const siteOf = (url: URL) => (url.hostname === "localhost" || url.hostname === "127.0.0.1" ? url.origin : "https://snapfort.io");

/**
 * A checkout was paid: its key becomes paid, or its seats go onto the key. The
 * first time, an email goes out (after the response, so neither the page nor
 * Stripe waits for it): the key to the buyer, or a note about the new seats to
 * the key's own address. Null when the checkout is not one of ours.
 */
async function markPaid(env: Env, ctx: ExecutionContext, url: URL, session: CheckoutSession): Promise<Paid | null> {
  const buyer = session.customer_details?.email ?? null;
  const done = await ledger(env).paid(session.id, buyer, session.livemode, cleanKey(session.client_reference_id));
  if (!done) return null;
  if (done.kind === "new" && buyer) ctx.waitUntil(sendKeyEmail(env.EMAIL, buyer, [{ key: done.key, seats: done.seats }], "bought", siteOf(url)));
  if (done.kind === "added" && done.email) ctx.waitUntil(sendSeatsEmail(env.EMAIL, done.email, done.key, done.bought, done.seats, siteOf(url)));
  return done;
}

async function api(url: URL, request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const live = stripeLive(env);
  // A private world's picture, from the bucket (the site uses cdn.snapfort.io; a dev server, this).
  const pic = /^\/api\/places\/pic\/([a-z0-9-]+)\.jpg$/.exec(url.pathname);
  if (pic) {
    const id = cleanPlaceId(pic[1]);
    const object = id && (await env.MEDIA?.get(picturePath(id)));
    if (!object) return new Response("Not found", { status: 404 });
    return new Response(object.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
  }
  switch (url.pathname) {
    // A private world's picture, taken by the page its World chose (its owner's, or a builder's): the JPEG
    // itself, with the key and the world in headers (never in the address, so they are never logged).
    case "/api/places/picture": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const key = cleanKey(request.headers.get("X-Snapfort-Key"));
      const id = cleanPlaceId(request.headers.get("X-Snapfort-Place"));
      if (!key || !id || !env.MEDIA) return Response.json({ ok: false }, { status: 400 });
      const length = Number(request.headers.get("Content-Length") ?? 0);
      if (length > PICTURE_MAX_BYTES) return Response.json({ ok: false }, { status: 413 });
      const seat = await ledger(env).playerOf(key, live, cleanSeatId(request.headers.get("X-Snapfort-Seat")));
      if (!seat) return Response.json({ ok: false }, { status: 403 });
      const book = atlas(env);
      const may = await book.mayPicture(id, { key, seat });
      if (may !== "yes") return Response.json({ ok: false }, { status: may === "no" ? 403 : 429 });
      const bytes = new Uint8Array(await request.arrayBuffer());
      const size = jpegSize(bytes);
      if (bytes.length > PICTURE_MAX_BYTES || !size || size.width > PICTURE_WIDTH || size.height > PICTURE_HEIGHT) return Response.json({ ok: false }, { status: 400 });
      await env.MEDIA.put(picturePath(id), bytes, { httpMetadata: { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable" } });
      return Response.json({ ok: true, pic: await book.pictured(id) });
    }

    // Whether the Full Game can be bought here now: always on a live site; in
    // Stripe's test mode only for whoever asks with ?testpay (so the public
    // never meets a test checkout).
    case "/api/store":
      return Response.json({ ready: stripeReady(env), live, build: BUILD_ID });

    // How many builders are in each public world right now (for pages from before private worlds).
    case "/api/worlds": {
      const counts = await atlas(env).counts(WORLDS.map((w) => roomOf(url, w)));
      return Response.json({ worlds: WORLDS.map((w, i) => ({ id: w.id, builders: counts[i] })) }, { headers: { "Cache-Control": "no-store" } });
    }

    // The list of worlds, public and private, the busiest first: POST { offset, key? } (with a key,
    // its own worlds are marked; it goes in the body, not the address, so it is never logged).
    case "/api/places": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      // (`tab`, with its player's `name` and `color`: sent by a home page on screen, so it counts as on the site.)
      const body = (await request.json().catch(() => ({}))) as { offset?: unknown; key?: unknown; seat?: unknown; limit?: unknown; tab?: unknown; name?: unknown; color?: unknown; device?: unknown };
      const offset = Number.isInteger(body.offset) ? Math.max(0, Math.min(5_000, body.offset as number)) : 0;
      const limit = Number.isInteger(body.limit) ? Math.max(1, Math.min(PLACES_PAGE, body.limit as number)) : PLACES_PAGE;
      const publics = WORLDS.map((w) => ({ id: w.id, name: w.name, room: roomOf(url, w) }));
      const key = cleanKey(body.key);
      const seat = key ? await ledger(env).playerOf(key, live, cleanSeatId(body.seat), await deviceOf(body.device)) : null;
      const tab = cleanTab(body.tab);
      const list = await atlas(env).list(publics, offset, limit, key ? { key, seat } : null, tab ? { tab, name: usableName(body.name), color: cleanColor(body.color) } : null);
      return Response.json(list, { headers: { "Cache-Control": "no-store" } });
    }

    // A paid player makes a private world: POST { key, seat, device, kind, name } (seat and device: which player of the key, see playerOf; each has worlds of their own),
    // or { key, seat, from, name } for a copy of a private world (anyone's), with everything built in it. Answers with its id and address.
    case "/api/places/new": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown; kind?: unknown; name?: unknown; from?: unknown; device?: unknown };
      const key = cleanKey(body.key);
      const seat = key ? await ledger(env).playerOf(key, live, cleanSeatId(body.seat), await deviceOf(body.device)) : null;
      // (A good key, and no player: every username on it belongs to another device.)
      if (key && !seat && (await ledger(env).playerOf(key, live, null))) return Response.json({ error: NO_USERNAME }, { status: 403 });
      if (!key || !seat) return Response.json({ error: "Making a world comes with the Full Game." }, { status: 403 });
      const copying = body.from !== undefined && body.from !== null;
      const from = copying ? cleanPlaceId(body.from) : null;
      if (copying && !from) return Response.json({ error: "That world cannot be copied." }, { status: 400 });
      const kind = OWNABLE.find((w) => w.id === (from ? kindOf(from) : body.kind));
      if (!kind) return Response.json({ error: from ? "That world cannot be copied." : `Choose a world to make: ${OWNABLE.map((w) => w.name).join(", ")}.` }, { status: 400 });
      const made = await atlas(env).create(key, seat, kind.id, body.name, from ?? undefined);
      if ("error" in made) return Response.json(made, { status: 400 });
      if (from) {
        // The new world takes the build of the one it copies. Not taken: there is no new world.
        const copied = await env.WORLD.get(env.WORLD.idFromName(placeRoom(made.id))).copyFrom(kind.id, placeRoom(made.id), made.id, from).catch(() => -1);
        if (copied < 0) {
          await atlas(env).removeAny(made.id);
          return Response.json({ error: "That world could not be copied. Try again." }, { status: 500 });
        }
      }
      return Response.json({ id: made.id, path: placePath(made.id), seat });
    }

    // A paid player makes a SnapWars room: POST { key, seat, mode } (mode: ffa, four or two). As many as they like; it is named for them. Answers with its id and address.
    case "/api/wars/new": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown; mode?: unknown; device?: unknown };
      if (!ROOM_WORLD) return new Response("Not found", { status: 404 });
      const key = cleanKey(body.key);
      const seat = key ? await ledger(env).playerOf(key, live, cleanSeatId(body.seat), await deviceOf(body.device)) : null;
      if (key && !seat && (await ledger(env).playerOf(key, live, null))) return Response.json({ error: NO_USERNAME }, { status: 403 });
      if (!key || !seat) return Response.json({ error: `Starting a ${ROOM_WORLD.name} comes with the Full Game.` }, { status: 403 });
      const mode = cleanWarMode(body.mode);
      if (!mode) return Response.json({ error: "Choose free for all, 4 teams or 2 teams." }, { status: 400 });
      const who = (await ledger(env).seatsFor(key)).find((s) => s.id === seat);
      const made = await atlas(env).createWar(key, seat, ROOM_WORLD.id, mode, who ? `${who.name}'s ${ROOM_WORLD.name}` : ROOM_WORLD.name);
      if ("error" in made) return Response.json(made, { status: 400 });
      return Response.json({ id: made.id, path: placePath(made.id), seat });
    }

    // A key's players for "Who's playing?": POST { key, device } → each seat's username, whether someone is on it now,
    // and whether it belongs to another device (then this one cannot play as it).
    case "/api/seats": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; device?: unknown };
      const key = cleanKey(body.key);
      return Response.json({ seats: key ? await ledger(env).seatList(key, live, await deviceUid(body.device)) : [] }, { headers: { "Cache-Control": "no-store" } });
    }

    // This device lets its username go, for another device to play as: POST { key, seat, device }.
    case "/api/seats/let-go": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown; device?: unknown };
      const key = cleanKey(body.key), seat = cleanSeatId(body.seat), uid = await deviceUid(body.device);
      return Response.json({ ok: !!key && !!seat && !!uid && (await ledger(env).letGo(key, live, seat, uid)) });
    }

    // A username belongs to a device that is lost: a link that frees it goes to the buyer's email (only their
    // inbox can use it). POST { key, seat }.
    case "/api/seats/free": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown };
      const key = cleanKey(body.key), seat = cleanSeatId(body.seat);
      const book = ledger(env);
      const link = key && seat ? await book.freeToken(key, live, seat) : null;
      if (!link) return Response.json({ error: "That name can't be freed here." }, { status: 400 });
      if (await book.mayMail(`free:${link.email}`, 60_000, 10)) ctx.waitUntil(sendFreeSeatEmail(env.EMAIL, link.email, `${siteOf(url)}/api/seats/freed?t=${link.token}`, link.name, siteOf(url)));
      return Response.json({ ok: true, to: maskEmail(link.email) });
    }

    // The link from that email (opened in any browser): a page with one button, and pressing it (a POST, so a
    // mail scanner that opens links frees nothing) makes the username nobody's device's.
    case "/api/seats/freed": {
      const token = url.searchParams.get("t");
      const good = !!token && /^[0-9a-f]{48}$/.test(token);
      if (request.method !== "POST") return freedPage(good ? "ask" : null, null, siteOf(url), token ?? "");
      const name = good ? await ledger(env).freeSeat(token!) : null;
      return freedPage(name ? "done" : null, name, siteOf(url), "");
    }

    // "Who's online": everyone on the site now, and the world each is in (none: on the home page).
    case "/api/online": {
      const publics = WORLDS.map((w) => ({ id: w.id, name: w.name, room: roomOf(url, w) }));
      return Response.json({ players: await atlas(env).whoOnline(publics) }, { headers: { "Cache-Control": "no-store" } });
    }

    // A home page is gone (closed, or a world opened in it): POST { tab }, often as a beacon (plain text).
    case "/api/home/left": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      let body: { tab?: unknown } = {};
      try {
        body = JSON.parse(await request.text());
      } catch {
        // Nothing usable: nothing to do.
      }
      const tab = cleanTab(body.tab);
      if (tab) await atlas(env).leftHome(tab);
      return new Response(null, { status: 204 });
    }

    // A seat's username (and colour) changed from the home page: POST { key, seat, name, color }. (In a world, the "name" message does it.)
    case "/api/seats/name": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown; name?: unknown; color?: unknown; device?: unknown };
      const key = cleanKey(body.key);
      const seat = cleanSeatId(body.seat);
      if (!key || !seat) return Response.json({ error: "bad" }, { status: 400 });
      // (Only on the device the username belongs to.)
      const named = await ledger(env).renameSeat(key, live, seat, body.name, body.color, await deviceUid(body.device));
      return Response.json(named, { status: "error" in named ? (named.error === "taken" ? 409 : 400) : 200 });
    }

    // The worlds a player has made: POST { key, seat }.
    case "/api/places/mine": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: unknown; seat?: unknown ; device?: unknown };
      const key = cleanKey(body.key);
      const seat = key ? await ledger(env).playerOf(key, live, cleanSeatId(body.seat), await deviceOf(body.device)) : null;
      return Response.json({ places: key && seat ? await atlas(env).mine({ key, seat }) : [] }, { headers: { "Cache-Control": "no-store" } });
    }

    case "/api/buy": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { path?: string; testpay?: boolean; seats?: unknown; key?: unknown };
      if (!stripeReady(env)) return Response.json({ error: "The Full Game is not for sale right now." }, { status: 503 });
      if (!live && !body.testpay) return Response.json({ error: "The Full Game is not for sale right now." }, { status: 403 });
      // How many seats: a new key that many can build with at once, or (with a key) that many more on it.
      const seats = cleanSeats(body.seats ?? 1);
      if (!seats) return Response.json({ error: `Choose from 1 to ${MOST_SEATS} players.` }, { status: 400 });
      const book = ledger(env);
      const adds = body.key !== undefined;
      const addTo = adds ? cleanKey(body.key) : null;
      if (adds && (!addTo || (await book.seatsOf(addTo, live)) === 0)) return Response.json({ error: "That key cannot have seats added here." }, { status: 400 });
      // Back to where they bought: the home page, or the world they were in.
      const place = placeAtPath(body.path);
      const path = place ? placePath(place) : (worldWithPath(body.path)?.path ?? "/");
      const back = `${url.origin}${path}`;
      const key = addTo ?? (await book.create(live, seats));
      const what = adds
        ? `SnapFort Full Game · ${seats === 1 ? "1 more seat" : `${seats} more seats`} for your key ${key}`
        : `SnapFort Full Game · your key ${key}${seats > 1 ? ` · ${seats} seats` : ""}`;
      const session = await stripe<CheckoutSession>(env, "POST", "checkout/sessions", {
        mode: "payment",
        line_items: { 0: { price: env.STRIPE_PRICE_ID, quantity: seats } },
        client_reference_id: key,
        metadata: { key, seats, adds: adds ? 1 : 0 },
        payment_intent_data: { description: what, metadata: { key } },
        // (No custom text on Stripe's page: Managed Payments, where Stripe is the seller, does not allow it.)
        success_url: `${back}?paid={CHECKOUT_SESSION_ID}`,
        cancel_url: back,
      });
      await book.order(session.id, key, seats, adds);
      return Response.json({ url: session.url });
    }

    // Back from checkout: if Stripe says the session is paid, the key is good (or has its new seats).
    case "/api/claim": {
      const id = url.searchParams.get("session") ?? "";
      if (!/^cs_[A-Za-z0-9_]+$/.test(id) || !stripeReady(env)) return Response.json({ error: "Unknown purchase." }, { status: 400 });
      const session = await stripe<CheckoutSession>(env, "GET", `checkout/sessions/${id}`);
      if (session.payment_status === "unpaid") return Response.json({ status: "unpaid" });
      const done = await markPaid(env, ctx, url, session);
      if (!done) return Response.json({ error: "Unknown purchase." }, { status: 400 });
      // (Seats added: the key was the device's already, and the email goes to the key's own address.)
      return withKeyCookie(Response.json({ status: "paid", key: done.key, seats: done.seats, bought: done.bought, added: done.adds, emailed: done.adds ? !!done.email : !!session.customer_details?.email }), done.key);
    }

    // A key typed in, saved on the page, from an email link, or (none given) this device's cookie:
    // is it good here? A good one is remembered on the device for a year (a cookie the page cannot
    // lose to Safari's 7-day clean-up of what sites store); a bad one is forgotten.
    case "/api/key": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: string };
      const fromCookie = body.key === undefined;
      const key = cleanKey(fromCookie ? cookieKey(request) : body.key);
      const seats = key ? await ledger(env).seatsOf(key, live) : 0;
      const valid = seats > 0;
      const response = Response.json({ key: valid ? key : null, valid, seats });
      if (valid) return withKeyCookie(response, key);
      // No longer good (replaced after a leak, or a test key on the live site): this device forgets it.
      return cookieKey(request) && (fromCookie || cleanKey(cookieKey(request)) === key) ? withKeyCookie(response, null) : response;
    }

    // "Remove from this device": the page forgets the key it saved; this forgets the cookie (which
    // the page cannot reach), so the key does not come back on the next visit. The key stays good.
    case "/api/forget": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      return withKeyCookie(Response.json({ ok: true }), null);
    }

    // "Replace my key" (a leaked key): a one-time link goes to the buyer's email; nothing changes
    // until it is used. Whoever knows the key can ask, but only the buyer's inbox can confirm.
    case "/api/replace": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { key?: string };
      const key = cleanKey(body.key);
      const book = ledger(env);
      const link = key ? await book.replaceToken(key, live) : null;
      if (!link) return Response.json({ error: "That key cannot be replaced here." }, { status: 400 });
      if (await book.mayMail(`replace:${link.email}`, 2 * 60_000, 5)) ctx.waitUntil(sendReplaceEmail(env.EMAIL, link.email, `${siteOf(url)}/#replace=${link.token}`, siteOf(url)));
      return Response.json({ ok: true, to: maskEmail(link.email) });
    }

    // The link from that email: the old key is retired and the new one is this device's (and emailed).
    case "/api/replace/confirm": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { token?: string };
      const token = typeof body.token === "string" && /^[0-9a-f]{48}$/.test(body.token) ? body.token : null;
      const done = token ? await ledger(env).replace(token, live) : null;
      if (!done) return Response.json({ error: "That link has already been used or has expired." }, { status: 400 });
      // Its private worlds, and the worlds it was let build in, go with it to the new key.
      await atlas(env).rekey(done.old, done.key);
      ctx.waitUntil(sendKeyEmail(env.EMAIL, done.email, [{ key: done.key, seats: done.seats }], "replaced", siteOf(url)));
      return withKeyCookie(Response.json({ key: done.key, seats: done.seats }), done.key);
    }

    // "Lost your key?": the keys bought with this email are sent to it. The page never sees them,
    // and the answer is the same either way, so nobody can find out who bought or take a key.
    case "/api/lost": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { email?: string };
      const email = body.email?.trim().toLowerCase();
      if (!looksLikeEmail(email)) return Response.json({ error: "That does not look like an email address." }, { status: 400 });
      const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      const where = local ? null : request.headers.get("cf-connecting-ip");
      const book = ledger(env);
      // At most one email to an address every 5 minutes (5 a day), and 20 requests a day from one
      // connection (on the real site; on a dev server every request comes from this computer).
      if ((!where || (await book.mayMail(`ip:${where}`, 0, 20))) && (await book.mayMail(email, 5 * 60_000, 5))) {
        const keys = await book.paidKeys(email, live);
        if (keys.length > 0) ctx.waitUntil(sendKeyEmail(env.EMAIL, email, keys, "asked", siteOf(url)));
      }
      return Response.json({ ok: true });
    }

    // Stripe telling us a checkout was paid (covers a buyer who closed the tab before coming back).
    case "/api/stripe": {
      if (request.method !== "POST") return new Response("Use POST", { status: 405 });
      const body = await request.text();
      const event = await verifyWebhook(body, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET ?? "");
      if (!event) return new Response("Bad signature", { status: 400 });
      if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
        const session = event.data.object;
        if (session.payment_status !== "unpaid") await markPaid(env, ctx, url, session);
      }
      return Response.json({ received: true });
    }
  }
  return new Response("Not found", { status: 404 });
}

/**
 * Lets the iPhone and iPad app's own pages read the answer (their address is
 * not this site's). Nobody else's, and never with cookies: the app keeps its
 * key itself.
 */
function forApp(request: Request, response: Response): Response {
  const origin = request.headers.get("origin");
  if (!origin || !isAppOrigin(origin)) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.append("Vary", "Origin");
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Allow-Methods", "GET, POST");
    headers.set("Access-Control-Allow-Headers", "Content-Type, X-Snapfort-Key, X-Snapfort-Place");
    headers.set("Access-Control-Max-Age", "86400");
  }
  return new Response(response.body, { status: response.status, headers });
}

/** The key this device was unlocked with (a year-long cookie), if any. */
function cookieKey(request: Request): string | null {
  const match = /(?:^|;\s*)snapfort_key=([^;]+)/.exec(request.headers.get("cookie") ?? "");
  return match ? decodeURIComponent(match[1]!) : null;
}

/** Remembers a key on this device for about a year (the most browsers allow), or forgets it. */
function withKeyCookie(response: Response, key: string | null): Response {
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", key ? `snapfort_key=${encodeURIComponent(key)}; Path=/; Max-Age=34560000; Secure; HttpOnly; SameSite=Lax` : "snapfort_key=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax");
  return new Response(response.body, { status: response.status, headers });
}

async function isAdmin(request: Request, env: Env): Promise<boolean> {
  const secret = env.ADMIN_SECRET;
  const given = request.headers.get("x-admin-secret");
  if (!secret || !given) return false;
  // Compare digests in constant time, so the secret cannot be guessed one character at a time.
  const digest = async (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([digest(secret), digest(given)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** A JPEG's width and height (from its frame header), or null if these bytes are not a JPEG. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1]!;
    // Start of frame (baseline, progressive, and the rest; not DHT, JPG or DAC): its size is here.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
    }
    i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
  }
  return null;
}
