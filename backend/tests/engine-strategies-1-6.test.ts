import { describe, expect, it } from "vitest";
import { momentum30, MOMENTUM_DEFAULTS, qualityValue, QV_DEFAULTS, dualMomentum, DUAL_DEFAULTS } from "../src/engine/strategies/portfolio.js";
import { trendTemplate, TREND_TEMPLATE_DEFAULTS, rsi2Pullback, RSI2_DEFAULTS, postEarningsDrift, PEAD_DEFAULTS } from "../src/engine/strategies/swing.js";
import { fundamentalsTable, resultsCalendar } from "../src/engine/data/reference.js";
import { monthKey } from "../src/engine/data/calendar.js";
import type { Params, StrategyCtx, StrategyDef } from "../src/engine/strategy.js";
import type { Dataset, Position } from "../src/engine/types.js";
import { barsFromCloses, bars, dataset, DAY0 } from "./engine-helpers.js";

function ctxAt<P extends Params>(def: StrategyDef<P>, data: Dataset, d: number, params: P, positions: Partial<Position>[] = []): StrategyCtx<P> {
  return { d, day: data.days[d], data, params, prep: def.prepare(data, params), positions: positions as Position[], bookSymbols: new Set(), holidays: [] };
}

/** First calendar index on or after `from` that starts a new month. */
function monthStart(data: Dataset, from: number): number {
  for (let d = from; d < data.days.length; d++) if (monthKey(data.days[d]) !== monthKey(data.days[d - 1])) return d;
  throw new Error("no month start");
}

const wiggle = (i: number) => 1 + 0.01 * Math.sin(i / 3);
const growth = (symbol: string, n: number, dailyPct: number) =>
  barsFromCloses(symbol, Array.from({ length: n }, (_, i) => 100 * (1 + dailyPct / 100) ** i * wiggle(i)));

describe("1. Momentum 30", () => {
  const n = 340;
  const data = dataset([growth("FAST", n, 0.3), growth("MID", n, 0.2), growth("SLOW", n, 0.1), growth("DOWN", n, -0.1)]);
  const p = { ...MOMENTUM_DEFAULTS, top: 2, keepRank: 3 };
  const d = monthStart(data, 300);

  it("ranks by risk-adjusted momentum, skips stocks below their 200-day average, and weights equally", () => {
    const sigs = momentum30.generateSignals(ctxAt(momentum30, data, d, p));
    expect(sigs.map((s) => s.symbol)).toEqual(["FAST", "MID"]);
    expect(sigs.every((s) => s.targetWeight === 0.5)).toBe(true);
  });

  it("keeps a holding until it drops below the keep rank", () => {
    const sigs = momentum30.generateSignals(ctxAt(momentum30, data, d, p, [{ symbol: "SLOW" }]));
    expect(sigs.map((s) => s.symbol).sort()).toEqual(["FAST", "SLOW"]);
    const strict = momentum30.generateSignals(ctxAt(momentum30, data, d, { ...p, keepRank: 2 }, [{ symbol: "SLOW" }]));
    expect(strict.map((s) => s.symbol)).toEqual(["FAST", "MID"]);
  });

  it("rebalances only on the first trading day of a month", () => {
    expect(momentum30.isRebalanceDay(ctxAt(momentum30, data, d, p))).toBe(true);
    expect(momentum30.isRebalanceDay(ctxAt(momentum30, data, d + 1, p))).toBe(false);
  });
});

describe("2. Quality-Value", () => {
  const n = 60;
  const flat = (s: string, price: number) => barsFromCloses(s, new Array(n).fill(price));
  const day = DAY0 + 50;
  const row = (symbol: string, fy: number, roe: number, de = 0.2, ocf = 100, eps = 50, published = DAY0) => ({ symbol, published, fiscalYear: fy, roe, debtToEquity: de, operatingCashFlow: ocf, epsTtm: eps });
  const f = fundamentalsTable([
    row("AAA", 2024, 20), row("AAA", 2023, 18), row("AAA", 2022, 16), // EY 50/500 = 10%
    row("CCC", 2024, 25, 0.1, 100, 25), row("CCC", 2023, 22), row("CCC", 2022, 21), // EY 25/500 = 5%
    row("LOW", 2024, 20), row("LOW", 2023, 14), row("LOW", 2022, 20), // one year below 15%
    row("DEBT", 2024, 20, 0.6), row("DEBT", 2023, 20), row("DEBT", 2022, 20),
    row("BURN", 2024, 20, 0.2, -5), row("BURN", 2023, 20), row("BURN", 2022, 20),
    row("LATE", 2024, 20, 0.2, 100, 50, day + 10), row("LATE", 2023, 20), row("LATE", 2022, 20), // 2024 not public yet
  ]);
  const syms = ["AAA", "CCC", "LOW", "DEBT", "BURN", "LATE"];
  const data = { ...dataset(syms.map((s) => flat(s, 500))), fundamentals: f };

  it("keeps only 3 years of ROE above 15%, low debt and positive cash flow, ranked by earnings yield", () => {
    const sigs = qualityValue.generateSignals(ctxAt(qualityValue, data, 50, { ...QV_DEFAULTS, top: 10 }));
    expect(sigs.map((s) => s.symbol)).toEqual(["AAA", "CCC"]);
    expect(sigs[0].targetWeight).toBe(0.1);
  });

  it("does not use figures published after the day (no look-ahead)", () => {
    const sigs = qualityValue.generateSignals(ctxAt(qualityValue, data, 50, { ...QV_DEFAULTS, top: 10 }));
    expect(sigs.some((s) => s.symbol === "LATE")).toBe(false); // only 2 published years on day 50
  });
});

describe("3. Dual momentum", () => {
  const n = 300;
  const data = dataset([growth("NIFTYBEES", n, 0.08), growth("GOLDBEES", n, 0.02)], { etfs: ["NIFTYBEES", "GOLDBEES"] });

  it("holds the ETF with the better 12-month return when it beats cash", () => {
    const sigs = dualMomentum.generateSignals(ctxAt(dualMomentum, data, 290, DUAL_DEFAULTS));
    expect(sigs).toHaveLength(1);
    expect(sigs[0].symbol).toBe("NIFTYBEES");
  });

  it("holds cash when neither beats the cash rate, and earns that rate on cash", () => {
    const sigs = dualMomentum.generateSignals(ctxAt(dualMomentum, data, 290, { ...DUAL_DEFAULTS, cashRatePct: 40 }));
    expect(sigs).toEqual([]);
    expect(dualMomentum.cashYieldPct!(DUAL_DEFAULTS)).toBe(6.5);
  });
});

describe("4. Trend-template breakout", () => {
  /** Rises for 300 days, moves sideways for 20, then breaks out on 3× volume. */
  function breakout(symbol: string, slope: number) {
    const closes: number[] = [], vols: number[] = [];
    for (let i = 0; i < 300; i++) { closes.push(100 + i * slope); vols.push(1000); }
    const top = closes[299];
    for (let i = 0; i < 20; i++) { closes.push(top - 2 + Math.sin(i)); vols.push(1000); }
    closes.push(top + 3); vols.push(3000);
    return barsFromCloses(symbol, closes, vols, 0.3);
  }
  const data = dataset([breakout("LEAD", 0.5), breakout("B", 0.2), breakout("C", 0.1), growth("WEAK", 321, -0.05)]);
  const d = 320;

  it("buys the strongest stock breaking its 20-day high on volume, with a stop capped at 8%", () => {
    const sigs = trendTemplate.generateSignals(ctxAt(trendTemplate, data, d, TREND_TEMPLATE_DEFAULTS));
    const lead = sigs.find((s) => s.symbol === "LEAD")!;
    expect(lead.action).toBe("BUY");
    expect(lead.stop).toMatchObject({ atrMult: 2, maxPct: 8 });
    expect(sigs.some((s) => s.symbol === "WEAK")).toBe(false);
  });

  it("does not buy without the volume surge", () => {
    const sigs = trendTemplate.generateSignals(ctxAt(trendTemplate, data, d, { ...TREND_TEMPLATE_DEFAULTS, volMult: 4 }));
    expect(sigs.length).toBe(0);
  });
});

describe("5. RSI-2 pullback", () => {
  /** A long uptrend with a sharp 3-day dip at the end. */
  const closes = Array.from({ length: 260 }, (_, i) => 100 + i * 0.3);
  closes.push(closes[259] - 2, closes[259] - 4, closes[259] - 6);
  const data = dataset([barsFromCloses("AAA", closes)]);
  const last = closes.length - 1;

  it("buys an oversold dip above the 200-day average, with a 3 ATR stop and a 10-day limit", () => {
    const s = rsi2Pullback.generateSignals(ctxAt(rsi2Pullback, data, last, RSI2_DEFAULTS))[0];
    expect(s).toMatchObject({ symbol: "AAA", action: "BUY", maxHoldDays: 10 });
    expect(s.stop).toMatchObject({ atrMult: 3 });
  });

  it("sells on a close above the 5-day average", () => {
    const up = [...closes, closes[last] + 8];
    const d2 = dataset([barsFromCloses("AAA", up)]);
    const sigs = rsi2Pullback.generateSignals(ctxAt(rsi2Pullback, d2, up.length - 1, RSI2_DEFAULTS, [{ symbol: "AAA", strategyId: "rsi2-pullback" }]));
    expect(sigs.find((x) => x.action === "SELL")?.reason).toMatch(/5-day average/);
  });
});

describe("6. Post-earnings drift", () => {
  const n = 80;
  const rows: [number, number, number, number, number][] = Array.from({ length: n }, () => [100, 101, 99, 100, 1000]);
  const gap = 60;
  rows[gap] = [105, 110, 104.5, 109.5, 3000]; // +5% gap, 3× volume, closes near the high
  rows[gap + 1] = [109.5, 111, 108, 110, 1500];
  rows[gap + 2] = [110, 110.5, 106, 107, 1200]; // first down close, above the gap-day low
  const b = bars("AAA", rows);
  const data = dataset([b], { results: resultsCalendar(new Map([["AAA", [DAY0 + gap]]])) });

  it("buys after a results-day gap up on heavy volume, with the stop under the gap-day low", () => {
    const s = postEarningsDrift.generateSignals(ctxAt(postEarningsDrift, data, gap, PEAD_DEFAULTS))[0];
    expect(s).toMatchObject({ symbol: "AAA", action: "BUY", maxHoldDays: 40 });
    expect(s.stop).toEqual({ level: 104.5 });
  });

  it("ignores the same gap without a results announcement", () => {
    const none = dataset([b], { results: resultsCalendar(new Map()) });
    expect(postEarningsDrift.generateSignals(ctxAt(postEarningsDrift, none, gap, PEAD_DEFAULTS))).toEqual([]);
  });

  it("pullback mode buys the first down close within 5 days instead", () => {
    const p = { ...PEAD_DEFAULTS, entry: "pullback" };
    expect(postEarningsDrift.generateSignals(ctxAt(postEarningsDrift, data, gap + 1, p))).toEqual([]);
    const s = postEarningsDrift.generateSignals(ctxAt(postEarningsDrift, data, gap + 2, p))[0];
    expect(s.stop).toEqual({ level: 104.5 });
  });
});
