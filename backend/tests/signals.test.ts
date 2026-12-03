import { describe, expect, it } from "vitest";
import { eventsFor, technicalScore, tabStatus, type Frame } from "../src/signals/evaluate.js";
import { aggregateWeekly } from "../src/signals/timeframes.js";
import { parseConstituents } from "../src/signals/index-lists.js";
import type { Candle } from "../src/domain/candles.js";

const n = (...v: (number | null)[]) => v;

function frame(p: Partial<Frame> & { closes: number[] }): Frame {
  const len = p.closes.length;
  const blank = Array(len).fill(null) as (number | null)[];
  return { ema9: blank, ema21: blank, macdLine: blank, macdSignal: blank, macdHist: blank, rsi14: blank, rsiSma14: blank, ...p };
}

describe("alert tabs", () => {
  it("tab 1 fires on EMA 9 crossing above EMA 21 in an uptrend", () => {
    const f = frame({ closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11) });
    expect(eventsFor(f).tab1).toEqual([false, false, true, false, false]);
  });

  it("tab 1 does not fire when the price is below EMA 21 (no uptrend)", () => {
    const f = frame({ closes: [10, 10, 9, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11) });
    expect(eventsFor(f).tab1[2]).toBe(false);
  });

  it("tab 2 fires on MACD line crossing above its signal in an uptrend", () => {
    const f = frame({ closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11), macdLine: n(-2, -1.5, 0.2, 0.4, 0.5), macdSignal: n(0, 0, 0, 0.1, 0.2) });
    expect(eventsFor(f).tab2[2]).toBe(true);
  });

  it("tab 2 does not fire when the MACD cross starts above the zero line", () => {
    const f = frame({ closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11), macdLine: n(0.2, 0.5, 1.2, 1.4, 1.5), macdSignal: n(0, 1.0, 1.0, 1.1, 1.2) });
    expect(eventsFor(f).tab2[2]).toBe(false);
  });

  it("tab 3 fires when RSI crosses above its SMA at 50 or higher, in an uptrend", () => {
    const f = frame({
      closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11),
      rsi14: n(45, 48, 52, 55, 56), rsiSma14: n(46, 50, 50, 54, 55),
    });
    expect(eventsFor(f).tab3).toEqual([false, false, true, false, false]);
  });

  it("tab 3 has no upper limit, and does not fire when RSI is below 50", () => {
    const high = frame({
      closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11),
      rsi14: n(70, 60, 68, 69, 70), rsiSma14: n(68, 65, 66, 69, 69),
    });
    expect(eventsFor(high).tab3[2]).toBe(true); // RSI 68 crosses its SMA: no upper limit
    const low = frame({
      closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11),
      rsi14: n(40, 31, 33, 35, 36), rsiSma14: n(38, 35, 32, 36, 37),
    });
    expect(eventsFor(low).tab3[2]).toBe(false);
  });

  it("tab 4 fires when tab 1 and tab 2 both happened within 3 candles, on the second one", () => {
    const f = frame({
      closes: [10, 10, 12, 13, 14],
      ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11),
      macdLine: n(-2, -1.5, -1.2, 0.4, 0.5), macdSignal: n(0, 0, 0, 0.1, 0.2),
    });
    const ev = eventsFor(f);
    expect(ev.tab1[2]).toBe(true);
    expect(ev.tab2[3]).toBe(true);
    expect(ev.tab4[3]).toBe(true);
    expect(ev.tab4[2]).toBe(false);
  });

  it("tab 4 does not fire when the two events are more than 3 candles apart", () => {
    const closes = [10, 10, 12, 13, 14, 15, 16];
    const f = frame({
      closes,
      ema9: n(8, 9, 10, 11, 12, 13, 14), ema21: n(9, 9.5, 9.8, 10.5, 11, 11.5, 12),
      macdLine: n(-2, -1.5, -1.4, -1.3, -1.2, 0.4, 0.5), macdSignal: n(0, 0, 0, 0, 0, 0.1, 0.2),
    });
    const ev = eventsFor(f);
    expect(ev.tab1[2]).toBe(true);
    expect(ev.tab2[5]).toBe(true);
    expect(ev.tab4[5]).toBe(false);
  });

  it("tabStatus counts only the last LOOKBACK closed candles (recent crosses only)", () => {
    const candles = [0, 1, 2, 3, 4].map((i) => ({ time: i * 1000, open: 1, high: 1, low: 1, close: 1, volume: 1 })) as Candle[];
    const none = [false, false, false, false, false];
    const recent = { tab1: [false, false, false, true, false], tab2: none, tab3: none, tab4: none };
    expect(tabStatus(candles, recent).tab1).toEqual({ fired: true, at: 3000, barsAgo: 1 });
    const old = { tab1: [false, false, true, false, false], tab2: none, tab3: none, tab4: none };
    expect(tabStatus(candles, old).tab1).toEqual({ fired: false, at: null, barsAgo: null });
  });

  it("buy all fires once, on the candle where EMA, MACD, RSI and STRONG are all recent", () => {
    const f = frame({
      closes: [10, 10, 12, 13, 14, 15],
      ema9: n(8, 9, 10, 11, 12, 13), ema21: n(9, 9.5, 9.8, 10.5, 11, 11.5),
      macdLine: n(-2, -1.5, -1.2, 0.4, 0.5, 0.6), macdSignal: n(0, 0, 0, 0.1, 0.2, 0.3),
      rsi14: n(40, 45, 48, 52, 56, 58), rsiSma14: n(50, 50, 50, 50, 50, 50),
    });
    const ev = eventsFor(f);
    expect(ev.tab4.some(Boolean)).toBe(true);
    const fired = ev.tab5.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
    expect(fired.length).toBe(1);
    expect(ev.tab5[fired[0]]).toBe(true);
  });
});

describe("technical score", () => {
  it("returns null when history is too short", () => {
    const f = frame({ closes: [1, 2, 3] });
    expect(technicalScore(f, 2)).toBeNull();
  });
});

describe("weekly candles", () => {
  it("groups Monday to Friday into one week in IST", () => {
    const day = (iso: string, close: number): Candle => ({ time: Date.parse(iso), open: close, high: close + 1, low: close - 1, close, volume: 10 });
    // 04:30 UTC is 10:00 IST
    const daily = [
      day("2026-11-23T04:30:00Z", 100), // Mon
      day("2026-11-24T04:30:00Z", 101),
      day("2026-11-25T04:30:00Z", 102),
      day("2026-11-26T04:30:00Z", 103),
      day("2026-11-27T04:30:00Z", 104), // Fri
      day("2026-11-30T04:30:00Z", 105), // next Mon
    ];
    const weeks = aggregateWeekly(daily);
    expect(weeks).toHaveLength(2);
    expect(weeks[0]).toMatchObject({ open: 100, close: 104, volume: 50, count: 5 });
    expect(weeks[1].count).toBe(1);
  });
});

describe("NSE constituent files", () => {
  it("reads the Symbol column", () => {
    const header = "Company Name,Industry,Symbol,Series,ISIN Code";
    const rows = Array.from({ length: 60 }, (_, i) => `Co ${i},Industry,SYM${i},EQ,INE${i}`);
    const syms = parseConstituents([header, ...rows].join("\n"));
    expect(syms).toHaveLength(60);
    expect(syms[0]).toBe("SYM0");
  });

  it("rejects a file with no Symbol column", () => {
    expect(() => parseConstituents("Name,Code\nA,1")).toThrow(/Symbol/);
  });

  it("rejects a short file (likely a bad download)", () => {
    const rows = ["Company Name,Symbol", "A,AAA", "B,BBB"].join("\n");
    expect(() => parseConstituents(rows)).toThrow(/only 2/);
  });
});

describe("sell alerts (mirror of buy, downtrend required)", () => {
  const down = { closes: [14, 13, 10, 9, 8], ema9: n(12, 11.5, 10.5, 9, 8), ema21: n(11, 11, 10.8, 9.5, 9.2) };

  it("sell 1 fires when EMA 9 crosses below EMA 21 in a downtrend", () => {
    expect(eventsFor(frame(down)).sell1).toEqual([false, false, true, false, false]);
  });

  it("sell 2 fires when MACD crosses below its signal from above +1.0 in a downtrend", () => {
    const f = frame({ ...down, macdLine: n(2, 1.5, -0.4, -0.5, -0.6), macdSignal: n(0, 0, 0, -0.1, -0.2) });
    expect(eventsFor(f).sell2[2]).toBe(true);
  });

  it("sell 2 does not fire when the MACD cross starts below the zero line", () => {
    const f = frame({ ...down, macdLine: n(-0.2, -0.5, -1.2, -1.4, -1.5), macdSignal: n(0, -1.0, -1.0, -1.1, -1.2) });
    expect(eventsFor(f).sell2.some(Boolean)).toBe(false);
  });

  it("sell 3 fires when RSI crosses below its SMA at 50 or lower, in a downtrend", () => {
    const f = frame({ ...down, rsi14: n(52, 51, 47, 46, 45), rsiSma14: n(50, 50, 50, 47, 46) });
    expect(eventsFor(f).sell3).toEqual([false, false, true, false, false]);
  });

  it("sell 3 does not fire when RSI is above 50", () => {
    const f = frame({ ...down, rsi14: n(70, 66, 58, 57, 56), rsiSma14: n(68, 65, 60, 58, 57) });
    expect(eventsFor(f).sell3.some(Boolean)).toBe(false);
  });

  it("sell 4 (strong) fires on the second of sell 1 and sell 2 within 3 candles", () => {
    const f = frame({ ...down, macdLine: n(2, 1.5, 1.2, -0.5, -0.6), macdSignal: n(0, 0, 0, 0.1, 0.2) });
    const ev = eventsFor(f);
    expect(ev.sell1[2]).toBe(true);
    expect(ev.sell2[3]).toBe(true);
    expect(ev.sell4[3]).toBe(true);
  });

  it("a buy cross does not fire a sell alert", () => {
    const f = frame({ closes: [10, 10, 12, 13, 14], ema9: n(8, 9, 10, 11, 12), ema21: n(9, 9.5, 9.8, 10.5, 11) });
    const ev = eventsFor(f);
    expect(ev.tab1[2]).toBe(true);
    expect(ev.sell1.some(Boolean)).toBe(false);
  });
});
