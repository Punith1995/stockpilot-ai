import { describe, expect, it } from "vitest";
import { Watchlist } from "../src/engine/watchlist.js";

const IST_DAY_MS = 86_400_000;

describe("Watchlist", () => {
  it("keeps the stocks added on the same day, sorted", () => {
    let now = Date.UTC(2026, 11, 21, 6, 0); // 11:30 IST
    const w = new Watchlist(() => now);
    w.add("TENNIND");
    w.add("CGCL");
    expect(w.list()).toEqual(["CGCL", "TENNIND"]);
  });

  it("empties when the IST day changes", () => {
    let now = Date.UTC(2026, 11, 21, 6, 0);
    const w = new Watchlist(() => now);
    w.add("TENNIND");
    now += IST_DAY_MS;
    expect(w.list()).toEqual([]);
  });

  it("removes a stock", () => {
    const w = new Watchlist(() => Date.UTC(2026, 11, 21, 6, 0));
    w.add("TENNIND");
    w.add("CGCL");
    w.remove("TENNIND");
    expect(w.list()).toEqual(["CGCL"]);
  });
});
