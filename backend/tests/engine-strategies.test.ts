/**
 * The three strategies, each on a small synthetic market built to trigger (or not trigger) one rule.
 * The liquidity floor is switched off because synthetic volumes are tiny.
 */
import { describe, expect, it } from "vitest";
import { Book, newBookState } from "../src/engine/book.js";
import { ema, rollingMax } from "../src/engine/indicators.js";
import { fundamentalsTable } from "../src/engine/data/reference.js";
import { mergeParams, STRATEGIES } from "../src/engine/strategies/index.js";
import { MOMENTUM_DEFAULTS, momentumPrep, momentumTable } from "../src/engine/strategies/momentum.js";
import { momentumSwing } from "../src/engine/strategies/momentum-swing.js";
import { crossAgo, emaCross } from "../src/engine/strategies/ema-cross.js";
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

/** A steady leader for 320 candles, a 3-candle dip, then a close above the previous candle's high (the last candle), then `next` more candles (× each). */
function dipMarket(next: number[] = []): Dataset {
  const c = trend(320);
  for (let i = 0; i < 3; i++) c.push(c[c.length - 1] * 0.985);
  c.push(c[c.length - 1] * 1.02);
  for (const k of next) c.push(c[c.length - 1] * k);
  return dataset([barsFromCloses("Z", c, undefined, 0.8)], { index: flatIndex(c.length) });
}

/** A steady leader for 320 candles, then a 3% jump to a new 10-day high on `volume` (1,000 is the average). */
function breakoutMarket(volume: number): Dataset {
  const c = trend(320);
  c.push(c[c.length - 1] * 1.03);
  return dataset([barsFromCloses("Z", c, c.map((_, i) => (i === c.length - 1 ? volume : 1000)), 0.8)], { index: flatIndex(c.length) });
}

/** A steady leader, a 30-candle decline (the 20 EMA falls under the 50 EMA), then a rise until the 20 EMA crosses back above the 50 EMA (the last candle), then `after` more rising candles. */
function crossMarket(after = 0): Dataset {
  const c = trend(250);
  for (let i = 0; i < 30; i++) c.push(c[c.length - 1] * 0.994);
  for (let i = 0; i < 120; i++) c.push(c[c.length - 1] * 1.006);
  const e20 = ema(Float64Array.from(c), 20), e50 = ema(Float64Array.from(c), 50);
  let k = 281;
  while (!(e20[k - 1] <= e50[k - 1] && e20[k] > e50[k])) k++;
  const cc = c.slice(0, k + 1 + after);
  return dataset([barsFromCloses("Z", cc, undefined, 0.8)], { index: flatIndex(cc.length) });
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

/** Strategy 2's ranking: strategy 1's, with the 9 and 21-day SMAs for the trend. */
const SWING_MP = { ...MOMENTUM_DEFAULTS, minTradedValueCr: 0, fastSma: 9, slowSma: 21, ma200RisingDays: 3, trendRule: "fastAboveSlow" };

describe("strategy 2: momentum swing", () => {
  it("trades only the top of strategy 1's momentum ranking", () => {
    const data = momentumMarket();
    const ctx = ctxFor("momentum-swing", data, { topRank: 2 });
    const t = momentumTable(data, ctx.d, SWING_MP, momentumPrep(data, SWING_MP));
    const top = momentumSwing.explain!(ctx, t.ranked[0].symbol)!;
    expect(passed(top.checks, /Momentum rank 1 of/)).toBe(true);
    const third = momentumSwing.explain!(ctx, t.ranked[2].symbol)!;
    expect(passed(third.checks, /Momentum rank 3 of/)).toBe(false);
    expect(third.entry).toBeNull();
    const f = momentumSwing.explain!(ctx, "F")!; // falling: fails the momentum filters, as in strategy 1
    expect(passed(f.checks, /Momentum positive/)).toBe(false);
    expect(f.checks.some((c) => /Momentum rank/.test(c.label))).toBe(false);
    expect(f.entry).toBeNull();
  });

  it("buys a dip that turns up: 1.5 ATR stop, half at 1.5R, the rest at 3R or trailing, out after 10 days", () => {
    const data = dipMarket();
    const ev = momentumSwing.explain!(ctxFor("momentum-swing", data), "Z")!;
    expect(ev.entry).not.toBeNull();
    for (const re of [/9-day SMA above the 21-day SMA/, /21-day SMA rising over 3 days/, /Stronger than NIFTY 50/, /Momentum positive/, /Momentum rank 1 of 1/, /^Dip turned up: RSI\(2\)/, /First signal/, /Stop 1.5 ATR/]) expect(passed(ev.checks, re)).toBe(true);
    expect(ev.entry!.tag).toBe("Dip");
    expect(ev.checks.some((c) => /Close above the (9|21)-day SMA/.test(c.label))).toBe(false); // a dip may close under the averages
    expect(ev.checks.some((c) => /50-day|200-day/.test(c.label))).toBe(false);
    expect(ev.entry!.stop!.atrMult).toBe(1.5);
    expect(ev.entry!.target).toEqual({ r: 1.5, fraction: 0.5, breakeven: true, secondR: 3 });
    expect(ev.entry!.maxHoldDays).toBe(10);
    const z = data.bars.get("Z")!;
    expect(ev.entry!.maxEntryPrice).toBeCloseTo(z.c[z.length - 1] + ev.entry!.stop!.atr!, 6);
    expect(momentumSwing.explain!(ctxFor("momentum-swing", data, { entry: "breakout" }), "Z")!.entry).toBeNull();
  });

  it("buys a close above the 10-day high on volume, but not without the volume", () => {
    const ev = momentumSwing.explain!(ctxFor("momentum-swing", breakoutMarket(2000)), "Z")!;
    expect(ev.entry?.tag).toBe("Breakout");
    expect(ev.entry!.reason).toMatch(/above the 10-day high .* on 2.0× volume/);
    expect(momentumSwing.explain!(ctxFor("momentum-swing", breakoutMarket(1000)), "Z")!.entry).toBeNull();
    expect(momentumSwing.explain!(ctxFor("momentum-swing", breakoutMarket(2000), { entry: "dip" }), "Z")!.entry).toBeNull();
  });

  it("watches a top-ranked stock while it dips, and gives one alert per move", () => {
    const data = dipMarket([1.02]);
    const last = data.days.length - 1;
    const dipping = momentumSwing.explain!(ctxFor("momentum-swing", data, {}, last - 2), "Z")!;
    expect(dipping.entry).toBeNull();
    expect(dipping.watch).toMatch(/^momentum rank 1, dipping \(RSI\(2\) \d+\): buy on a close above today's high/);
    expect(momentumSwing.explain!(ctxFor("momentum-swing", data, {}, last - 1), "Z")!.entry).not.toBeNull();
    const again = momentumSwing.explain!(ctxFor("momentum-swing", data), "Z")!;
    expect(again.entry).toBeNull();
    expect(passed(again.checks, /Already signalled 1 candle ago/)).toBe(false);
    expect(momentumSwing.explain!(ctxFor("momentum-swing", data, { cooldown: 0 }), "Z")!.entry).not.toBeNull();
  });

  it("rejects a signal whose stop would be too far away", () => {
    const ev = momentumSwing.explain!(ctxFor("momentum-swing", dipMarket(), { maxStopPct: 0.5 }), "Z")!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/^signal rejected: stop 1.5 atr/);
  });

  it("sells when the stock leaves the top ranks or fails a momentum filter, like strategy 1", () => {
    const data = momentumMarket();
    const ctx = ctxFor("momentum-swing", data, { keepRank: 2 });
    const market = (ctx.prep as { market: unknown }).market;
    const t = momentumTable(data, ctx.d, SWING_MP, momentumPrep(data, SWING_MP));
    const env = (sym: string) => ({ ctx, b: data.bars.get(sym)!, i: data.bars.get(sym)!.length - 1, symbol: sym });
    expect(momentumSwing.rules.exit(null as never, env(t.ranked[0].symbol), {} as never, market)).toBeNull();
    expect(momentumSwing.rules.exit(null as never, env(t.ranked[2].symbol), {} as never, market)?.reason).toBe(`momentum rank 3 is outside the top 2`);
    expect(momentumSwing.rules.exit(null as never, env("F"), {} as never, market)?.reason).toMatch(/^no longer eligible: /);
  });

  it("trails the rest after target 1", () => {
    const data = dipMarket([1.01, 1.01, 1.01]);
    const z = data.bars.get("Z")!;
    const i = z.length - 1;
    const s = momentumSwing.rules.prepareSymbol(z, mergeParams(def("momentum-swing"), LIQ));
    const env = { ctx: ctxFor("momentum-swing", data, {}, i), b: z, i, symbol: "Z" };
    expect(momentumSwing.rules.trail!(s, env, { entryDay: z.day[i - 3], target: { done: false } } as never, null)).toBeNull();
    const hc = Math.max(...Array.from(z.c.slice(i - 3, i + 1)));
    expect(momentumSwing.rules.trail!(s, env, { entryDay: z.day[i - 3], target: { done: true } } as never, null)).toBeCloseTo(hc - 2 * s.atr[i], 6);
  });
});

describe("weekly candles", () => {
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
});

describe("strategy 3: EMA 20/50 crossover", () => {
  it("counts candles since the cross, and needs the 20 EMA still above", () => {
    const fast = Float64Array.from([1, 1, 3, 3, 3, 3]), slow = Float64Array.from([2, 2, 2, 2, 2, 2]);
    expect(crossAgo(fast, slow, 2, 2)).toBe(0);
    expect(crossAgo(fast, slow, 3, 2)).toBe(1);
    expect(crossAgo(fast, slow, 4, 2)).toBe(-1); // 2 candles ago: outside the window
    expect(crossAgo(Float64Array.from([1, 3, 1]), Float64Array.from([2, 2, 2]), 2, 2)).toBe(-1); // crossed back down
  });

  it("alerts when the 20 EMA crosses above the 50 EMA, with a 2 ATR stop, target 1 at 2R (half) and target 2 at 3R (the rest)", () => {
    const data = crossMarket();
    const ev = emaCross.explain!(ctxFor("ema-cross", data), "Z")!;
    expect(ev.entry).not.toBeNull();
    for (const re of [/^20 EMA crossed above the 50 EMA today/, /Close above the 20 EMA/, /RSI\(14\)/, /Stop 2 ATR/]) expect(passed(ev.checks, re)).toBe(true);
    expect(ev.entry!.tag).toBe("20/50 cross");
    expect(ev.entry!.stop!.atrMult).toBe(2);
    expect(ev.entry!.target).toEqual({ r: 2, fraction: 0.5, breakeven: true, secondR: 3 });
    expect(ev.entry!.reason).toMatch(/sell half near [\d,.]+ \(target 1\), the rest near [\d,.]+ \(target 2\), stop [\d,.]+/);
  });

  it("keeps the cross for 1 or 2 candles but gives one alert per cross", () => {
    const data = crossMarket(1);
    const last = data.days.length - 1;
    expect(emaCross.explain!(ctxFor("ema-cross", data, {}, last - 1), "Z")!.entry).not.toBeNull();
    const next = emaCross.explain!(ctxFor("ema-cross", data), "Z")!;
    expect(passed(next.checks, /crossed above the 50 EMA 1 candle ago/)).toBe(true);
    expect(next.entry).toBeNull(); // already alerted yesterday
    expect(emaCross.explain!(ctxFor("ema-cross", data, { window: 1 }), "Z")!.checks[0].pass).toBe(false);
    expect(emaCross.explain!(ctxFor("ema-cross", crossMarket(2)), "Z")!.checks[0].pass).toBe(false); // 2 candles ago: too old
  });

  it("applies the optional filters only when switched on", () => {
    const data = crossMarket();
    expect(emaCross.explain!(ctxFor("ema-cross", data), "Z")!.checks.length).toBe(5);
    const all = emaCross.explain!(ctxFor("ema-cross", data, { trendFilter: "above200", leadersOnly: true, volMult: 1.5 }), "Z")!;
    expect(all.checks.length).toBe(8);
    expect(passed(all.checks, /Volume/)).toBe(false);
    expect(all.entry).toBeNull();
  });

  it("rejects a cross whose stop would be too far away, and watches a 20 EMA closing in on the 50 EMA", () => {
    const ev = emaCross.explain!(ctxFor("ema-cross", crossMarket(), { maxStopPct: 0.5 }), "Z")!;
    expect(ev.entry).toBeNull();
    expect(ev.watch).toMatch(/^cross rejected: stop 2 atr/);
    const data = crossMarket();
    const before = emaCross.explain!(ctxFor("ema-cross", data, {}, data.days.length - 2), "Z")!;
    expect(before.watch).toMatch(/^20 EMA is [\d.]+% below the 50 EMA and closing in/);
  });

  it("sells half at target 1 and the rest at target 2", () => {
    const data = crossMarket(40);
    const k = data.days.length - 1 - 40;
    const book = new Book(testConfig(), data, [{ def: def("ema-cross"), params: mergeParams(def("ema-cross"), LIQ) }], newBookState("x", 1_000_000), { journalLimit: 100 });
    book.run(k, data.days.length - 1);
    const t = book.state.trades.filter((x) => x.symbol === "Z");
    expect(t.map((x) => x.exitReason)).toEqual(["target", "second target"]);
    expect(t[0].positionId).toBe(t[1].positionId); // two halves of one position
    expect(t[0].remainingQty).toBe(t[1].qty);
    expect(t[1].remainingQty).toBe(0);
    expect(t[1].exitPrice).toBeGreaterThan(t[0].exitPrice);
  });

  it("sells everything on a close below the 50 EMA, or when the 20 EMA crosses back below the 50 EMA", () => {
    const base = crossMarket(5);
    const z0 = base.bars.get("Z")!;
    const closes = [...z0.c];
    for (let i = 0; i < 60; i++) closes.push(closes[closes.length - 1] * 0.992);
    const data = dataset([barsFromCloses("Z", closes, undefined, 0.8)], { index: flatIndex(closes.length) });
    const z = data.bars.get("Z")!;
    const e20 = ema(z.c, 20), e50 = ema(z.c, 50);
    const params = mergeParams(def("ema-cross"), LIQ);
    const s = emaCross.rules.prepareSymbol(z, params);
    let j = z0.length; while (!(z.c[j] < e50[j])) j++;
    expect(emaCross.rules.exit(s, { ctx: ctxFor("ema-cross", data, {}, j), b: z, i: j, symbol: "Z" }, {} as never, null)?.reason).toMatch(/^closed below the 50 EMA/);
    let x = z0.length; while (!(e20[x - 1] >= e50[x - 1] && e20[x] < e50[x])) x++;
    expect(emaCross.rules.exit(s, { ctx: ctxFor("ema-cross", data, { exitBelowSlow: false }, x), b: z, i: x, symbol: "Z" }, {} as never, null)?.reason).toBe("20 EMA crossed below the 50 EMA");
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
  it("gives a fresh BUY with levels, a risk-based quantity and the conditions behind it", async () => {
    const data = dipMarket();
    const cfg = testConfig({ scan: { lookback: 2, holdWindowDays: 60 } });
    const res = await runScan(cfg, data, [{ def: def("momentum-swing"), params: mergeParams(def("momentum-swing"), LIQ), capitalShare: 1 }], ["Z"]);
    const buy = res.signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(buy.fresh).toBe(true);
    expect(buy.barsAgo).toBe(0);
    expect(buy.levels!.targetsKind).toBe("strategy");
    expect(buy.levels!.rewardRisk).toBe(1.5);
    const risk = buy.levels!.entry - buy.levels!.stop!;
    expect(buy.sizing!.qty).toBe(Math.min(Math.floor(10_000 / risk), Math.floor(200_000 / buy.levels!.entry)));
    expect(buy.sizing!.maxLoss).toBeCloseTo(buy.sizing!.qty * risk, 0);
    expect(buy.checks.length).toBe(9);
    expect(new Set(res.signals.map((s) => s.key)).size).toBe(res.signals.length);
    expect(res.stocks.find((s) => s.symbol === "Z")!.strategies[0].status).toBe("BUY");
    expect(res.exposure.maxOpenPositions).toBe(10);
  });

  it("keeps yesterday's alert fresh, but not older ones (2 to 10-day trades need fresh signals)", async () => {
    const run = (data: Dataset) => runScan(testConfig({ scan: { lookback: 2, holdWindowDays: 60 } }), data, [{ def: def("momentum-swing"), params: mergeParams(def("momentum-swing"), LIQ), capitalShare: 1 }], ["Z"]);
    const y = (await run(dipMarket([1.001]))).signals.find((s) => s.symbol === "Z" && s.type === "BUY")!;
    expect(y.barsAgo).toBe(1);
    expect(y.fresh).toBe(true);
    expect(y.levels!.entryKind).toBe("filled"); // bought at the open after the signal
    const old = (await run(dipMarket([1.001, 1.001]))).signals.find((s) => s.symbol === "Z" && s.type === "BUY");
    expect(old?.fresh ?? false).toBe(false);
  });

  it("keeps the server responsive while it works: other work runs during the scan, and progress is reported", async () => {
    let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const list = Array.from({ length: 150 }, (_, k) => { const c = [100]; for (let i = 1; i < 420; i++) c.push(c[i - 1] * (1 + (rnd() - 0.49) * 0.04)); return barsFromCloses(`S${k}`, c, c.map(() => 1000 + rnd() * 2000), 1); });
    const data = dataset(list, { index: flatIndex(420) });
    const inputs = STRATEGIES.map((x) => ({ def: x, params: mergeParams(x, LIQ), capitalShare: 1 / 3 }));
    let beats = 0;
    const timer = setInterval(() => { beats++; }, 5);
    const progress: string[] = [];
    const t0 = Date.now();
    const res = await runScan(testConfig(), data, inputs, list.map((b) => b.symbol), (x) => progress.push(x));
    clearInterval(timer);
    expect(res.stocks.length).toBe(150);
    if (Date.now() - t0 > 100) expect(beats).toBeGreaterThan(0); // a timer got its turn during the scan
    expect(progress.some((x) => /^checking the strategies: day \d+ \/ \d+$/.test(x))).toBe(true);
    expect(progress[progress.length - 1]).toBe("preparing the alerts");
  });

  it("keeps a BUY alert when the portfolio limit is full, with a note, so no signal is hidden", async () => {
    const z = dipMarket().bars.get("Z")!;
    const data = dataset([z, barsFromCloses("Y", Array.from({ length: z.length }, () => 100), undefined, 0.5)], { index: flatIndex(z.length) });
    const last = data.days.length - 1;
    const filler = { id: "filler", name: "f", summary: "", kind: "swing" as const, rebalance: "daily" as const, defaults: {}, scenarios: [], requires: {}, universes: () => ["selected" as const], usesRegimeFilter: () => false, prepare: () => null, isRebalanceDay: () => true,
      generateSignals: (ctx: StrategyCtx) => (ctx.d === last - 30 ? [{ symbol: "Y", action: "BUY" as const, reason: "r", stop: { level: 1 } }] : []) };
    const cfg = testConfig({ risk: { maxOpenPositions: 1 }, scan: { holdWindowDays: 60 } });
    const res = await runScan(cfg, data, [{ def: filler, params: {}, capitalShare: 0.5 }, { def: def("momentum-swing"), params: mergeParams(def("momentum-swing"), LIQ), capitalShare: 0.5 }], ["Z"]);
    const x = res.signals.find((s) => s.symbol === "Z" && s.strategyId === "momentum-swing")!;
    expect(x.type).toBe("BUY");
    expect(x.sizing!.qty).toBeGreaterThan(0);
    expect(x.note).toMatch(/full/);
    expect(res.portfolioPositions.map((p) => p.symbol)).toEqual(["Y"]);
    expect(res.positions.map((p) => p.symbol).sort()).toEqual(["Y"]); // the BUY fills tomorrow
  });
});
