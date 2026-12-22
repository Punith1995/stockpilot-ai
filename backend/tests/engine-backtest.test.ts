import { describe, expect, it } from "vitest";
import { Book, newBookState } from "../src/engine/book.js";
import { computeMetrics } from "../src/engine/backtest/metrics.js";
import { benchmarkFor, equityCsv, inOutSample, rangeFor, readiness, runRange, sensitivity, tradesCsv, walkForward } from "../src/engine/backtest/run.js";
import { barsUntil } from "../src/engine/data/bars.js";
import { buildDataset } from "../src/engine/data/dataset.js";
import { buildUniverse, fundamentalsTable, resultsCalendar } from "../src/engine/data/reference.js";
import { mergeParams, ALL_CONFIGURATIONS, STRATEGIES } from "../src/engine/strategies/index.js";
import type { Bars, Dataset, FundamentalRow } from "../src/engine/types.js";
import { emptyBars } from "../src/engine/data/bars.js";
import { DAY0, testConfig } from "./engine-helpers.js";

/** Deterministic random market: 14 stocks, 4 ETFs and an index over `n` days, with results dates and fundamentals. */
function market(n = 1100): Dataset {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const series = (symbol: string, drift: number, vol: number, start = 100): Bars => {
    const b = emptyBars(symbol, n);
    let p = start;
    for (let i = 0; i < n; i++) {
      const o = p * (1 + (rnd() - 0.5) * vol * 0.5);
      p = Math.max(1, p * (1 + drift + (rnd() - 0.5) * vol));
      const results = i % 91 === 45;
      const c = results && rnd() > 0.5 ? p * 1.07 : p;
      const oo = results && c > p ? p * 1.05 : o;
      p = c;
      b.day[i] = DAY0 + i; b.o[i] = oo; b.c[i] = c;
      b.h[i] = Math.max(oo, c) * (1 + rnd() * 0.01); b.l[i] = Math.min(oo, c) * (1 - rnd() * 0.01);
      b.v[i] = Math.round(1000 * (0.5 + rnd()) * (rnd() > 0.93 || results ? 3 : 1));
    }
    return b;
  };
  const stocks = Array.from({ length: 14 }, (_, k) => series(`S${k}`, 0.0002 + k * 0.00006, 0.035));
  const etfs = ["NIFTYBEES", "GOLDBEES", "BANKBEES", "JUNIORBEES"].map((s, k) => series(s, 0.0003 + k * 0.0001, 0.015));
  const index = series("NIFTY 50", 0.0004, 0.012, 10_000);
  const all = stocks.map((b) => b.symbol);
  const results = new Map(all.map((s) => [s, Array.from({ length: Math.floor(n / 91) }, (_, q) => DAY0 + q * 91 + 45)]));
  const rows: FundamentalRow[] = [];
  for (const s of all) for (let y = 0; y < 4; y++) rows.push({ symbol: s, published: DAY0 + y * 365 + 30, fiscalYear: 2020 + y, roe: 12 + ((s.charCodeAt(1) + y) % 10), debtToEquity: 0.3, operatingCashFlow: 10, epsTtm: 5 + y, revenue: 100 + y * 12, netProfit: 10 + y });
  return buildDataset({
    bars: new Map([...stocks, ...etfs].map((b) => [b.symbol, b])), index,
    universe: buildUniverse({ large: all.slice(0, 8), mid: all.slice(8) }),
    sectors: new Map(all.map((s, k) => [s, `Sector${k % 4}`])),
    etfs: ["NIFTYBEES", "GOLDBEES", "BANKBEES", "JUNIORBEES"],
    fundamentals: fundamentalsTable(rows), results: resultsCalendar(results),
  });
}

/** The same market cut off after calendar index `cut`: nothing after that day exists. */
function truncate(data: Dataset, cut: number): Dataset {
  const day = data.days[cut];
  const bars = new Map([...data.bars].map(([s, b]) => [s, barsUntil(b, day)]));
  return buildDataset({ bars, index: barsUntil(data.index, day), universe: data.universe, sectors: data.sectors, etfs: [...data.etfs], fundamentals: data.fundamentals, results: data.results });
}

const cfg = testConfig({ costs: { slippageBps: 10 }, risk: { regimeFilter: { enabled: true } } });
const DATA = market();
/** The synthetic market trades little, so the liquidity floor is switched off; other settings stay at their defaults. */
const TEST_PARAMS: Record<string, Record<string, unknown>> = {
  "mfm-original": { minTradedValueCr: 0, portfolioSize: 5, retainRank: 8 },
  "swing-original": { minTradedValueCr: 0 },
  "ema-original": { minTradedValueCr: 0 },
};

describe("no look-ahead", () => {
  for (const def of STRATEGIES) {
    it(`${def.id}: signals up to any day are the same when later data does not exist`, () => {
      const params = mergeParams(def, TEST_PARAMS[def.id]);
      const cut = 900;
      const full = new Book(cfg, DATA, [{ def, params }], newBookState("a", 1_000_000), { journalLimit: 0, recordSignals: true });
      full.run(300, DATA.days.length - 1);
      const cutData = truncate(DATA, cut);
      const part = new Book(cfg, cutData, [{ def, params }], newBookState("b", 1_000_000), { journalLimit: 0, recordSignals: true });
      part.run(300, cut);
      const upTo = (xs: typeof full.signals) => xs.filter((s) => s.d <= cut).map((s) => `${s.d}|${s.symbol}|${s.action}|${s.reason}`);
      expect(upTo(part.signals)).toEqual(upTo(full.signals));
      const tradesBefore = (b: Book) => b.state.trades.filter((t) => t.exitDay <= DATA.days[cut]).map((t) => `${t.symbol}|${t.exitDay}|${t.netPnl}`);
      expect(tradesBefore(part)).toEqual(tradesBefore(full));
    });
  }

  it("every original strategy produces at least one signal on the test market", () => {
    for (const def of ALL_CONFIGURATIONS.filter((d) => d.id.endsWith("-original"))) {
      const params = mergeParams(def, TEST_PARAMS[def.id]);
      const b = new Book(cfg, DATA, [{ def, params }], newBookState("x", 1_000_000), { journalLimit: 0, recordSignals: true });
      b.run(300, DATA.days.length - 1);
      expect(b.signals.length, def.id).toBeGreaterThan(0);
    }
  });
});

describe("metrics", () => {
  it("computes CAGR, drawdown, exposure and win rate from known numbers", () => {
    const eq = [
      { day: 0, equity: 100, invested: 50 },
      { day: 182, equity: 150, invested: 75 },
      { day: 365, equity: 120, invested: 60 },
      { day: 730, equity: 400, invested: 200 },
    ];
    const t = (positionId: string, netPnl: number) => ({ positionId, strategyId: "s", symbol: "A", tag: null, entryDay: 0, entryPrice: 10, exitDay: 1, exitPrice: 11, qty: 10, grossPnl: netPnl, costs: 0, netPnl, rMultiple: null, daysHeld: 1, exitReason: "x" });
    const m = computeMetrics(eq, [t("P1", 30), t("P1", -10), t("P2", -5)], { costs: 2, slippage: 1, traded: 1540 }, 100, 0);
    expect(m.cagrPct).toBeCloseTo(100, 0); // 100 → 400 over 2 years
    expect(m.maxDrawdownPct).toBe(20); // 150 → 120
    expect(m.exposurePct).toBe(50);
    expect(m.positions).toBe(2);
    expect(m.winRatePct).toBe(50); // P1 nets +20, P2 −5
    expect(m.calmar).toBeCloseTo(5, 1);
  });
});

describe("backtest runs", () => {
  const def = ALL_CONFIGURATIONS.find((s) => s.id === "mfm-original")!;
  const params = mergeParams(def, TEST_PARAMS[def.id]);

  it("runs a range and reports costs; open positions are marked to the last close", () => {
    const { fromD, toD } = rangeFor(DATA, 2);
    const r = runRange(cfg, DATA, [{ def, params }], fromD, toD, 1_000_000);
    expect(r.equity.length).toBe(toD - fromD + 1);
    expect(r.metrics.costs).toBeGreaterThan(0);
    expect(r.metrics.positions).toBeGreaterThan(0);
    expect(r.open.length).toBeGreaterThan(0);
    expect(equityCsv(r.equity).split("\n")[0]).toBe("date,equity,invested,drawdown_pct");
    expect(tradesCsv(r.trades).split("\n").length).toBe(r.trades.length + 2);
  });

  it("splits into in-sample and out-of-sample, and runs the sensitivity report", async () => {
    const { fromD, toD } = rangeFor(DATA, 2);
    const split = await inOutSample(cfg, DATA, [{ def, params }], fromD, toD, 1_000_000, 0.3);
    expect(split.inSample.days).toBeGreaterThan(split.outOfSample.days);
    const rows = await sensitivity(cfg, DATA, def, (x) => mergeParams(def, TEST_PARAMS[def.id], x), fromD, toD, 1_000_000, new Map());
    expect(rows.map((r) => r.name)).toEqual(["Current settings", ...def.scenarios.map((s) => s.name)]);
  });

  it("walk-forward picks settings on training years and joins the test years", async () => {
    const { fromD, toD } = rangeFor(DATA, 3);
    const wf = await walkForward(cfg, DATA, def, (x) => mergeParams(def, TEST_PARAMS[def.id], x), fromD, toD, 1_000_000, 1, 0.5, new Map());
    expect(wf.folds.length).toBeGreaterThan(0);
    expect(wf.combined).not.toBeNull();
    for (const f of wf.folds) expect(f.testFrom > f.trainTo).toBe(true);
  });

  it("warns about survivorship bias and runs momentum on prices only without point-in-time fundamentals", () => {
    expect(readiness(def, params, DATA).warnings.join(" ")).toMatch(/survivorship/);
    const withFund = mergeParams(def, TEST_PARAMS[def.id], { useFundamentals: true });
    expect(readiness(def, withFund, { ...DATA, fundamentals: null }).warnings.join(" ")).toMatch(/price-only/);
    const undated = { ...DATA, fundamentals: fundamentalsTable([{ symbol: "S1", published: null, fiscalYear: 2024, roe: 20, debtToEquity: 0.1, operatingCashFlow: 1, epsTtm: 1, revenue: null, netProfit: null }]) };
    expect(readiness(def, withFund, undated).warnings.join(" ")).toMatch(/look-ahead/);
    expect(readiness(def, withFund, undated).blocked).toBeNull();
  });

  it("reports profit factor, holding period, gross return, yearly and monthly returns and the NIFTY 50 benchmark", () => {
    const { fromD, toD } = rangeFor(DATA, 2);
    const r = runRange(cfg, DATA, [{ def, params }], fromD, toD, 1_000_000);
    expect(r.metrics.grossReturnPct).toBeGreaterThan(r.metrics.totalReturnPct);
    expect(r.metrics.avgHoldingDays).toBeGreaterThan(0);
    expect(r.yearly.length).toBeGreaterThanOrEqual(2);
    expect(r.monthly.length).toBeGreaterThan(20);
    const compounded = r.yearly.reduce((a, y) => a * (1 + y.returnPct / 100), 1);
    expect((compounded - 1) * 100).toBeCloseTo(r.metrics.totalReturnPct, 0);
    const b = benchmarkFor(cfg, DATA, fromD, toD)!;
    expect(b.name).toBe("NIFTY 50");
    expect(b.totalReturnPct).toBeCloseTo((DATA.index.c[DATA.indexLast[toD]] / DATA.index.c[DATA.indexLast[fromD]] - 1) * 100, 1);
  });
});
