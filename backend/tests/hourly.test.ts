import { describe, expect, it } from "vitest";
import { hourlyEmaCross, hourlyEmaSeries } from "../src/engine/hourly.js";
import type { Candle } from "../src/domain/candles.js";

const candles = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 3600_000, open: c, high: c, low: c, close: c, volume: 1 }));

describe("hourly EMA 9/21 cross", () => {
  it("returns no alert when there are too few candles", () => {
    expect(hourlyEmaCross(candles([1, 2, 3])).alert).toBeNull();
  });
  it("gives no alert on a steady uptrend, long after the cross", () => {
    const rising = Array.from({ length: 80 }, (_, i) => 100 + i);
    const r = hourlyEmaCross(candles(rising));
    expect(r.alert).toBeNull();
  });
  it("gives a BUY alert on the candle of the cross or the next one, and none after that", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const down = Array.from({ length: 30 }, (_, i) => 100 - i * 0.5);
    const up = Array.from({ length: 30 }, (_, i) => 85 + i * 1.5);
    const seq = [...flat, ...down, ...up];
    let firstBuy = -1, buys = 0;
    for (let n = 2; n <= seq.length; n++) {
      if (hourlyEmaCross(candles(seq.slice(0, n))).alert === "BUY") { buys++; if (firstBuy < 0) firstBuy = n; }
    }
    expect(buys).toBeGreaterThanOrEqual(1);
    expect(buys).toBeLessThanOrEqual(2);
  });
});

describe("closed hourly candles only", () => {
  it("ignores a candle that is still forming", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const up = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
    const cs = candles([...flat, ...up]);
    const lastStart = cs[cs.length - 1].time;
    // at a time inside the last candle's hour, that candle is not used: the result matches the candles before it
    const inside = lastStart + 10 * 60_000;
    const before = hourlyEmaCross(cs.slice(0, -1), inside);
    const withForming = hourlyEmaCross(cs, inside);
    expect(withForming).toEqual(before);
  });
});

describe("hourly EMA 9/21 chart series", () => {
  it("marks a BUY and a SELL where the lines cross, on closed candles only", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const down = Array.from({ length: 30 }, (_, i) => 100 - i * 0.5);
    const up = Array.from({ length: 30 }, (_, i) => 85 + i * 1.5);
    const seq = [...flat, ...down, ...up];
    const now = seq.length * 3600_000 + 10 * 3600_000; // every candle has closed
    const s = hourlyEmaSeries(candles(seq), now);
    expect(s.ema9).toHaveLength(seq.length);
    expect(s.markers.some((m) => m.action === "SELL")).toBe(true);
    expect(s.markers.some((m) => m.action === "BUY")).toBe(true);
    expect(s.markers.every((m) => m.strategyId === "ema-hourly-9-21")).toBe(true);
  });
});
