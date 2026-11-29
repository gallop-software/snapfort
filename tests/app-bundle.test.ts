import { describe, expect, it } from "vitest";
import { decide, MIN_SHELL, readManifest, shellOf, type BundleManifest } from "../src/native/bundle";
import { APP_LINKS, appLink, isAppleTouch, openInApp } from "../src/net/appLinks";
import { isAppOrigin } from "../src/net/appOrigins";
import { siteSocket, site } from "../src/net/site";

const sha = "a".repeat(64);
const good = (): BundleManifest => ({ build: "20261128120000", minShell: 1, html: "<!doctype html><html></html>", files: [{ path: "assets/index-Ab1_.js", bytes: 10, sha256: sha }] });

describe("what the site serves", () => {
  it("is read when it is whole", () => {
    expect(readManifest(JSON.parse(JSON.stringify(good())))).toEqual(good());
  });

  it("is refused when anything in it is wrong", () => {
    const bad: unknown[] = [null, "x", [], {}, { ...good(), build: "dev" }, { ...good(), minShell: "1" }, { ...good(), html: "not found" }, { ...good(), files: [] }, { ...good(), files: "x" }];
    for (const path of ["index.html", "/assets/a.js", "assets/../a.js", "assets/a/b.js", "assets/.hidden", "../assets/a.js", "assets/%2e%2e"]) bad.push({ ...good(), files: [{ path, bytes: 1, sha256: sha }] });
    const file = good().files[0]!;
    for (const change of [{ bytes: -1 }, { bytes: 1.5 }, { bytes: "1" }, { sha256: "A".repeat(64) }, { sha256: "" }, { bytes: 100 * 1024 * 1024 }]) bad.push({ ...good(), files: [{ ...file, ...change }] });
    bad.push({ ...good(), files: [file, file] }, { ...good(), files: [null] });
    for (const b of bad) expect(readManifest(b)).toBeNull();
  });

  it("is fetched only when newer, and only by an app new enough for it", () => {
    expect(decide("20261128115959", good(), 1)).toBe("fetch");
    expect(decide("20261128120000", good(), 1)).toBe("current");
    expect(decide("20261128120001", good(), 1)).toBe("current");
    expect(decide("dev", good(), 1)).toBe("current");
    expect(decide("20261128115959", { ...good(), minShell: 2 }, 1)).toBe("store");
  });

  it("reads the app's shell from its user agent", () => {
    expect(shellOf("Mozilla/5.0 (iPad) AppleWebKit/605 SnapFortApp/3")).toBe(3);
    expect(shellOf("Mozilla/5.0 (Macintosh)")).toBe(0);
    expect(MIN_SHELL).toBeGreaterThan(0);
  });
});

describe("the game's server", () => {
  it("only the app's own pages count as the app", () => {
    for (const o of ["capacitor://localhost", "https://localhost"]) expect(isAppOrigin(o)).toBe(true);
    for (const o of ["https://snapfort.io", "http://localhost:5173", "http://localhost", "https://localhost.evil.com", "capacitor://evil", "null", ""]) expect(isAppOrigin(o)).toBe(false);
  });

  it("outside the app, paths stay this site's own", () => {
    expect(site("/api/store")).toBe("/api/store");
    expect(typeof siteSocket).toBe("function");
  });
});

describe("links that open the app", () => {
  it("are our emails' links, and nothing else", () => {
    expect(appLink("https://snapfort.io/moon#key=SNAP-AAAA-BBBB-CCCC")).toBe("key=SNAP-AAAA-BBBB-CCCC");
    expect(appLink("https://www.snapfort.io/#replace=" + "a".repeat(48))).toBe("replace=" + "a".repeat(48));
    for (const other of ["https://snapfort.io/", "https://snapfort.io/moon", "https://snapfort.io/#key=", "https://snapfort.io/?key=SNAP", "http://snapfort.io/#key=A", "https://snapfort.io.evil.com/#key=A", "https://evil.com/#key=A", "https://snapfort.io:8443/#key=A", "snapfort://x#key=A", "", "x", `https://snapfort.io/#key=${"A".repeat(400)}`]) expect(appLink(other)).toBeNull();
  });

  it("are the ones Apple is told of", () => {
    expect(APP_LINKS.applinks.details[0]!.appIDs).toEqual(["YAJM57HB8L.io.snapfort.app"]);
    expect(APP_LINKS.applinks.details[0]!.components).toEqual([{ "#": "key=*" }, { "#": "replace=*" }]);
  });

  it("the website's way on to the app goes to the other address, with the key", () => {
    expect(openInApp("snapfort.io", "SNAP-AAAA-BBBB-CCCC")).toBe("https://www.snapfort.io/#key=SNAP-AAAA-BBBB-CCCC");
    expect(openInApp("www.snapfort.io", "SNAP-AAAA-BBBB-CCCC")).toBe("https://snapfort.io/#key=SNAP-AAAA-BBBB-CCCC");
    for (const host of ["snapfort.io", "www.snapfort.io"]) expect(appLink(openInApp(host, "SNAP-AAAA-BBBB-CCCC"))).toBe("key=SNAP-AAAA-BBBB-CCCC");
  });

  it("is offered on iPhones and iPads only", () => {
    expect(isAppleTouch("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)", 5)).toBe(true);
    expect(isAppleTouch("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
    expect(isAppleTouch("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe(false);
    expect(isAppleTouch("Mozilla/5.0 (Linux; Android 16)", 5)).toBe(false);
  });
});
