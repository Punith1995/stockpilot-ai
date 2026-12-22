/** The six configurations: registry, switches and the improved filters. */
import { describe, expect, it } from "vitest";
import { ALL_CONFIGURATIONS, STRATEGIES, mergeParams } from "../src/engine/strategies/index.js";
import { momentumPrep, momentumTable } from "../src/engine/strategies/momentum.js";
import { marketCtx } from "../src/engine/strategies/market.js";
import { barsFromCloses, dataset, DAY0, flatIndex } from "./engine-helpers.js";

const def = (id: string) => ALL_CONFIGURATIONS.find((s) => s.id === id)!;
const risingCloses = (n: number) => Array.from({ length: n }, (_, i) => 100 * 1.003 ** i * (1 + 0.004 * Math.sin(i / 3)));

describe("six configurations", () => {
  it("runs the four configurations (the improved swing is the EMA 20/50 cross); the originals stay defined as the rules they build on", () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(["mfm-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(ALL_CONFIGURATIONS.map((s) => s.id)).toEqual(["mfm-original", "swing-original", "ema-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(def("mfm-original").defaults).toMatchObject({ rsiFilter: false, adxFilter: false, sectorFilter: false, niftyTrendFilter: false });
    expect(def("mfm-improved").defaults).toMatchObject({ rsiFilter: true, rsiMin: 55, rsiMax: 75, adxFilter: true, adxMin: 20, sectorFilter: true, niftyTrendFilter: true });
    expect(def("swing-original").defaults).toMatchObject({ volMult: 1.3, dipRsi14Min: 0, brkAdxMin: 0, niftyTrend: false });
    expect(def("swing-improved").name).toBe("Momentum swing – Improved (EMA 20/50 cross)");
    expect(def("swing-improved").summary).toMatch(/20-day EMA crosses above the 50-day EMA/);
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
