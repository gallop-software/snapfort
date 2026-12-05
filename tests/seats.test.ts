import { describe, expect, it } from "vitest";
import { cleanSeats, MOST_SEATS, seating, type Seat } from "../worker/seats";

const seat = (player: string, on: string, since: number, tab: string | null = null, world = "moon"): Seat => ({ world, player, tab, since, seat: on });
const who = (player: string, tab: string | null = null, world = "moon") => ({ world, player, tab });
const SEATS = ["s1", "s2", "s3"];

describe("seats on a key", () => {
  it("a free seat is taken without anyone leaving: the one asked for, or else the first free one", () => {
    expect(seating([], SEATS, who("a"), null)).toEqual({ seat: "s1", leaves: [] });
    expect(seating([], SEATS, who("a"), "s3")).toEqual({ seat: "s3", leaves: [] });
    expect(seating([seat("a", "s1", 1)], SEATS, who("b"), null)).toEqual({ seat: "s2", leaves: [] });
  });

  it("a seat in use is never taken: asking for it gets another free one", () => {
    expect(seating([seat("a", "s1", 1)], SEATS, who("b"), "s1")).toEqual({ seat: "s2", leaves: [] });
  });

  it("someone already seated keeps their seat, even when the key is full", () => {
    const seated = [seat("a", "s1", 1), seat("b", "s2", 2), seat("c", "s3", 3)];
    expect(seating(seated, SEATS, who("b"), null)).toEqual({ seat: "s2", leaves: [] });
  });

  it("every seat in use: one more waits, and nobody is sent off", () => {
    expect(seating([seat("a", "s1", 1)], ["s1"], who("b"), null)).toBe("full");
    expect(seating([seat("a", "s1", 1), seat("b", "s2", 2), seat("c", "s3", 3)], SEATS, who("d"), "s1")).toBe("full");
  });

  it("the same player id in another world is another connection", () => {
    expect(seating([seat("p1", "s1", 1, null, "moon")], ["s1"], who("p1", null, "mars"), null)).toBe("full");
  });

  it("the same tab coming back (a reload, another world) gets its seat back: its old connection leaves, nobody else", () => {
    const seated = [seat("a", "s2", 10, "tab-one"), seat("b", "s1", 20, "tab-two")];
    expect(seating(seated, ["s1", "s2"], who("c", "tab-one"), null)).toEqual({ seat: "s2", leaves: [seated[0]] });
    expect(seating(seated, ["s1", "s2"], who("c", "tab-one", "mars"), "s2")).toEqual({ seat: "s2", leaves: [seated[0]] });
    // Asking for a seat someone else is on: it keeps its own.
    expect(seating(seated, ["s1", "s2"], who("c", "tab-one"), "s1")).toEqual({ seat: "s2", leaves: [seated[0]] });
    // Another tab is another player.
    expect(seating(seated, ["s1", "s2"], who("c", "tab-three"), null)).toBe("full");
  });

  it("a tab moving to a free seat (picked from Who's playing) leaves its old one free", () => {
    const seated = [seat("a", "s1", 10, "tab-one")];
    expect(seating(seated, SEATS, who("b", "tab-one"), "s3")).toEqual({ seat: "s3", leaves: [seated[0]] });
  });

  it("someone seated switches to a free seat (Who's playing?), never to one in use", () => {
    const seated = [seat("a", "s1", 10), seat("b", "s2", 20)];
    expect(seating(seated, SEATS, who("a"), "s3")).toEqual({ seat: "s3", leaves: [seated[0]] });
    expect(seating(seated, SEATS, who("a"), "s2")).toEqual({ seat: "s1", leaves: [] });
  });

  it("a seat the key no longer has (it lost seats) is not given out", () => {
    expect(seating([], ["s1"], who("a"), "s2")).toEqual({ seat: "s1", leaves: [] });
  });

  it("a number of seats is a whole number from 1 to the most", () => {
    for (const good of [1, 3, MOST_SEATS, "4"]) expect(cleanSeats(good)).toBe(Number(good));
    for (const bad of [0, -1, 1.5, MOST_SEATS + 1, "0", "many", "", null, undefined, {}, "1e1"]) expect(cleanSeats(bad)).toBeNull();
  });
});
