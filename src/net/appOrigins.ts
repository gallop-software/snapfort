/**
 * The addresses the app's own pages have (iOS; Android). The server lets these
 * ask /api/* from another origin (worker/index.ts).
 */
export const APP_ORIGINS = ["capacitor://localhost", "https://localhost"] as const;

/** True when a page at `origin` is the app's own files, not a website. */
export const isAppOrigin = (origin: string): boolean => (APP_ORIGINS as readonly string[]).includes(origin);
