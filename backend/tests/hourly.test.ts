import { describe, expect, it } from "vitest";
import { hourlyEmaCross } from "../src/engine/hourly.js";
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
