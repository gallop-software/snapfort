import { describe, expect, it } from "vitest";
import { cleanPlaceAbout, cleanPlaceName, PLACE_ABOUT_MAX } from "../src/net/places";

describe("a private world's name and description", () => {
  it("names: two letters or more, nothing rude", () => {
    expect(cleanPlaceName("  Red   Rock ")).toEqual({ name: "Red Rock" });
    expect("error" in cleanPlaceName("x")).toBe(true);
    expect("error" in cleanPlaceName("shit fort")).toBe(true);
  });

  it("descriptions: none is fine; one line, at most PLACE_ABOUT_MAX, nothing rude, no links", () => {
    expect(cleanPlaceAbout(undefined)).toEqual({ about: "" });
    expect(cleanPlaceAbout("   ")).toEqual({ about: "" });
    expect(cleanPlaceAbout("A crater base:\n come see (the ramp)!")).toEqual({ about: "A crater base: come see (the ramp)!" });
    expect((cleanPlaceAbout("a".repeat(200)) as { about: string }).about.length).toBe(PLACE_ABOUT_MAX);
    expect("error" in cleanPlaceAbout("this is shit")).toBe(true);
    expect("error" in cleanPlaceAbout("visit www.example.com now")).toBe(true);
    expect("error" in cleanPlaceAbout(42)).toBe(true);
  });
});
