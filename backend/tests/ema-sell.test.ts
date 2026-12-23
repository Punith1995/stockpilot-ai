import { describe, expect, it } from "vitest";
import { emaCrossDowns, emaCrossUps } from "../src/engine/strategies/momentum-swing.js";
import type { Bars } from "../src/engine/types.js";

const bars = (closes: number[]): Bars => {
  const f = (v: number[]) => Float64Array.from(v);
  return { symbol: "TEST", length: closes.length, day: Int32Array.from(closes.map((_, i) => 20_000 + i)), o: f(closes), h: f(closes), l: f(closes), c: f(closes), v: f(closes.map(() => 1)) } as Bars;
};

describe("EMA SELL crosses", () => {
  it("finds the candles where the fast EMA crosses below the slow EMA", () => {
    const up = Array.from({ length: 40 }, (_, i) => 100 + i);
    const down = Array.from({ length: 40 }, (_, i) => 139 - i * 2);
    const idx = emaCrossDowns(bars([...up, ...down]), 9, 21);
    expect(idx.length).toBeGreaterThanOrEqual(1);
    expect(idx.every((i) => i >= 40)).toBe(true);
  });
  it("finds the BUY crosses, where the fast EMA rises above the slow one", () => {
    const down = Array.from({ length: 40 }, (_, i) => 140 - i * 2);
    const up = Array.from({ length: 40 }, (_, i) => 62 + i * 2);
    expect(emaCrossUps(bars([...down, ...up]), 9, 21).length).toBeGreaterThanOrEqual(1);
  });
  it("finds no SELL cross on a steady uptrend", () => {
    const up = Array.from({ length: 80 }, (_, i) => 100 + i);
    expect(emaCrossDowns(bars(up), 9, 21)).toEqual([]);
  });
});
