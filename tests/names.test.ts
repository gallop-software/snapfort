import { describe, expect, it } from "vitest";
import { freshName, nameKey, usableName } from "../src/net/names";
import { NAME_MAX } from "../src/net/protocol";

describe("usernames", () => {
  it("are the same name whatever the capitals, spaces or punctuation", () => {
    expect(nameKey("Swift Mason 27")).toBe(nameKey("swiftmason27"));
    expect(nameKey("Swift  Mason-27")).toBe(nameKey("SWIFT.MASON 27"));
    expect(nameKey("Mia")).not.toBe(nameKey("Mia2"));
  });

  it("a usable name is cleaned and passes the chat filter; nothing usable is \"\"", () => {
    expect(usableName("  Captain   Test ")).toBe("Captain Test");
    expect(usableName("<b>Hi</b>")).toBe("bHib");
    expect(usableName("   ")).toBe("");
    expect(usableName("...")).toBe("");
    expect(usableName(42)).toBe("");
  });

  it("a fresh name is like \"Swift Mason 27\", fits, and is never one already taken", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const name = freshName((k) => taken.has(k));
      expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ \d{2,5}$/);
      expect(name.length).toBeLessThanOrEqual(NAME_MAX);
      expect(taken.has(nameKey(name))).toBe(false);
      taken.add(nameKey(name));
    }
  });

  it("when every two-digit name is taken, it uses more digits", () => {
    const name = freshName((k) => /\D\d{2}$/.test(k));
    expect(name).toMatch(/ \d{3,5}$/);
  });
});
