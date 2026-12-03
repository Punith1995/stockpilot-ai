import { describe, expect, it } from "vitest";
import type { Candle } from "../src/domain/candles.js";
import { adx, atr, donchian, rsi, sma, supertrend } from "../src/indicators/index.js";
import { runDonchian, runRsiAdxSupertrend, strategyStatus } from "../src/signals/strategy-pack.js";

const DAY = 86_400_000;

/** Deterministic pseudo-random series, so failures can be reproduced. */
function series(seed: number, n: number, drift: number, noise: number, volume = 1000): Candle[] {
  let s = seed, price = 100;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    price = Math.max(1, price * (1 + drift + (rnd() - 0.5) * noise));
    const high = Math.max(open, price) * (1 + rnd() * 0.005);
    const low = Math.min(open, price) * (1 - rnd() * 0.005);
    return { time: i * DAY, open, high, low, close: price, volume: Math.round(volume * (0.6 + rnd() * 0.8)) };
  });
}

describe("supertrend", () => {
  it("is bullish on a steady rise and flips bearish after a sharp fall", () => {
    const up = Array.from({ length: 60 }, (_, i) => ({ time: i * DAY, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1 }));
    expect(supertrend(up, 10, 3).dir[59]).toBe(1);
    const crash = [...up, ...Array.from({ length: 10 }, (_, k) => ({ time: (60 + k) * DAY, open: 150 - k * 10, high: 151 - k * 10, low: 130 - k * 10, close: 130 - k * 10, volume: 1 }))];
    expect(supertrend(crash, 10, 3).dir[crash.length - 1]).toBe(-1);
  });
});

describe("donchian channel", () => {
  it("uses only the previous bars, so the current bar is not in its own band", () => {
    const c: Candle[] = [0, 1, 2, 3, 4].map((i) => ({ time: i * DAY, open: 1, high: 10 + i, low: 1 - i * 0.1, close: 1, volume: 1 }));
    const d = donchian(c, 3);
    expect(d.upper[3]).toBe(12); // highs of bars 0 to 2 are 10, 11, 12
    expect(d.upper[2]).toBeNull();
    expect(d.lower[3]).toBeCloseTo(0.8, 10);
  });
});

describe("strategy 2, donchian breakout", () => {
  it("fires once on a volume-confirmed breakout and not again on the following candles", () => {
    // Steady rise with normal volume, then one candle with 3x volume that breaks the prior range.
    const c = Array.from({ length: 260 }, (_, i) => ({ time: i * DAY, open: 100 + i * 0.3, high: 100.5 + i * 0.3, low: 99.5 + i * 0.3, close: 100 + i * 0.3, volume: 1000 })) as Candle[];
    const spike = 250;
    // the spike candle closes above the prior 20-candle high (175.2) with 3x volume
    c[spike] = { ...c[spike], high: 181, close: 180, volume: 3000 };
    const run = runDonchian(c);
    const buys = run.buy.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    expect(buys).toEqual([spike]);
  });
});

describe("strategy 1, RSI + ADX + Supertrend", () => {
  it("every BUY satisfies all of its rules when recalculated independently", () => {
    let total = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const c = series(seed, 500, 0.004, 0.06);
      const run = runRsiAdxSupertrend(c);
      const closes = c.map((x) => x.close), vols = c.map((x) => x.volume);
      const r = rsi(closes, 14), { adx: a, plusDI, minusDI } = adx(c, 14), st = supertrend(c, 10, 3);
      const s200 = sma(closes, 200), v20 = sma(vols, 20);
      run.buy.forEach((fired, j) => {
        if (!fired) return;
        total++;
        expect(closes[j]).toBeGreaterThan(s200[j]!);
        expect(st.dir[j]).toBe(1);
        expect(a[j]!).toBeGreaterThan(25);
        expect(plusDI[j]!).toBeGreaterThan(minusDI[j]!);
        expect(r[j]!).toBeGreaterThan(50);
        expect(r[j]!).toBeLessThan(70);
        expect(vols[j]).toBeGreaterThan(1.2 * v20[j]!);
        // it must not fire on the candle after a BUY (one alert per candle)
        expect(run.buy[j - 1] ?? false).toBe(false);
      });
    }
    expect(total).toBeGreaterThan(0);
  });

  it("sets stop at 1.5 ATR below entry, and targets at 2R and 3R", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const c = series(seed, 500, 0.004, 0.06);
      const run = runRsiAdxSupertrend(c);
      const a14 = atr(c, 14);
      run.buy.forEach((fired, j) => {
        if (!fired) return;
        const R = 1.5 * a14[j]!;
        expect(run.entry[j]).toBeCloseTo(c[j].close, 10);
        expect(run.stop[j]).toBeCloseTo(c[j].close - R, 8);
        expect(run.target1[j]).toBeCloseTo(c[j].close + 2 * R, 8);
        expect(run.target2[j]).toBeCloseTo(c[j].close + 3 * R, 8);
      });
    }
  });
});

describe("strategy status", () => {
  it("reports BUY only when the signal is inside the lookback, otherwise HOLD or WAIT", () => {
    const c = series(7, 500, 0.004, 0.06);
    const run = runRsiAdxSupertrend(c);
    const s = strategyStatus("rsi-adx-supertrend", c, run, 2);
    expect(["BUY", "SELL", "HOLD", "WAIT"]).toContain(s.signal);
    if (s.fresh) expect(s.barsAgo!).toBeLessThan(2);
    if (s.signal === "HOLD") expect(s.levels).not.toBeNull();
    if (s.signal === "WAIT") expect(s.levels).toBeNull();
    expect(s.history.signals).toBeGreaterThanOrEqual(0);
  });
});
