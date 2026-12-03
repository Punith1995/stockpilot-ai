import { describe, expect, it } from "vitest";
import { longTermMetrics } from "../src/signals/long-term.js";
import type { Candle } from "../src/domain/candles.js";

const WEEK = 7 * 86_400_000;
function weekly(closes: number[]): Candle[] {
  return closes.map((close, i) => ({ time: i * WEEK, open: close, high: close, low: close, close, volume: 1000 }));
}

describe("long-term metrics from weekly candles", () => {
  it("returns null when there are too few weeks", () => {
    expect(longTermMetrics(weekly([1, 2, 3]))).toBeNull();
  });

  it("measures the last-year return and the worst fall within the year", () => {
    // 60 weeks: rises to 200, falls to 100, then recovers to 150
    const closes = Array.from({ length: 60 }, (_, i) => (i < 30 ? 100 + i * (100 / 29) : i < 45 ? 200 - (i - 29) * (100 / 16) : 100 + (i - 45) * 3.5));
    const m = longTermMetrics(weekly(closes))!;
    expect(m.ret52w).toBeGreaterThan(0);
    expect(m.maxDrawdown52w).toBeLessThan(-40);
    expect(m.techScore).toBeGreaterThanOrEqual(0);
    expect(m.techScore).toBeLessThanOrEqual(5);
  });

  it("counts a steady climb as an uptrend with a positive return and shallow drawdown", () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 * Math.pow(1.01, i));
    const m = longTermMetrics(weekly(closes))!;
    expect(m.weeklyUptrend).toBe(true);
    expect(m.ret52w!).toBeGreaterThan(0);
    expect(m.maxDrawdown52w!).toBeGreaterThan(-1);
  });
});
