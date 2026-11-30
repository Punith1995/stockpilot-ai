import { describe, expect, it } from "vitest";
import { trendBuyEvents, RSI_TREND_MIN, RSI_TREND_MAX } from "../src/signals/trend-pullback.js";
import { ema, macd, rsi } from "../src/indicators/index.js";
import { smaSeries } from "../src/signals/evaluate.js";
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

describe("buy tab 5: daily trend filter and 1-hour entry", () => {
  it("fires nothing when the daily trend is down", () => {
    const daily = candles(walk(400, 0.02, -0.004, 3), DAY, 9);
    const hourly = candles(walk(800, 0.01, 0.0005, 5), HOUR, 11, START + 300 * DAY);
    expect(trendBuyEvents(hourly, daily).some(Boolean)).toBe(false);
  });

  it("every fired entry meets the RSI range, EMA 50, MACD and volume rules", () => {
    const daily = candles(walk(400, 0.02, 0.004, 3), DAY, 9);
    const hourly = candles(walk(1500, 0.012, 0.0006, 7), HOUR, 13, START + 300 * DAY);
    const ev = trendBuyEvents(hourly, daily);
    const closes = hourly.map((c) => c.close);
    const e50 = ema(closes, 50), m = macd(closes, 12, 26, 9), r = rsi(closes, 14);
    const vavg = smaSeries(hourly.map((c) => c.volume), 20);
    const fired = ev.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    expect(fired.length).toBeGreaterThan(0);
    for (const i of fired) {
      expect(hourly[i].close).toBeGreaterThan(e50[i]!);
      expect(r[i]!).toBeGreaterThanOrEqual(RSI_TREND_MIN);
      expect(r[i]!).toBeLessThanOrEqual(RSI_TREND_MAX);
      expect(m.macd[i]!).toBeGreaterThan(m.signal[i]!);
      expect(m.histogram[i]!).toBeGreaterThan(0);
      expect(hourly[i].volume).toBeGreaterThan(vavg[i]!);
    }
  });

  it("never fires before there is enough daily history for the EMA 200", () => {
    const daily = candles(walk(150, 0.02, 0.004, 3), DAY, 9);
    const hourly = candles(walk(600, 0.012, 0.0006, 7), HOUR, 13, START + 100 * DAY);
    expect(trendBuyEvents(hourly, daily).some(Boolean)).toBe(false);
  });
});

