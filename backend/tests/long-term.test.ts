import { describe, expect, it } from "vitest";
import { longTermMetrics } from "../src/signals/long-term.js";
import type { Candle } from "../src/domain/candles.js";

const WEEK = 7 * 86_400_000;
function weekly(closes: number[]): Candle[] {
  return closes.map((close, i) => ({ time: i * WEEK, open: close, high: close + 0.5, low: close - 0.5, close, volume: 1000 }));
}

describe("long-term metrics from weekly candles", () => {
  it("returns null when there are too few weeks", () => {
    expect(longTermMetrics(weekly([1, 2, 3]))).toBeNull();
  });

  it("scores a steady climb as an uptrend and reports no one-year return", () => {
    const closes = Array.from({ length: 80 }, (_, i) => 100 * Math.pow(1.01, i));
    const m = longTermMetrics(weekly(closes))!;
    expect(m.weeklyUptrend).toBe(true);
    expect(m.techScore).toBeGreaterThanOrEqual(3);
    expect(m).not.toHaveProperty("ret52w");
    expect(m).not.toHaveProperty("maxDrawdown52w");
  });

  it("keeps the score within 0 to 5", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 - i * 0.5);
    const m = longTermMetrics(weekly(closes))!;
    expect(m.techScore).toBeGreaterThanOrEqual(0);
    expect(m.techScore).toBeLessThanOrEqual(5);
    expect(m.weeklyUptrend).toBe(false);
  });
});
