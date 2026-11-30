import { describe, expect, it } from "vitest";
import { versionText } from "../src/ui/version";

describe("the version, as it is shown", () => {
  it("is when the build was made, short enough to read out", () => {
    expect(versionText("20261130211333", 0)).toBe("Version 2026.11.30.2113");
  });
  it("has the app's own version after it, in the app", () => {
    expect(versionText("20261130211333", 1)).toBe("Version 2026.11.30.2113 · App 1");
  });
  it("is the build's name when that is not a date (a dev server)", () => {
    expect(versionText("dev", 0)).toBe("Version dev");
  });
});
