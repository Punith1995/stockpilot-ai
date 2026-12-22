import { describe, expect, it } from "vitest";
import { atr, avgPrior, adx, ema, macd, percentileRanks, rollingMax, rollingMin, rollingVol, roc, rsi, rsScore, sma } from "../src/engine/indicators.js";
import { fillCosts, slipped } from "../src/engine/costs.js";
import { adjustWeights, regimeMultiplier, stopFor, swingQty } from "../src/engine/risk.js";
import { parseEngineConfig } from "../src/engine/config.js";
import { barsFromCandles, isoToDay, dayToIso, suspectGaps } from "../src/engine/data/bars.js";
import { nextTradingDays, weekday } from "../src/engine/data/calendar.js";
import { buildUniverse, parseConstituentsHistory, parseFundamentals } from "../src/engine/data/reference.js";
import { mergeParams, ALL_CONFIGURATIONS, STRATEGIES } from "../src/engine/strategies/index.js";

const cfg = parseEngineConfig({});
const close = (n: number, f: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i));

describe("engine indicators", () => {
  it("SMA and EMA match hand calculations", () => {
    expect(Array.from(sma([1, 2, 3, 4], 2))).toEqual([NaN, 1.5, 2.5, 3.5]);
    const e = ema([1, 2, 3, 4, 5], 3); // seed = 2, k = 0.5
    expect(e[2]).toBe(2);
    expect(e[3]).toBe(3);
    expect(e[4]).toBe(4);
  });

  it("RSI is 100 when prices only rise and lower when they fall", () => {
    const up = rsi(close(20, (i) => 100 + i), 2);
    expect(up[19]).toBe(100);
    const mixed = rsi([10, 11, 10, 9, 8], 2);
    expect(mixed[2]).toBeCloseTo(50, 10); // avg gain 0.5, avg loss 0.5
    expect(mixed[4]).toBeCloseTo(12.5, 10); // Wilder smoothing: gain 0.125, loss 0.875
  });

  it("ATR of constant-range bars equals the range", () => {
    const h = close(30, () => 11), l = close(30, () => 9), c = close(30, () => 10);
    expect(atr(h, l, c, 14)[29]).toBeCloseTo(2, 10);
  });

  it("ADX is high in a steady trend and +DI leads", () => {
    const c = close(80, (i) => 100 + i);
    const h = c.map((x) => x + 0.5), l = c.map((x) => x - 0.5);
    const r = adx(h, l, c, 14);
    expect(r.adx[79]).toBeGreaterThan(50);
    expect(r.plusDI[79]).toBeGreaterThan(r.minusDI[79]);
  });

  it("rolling high and low can exclude today", () => {
    const x = [1, 5, 3, 2, 4];
    expect(rollingMax(x, 3)[4]).toBe(4);
    expect(rollingMax(x, 3, false)[4]).toBe(5);
    expect(rollingMin(x, 2, false)[4]).toBe(2);
  });

  it("average volume uses the days before today only", () => {
    const v = [10, 10, 10, 100];
    expect(avgPrior(v, 3)[3]).toBe(10);
  });

  it("volatility, return and RS score", () => {
    expect(rollingVol(close(30, () => 100), 20)[29]).toBe(0);
    expect(roc([100, 110], 1)[1]).toBeCloseTo(0.1, 10);
    expect(Number.isNaN(rsScore(close(100, (i) => i + 1))[99])).toBe(true); // needs 252 bars
  });

  it("percentile ranks run from 0 to 100", () => {
    expect(percentileRanks([3, 1, 2, NaN])).toEqual([100, 0, 50, NaN]);
  });

  it("never uses future bars: values up to i are the same on truncated data", () => {
    const c = close(300, (i) => 100 + 10 * Math.sin(i / 7) + i * 0.2);
    const h = c.map((x) => x + 1), l = c.map((x) => x - 1);
    const cut = 200;
    const full = [ema(c, 21), rsi(c, 14), macd(c).line, atr(h, l, c, 14), adx(h, l, c, 14).adx, rollingMax(h, 20), rollingVol(c, 50)];
    const part = [ema(c.slice(0, cut), 21), rsi(c.slice(0, cut), 14), macd(c.slice(0, cut)).line, atr(h.slice(0, cut), l.slice(0, cut), c.slice(0, cut), 14), adx(h.slice(0, cut), l.slice(0, cut), c.slice(0, cut), 14).adx, rollingMax(h.slice(0, cut), 20), rollingVol(c.slice(0, cut), 50)];
    full.forEach((f, k) => {
      for (let i = 0; i < cut; i++) {
        if (Number.isNaN(f[i])) expect(Number.isNaN(part[k][i])).toBe(true);
        else expect(part[k][i]).toBeCloseTo(f[i], 9);
      }
    });
  });
});

describe("cost model (Zerodha delivery rates from engine.json)", () => {
  it("charges a ₹1,00,000 buy correctly", () => {
    const b = fillCosts(cfg.costs, "BUY", 100_000);
    expect(b).toMatchObject({ brokerage: 0, stt: 100, exchange: 3.07, sebi: 0.1, stamp: 15, dp: 0 });
    expect(b.gst).toBeCloseTo(0.57, 2);
    expect(b.total).toBeCloseTo(118.74, 2);
  });

  it("charges a ₹1,00,000 sell with the DP charge and no stamp duty", () => {
    const s = fillCosts(cfg.costs, "SELL", 100_000);
    expect(s.stamp).toBe(0);
    expect(s.dp).toBe(15.34);
    expect(s.total).toBeCloseTo(119.08, 2);
  });

  it("caps brokerage per order when a cap is set", () => {
    const c = parseEngineConfig({ costs: { brokeragePct: 0.03, brokerageMaxPerOrder: 20 } }).costs;
    expect(fillCosts(c, "BUY", 1_000_000).brokerage).toBe(20);
  });

  it("slippage makes buys dearer and sells cheaper", () => {
    expect(slipped(cfg.costs, "BUY", 100)).toBeCloseTo(100.1, 10);
    expect(slipped(cfg.costs, "SELL", 100)).toBeCloseTo(99.9, 10);
  });
});

describe("risk manager", () => {
  it("takes the highest stop candidate", () => {
    expect(stopFor({ level: 90, atr: 4, atrMult: 2 }, 100, 2)).toBe(92); // 2 ATR is tighter than the swing low
    expect(stopFor({ level: 95, atr: 4, atrMult: 2 }, 100, 2)).toBe(95);
    expect(stopFor({ atr: 10, atrMult: 2, maxPct: 8 }, 100, 2)).toBe(92); // 8% cap
    expect(stopFor(undefined, 100, 2)).toBeNull();
  });

  it("sizes by risk per trade and respects the position, cash and sector caps", () => {
    const base = { equity: 1_000_000, cash: 1_000_000, fill: 100, stop: 95, regimeMultiplier: 1, sectorValue: 0, exemptFromSector: false, estCostPct: 0 };
    expect(swingQty(cfg.risk, base).qty).toBe(2000); // 10,000 risk ÷ 5
    expect(swingQty(cfg.risk, { ...base, stop: 99.9 }).limitedBy).toBe("max position 20%");
    expect(swingQty(cfg.risk, { ...base, cash: 50_000 }).qty).toBe(500);
    expect(swingQty(cfg.risk, { ...base, sectorValue: 240_000 }).qty).toBe(100); // 10,000 room
    expect(swingQty(cfg.risk, { ...base, regimeMultiplier: 0.5 }).qty).toBe(1000);
    expect(swingQty(cfg.risk, { ...base, stop: 101 }).qty).toBe(0);
  });

  it("trims a sector to the cap and leaves the rest in cash", () => {
    const w = new Map([["A", 0.2], ["B", 0.2], ["C", 0.2], ["ETF", 0.4]]);
    const sector = (s: string) => (s === "ETF" ? null : s === "C" ? "Pharma" : "Banks");
    const r = adjustWeights(cfg.risk, w, sector, 1);
    expect(r.weights.get("A")! + r.weights.get("B")!).toBeCloseTo(0.25, 10);
    expect(r.weights.get("C")).toBe(0.2);
    expect(r.weights.get("ETF")).toBe(0.4);
  });

  it("halves exposure when NIFTY 50 is below its 200-day average", () => {
    expect(regimeMultiplier(cfg.risk, 90, 100, true)).toBe(0.5);
    expect(regimeMultiplier(cfg.risk, 110, 100, true)).toBe(1);
    expect(regimeMultiplier(cfg.risk, 90, 100, false)).toBe(1);
  });
});

describe("data layer", () => {
  it("converts dates and flags suspicious gaps", () => {
    expect(dayToIso(isoToDay("2026-12-08"))).toBe("2026-12-08");
    expect(weekday(isoToDay("2026-12-08"))).toBe(2); // Tuesday
    const b = barsFromCandles("X", [100, 101, 50, 51].map((c, i) => ({ time: Date.parse("2026-01-01T00:00:00+05:30") + i * 86_400_000, open: c, high: c + 1, low: c - 1, close: c, volume: 1 })));
    expect(suspectGaps(b, 25).length).toBe(1);
  });

  it("counts future trading days without weekends and listed holidays", () => {
    const fri = isoToDay("2026-12-04");
    expect(nextTradingDays([fri], fri, 2, ["2026-12-07"]).map(dayToIso)).toEqual(["2026-12-08", "2026-12-09"]);
  });

  it("uses dated index membership when supplied, otherwise today's list", () => {
    const { rows, errors } = parseConstituentsHistory("index,symbol,from,to\nnifty100,AAA,2020-01-01,2022-06-30\nNIFTY 100,BBB,2022-07-01,\nbad,CCC,2020-01-01,");
    expect(errors.length).toBe(1);
    const u = buildUniverse({ large: ["ZZZ"], mid: ["MMM"] }, rows, ["large", "mid"]);
    expect([...u.members("large", isoToDay("2021-01-01"))]).toEqual(["AAA"]);
    expect([...u.members("large", isoToDay("2023-01-01"))]).toEqual(["BBB"]);
    expect([...u.members("mid", isoToDay("2021-01-01"))]).toEqual(["MMM"]);
    expect([...u.members("selected", isoToDay("2021-01-01"))].sort()).toEqual(["AAA", "MMM"]);
    expect(u.isPointInTime("large")).toBe(true);
    expect(u.isPointInTime("mid")).toBe(false);
    expect(u.isPointInTime("selected")).toBe(false);
    const onlyLarge = buildUniverse({ large: ["ZZZ"], mid: ["MMM"] }, [], ["large"]);
    expect([...onlyLarge.members("selected", 1)]).toEqual(["ZZZ"]);
  });

  it("only shows fundamentals that were published by the day asked about", () => {
    const { table } = parseFundamentals("symbol,published,fiscal_year,roe,debt_to_equity,operating_cash_flow,eps_ttm\nAAA,2024-05-20,2024,18,0.2,100,50\nAAA,2025-05-20,2025,20,0.1,120,60");
    expect(table.pointInTime).toBe(true);
    expect(table.asOf("AAA", isoToDay("2024-12-01")).map((r) => r.fiscalYear)).toEqual([2024]);
    expect(table.asOf("AAA", isoToDay("2025-06-01")).map((r) => r.fiscalYear)).toEqual([2025, 2024]);
    expect(parseFundamentals("symbol,fiscal_year,roe\nAAA,2024,18").table.pointInTime).toBe(false);
  });

});

describe("parameters", () => {
  it("merges config layers and rejects unknown keys, wrong types and bad choices", () => {
    const def = ALL_CONFIGURATIONS.find((s) => s.id === "ema-original")!;
    expect(mergeParams(def, { rsiMin: 55 }).rsiMin).toBe(55);
    expect(() => mergeParams(def, { rsiMinn: 25 })).toThrow(/unknown/);
    expect(() => mergeParams(def, { rsiMin: "25" })).toThrow(/number/);
    expect(() => mergeParams(def, { trendFilter: "breakout" })).toThrow(/one of/);
  });
});
