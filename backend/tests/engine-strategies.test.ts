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
import { downDayCounts, trendReversal } from "../src/engine/strategies/trend-reversal.js";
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

/**
 * 200 rising candles, a 40-candle downtrend, a bounce and a higher low, then a zig-zag rise. Bar k is the
 * first candle where the trend-reversal rules all pass (volume switched off to find it); its volume is
 * `volume` (2× the usual by default). `after` more candles of the same rise follow.
 */
function reversalMarket(after = 0, volume = 2000): Dataset {
  const c = trend(200);
  for (let i = 0; i < 40; i++) c.push(c[c.length - 1] * 0.993);
  for (let i = 0; i < 10; i++) c.push(c[c.length - 1] * 1.004);
  for (let i = 0; i < 6; i++) c.push(c[c.length - 1] * 0.997);
  for (let i = 0; i < 80; i++) c.push(c[c.length - 1] * (i % 2 ? 0.994 : 1.014));
  const probe = dataset([barsFromCloses("Z", c, undefined, 0.8)], { index: flatIndex(c.length) });
  let k = 250;
  while (!trendReversal.explain!(ctxFor("trend-reversal", probe, { volMult: 0 }, k), "Z")!.entry) k++;
  const cc = c.slice(0, k + 1 + after);
  return dataset([barsFromCloses("Z", cc, cc.map((_, i) => (i === k ? volume : 1000)), 0.8)], { index: flatIndex(cc.length) });
}

/** Uptrend, an 8-day dip, then a rise until the 9 EMA crosses back above the 21 EMA (bar k), on 2× volume. */
function crossoverMarket(): Dataset {
  const c = trend(300);
  for (let i = 0; i < 8; i++) c.push(c[c.length - 1] * 0.994);
  for (let i = 0; i < 15; i++) c.push(c[c.length - 1] * 1.006);
  const e9 = ema(Float64Array.from(c), 9), e21 = ema(Float64Array.from(c), 21);
  let k = 301;
  while (!(e9[k - 1] <= e21[k - 1] && e9[k] > e21[k])) k++;
  const cc = c.slice(0, k + 1);
  return dataset([barsFromCloses("Z", cc, cc.map((_, i) => (i === k ? 2000 : 1000)), 0.8)], { index: flatIndex(cc.length) });
}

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

describe("strategy 2: trend reversal", () => {
  it("counts the candles with the 20 EMA below the 50 EMA over a rolling window", () => {
    const e20 = Float64Array.from([1, 1, 3, 1, 3, 3]), e50 = Float64Array.from([2, 2, 2, 2, 2, 2]);
    expect(Array.from(downDayCounts(e20, e50, 3))).toEqual([1, 2, 2, 2, 1, 1]);
  });

  it("buys the first breakout after a downtrend turns up: 1.5 ATR stop, half at 1.5R, the rest at 3R or trailing, out after 15 days", () => {
    const data = reversalMarket();
    const ev = trendReversal.explain!(ctxFor("trend-reversal", data), "Z")!;
    expect(ev.entry).not.toBeNull();
    for (const re of [/Earlier downtrend/, /Higher low/, /Close above the 50 EMA/, /20 EMA rising/, /9 EMA above the 21 EMA/, /Stronger than NIFTY 50 over the last month/, /NIFTY 50 above its 50-day EMA/, /Breakout/, /Volume/, /RSI/, /First signal/, /Not stretched/]) expect(passed(ev.checks, re)).toBe(true);
    expect(ev.entry!.tag).toBe("Reversal breakout");
    expect(ev.entry!.stop!.atrMult).toBe(1.5);
    expect(ev.entry!.target).toEqual({ r: 1.5, fraction: 0.5, breakeven: true, secondR: 3 });
    expect(ev.entry!.maxHoldDays).toBe(15);
    const z = data.bars.get("Z")!;
    expect(ev.entry!.maxEntryPrice).toBeCloseTo(z.c[z.length - 1] + ev.entry!.stop!.atr!, 6); // no buy after a gap of more than 1 ATR
  });

  it("needs an earlier downtrend: a stock that only went up gets no alert unless that rule is off", () => {
    const c = trend(300);
    const data = dataset([barsFromCloses("U", c, c.map((_, i) => (i === c.length - 1 ? 3000 : 1000)), 0.8)], { index: flatIndex(c.length) });
    const ev = trendReversal.explain!(ctxFor("trend-reversal", data), "U")!;
    expect(passed(ev.checks, /Earlier downtrend/)).toBe(false);
    expect(ev.entry).toBeNull();
    expect(trendReversal.explain!(ctxFor("trend-reversal", data, { downMinDays: 0 }), "U")!.checks.some((x) => /Earlier downtrend/.test(x.label))).toBe(false);
  });

  it("needs volume on the breakout and NIFTY 50 above its 50-day EMA", () => {
    const quiet = reversalMarket(0, 1000);
    const q = trendReversal.explain!(ctxFor("trend-reversal", quiet), "Z")!;
    expect(q.entry).toBeNull();
    expect(passed(q.checks, /Volume/)).toBe(false);
    const z = reversalMarket().bars.get("Z")!;
    const falling = dataset([z], { index: flatIndex(z.length, undefined, false) });
    const f = trendReversal.explain!(ctxFor("trend-reversal", falling), "Z")!;
    expect(passed(f.checks, /NIFTY 50 above its 50-day EMA/)).toBe(false);
    expect(f.entry).toBeNull();
    expect(passed(trendReversal.explain!(ctxFor("trend-reversal", falling, { marketEma: 0, rsMonth: false }), "Z")!.checks, /Breakout/)).toBe(true);
  });

  it("gives one alert per turn: later breakouts in the same rise do not alert again", () => {
    const data = reversalMarket(8);
    const k = data.days.length - 1 - 8;
    expect(trendReversal.explain!(ctxFor("trend-reversal", data, {}, k), "Z")!.entry).not.toBeNull();
    for (let d = k + 1; d < data.days.length; d++) {
      const ev = trendReversal.explain!(ctxFor("trend-reversal", data, {}, d), "Z")!;
      expect(ev.entry).toBeNull();
      expect(ev.watch).toBeNull();
    }
    const again = trendReversal.explain!(ctxFor("trend-reversal", data, { firstWithin: 0, volMult: 0 }, k + 2), "Z")!;
    expect(again.entry).not.toBeNull();
  });

  it("rejects a breakout whose stop would be too far away", () => {
    const ev = trendReversal.explain!(ctxFor("trend-reversal", reversalMarket(), { maxStopPct: 0.5 }), "Z")!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/^breakout rejected: stop 1.5 atr/);
  });

  it("trails the rest after target 1, and can sell on a close below a chosen EMA", () => {
    const data = reversalMarket(6);
    const z = data.bars.get("Z")!;
    const i = z.length - 1;
    const params = mergeParams(def("trend-reversal"), LIQ, { exitEma: 9 });
    const s = trendReversal.rules.prepareSymbol(z, params);
    const ctx = ctxFor("trend-reversal", data, { exitEma: 9 }, i);
    const env = { ctx, b: z, i, symbol: "Z" };
    expect(trendReversal.rules.trail!(s, env, { entryDay: z.day[i - 5], target: { done: false } } as never, null)).toBeNull();
    const hc = Math.max(...Array.from(z.c.slice(i - 5, i + 1)));
    expect(trendReversal.rules.trail!(s, env, { entryDay: z.day[i - 5], target: { done: true } } as never, null)).toBeCloseTo(hc - 2 * s.atr[i], 6);
    const e9 = ema(z.c, 9);
    const below = z.c[i] < e9[i];
    expect(trendReversal.rules.exit(s, env, {} as never, null)?.reason ?? null).toBe(below ? "closed below the 9 EMA" : null);
    const off = trendReversal.rules.prepareSymbol(z, mergeParams(def("trend-reversal"), LIQ));
    expect(trendReversal.rules.exit(off, { ...env, ctx: ctxFor("trend-reversal", data, {}, i) }, {} as never, null)).toBeNull();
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
    const data = reversalMarket();
    const cfg = testConfig({ scan: { lookback: 2, holdWindowDays: 60 } });
    const res = runScan(cfg, data, [{ def: def("trend-reversal"), params: mergeParams(def("trend-reversal"), LIQ), capitalShare: 1 }], ["Z"]);
    const buy = res.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(buy.fresh).toBe(true);
    expect(buy.barsAgo).toBe(0);
    expect(buy.levels!.targetsKind).toBe("strategy");
    expect(buy.levels!.rewardRisk).toBe(1.5);
    const risk = buy.levels!.entry - buy.levels!.stop!;
    expect(buy.sizing!.qty).toBe(Math.min(Math.floor(10_000 / risk), Math.floor(200_000 / buy.levels!.entry)));
    expect(buy.sizing!.maxLoss).toBeCloseTo(buy.sizing!.qty * risk, 0);
    expect(buy.checks.length).toBe(14);
    expect(new Set(res.signals.map((s) => s.key)).size).toBe(res.signals.length);
    expect(res.stocks.find((s) => s.symbol === "Z")!.strategies[0].status).toBe("BUY");
    expect(res.exposure.maxOpenPositions).toBe(10);
  });

  it("keeps an alert from 2 candles ago fresh (the strategy's 3-candle window)", () => {
    const data = reversalMarket(2);
    const res = runScan(testConfig({ scan: { lookback: 2, holdWindowDays: 60 } }), data, [{ def: def("trend-reversal"), params: mergeParams(def("trend-reversal"), LIQ), capitalShare: 1 }], ["Z"]);
    const buy = res.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(buy.barsAgo).toBe(2);
    expect(buy.fresh).toBe(true);
    expect(buy.levels!.entryKind).toBe("filled"); // bought at the open after the signal
    expect(res.signals.filter((s) => s.symbol === "Z" && s.type === "BUY").length).toBe(1);
    const shorter = runScan(testConfig({ scan: { lookback: 2, holdWindowDays: 60 } }), data, [{ def: def("trend-reversal"), params: mergeParams(def("trend-reversal"), LIQ, { window: 2 }), capitalShare: 1 }], ["Z"]);
    expect(shorter.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!.fresh).toBe(false);
  });

  it("keeps a BUY alert when the portfolio limit is full, with a note, so no signal is hidden", () => {
    const z = reversalMarket().bars.get("Z")!;
    const data = dataset([z, barsFromCloses("Y", Array.from({ length: z.length }, () => 100), undefined, 0.5)], { index: flatIndex(z.length) });
    const last = data.days.length - 1;
    const filler = { id: "filler", name: "f", summary: "", kind: "swing" as const, rebalance: "daily" as const, defaults: {}, scenarios: [], requires: {}, universes: () => ["selected" as const], usesRegimeFilter: () => false, prepare: () => null, isRebalanceDay: () => true,
      generateSignals: (ctx: StrategyCtx) => (ctx.d === last - 30 ? [{ symbol: "Y", action: "BUY" as const, reason: "r", stop: { level: 1 } }] : []) };
    const cfg = testConfig({ risk: { maxOpenPositions: 1 }, scan: { holdWindowDays: 60 } });
    const res = runScan(cfg, data, [{ def: filler, params: {}, capitalShare: 0.5 }, { def: def("trend-reversal"), params: mergeParams(def("trend-reversal"), LIQ), capitalShare: 0.5 }], ["Z"]);
    const x = res.signals.find((s) => s.symbol === "Z" && s.strategyId === "trend-reversal")!;
    expect(x.type).toBe("BUY");
    expect(x.sizing!.qty).toBeGreaterThan(0);
    expect(x.note).toMatch(/full/);
    expect(res.portfolioPositions.map((p) => p.symbol)).toEqual(["Y"]);
    expect(res.positions.map((p) => p.symbol).sort()).toEqual(["Y"]); // the BUY fills tomorrow
  });
});
