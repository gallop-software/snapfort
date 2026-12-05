import { describe, expect, it } from "vitest";
import type { Piece } from "../../game/pieces";
import { materialAllowed, materialFor } from "../../game/pieces";
import { hitPoints, maxRange } from "../../game/trebuchet";
import { world as EARTH } from "./world";

const piece = (type: Piece["type"], material: Piece["material"]): Piece => ({ id: "p", type, x: 0, y: 0, z: 0, rot: 0, material, edit: 0 });

describe("Earth", () => {
  it("is free, at /earth (the front door is the home page of worlds), saved as it always was", () => {
    expect(EARTH.paid).toBe(false);
    expect(EARTH.path).toBe("/earth");
    expect(EARTH.room).toBe("main");
  });

  it("builds metal on storeys 1 to 10, brick on 1 to 30 and wood anywhere", () => {
    expect(materialAllowed("wall", "metal", 9, EARTH)).toBe(true);
    expect(materialAllowed("wall", "metal", 10, EARTH)).toBe(false);
    expect(materialAllowed("floor", "brick", 29, EARTH)).toBe(true);
    expect(materialAllowed("floor", "brick", 30, EARTH)).toBe(false);
    expect(materialAllowed("roof", "wood", 80, EARTH)).toBe(true);
    expect(materialFor("wall", "metal", 10, EARTH)).toBe("brick");
    expect(materialFor("wall", "metal", 30, EARTH)).toBe("wood");
  });

  it("breaks wood in two hits, brick in four, metal in six and a trebuchet in one", () => {
    expect(hitPoints(piece("wall", "wood"), EARTH)).toBe(2);
    expect(hitPoints(piece("wall", "brick"), EARTH)).toBe(4);
    expect(hitPoints(piece("wall", "metal"), EARTH)).toBe(6);
    expect(hitPoints(piece("trebuchet", "wood"), EARTH)).toBe(1);
  });

  it("has trebuchets that reach 300 m from the ground", () => {
    expect(maxRange(piece("trebuchet", "wood"), EARTH)).toBe(300);
  });
});
