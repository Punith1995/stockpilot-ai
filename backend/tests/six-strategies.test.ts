/** The six configurations: registry, switches and the improved filters. */
import { describe, expect, it } from "vitest";
import { STRATEGIES, mergeParams } from "../src/engine/strategies/index.js";
import { momentumPrep, momentumTable } from "../src/engine/strategies/momentum.js";
import { marketCtx } from "../src/engine/strategies/market.js";
import { barsFromCloses, dataset, DAY0, flatIndex } from "./engine-helpers.js";

const def = (id: string) => STRATEGIES.find((s) => s.id === id)!;
const risingCloses = (n: number) => Array.from({ length: n }, (_, i) => 100 * 1.003 ** i * (1 + 0.004 * Math.sin(i / 3)));

describe("six configurations", () => {
  it("registers the six in the spec's order, with the originals' defaults unchanged by the improvements", () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(["mfm-original", "swing-original", "ema-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(def("mfm-original").defaults).toMatchObject({ rsiFilter: false, adxFilter: false, sectorFilter: false, niftyTrendFilter: false });
    expect(def("mfm-improved").defaults).toMatchObject({ rsiFilter: true, rsiMin: 55, rsiMax: 75, adxFilter: true, adxMin: 20, sectorFilter: true, niftyTrendFilter: true });
    expect(def("swing-original").defaults).toMatchObject({ volMult: 1.3, dipRsi14Min: 0, brkAdxMin: 0, niftyTrend: false });
    expect(def("swing-improved").defaults).toMatchObject({ volMult: 1.5, dipRsi14Min: 50, brkRsiMin: 55, brkRsiMax: 75, brkAdxMin: 20, niftyTrend: true });
    expect(def("ema-original").defaults).toMatchObject({ mode: "crossover", rsiMax: 100, adxMin: 0, slowRisingDays: 0, niftyTrend: false });
    expect(def("ema-improved").defaults).toMatchObject({ mode: "trend", rsiMin: 55, rsiMax: 70, adxMin: 20, slowRisingDays: 10, volMult: 1.3, niftyTrend: true, stopAtr: 2, maxStopPct: 8 });
  });

  it("the improved momentum RSI filter fails a stock whose RSI(14) is above the band, and the original shows no RSI check", () => {
    const data = dataset([barsFromCloses("Z", risingCloses(320))], { index: flatIndex(320) });
    const d = data.days.length - 1;
    const pI = mergeParams(def("mfm-improved"), { minTradedValueCr: 0 });
    const rowI = momentumTable(data, d, pI, momentumPrep(data, pI)).rows.find((r) => r.symbol === "Z")!;
    const rsi = rowI.checks.find((k) => k.label.startsWith("RSI(14)"));
    expect(rsi?.pass).toBe(false);
    expect(rowI.eligible).toBe(false);
    const pO = mergeParams(def("mfm-original"), { minTradedValueCr: 0 });
    const rowO = momentumTable(data, d, pO, momentumPrep(data, pO)).rows.find((r) => r.symbol === "Z")!;
    expect(rowO.checks.some((k) => k.label.startsWith("RSI(14)"))).toBe(false);
  });

  it("the NIFTY 50 trend check is true on a rising index and false on a falling one", () => {
    const rising = dataset([barsFromCloses("Z", risingCloses(120))], { index: flatIndex(120, DAY0, true) });
    expect(marketCtx(rising).indexAboveSma(rising.days.length - 1, 50)).toBe(true);
    const falling = dataset([barsFromCloses("Z", risingCloses(120))], { index: flatIndex(120, DAY0, false) });
    expect(marketCtx(falling).indexAboveSma(falling.days.length - 1, 50)).toBe(false);
  });
});

import { fundamentalScore } from "../src/engine/analysis.js";
describe("fundamentals rating", () => {
  const row = (over: Record<string, unknown>) => ({ symbol: "A", published: 1, fiscalYear: 2026, roe: null, debtToEquity: null, operatingCashFlow: null, epsTtm: null, revenue: null, netProfit: null, ...over });
  it("rates a single-year file on the checks it can make (ROE, debt, earnings yield)", () => {
    const s = fundamentalScore([row({ roe: 20, debtToEquity: 0.5, epsTtm: 10 })], 100)!;
    expect(s.known).toBe(3);
    expect(s.score).toBe(3);
    expect(s.label).toBe("Strong");
  });
  it("keeps the full seven-check rating unchanged", () => {
    const rows = [row({ fiscalYear: 2026, roe: 20, debtToEquity: 0.5, operatingCashFlow: 5, epsTtm: 10, revenue: 200, netProfit: 40 }), row({ fiscalYear: 2025, revenue: 100, netProfit: 20, epsTtm: 5 })];
    const s = fundamentalScore(rows, 100)!;
    expect(s.known).toBe(7);
    expect(s.score).toBe(7);
    expect(s.label).toBe("Strong");
  });
});
