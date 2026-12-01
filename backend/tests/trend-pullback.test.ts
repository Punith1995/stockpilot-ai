import { describe, expect, it } from "vitest";
import { trendBuyEvents, TREND_MIN_SCORE } from "../src/signals/trend-pullback.js";
import type { Candle } from "../src/domain/candles.js";

const DAY = 86_400_000, HOUR = 3_600_000;
const START = Date.UTC(2025, 0, 1);

/** Deterministic walk with a drift. drift > 0 is an uptrend, drift < 0 a downtrend. */
function walk(n: number, step: number, drift: number, seed: number): number[] {
  let s = seed, p = 100;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    p *= 1 + (s / 0x7fffffff - 0.5) * step + drift;
    out.push(p);
  }
  return out;
}
function candles(prices: number[], every: number, seed: number, from = START): Candle[] {
  let s = seed;
  return prices.map((close, i) => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const open = i ? prices[i - 1] : close;
    const low = Math.min(open, close) * (1 - (s % 100) / 10_000);
    return { time: from + i * every, open, high: Math.max(open, close) * 1.002, low, close, volume: 1000 + (s % 5000) };
  });
}

describe("buy tab 5: scored daily trend and 1-hour entry", () => {
  it("scores between 0 and 7 on every candle", () => {
    const daily = candles(walk(400, 0.02, 0.004, 3), DAY, 9);
    const hourly = candles(walk(1500, 0.012, 0.0006, 7), HOUR, 13, START + 300 * DAY);
    const { score } = trendBuyEvents(hourly, daily);
    expect(score.every((x) => x >= 0 && x <= 7)).toBe(true);
  });

  it("with a downtrend on the daily chart, the daily checks fail, so no candle scores above 5", () => {
    const daily = candles(walk(400, 0.02, -0.004, 3), DAY, 9);
    const hourly = candles(walk(800, 0.01, 0.0005, 5), HOUR, 11, START + 300 * DAY);
    const { score } = trendBuyEvents(hourly, daily);
    expect(Math.max(...score)).toBeLessThanOrEqual(5);
  });

  it("every fired alert has an uptrend and a score of at least the minimum", () => {
    const daily = candles(walk(400, 0.02, 0.004, 3), DAY, 9);
    const hourly = candles(walk(1500, 0.012, 0.0006, 7), HOUR, 13, START + 300 * DAY);
    const { fired, score } = trendBuyEvents(hourly, daily);
    const firedIdx = fired.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    expect(firedIdx.length).toBeGreaterThan(0);
    for (const i of firedIdx) expect(score[i]).toBeGreaterThanOrEqual(TREND_MIN_SCORE);
  });
});
