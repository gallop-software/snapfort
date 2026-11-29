import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { MIN_SHELL, type BundleManifest } from "./src/native/bundle";

/**
 * This build's version, the same in the page and the Worker: a page from an
 * older build is told to restart (see BUILD_ID in src/net/protocol.ts). Set
 * once by `npm run build`: Vite reads this file again for the Worker's build a
 * few seconds later, and a time taken here would then differ between the two.
 */
const BUILD = process.env.SNAPFORT_BUILD ?? new Date().toISOString().replace(/\D/g, "").slice(0, 14);

/**
 * Writes /app.json beside the page: every file of this build and its SHA-256,
 * so the iPhone and iPad app can fetch the same version (src/native/app.ts).
 */
function appManifest(): Plugin {
  return {
    name: "snapfort-app-manifest",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    writeBundle: {
      order: "post",
      handler({ dir }) {
        if (!dir) return;
        const files = readdirSync(join(dir, "assets")).sort().map((name) => {
          const data = readFileSync(join(dir, "assets", name));
          return { path: `assets/${name}`, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") };
        });
        const manifest: BundleManifest = { build: BUILD, minShell: MIN_SHELL, html: readFileSync(join(dir, "index.html"), "utf8"), files };
        writeFileSync(join(dir, "app.json"), JSON.stringify(manifest));
      },
    },
  };
}

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(BUILD) },
  // The Cloudflare plugin runs the Worker and the shared-world Durable Object inside
  // the dev server, so /ws works locally. Unit tests do not need it.
  plugins: process.env.VITEST ? [] : [cloudflare(), appManifest()],
  // Havok ships its own .wasm next to the ES module; pre-bundling would lose track of it.
  optimizeDeps: { exclude: ["@babylonjs/havok"] },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
  // Shared rules in tests/; each world keeps its own tests in its folder.
  test: { include: ["tests/**/*.test.ts", "src/worlds/**/*.test.ts"], environment: "node" },
});
