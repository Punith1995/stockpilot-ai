import { describe, expect, it } from "vitest";
import { emaTrendCross, EMA_TREND_DEFAULTS } from "../src/engine/strategies/ema-trend-cross.js";
import { macdTrendPullback, MACD_PULLBACK_DEFAULTS, pullbackLow } from "../src/engine/strategies/macd-trend-pullback.js";
import { resultsCalendar } from "../src/engine/data/reference.js";
import { adx, avgPrior, ema } from "../src/engine/indicators.js";
import { singleStockEvents } from "../src/engine/single-stock.js";
import { barsToCandles } from "../src/engine/data/bars.js";
import { eventsFor, computeFrame } from "../src/signals/evaluate.js";
import type { StrategyCtx, SwingEnv, Params } from "../src/engine/strategy.js";
import type { Bars, Dataset } from "../src/engine/types.js";
import { bars, barsFromCloses, dataset, DAY0, flatIndex, testConfig } from "./engine-helpers.js";

const N = 30;
const I = 25; // the bar under test
const col = (v: number) => new Float64Array(N).fill(v);

function env<P extends Params>(b: Bars, data: Dataset, params: P, i = I): SwingEnv<P> {
  const ctx: StrategyCtx<P> = { d: i, day: data.days[i], data, params, prep: null, positions: [], bookSymbols: new Set(), holidays: [] };
  return { ctx, b, i, symbol: b.symbol };
}

/** Flat bars at 10.5 with volume 1000, and today's volume set by the caller. */
function flat(vToday = 1600, low = 10): Bars {
  return bars("AAA", Array.from({ length: N }, (_, i) => [10.5, 10.8, i === I - 1 ? low : 10.2, 10.5, i === I ? vToday : 1000]));
}
const marketOk = new Uint8Array(N).fill(1);
const marketBad = new Uint8Array(N);

/** Indicators where every strategy-7 filter passes and the 9 EMA crosses the 21 EMA at bar I. */
function emaState() {
  const s = {
    e9: col(10.2), e21: col(10.1), e50: col(10), e200: col(9), adx: col(25), atr: col(0.4), volAvg: col(1000), swingLow: col(9.8),
  };
  s.e9[I - 1] = 9.9; s.e21[I - 1] = 10;
  for (let k = 0; k <= I - 10; k++) s.e50[k] = 9.5; // 50 EMA rising over 10 days
  return s;
}

describe("strategy 7: EMA 9/21 trend cross", () => {
  const rules = emaTrendCross.rules;
  const p = { ...EMA_TREND_DEFAULTS };

  it("Entry A fires when every filter passes, with the right stop, target and gap limit", () => {
    const b = flat();
    const e = rules.entry(emaState(), env(b, dataset([b]), p), marketOk)!;
    expect(e.tag).toBe("Entry A");
    expect(e.stop).toEqual({ level: 9.8, atr: 0.4, atrMult: 2 });
    expect(e.target).toEqual({ r: 2, fraction: 0.5, breakeven: true });
    expect(e.maxEntryPrice).toBeCloseTo(10.5 + 0.4, 10);
  });

  it.each([
    ["ADX at or below 20", (s: ReturnType<typeof emaState>) => { s.adx[I] = 20; }],
    ["stock below its 200 EMA", (s: ReturnType<typeof emaState>) => { s.e200[I] = 11; }],
    ["50 EMA not rising", (s: ReturnType<typeof emaState>) => { s.e50[I - 10] = 10; }],
    ["no cross today", (s: ReturnType<typeof emaState>) => { s.e9[I - 1] = 10.2; }],
    ["close not above the 9 EMA", (s: ReturnType<typeof emaState>) => { s.e9[I] = 10.6; s.e21[I] = 10.55; }],
  ])("does not fire with %s", (_n, change) => {
    const b = flat();
    const s = emaState();
    change(s);
    expect(rules.entry(s, env(b, dataset([b]), p), marketOk)).toBeNull();
  });

  it("needs volume of at least 1.5 × the 20-day average and NIFTY 50 above its 200 EMA", () => {
    const low = flat(1499);
    expect(rules.entry(emaState(), env(low, dataset([low]), p), marketOk)).toBeNull();
    const b = flat();
    expect(rules.entry(emaState(), env(b, dataset([b]), p), marketBad)).toBeNull();
  });

  it("blocks entries when results are due within 3 trading days", () => {
    const b = flat();
    const soon = dataset([b], { results: resultsCalendar(new Map([["AAA", [DAY0 + I + 2]]])) });
    expect(rules.entry(emaState(), env(b, soon, p), marketOk)).toBeNull();
    const later = dataset([b], { results: resultsCalendar(new Map([["AAA", [DAY0 + I + 6]]])) });
    expect(rules.entry(emaState(), env(b, later, p), marketOk)).not.toBeNull();
  });

  it("Entry B: a 21 EMA touch after a recent cross, then the first close back above the 9 EMA", () => {
    const s = emaState();
    s.e9[I - 1] = 10.2; s.e21[I - 1] = 10.1; // no cross today
    s.e9[I - 5] = 9.9; s.e21[I - 5] = 10; // cross at I - 4
    s.e9[I - 1] = 10.6; // yesterday closed at or below the 9 EMA (10.5 ≤ 10.6)
    const b = flat(1000, 10.05); // yesterday's low touched the 21 EMA (10.1)
    const data = dataset([b]);
    expect(rules.entry(s, env(b, data, p), marketOk)).toBeNull(); // Entry A only by default
    const e = rules.entry(s, env(b, data, { ...p, entry: "B" }), marketOk)!;
    expect(e.tag).toBe("Entry B");
    const noTouch = flat(1000, 10.2);
    expect(rules.entry(s, env(noTouch, dataset([noTouch]), { ...p, entry: "B" }), marketOk)).toBeNull();
  });

  it("exits on the 9/21 cross down, or on a close below the 21 EMA when chosen", () => {
    const b = flat();
    const data = dataset([b]);
    const s = emaState();
    s.e9[I - 1] = 10.2; s.e21[I - 1] = 10.1; s.e9[I] = 10; s.e21[I] = 10.05;
    const pos = {} as never;
    expect(rules.exit(s, env(b, data, p), pos, marketOk)?.reason).toMatch(/crossed below/);
    const s2 = emaState();
    s2.e21[I] = 10.6;
    expect(rules.exit(s2, env(b, data, { ...p, exit: "close21" }), pos, marketOk)?.reason).toMatch(/below the 21 EMA/);
  });
});

/** Indicators where every strategy-8 filter passes and MACD crosses its signal line above zero at bar I. */
function macdState() {
  const s = { e21: col(10), e50: col(10), e200: col(9), line: col(0.5), signal: col(0.4), atr: col(0.4), volAvg: col(1000) };
  for (let k = 0; k <= I - 10; k++) s.e50[k] = 9.5;
  for (let k = I - 3; k < I; k++) { s.line[k] = 0.3; s.signal[k] = 0.45; } // 3 days below the signal line
  return s;
}

describe("strategy 8: MACD trend pullback", () => {
  const rules = macdTrendPullback.rules;
  const p = { ...MACD_PULLBACK_DEFAULTS };

  it("Entry A fires after at least 3 days below the signal line, with both lines above zero", () => {
    const b = flat(1250);
    expect(rules.entry(macdState(), env(b, dataset([b]), p), marketOk)?.tag).toBe("Entry A");
  });

  it("does not fire after only 2 days below, below zero, or on low volume", () => {
    const b = flat(1250);
    const data = dataset([b]);
    const two = macdState(); two.line[I - 3] = 0.5; two.signal[I - 3] = 0.4;
    expect(rules.entry(two, env(b, data, p), marketOk)).toBeNull();
    const negative = macdState(); negative.signal[I] = -0.1;
    expect(rules.entry(negative, env(b, data, p), marketOk)).toBeNull();
    const lowVol = flat(1100);
    expect(rules.entry(macdState(), env(lowVol, dataset([lowVol]), p), marketOk)).toBeNull();
  });

  it("Entry B: MACD crosses above zero while the close is above the 50 EMA", () => {
    const s = macdState();
    for (let k = I - 3; k < I; k++) { s.line[k] = 0.5; s.signal[k] = 0.4; } // no signal-line cross
    s.line[I - 1] = -0.05; s.line[I] = 0.05;
    const b = flat(1250);
    expect(rules.entry(s, env(b, dataset([b]), p), marketOk)).toBeNull();
    expect(rules.entry(s, env(b, dataset([b]), { ...p, entry: "B" }), marketOk)?.tag).toBe("Entry B");
  });

  it("puts the stop at the pullback low since MACD fell below its signal line", () => {
    const s = macdState();
    s.line[I - 4] = 0.5; s.signal[I - 4] = 0.4; // crosses below at I - 3
    const b = bars("AAA", Array.from({ length: N }, (_, i) => [10.5, 10.8, i === I - 2 ? 9.7 : 10.2, 10.5, i === I ? 1250 : 1000]));
    expect(pullbackLow(s, b, I, 60)).toBe(9.7);
    const e = rules.entry(s, env(b, dataset([b]), p), marketOk)!;
    expect(e.stop?.level).toBe(9.7);
    expect(e.stop?.atrMult).toBe(2);
  });

  it("exits on a close below the 21 EMA, or on the MACD cross down when chosen", () => {
    const b = flat();
    const data = dataset([b]);
    const s = macdState(); s.e21[I] = 10.6;
    expect(rules.exit(s, env(b, data, p), {} as never, marketOk)?.reason).toMatch(/21 EMA/);
    const s2 = macdState(); s2.line[I - 1] = 0.5; s2.signal[I - 1] = 0.4; s2.line[I] = 0.3; s2.signal[I] = 0.45;
    expect(rules.exit(s2, env(b, data, { ...p, exit: "macdCross" }), {} as never, marketOk)?.reason).toMatch(/MACD crossed below/);
  });
});

/** A long uptrend with pullbacks; volume is tripled on every 9/21 EMA cross-up so Entry A can fire. */
function trendingStock(): Bars {
  const n = 420;
  const closes = Array.from({ length: n }, (_, i) => 100 + i * 0.35 + 6 * Math.sin(i / 9));
  const e9 = ema(closes, 9), e21 = ema(closes, 21);
  const vol = closes.map((_, i) => (i > 0 && e9[i - 1] <= e21[i - 1] && e9[i] > e21[i] ? 3000 : 1000));
  return barsFromCloses("TREND", closes, vol, 1);
}

describe("strategies 7 and 8 end to end", () => {
  it("every strategy-7 BUY on a real price path meets the rules when recalculated independently", () => {
    const b = trendingStock();
    const cfg = testConfig();
    const p = { ...EMA_TREND_DEFAULTS, adxMin: 0, resultsBlackoutDays: 0 };
    const ev = singleStockEvents(cfg, emaTrendCross as never, p, "TREND", barsToCandles(b), barsToCandles(flatIndex(b.length)), { inUniverse: true });
    const buys = ev.entry.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
    expect(buys.length).toBeGreaterThan(0);
    const e9 = ema(b.c, 9), e21 = ema(b.c, 21), e200 = ema(b.c, 200), e50 = ema(b.c, 50), va = avgPrior(b.v, 20);
    for (const i of buys) {
      expect(e9[i - 1]).toBeLessThanOrEqual(e21[i - 1]);
      expect(e9[i]).toBeGreaterThan(e21[i]);
      expect(b.c[i]).toBeGreaterThan(Math.max(e9[i], e21[i], e200[i]));
      expect(e50[i]).toBeGreaterThan(e50[i - 10]);
      expect(b.v[i]).toBeGreaterThanOrEqual(1.5 * va[i]);
    }
    expect(ev.exit.some(Boolean)).toBe(true);
  });

  it("gives no signals for stocks outside the universe or when NIFTY 50 is below its 200 EMA", () => {
    const b = trendingStock();
    const cfg = testConfig();
    const p = { ...EMA_TREND_DEFAULTS, adxMin: 0 };
    const out = singleStockEvents(cfg, emaTrendCross as never, p, "TREND", barsToCandles(b), barsToCandles(flatIndex(b.length)), { inUniverse: false });
    expect(out.entry.some(Boolean)).toBe(false);
    const weak = singleStockEvents(cfg, emaTrendCross as never, p, "TREND", barsToCandles(b), barsToCandles(flatIndex(b.length, DAY0, false)), { inUniverse: true });
    expect(weak.entry.some(Boolean)).toBe(false);
  });

  it("strategy 8 trades only above zero on the same path", () => {
    const b = trendingStock();
    const p = { ...MACD_PULLBACK_DEFAULTS, volMult: 0, resultsBlackoutDays: 0 };
    const ev = singleStockEvents(testConfig(), macdTrendPullback as never, p, "TREND", barsToCandles(b), barsToCandles(flatIndex(b.length)), { inUniverse: true });
    const buys = ev.entry.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
    expect(buys.length).toBeGreaterThan(0);
    const f = computeFrame(barsToCandles(b));
    for (const i of buys) {
      expect(f.macdLine[i]!).toBeGreaterThan(0);
      expect(f.macdSignal[i]!).toBeGreaterThan(0);
    }
  });

  it("the alert tabs use the strategy events when given, and the simple crosses otherwise", () => {
    const b = trendingStock();
    const f = computeFrame(barsToCandles(b));
    const plain = eventsFor(f);
    const flags = new Array(b.length).fill(false);
    flags[300] = true;
    const over = eventsFor(f, { tab1: flags, sell1: new Array(b.length).fill(false) });
    expect(over.tab1.filter(Boolean).length).toBe(1);
    expect(over.tab4).toEqual(plain.tab4); // STRONG keeps the simple crosses
    expect(adx(b.h, b.l, b.c, 14).adx.length).toBe(b.length);
  });
});
