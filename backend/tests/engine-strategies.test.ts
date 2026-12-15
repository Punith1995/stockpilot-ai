/**
 * The three strategies, each on a small synthetic market built to trigger (or not trigger) one rule.
 * The liquidity floor is switched off because synthetic volumes are tiny.
 */
import { describe, expect, it } from "vitest";
import { Book, newBookState } from "../src/engine/book.js";
import { ema, rollingMax } from "../src/engine/indicators.js";
import { fundamentalsTable } from "../src/engine/data/reference.js";
import { mergeParams, STRATEGIES } from "../src/engine/strategies/index.js";
import { momentumTable } from "../src/engine/strategies/momentum.js";
import { crossAgo, emaCrossover } from "../src/engine/strategies/ema-crossover.js";
import { emaPullback, lastSwingLow } from "../src/engine/strategies/ema-pullback.js";
import { weeklySeries, weekday } from "../src/engine/strategies/weekly.js";
import { runScan } from "../src/engine/scan.js";
import type { StrategyCtx } from "../src/engine/strategy.js";
import type { Bars, Dataset, FundamentalRow } from "../src/engine/types.js";
import { bars, barsFromCloses, dataset, DAY0, flatIndex, testConfig } from "./engine-helpers.js";

type Row = [number, number, number, number, number];
const def = (id: string) => STRATEGIES.find((s) => s.id === id)!;
const LIQ = { minTradedValueCr: 0 };

function ctxFor(id: string, data: Dataset, over: Record<string, unknown> = {}, d = data.days.length - 1): StrategyCtx {
  const x = def(id);
  const params = mergeParams(x, LIQ, over);
  return { d, day: data.days[d], data, params, prep: x.prepare(data, params), positions: [], bookSymbols: new Set(), holidays: [] };
}
const passed = (checks: { label: string; pass: boolean }[], re: RegExp) => checks.find((c) => re.test(c.label))?.pass;

// ------------------------------------------------------------------ markets

const trend = (n: number) => Array.from({ length: n }, (_, i) => 100 * 1.003 ** i * (1 + 0.004 * Math.sin(i / 3)));

/** Uptrend, an 8-day dip, then a rise until the 9 EMA crosses back above the 21 EMA (bar k), on 2× volume; `after` more rising days. */
function crossoverMarket(after = 0, spread = 0.8, withY = false): Dataset {
  const c = trend(300);
  for (let i = 0; i < 8; i++) c.push(c[c.length - 1] * 0.994);
  for (let i = 0; i < 15; i++) c.push(c[c.length - 1] * 1.006);
  const e9 = ema(Float64Array.from(c), 9), e21 = ema(Float64Array.from(c), 21);
  let k = 301;
  while (!(e9[k - 1] <= e21[k - 1] && e9[k] > e21[k])) k++;
  const cc = c.slice(0, k + 1 + after);
  const list = [barsFromCloses("Z", cc, cc.map((_, i) => (i === k ? 2000 : 1000)), spread)];
  if (withY) list.push(barsFromCloses("Y", cc.map(() => 100), undefined, 0.5));
  return dataset(list, { index: flatIndex(cc.length) });
}
const crossDay = (data: Dataset) => { const z = data.bars.get("Z")!; const e9 = ema(z.c, 9), e21 = ema(z.c, 21); let k = 301; while (!(e9[k - 1] <= e21[k - 1] && e9[k] > e21[k])) k++; return k; };

/** Uptrend, a 4-day pullback to the 20 EMA, then a green reversal candle on 1.8× volume. */
function pullbackMarket(lastVolume = 1800): Dataset {
  const c = trend(300);
  for (let i = 0; i < 4; i++) c.push(c[c.length - 1] * 0.99);
  const P = barsFromCloses("P", c, undefined, 0.8);
  const rows: Row[] = [];
  for (let i = 0; i < P.length; i++) rows.push([P.o[i], P.h[i], P.l[i], P.c[i], 1000]);
  const pc = c[c.length - 1];
  rows.push([pc * 0.998, pc * 1.017, pc * 0.995, pc * 1.015, lastVolume]);
  return dataset([bars("P", rows)], { index: flatIndex(rows.length) });
}

/** Eight stocks with different trends over 320 days; F falls. Index drifts up slowly. */
function momentumMarket(n = 320, tail?: (sym: string, i: number, p: number) => number): Dataset {
  const drifts: Record<string, number> = { A: 0.0030, B: 0.0026, C: 0.0022, D: 0.0018, E: 0.0014, F: -0.0012, G: 0.0010, H: 0.0006 };
  const list: Bars[] = Object.entries(drifts).map(([s, dr]) => {
    const closes: number[] = [];
    let p = 100;
    for (let i = 0; i < n; i++) { p *= 1 + dr + 0.006 * Math.sin(i / 4 + s.charCodeAt(0)); if (tail) p = tail(s, i, p); closes.push(p); }
    return barsFromCloses(s, closes, undefined, 0.5);
  });
  const idx = barsFromCloses("NIFTY 50", Array.from({ length: n }, (_, i) => 10_000 * 1.0004 ** i), undefined, 10);
  return dataset(list, { index: idx, sectors: Object.fromEntries(Object.keys(drifts).map((s, k) => [s, `Sec${k % 3}`])) });
}

// ------------------------------------------------------------------ strategy 1

describe("strategy 1: multi-factor momentum", () => {
  it("filters on trend and relative strength, then ranks by the composite score", () => {
    const data = momentumMarket();
    const ctx = ctxFor("multi-factor-momentum", data);
    const t = momentumTable(data, ctx.d, ctx.params as never, ctx.prep as never);
    const f = t.rows.find((r) => r.symbol === "F")!;
    expect(f.eligible).toBe(false);
    expect(passed(f.checks, /200-day SMA \(/)).toBe(false);
    const ranked = t.ranked.map((r) => r.symbol);
    expect(ranked[0]).toBe("A");
    expect(ranked).not.toContain("F");
    expect(ranked.indexOf("B")).toBeLessThan(ranked.indexOf("E"));
    for (const r of t.ranked) {
      expect(r.rsNifty).toBeGreaterThan(0);
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      expect(Number.isFinite(r.m6x) && Number.isFinite(r.m12x) && Number.isFinite(r.volAdj) && Number.isFinite(r.rsSector)).toBe(true);
    }
    // the most recent month is left out of the 6 and 12-month momentum
    const A = data.bars.get("A")!, i = A.length - 1;
    expect(t.ranked[0].m6x).toBeCloseTo(A.c[i - 21] / A.c[i - 21 - 126] - 1, 10);
  });

  it("explains a stock: BUY inside the top N, WATCH between N and the keep rank", () => {
    const data = momentumMarket();
    const top = def("multi-factor-momentum").explain!(ctxFor("multi-factor-momentum", data, { portfolioSize: 2, retainRank: 4 }), "A")!;
    expect(top.entry).not.toBeNull();
    expect(top.entry!.stop!.level).toBeGreaterThan(0);
    const third = ctxFor("multi-factor-momentum", data, { portfolioSize: 2, retainRank: 4 });
    const t = momentumTable(data, third.d, third.params as never, third.prep as never);
    const ev = def("multi-factor-momentum").explain!(third, t.ranked[2].symbol)!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/kept if already held/);
  });

  it("holds the top N at equal weight, keeps holdings inside the keep rank, and sells on a close below the 50-day SMA", () => {
    // A collapses in the last 25 days: below its 50-day SMA, so it is sold between rebalances
    const data = momentumMarket(330, (s, i, p) => (s === "A" && i >= 305 ? p * 0.985 : p));
    const params = mergeParams(def("multi-factor-momentum"), LIQ, { portfolioSize: 3, retainRank: 4, trailingStopPct: 0 });
    const book = new Book(testConfig({ risk: { maxPositionPct: 40 } }), data, [{ def: def("multi-factor-momentum"), params }], newBookState("m", 1_000_000), { journalLimit: 500, recordSignals: true });
    book.run(280, data.days.length - 1);
    const buys = book.signals.filter((s) => s.action === "BUY");
    expect(new Set(buys.filter((s) => s.d === buys[0].d).map((s) => s.symbol)).size).toBe(3);
    const exitA = book.state.trades.find((t) => t.symbol === "A");
    expect(exitA?.exitReason).toMatch(/50-day SMA|momentum|outside the top|no longer eligible/);
    expect(book.state.positions.length).toBeLessThanOrEqual(3);
  });

  it("uses fundamentals only when they are point-in-time and switched on", () => {
    const rows: FundamentalRow[] = ["A", "B", "C", "D", "E", "G", "H"].map((s) => ({ symbol: s, published: DAY0, fiscalYear: 2024, roe: s === "A" ? 5 : 20, debtToEquity: 0.2, operatingCashFlow: 1, epsTtm: 10, revenue: 100, netProfit: 10 }));
    const prevYear = rows.map((r) => ({ ...r, fiscalYear: 2023, published: DAY0 - 300, epsTtm: 8, revenue: 80, netProfit: 8 }));
    const base = momentumMarket();
    const data = { ...base, fundamentals: fundamentalsTable([...rows, ...prevYear]) };
    const on = ctxFor("multi-factor-momentum", data, { useFundamentals: true, minFundScore: 6, wQuality: 10 });
    const t = momentumTable(data, on.d, on.params as never, on.prep as never);
    expect(t.fundamentalsUsed).toBe(true);
    expect(t.rows.find((r) => r.symbol === "A")!.eligible).toBe(false); // ROE 5%: score 5 of 7
    const undated = { ...base, fundamentals: fundamentalsTable(rows.map((r) => ({ ...r, published: null }))) };
    const off = ctxFor("multi-factor-momentum", undated, { useFundamentals: true });
    expect(momentumTable(undated, off.d, off.params as never, off.prep as never).fundamentalsUsed).toBe(false);
  });
});

// ------------------------------------------------------------------ strategy 2

describe("strategy 2: EMA crossover", () => {
  it("counts candles since the cross, and needs the fast EMA still above", () => {
    const fast = Float64Array.from([1, 1, 3, 3, 3, 3]), slow = Float64Array.from([2, 2, 2, 2, 2, 2]);
    expect(crossAgo(fast, slow, 2, 3)).toBe(0);
    expect(crossAgo(fast, slow, 4, 3)).toBe(2);
    expect(crossAgo(fast, slow, 5, 3)).toBe(-1); // 3 candles ago: outside the window
    expect(crossAgo(Float64Array.from([1, 3, 1]), Float64Array.from([2, 2, 2]), 2, 3)).toBe(-1); // crossed back down
  });

  it("alerts when the 9 EMA crosses above the 21 EMA, with a 2 ATR stop, half at 2R and the rest trailing", () => {
    const ev = emaCrossover.explain!(ctxFor("ema-crossover", crossoverMarket()), "Z")!;
    expect(ev.entry?.tag).toBe("9/21 cross");
    expect(ev.entry!.reason).toMatch(/9 EMA crossed above the 21 EMA today/);
    expect(ev.entry!.stop).toEqual({ atr: expect.any(Number), atrMult: 2 });
    expect(ev.entry!.target).toEqual({ r: 2, fraction: 0.5, breakeven: true });
    expect(passed(ev.checks, /Stronger than NIFTY 50/)).toBe(true);
    expect(passed(ev.checks, /200-day SMA/)).toBe(true);
    const fixed = emaCrossover.explain!(ctxFor("ema-crossover", crossoverMarket(), { target2R: 3 }), "Z")!;
    expect(fixed.entry!.target).toEqual({ r: 2, fraction: 0.5, breakeven: true, secondR: 3 });
  });

  it("only takes leaders: a stock weaker than NIFTY 50 gets no alert unless that filter is off", () => {
    const base = crossoverMarket();
    const z = base.bars.get("Z")!;
    const rising = barsFromCloses("NIFTY 50", Array.from({ length: z.length }, (_, i) => 10_000 * 1.006 ** i), undefined, 5);
    const data = dataset([z], { index: rising });
    expect(emaCrossover.explain!(ctxFor("ema-crossover", data), "Z")!.entry).toBeNull();
    expect(emaCrossover.explain!(ctxFor("ema-crossover", data, { leadersOnly: false }), "Z")!.entry).not.toBeNull();
  });

  it("trails the rest after target 1", () => {
    const base = crossoverMarket(20);
    const z = base.bars.get("Z")!;
    const params = mergeParams(def("ema-crossover"), LIQ);
    const s = emaCrossover.rules.prepareSymbol(z, params);
    const i = z.length - 1;
    const ctx = ctxFor("ema-crossover", base, {}, i);
    const env = { ctx, b: z, i, symbol: "Z" };
    expect(emaCrossover.rules.trail!(s, env, { entryDay: z.day[i - 10], target: { done: false } } as never, null)).toBeNull();
    const hc = Math.max(...Array.from(z.c.slice(i - 10, i + 1)));
    expect(emaCrossover.rules.trail!(s, env, { entryDay: z.day[i - 10], target: { done: true } } as never, null)).toBeCloseTo(hc - 3 * s.atr[i], 6);
  });

  it("keeps the cross in view for 3 candles but gives one alert per cross", () => {
    const data = crossoverMarket(3);
    const k = crossDay(data);
    const at = (d: number) => emaCrossover.explain!(ctxFor("ema-crossover", data, {}, d), "Z")!;
    expect(at(k).entry).not.toBeNull();
    expect(at(k + 1).entry).toBeNull();
    expect(at(k + 1).checks[0]).toEqual(expect.objectContaining({ pass: true, label: expect.stringMatching(/1 candle ago/) }));
    expect(at(k + 2).checks[0].label).toMatch(/2 candles ago/);
    expect(at(k + 3).checks[0].pass).toBe(false); // outside the 3-candle window
    const book = new Book(testConfig(), data, [{ def: def("ema-crossover"), params: mergeParams(def("ema-crossover"), LIQ) }], newBookState("x", 1_000_000), { journalLimit: 100, recordSignals: true });
    book.run(k - 5, data.days.length - 1);
    expect(book.signals.filter((x) => x.action === "BUY" && x.symbol === "Z").map((x) => x.d)).toEqual([k]);
  });

  it("alerts when the 20 EMA crosses above the 50 EMA within 3 candles", () => {
    const c: number[] = [];
    for (let i = 0; i < 260; i++) c.push(200 * 0.998 ** i);
    for (let i = 0; i < 80; i++) c.push(c[c.length - 1] * 1.006);
    const e20 = ema(Float64Array.from(c), 20), e50 = ema(Float64Array.from(c), 50);
    let k = 261;
    while (!(e20[k - 1] <= e50[k - 1] && e20[k] > e50[k])) k++;
    const cc = c.slice(0, k + 2); // the cross was 1 candle ago
    const data = dataset([barsFromCloses("Z", cc, undefined, 0.5)], { index: flatIndex(cc.length) });
    const plain = { use9x21: false, trendFilter: "none", leadersOnly: false };
    const yesterday = emaCrossover.explain!(ctxFor("ema-crossover", data, plain, k), "Z")!;
    expect(yesterday.entry?.tag).toBe("20/50 cross");
    const today = emaCrossover.explain!(ctxFor("ema-crossover", data, plain), "Z")!;
    expect(today.checks[0].label).toMatch(/20 EMA crossed above the 50 EMA 1 candle ago/);
    expect(today.entry).toBeNull(); // already alerted yesterday
  });

  it("rejects a cross whose 2 ATR stop is more than 8% away", () => {
    const ev = emaCrossover.explain!(ctxFor("ema-crossover", crossoverMarket(0, 12)), "Z")!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/rejected/);
  });

  it("applies the optional filters only when switched on", () => {
    const data = crossoverMarket();
    expect(emaCrossover.explain!(ctxFor("ema-crossover", data), "Z")!.checks.length).toBe(5);
    expect(emaCrossover.explain!(ctxFor("ema-crossover", data, { trendFilter: "none", leadersOnly: false }), "Z")!.checks.length).toBe(3);
    const strict = emaCrossover.explain!(ctxFor("ema-crossover", data, { volMult: 5 }), "Z")!;
    expect(strict.entry).toBeNull();
    expect(emaCrossover.explain!(ctxFor("ema-crossover", data, { trendFilter: "none" }), "Z")!.checks.some((x) => /200-day SMA/.test(x.label))).toBe(false);
  });

  it("sells when the same EMA pair crosses back down", () => {
    const base = crossoverMarket();
    const z = base.bars.get("Z")!;
    const closes = [...z.c];
    for (let i = 0; i < 25; i++) closes.push(closes[closes.length - 1] * 0.993);
    const b = barsFromCloses("Z", closes, undefined, 0.8);
    const params = mergeParams(def("ema-crossover"), LIQ);
    const s = emaCrossover.rules.prepareSymbol(b, params);
    const e9 = ema(b.c, 9), e21 = ema(b.c, 21);
    let j = z.length;
    while (!(e9[j - 1] >= e21[j - 1] && e9[j] < e21[j])) j++;
    const data = dataset([b], { index: flatIndex(closes.length) });
    const ctx = ctxFor("ema-crossover", data, {}, j);
    const pos = (tag: string) => ({ tag }) as never;
    expect(emaCrossover.rules.exit(s, { ctx, b, i: j, symbol: "Z" }, pos("9/21 cross"), null)?.reason).toBe("9 EMA crossed below the 21 EMA");
    expect(emaCrossover.rules.exit(s, { ctx, b, i: j, symbol: "Z" }, pos("20/50 cross"), null)).toBeNull();
  });
});

describe("strategy 3: EMA trend pullback", () => {
  it("only uses complete weeks: a week counts from its Friday, or from the next week after a Friday holiday", () => {
    const mon = DAY0 + 3; // DAY0 is a Friday
    expect(weekday(mon)).toBe(1);
    const days = [mon, mon + 1, mon + 2, mon + 3, mon + 4, mon + 7, mon + 8, mon + 9, mon + 10, mon + 14]; // second Friday (mon + 11) is a holiday
    const b = bars("W", days.map((_, k) => [10 + k, 11 + k, 9 + k, 10 + k, 1] as Row));
    days.forEach((d, k) => { b.day[k] = d; });
    const w = weeklySeries(b);
    expect([...w.completeAt]).toEqual([-1, -1, -1, -1, 0, 0, 0, 0, 0, 1]);
    expect(w.c[1]).toBe(18); // the holiday week closes on its Thursday
  });

  it("buys a 9/21 EMA crossover in a weekly and daily uptrend", () => {
    const ev = emaPullback.explain!(ctxFor("ema-pullback", crossoverMarket()), "Z")!;
    expect(ev.entry?.tag).toBe("Crossover");
    expect(ev.entry!.target).toEqual({ r: 2, fraction: 0.5, breakeven: true, secondR: 3 });
    expect(passed(ev.checks, /Weekly close above/)).toBe(true);
  });

  it("buys a pullback to the 20 EMA that closes back above it on a bullish reversal candle", () => {
    const ev = emaPullback.explain!(ctxFor("ema-pullback", pullbackMarket()), "P")!;
    expect(ev.entry?.tag).toBe("Pullback");
    expect(emaPullback.explain!(ctxFor("ema-pullback", pullbackMarket(), { entryMethod: "crossover" }), "P")!.entry).toBeNull();
    const quiet = emaPullback.explain!(ctxFor("ema-pullback", pullbackMarket(900)), "P")!; // volume below average
    expect(quiet.entry).toBeNull();
    expect(passed(quiet.checks, /Volume/)).toBe(false);
  });

  it("stop: the higher of 2 ATR and a confirmed swing low at least 1 ATR below; rejects risk above the limit", () => {
    const rows: Row[] = [[10, 11, 9, 10, 1], [10, 11, 8, 10, 1], [10, 11, 6, 10, 1], [10, 11, 7, 10, 1], [10, 11, 8.5, 10, 1], [10, 11, 9, 10, 1]];
    expect(lastSwingLow(bars("S", rows), 5, 10)).toBe(6);
    expect(lastSwingLow(bars("S", rows), 3, 10)).toBeNull(); // not confirmed yet: needs two higher lows after it
    const ev = emaPullback.explain!(ctxFor("ema-pullback", pullbackMarket(), { maxRiskPct: 1 }), "P")!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/rejected/);
  });

  it("sells when the 9 EMA falls below the 21 EMA", () => {
    const base = crossoverMarket();
    const z = base.bars.get("Z")!;
    const closes = [...z.c];
    for (let i = 0; i < 25; i++) closes.push(closes[closes.length - 1] * 0.993);
    const data = dataset([barsFromCloses("Z", closes, closes.map((_, i) => (i === z.length - 1 ? 2000 : 1000)), 0.8)], { index: flatIndex(closes.length) });
    const book = new Book(testConfig(), data, [{ def: def("ema-pullback"), params: mergeParams(def("ema-pullback"), LIQ, { entryMethod: "crossover" }) }], newBookState("e", 1_000_000), { journalLimit: 100, recordSignals: true });
    book.run(z.length - 1, data.days.length - 1);
    const t = book.state.trades.filter((x) => x.symbol === "Z");
    expect(t.length).toBeGreaterThan(0);
    expect(t[t.length - 1].exitReason).toMatch(/9 EMA fell below the 21 EMA|stop|50 EMA|weekly/);
    expect(t[t.length - 1].remainingQty).toBe(0);
  });
});

// ------------------------------------------------------------------ execution and the scan

describe("execution rules", () => {
  it("when one candle touches both the stop and the target, the stop is taken", () => {
    const rows: Row[] = [[100, 101, 99, 100, 1000], [100, 101, 99, 100, 1000], [100, 115, 90, 100, 1000], [100, 101, 99, 100, 1000]]; // fills at the open of day 2
    const data = dataset([bars("AAA", rows)]);
    const s = { id: "s", name: "s", summary: "", kind: "swing" as const, rebalance: "daily" as const, defaults: {}, scenarios: [], requires: {}, universes: () => ["selected" as const], usesRegimeFilter: () => false, prepare: () => null, isRebalanceDay: () => true,
      generateSignals: (ctx: StrategyCtx) => (ctx.d === 1 ? [{ symbol: "AAA", action: "BUY" as const, reason: "r", stop: { level: 95 }, target: { r: 1, fraction: 1, breakeven: false } }] : []) };
    const book = new Book(testConfig(), data, [{ def: s, params: {} }], newBookState("t", 1_000_000), { journalLimit: 50 });
    book.run(0, 3);
    expect(book.state.trades[0].exitReason).toBe("stop");
    expect(book.state.trades[0].exitPrice).toBe(95);
  });
});

describe("daily scan", () => {
  it("gives a fresh BUY with levels, a risk-based quantity and the conditions behind it", () => {
    const data = crossoverMarket();
    const cfg = testConfig({ scan: { lookback: 2, holdWindowDays: 60 } });
    const res = runScan(cfg, data, [{ def: def("ema-crossover"), params: mergeParams(def("ema-crossover"), LIQ), capitalShare: 1 }], ["Z"]);
    const buy = res.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(buy.fresh).toBe(true);
    expect(buy.barsAgo).toBe(0);
    expect(buy.levels!.targetsKind).toBe("strategy");
    expect(buy.levels!.rewardRisk).toBe(2);
    const risk = buy.levels!.entry - buy.levels!.stop!;
    expect(buy.sizing!.qty).toBe(Math.min(Math.floor(10_000 / risk), Math.floor(200_000 / buy.levels!.entry)));
    expect(buy.sizing!.maxLoss).toBeCloseTo(buy.sizing!.qty * risk, 0);
    expect(buy.checks.length).toBe(5);
    expect(new Set(res.signals.map((s) => s.key)).size).toBe(res.signals.length);
    expect(res.stocks.find((s) => s.symbol === "Z")!.strategies[0].status).toBe("BUY");
    expect(res.exposure.maxOpenPositions).toBe(10);
  });

  it("keeps a cross from 2 candles ago as a fresh alert (the strategy's 3-candle window)", () => {
    const data = crossoverMarket(2);
    const res = runScan(testConfig({ scan: { lookback: 2, holdWindowDays: 60 } }), data, [{ def: def("ema-crossover"), params: mergeParams(def("ema-crossover"), LIQ), capitalShare: 1 }], ["Z"]);
    const buy = res.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(buy.barsAgo).toBe(2);
    expect(buy.fresh).toBe(true);
    expect(buy.levels!.entryKind).toBe("filled"); // bought at the open after the cross
    const shorter = runScan(testConfig({ scan: { lookback: 2, holdWindowDays: 60 } }), data, [{ def: def("ema-crossover"), params: mergeParams(def("ema-crossover"), LIQ, { window9x21: 2, use20x50: false }), capitalShare: 1 }], ["Z"]);
    expect(shorter.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!.fresh).toBe(false);
  });

  it("keeps a BUY alert when the portfolio limit is full, with a note, so no signal is hidden", () => {
    const data = crossoverMarket(0, 0.8, true);
    const last = data.days.length - 1;
    const filler = { id: "filler", name: "f", summary: "", kind: "swing" as const, rebalance: "daily" as const, defaults: {}, scenarios: [], requires: {}, universes: () => ["selected" as const], usesRegimeFilter: () => false, prepare: () => null, isRebalanceDay: () => true,
      generateSignals: (ctx: StrategyCtx) => (ctx.d === last - 30 ? [{ symbol: "Y", action: "BUY" as const, reason: "r", stop: { level: 1 } }] : []) };
    const cfg = testConfig({ risk: { maxOpenPositions: 1 }, scan: { holdWindowDays: 60 } });
    const res = runScan(cfg, data, [{ def: filler, params: {}, capitalShare: 0.5 }, { def: def("ema-crossover"), params: mergeParams(def("ema-crossover"), LIQ), capitalShare: 0.5 }], ["Z"]);
    const x = res.signals.find((s) => s.symbol === "Z" && s.strategyId === "ema-crossover")!;
    expect(x.type).toBe("BUY");
    expect(x.sizing!.qty).toBeGreaterThan(0);
    expect(x.note).toMatch(/full/);
    expect(res.portfolioPositions.map((p) => p.symbol)).toEqual(["Y"]);
    expect(res.positions.map((p) => p.symbol).sort()).toEqual(["Y"]); // the BUY fills tomorrow
  });
});
