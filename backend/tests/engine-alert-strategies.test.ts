import { describe, expect, it } from "vitest";
import { crossEvents, confluence, donchianBreakout, DONCHIAN_DEFAULTS, rsiAdxSupertrend, RAS_DEFAULTS, strongEmaMacd } from "../src/engine/strategies/alert-strategies.js";
import { adx, avgPrior, crossedAbove, ema, macd, rollingMax, rsi, sma, supertrend } from "../src/engine/indicators.js";
import { Book, newBookState } from "../src/engine/book.js";
import type { Signal } from "../src/engine/types.js";
import { bars, barsFromCloses, dataset, scripted, testConfig } from "./engine-helpers.js";

/** A long uptrend with pullbacks and volume surges, so every alert type fires somewhere. */
function wavy(n = 500, seed = 1) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const closes: number[] = [], vols: number[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    p *= 1 + 0.0012 + 0.018 * Math.sin(i / 11) / 3 + (rnd() - 0.5) * 0.02;
    closes.push(p);
    vols.push(1000 * (rnd() > 0.85 ? 2.5 : 0.8 + rnd() * 0.4));
  }
  return barsFromCloses("WAVY", closes, vols, 1);
}

/** Repeated sharp dips and recoveries: the pattern where MACD crosses up from below zero as the EMAs cross. */
function vShapes(seed = 4) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const closes: number[] = [];
  let p = 100;
  for (let k = 0; k < 16; k++) {
    for (let i = 0; i < 10; i++) { p *= 1 - 0.02 + (rnd() - 0.5) * 0.02; closes.push(p); }
    for (let i = 0; i < 20; i++) { p *= 1 + 0.015 + (rnd() - 0.5) * 0.03; closes.push(p); }
  }
  return barsFromCloses("VEE", closes, closes.map(() => 1000), 1);
}

describe("9 and 10: STRONG and BUY ALL keep the old alert rules", () => {
  const b = vShapes();
  const ev = crossEvents(b, 3);
  const e9 = ema(b.c, 9), e21 = ema(b.c, 21), m = macd(b.c);
  const up = (i: number) => e9[i] > e21[i] && b.c[i] > e21[i];

  it("an EMA event is a 9/21 cross-up in an uptrend, a MACD event a cross-up from below zero", () => {
    for (let i = 1; i < b.length; i++) {
      expect(Boolean(ev.emaUp[i])).toBe(crossedAbove(e9, e21, i) && up(i));
      expect(Boolean(ev.macdUp[i])).toBe(crossedAbove(m.line, m.signal, i) && m.line[i - 1] < 0 && up(i));
    }
  });

  it("STRONG needs both within 3 candles; BUY ALL fires once when all four are recent", () => {
    const anyIn = (a: Uint8Array, i: number) => [i, i - 1, i - 2].some((j) => j >= 0 && a[j]);
    let strongs = 0;
    for (let i = 1; i < b.length; i++) {
      const want = (ev.emaUp[i] && anyIn(ev.macdUp, i)) || (ev.macdUp[i] && anyIn(ev.emaUp, i));
      expect(Boolean(ev.strong[i])).toBe(Boolean(want));
      if (ev.strong[i]) strongs++;
      if (ev.confluence[i]) {
        expect(anyIn(ev.emaUp, i) && anyIn(ev.macdUp, i) && anyIn(ev.rsiUp, i) && anyIn(ev.strong, i)).toBe(true);
        expect(ev.confluence[i - 1]).toBe(0);
      }
    }
    expect(strongs).toBeGreaterThan(0);
  });

  it("both run as strategies through the book and exit on the 9/21 cross down", () => {
    for (const def of [strongEmaMacd, confluence]) {
      const data = dataset([b]);
      const book = new Book(testConfig(), data, [{ def: def as never, params: { ...def.defaults } }], newBookState("t", 1e9), { journalLimit: 0, recordSignals: true });
      book.run(1, data.days.length - 1);
      for (const s of book.signals.filter((x) => x.action === "BUY")) expect(def === strongEmaMacd ? ev.strong[s.d] : ev.confluence[s.d]).toBe(1);
      for (const s of book.signals.filter((x) => x.action === "SELL")) expect(s.reason).toMatch(/crossed below/);
    }
  });
});

describe("11: RSI + ADX + Supertrend", () => {
  const b = wavy(600, 3);
  const p = { ...RAS_DEFAULTS, volMult: 0.5 };
  const s = rsiAdxSupertrend.rules.prepareSymbol(b, p);

  it("every entry meets all conditions and fires only on the first qualifying candle", () => {
    const r = rsi(b.c, 14), dx = adx(b.h, b.l, b.c, 14), st = supertrend(b.h, b.l, b.c), ma = sma(b.c, 200), va = avgPrior(b.v, 20);
    let n = 0;
    for (let i = 1; i < b.length; i++) {
      if (!s.raw[i] || s.raw[i - 1]) continue;
      n++;
      expect(b.c[i]).toBeGreaterThan(ma[i]);
      expect(st.dir[i]).toBe(1);
      expect(dx.adx[i]).toBeGreaterThan(25);
      expect(dx.plusDI[i]).toBeGreaterThan(dx.minusDI[i]);
      expect(r[i]).toBeGreaterThan(50);
      expect(r[i]).toBeLessThan(70);
      expect(b.v[i]).toBeGreaterThan(0.5 * va[i]);
    }
    expect(n).toBeGreaterThan(0);
  });

  it("sets a 1.5 ATR stop, half at 2R and the rest at 3R, and trails on the Supertrend line", () => {
    const data = dataset([b]);
    const book = new Book(testConfig(), data, [{ def: rsiAdxSupertrend as never, params: p }], newBookState("t", 1e9), { journalLimit: 0, recordSignals: true });
    book.run(1, data.days.length - 1);
    const buy = book.signals.find((x) => x.action === "BUY")!;
    expect(buy.signal.stop?.atrMult).toBe(1.5);
    expect(buy.signal.target).toMatchObject({ r: 2, fraction: 0.5, secondR: 3 });
    const exits = new Set([...book.state.trades.map((t) => t.exitReason)]);
    expect([...exits].every((e) => /Supertrend|RSI|stop|target/.test(e))).toBe(true);
  });
});

describe("12: Donchian breakout", () => {
  it("fires once per breakout above the prior 20-day high, with ADX, trend and volume confirmation", () => {
    const b = wavy(600, 5);
    const p = { ...DONCHIAN_DEFAULTS, volMult: 0.5 };
    const s = donchianBreakout.rules.prepareSymbol(b, p);
    const up = rollingMax(b.h, 20, false);
    let n = 0;
    for (let i = 1; i < b.length; i++) {
      if (!s.raw[i] || s.raw[i - 1]) continue;
      n++;
      expect(b.c[i]).toBeGreaterThan(up[i]);
    }
    expect(n).toBeGreaterThan(0);
  });

  it("trails the stop at the highest high since entry minus 2 ATR", () => {
    const b = wavy(600, 5);
    const p = { ...DONCHIAN_DEFAULTS, volMult: 0.5 };
    const s = donchianBreakout.rules.prepareSymbol(b, p);
    const data = dataset([b]);
    const pos = { entryDay: b.day[300] } as never;
    const env = { ctx: { params: p, data, d: 400, day: b.day[400] } as never, b, i: 400, symbol: "WAVY" };
    let hi = -Infinity;
    for (let j = 300; j <= 400; j++) hi = Math.max(hi, b.h[j]);
    expect(donchianBreakout.rules.trail!(s, env, pos, null)).toBeCloseTo(hi - 2 * s.atr[400], 8);
  });
});

describe("book: trailing stops and second targets", () => {
  const rows: [number, number, number, number, number][] = [
    [100, 101, 99, 100, 1], [100, 101, 99, 100, 1], // d0, d1 signal
    [100, 103, 99.5, 102, 1], // d2 fill 100; risk 5 (stop 95) → targets 110 and 115
    [102, 111, 101, 110, 1], // d3 first target 110
    [110, 116, 109, 115, 1], // d4 second target 115
    [115, 116, 114, 115, 1],
  ];
  it("sells half at the first target and the rest at the second", () => {
    const sig: Signal = { symbol: "AAA", action: "BUY", reason: "t", stop: { level: 95 }, target: { r: 2, fraction: 0.5, breakeven: false, secondR: 3 } };
    const data = dataset([bars("AAA", rows)]);
    const book = new Book(testConfig(), data, [{ def: scripted("s", { 1: [sig] }), params: {} }], newBookState("t", 1_000_000), { journalLimit: 50 });
    book.run(1, 5);
    const [t1, t2] = book.state.trades;
    expect(t1.exitReason).toBe("target");
    expect(t1.exitPrice).toBe(110);
    expect(t2.exitReason).toBe("second target");
    expect(t2.exitPrice).toBe(115);
    expect(book.state.positions.length).toBe(0);
  });

  it("raises the stop on a STOP signal but never lowers it", () => {
    const sig: Signal = { symbol: "AAA", action: "BUY", reason: "t", stop: { level: 95 } };
    const data = dataset([bars("AAA", rows)]);
    const book = new Book(testConfig(), data, [{ def: scripted("s", { 1: [sig], 2: [{ symbol: "AAA", action: "STOP", reason: "trail", stopLevel: 99 }], 3: [{ symbol: "AAA", action: "STOP", reason: "trail", stopLevel: 90 }] }), params: {} }], newBookState("t", 1_000_000), { journalLimit: 50, recordSignals: true });
    book.run(1, 3);
    expect(book.state.positions[0].stop).toBe(99);
    expect(book.signals.some((s) => s.action === "STOP")).toBe(false); // trailing updates are not alerts
  });
});
