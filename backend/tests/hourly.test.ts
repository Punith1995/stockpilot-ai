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

describe("hourly BUY levels", () => {
  it("gives a stop 1.5 ATR below the close and targets at 1.5R and 3R on a BUY alert", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const down = Array.from({ length: 30 }, (_, i) => 100 - i * 0.5);
    const up = Array.from({ length: 30 }, (_, i) => 85 + i * 1.5);
    const cs = candles([...flat, ...down, ...up]);
    let buy = null;
    for (let n = 2; n <= cs.length && !buy; n++) {
      const r = hourlyEmaCross(cs.slice(0, n), cs[n - 1].time + 3600_000 + 60_000);
      if (r.alert === "BUY") buy = r;
    }
    expect(buy).not.toBeNull();
    const lv = buy!.levels!;
    expect(lv.entry).toBeGreaterThan(lv.stop);
    const risk = lv.entry - lv.stop;
    expect(lv.target1 - lv.entry).toBeCloseTo(1.5 * risk, 1);
    expect(lv.target2 - lv.entry).toBeCloseTo(3 * risk, 1);
    expect(lv.stopPct).toBeCloseTo((risk / lv.entry) * 100, 0);
  });
  it("has no levels on a SELL alert or when there is no alert", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const up = Array.from({ length: 30 }, (_, i) => 100 + i * 1.5);
    const dn = Array.from({ length: 30 }, (_, i) => 145 - i * 1.5);
    const cs = candles([...flat, ...up, ...dn]);
    expect(hourlyEmaCross(cs.slice(0, 60)).levels).toBeNull();
    let sell = null;
    for (let n = 2; n <= cs.length && !sell; n++) {
      const r = hourlyEmaCross(cs.slice(0, n), cs[n - 1].time + 3600_000 + 60_000);
      if (r.alert === "SELL") sell = r;
    }
    expect(sell).not.toBeNull();
    expect(sell!.levels).toBeNull();
  });
});
