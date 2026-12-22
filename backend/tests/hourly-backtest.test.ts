import { describe, expect, it } from "vitest";
import { backtestHourlyCross } from "../src/engine/hourly-backtest.js";
import type { Candle } from "../src/domain/candles.js";

const toCandles = (closes: number[]): Candle[] => closes.map((c, i) => ({ time: i * 3600_000, open: c, high: c, low: c, close: c, volume: 1 }));

describe("single-stock hourly EMA 9/21 backtest", () => {
  it("says so when there is not enough history", () => {
    const r = backtestHourlyCross(toCandles([1, 2, 3]));
    expect(r.trades).toEqual([]);
    expect(r.winRatePct).toBeNull();
  });
  it("buys after a rise and sells after a fall, with the trade at the next candle's open", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const up = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
    const down = Array.from({ length: 60 }, (_, i) => 180 - i * 2);
    const r = backtestHourlyCross(toCandles([...flat, ...up, ...down]), 0);
    expect(r.trades.length).toBeGreaterThanOrEqual(1);
    const t = r.trades[0];
    expect(t.entryTime).toBeGreaterThan(0);
    expect(t.exitTime).toBeGreaterThan(t.entryTime);
    expect(t.returnPct).toBeGreaterThan(0);
    expect(r.note).toMatch(/Long only/);
  });
  it("closes an open trade at the last close and marks it", () => {
    const flat = Array.from({ length: 60 }, () => 100);
    const up = Array.from({ length: 40 }, (_, i) => 100 + i * 2);
    const r = backtestHourlyCross(toCandles([...flat, ...up]), 0);
    expect(r.trades.at(-1)?.openAtEnd).toBe(true);
  });
});
