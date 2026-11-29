/**
 * What the site says about the files it is serving now (/app.json, written by
 * the build: see vite.config.ts), so the app can fetch the same version. Pure
 * rules, tested in tests/app-bundle.test.ts.
 */

/** One file of the game: where it goes, how long it is, and the SHA-256 it must have. */
export interface BundleFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface BundleManifest {
  build: string;
  /** The oldest app (its shell number) these files run in: an older one must be updated from the App Store first. */
  minShell: number;
  /** The page itself, word for word. */
  html: string;
  files: BundleFile[];
}

/** The app these files need. Raise it when the page needs something only a newer app has (a new plugin). */
export const MIN_SHELL = 1;

/** The most one version may hold, so a bad answer cannot fill a phone. */
const MOST_BYTES = 80 * 1024 * 1024;

/** Only built files, in their own folder: nothing that climbs out of it. */
const PATH = /^assets\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const cleanBuild = (value: unknown): string | null => (typeof value === "string" && /^\d{14}$/.test(value) ? value : null);

/** A manifest as it should be, or null: the app installs nothing it cannot check. */
export function readManifest(value: unknown): BundleManifest | null {
  if (!value || typeof value !== "object") return null;
  const m = value as Partial<BundleManifest>;
  const build = cleanBuild(m.build);
  if (!build || !Number.isInteger(m.minShell) || typeof m.html !== "string" || !/^\s*<!doctype html>/i.test(m.html) || !Array.isArray(m.files)) return null;
  const files: BundleFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const f of m.files as unknown[]) {
    if (!f || typeof f !== "object") return null;
    const { path, bytes, sha256 } = f as Partial<BundleFile>;
    if (typeof path !== "string" || !PATH.test(path) || seen.has(path)) return null;
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) return null;
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    seen.add(path);
    total += bytes;
    files.push({ path, bytes, sha256 });
  }
  if (files.length === 0 || total > MOST_BYTES) return null;
  return { build, minShell: m.minShell!, html: m.html, files };
}

/** The app's shell number, from the user agent it adds to ("SnapFortApp/1"); 0 outside the app. */
export function shellOf(userAgent: string): number {
  return Number(/\bSnapFortApp\/(\d{1,6})\b/.exec(userAgent)?.[1] ?? 0);
}

/** What to do about the version the site is serving: nothing, fetch it, or (the app itself too old for it) ask for the App Store. */
export function decide(here: string, manifest: BundleManifest, shell: number): "current" | "fetch" | "store" {
  // (A page that is not a numbered build is a developer's own: left alone.)
  if (!cleanBuild(here) || manifest.build <= here) return "current";
  return manifest.minShell > shell ? "store" : "fetch";
}
