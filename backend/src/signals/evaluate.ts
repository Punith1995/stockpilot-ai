/**
 * The four alert tabs and the technical score. Pure functions: no network, no state.
 *
 *  Buy (uptrend): EMA 9 > EMA 21 AND close > EMA 21 on the candle that fires.
 *  Sell (downtrend, the mirror): EMA 9 < EMA 21 AND close < EMA 21 on the candle that fires.
 *  Tab 1 / Sell 1: EMA 9 crosses above / below EMA 21.
 *  Tab 2: MACD line (12, 26) crosses above its 9-period signal line, and the MACD line was below -1.0 on the candle before the cross.
 *  Tab 3: RSI(14) crosses above its SMA(14) while RSI is between 30 and 65 (uptrend).
 *  Sell 2: MACD line crosses below its signal line, and the MACD line was above +1.0 on the candle before the cross.
 *  Sell 3: RSI(14) crosses below its SMA(14) while RSI is between 35 and 70 (downtrend).
 *  Tab 4 / Sell 4 (strong): Tab 1 and Tab 2 (or Sell 1 and Sell 2) both fire within the last 3 candles, the second completing on this candle. Tab 2 already requires the MACD cross from below -1.0 (Sell 2: above +1.0).
 */
import { crossedAbove, crossedBelow, ema, macd, rsi, type Series } from "../indicators/index.js";
import type { Candle } from "../domain/candles.js";

export const RSI_MIN = 30;
export const RSI_MAX = 65;
export const MACD_FLOOR = -1.0; // a buy MACD cross must start from below this value
export const RSI_SELL_MIN = 35; // mirror of 65 around 50
export const RSI_SELL_MAX = 70; // mirror of 30 around 50
export const MACD_CEILING = 1.0; // a sell MACD cross must start from above this value
export const MIN_BARS = 40; // enough for MACD (26 + 9) and RSI SMA (14) to settle; the app loads about 57 weeks of daily bars
export const WINDOW = 3;

export interface Frame {
  closes: number[];
  ema9: Series;
  ema21: Series;
  macdLine: Series;
  macdSignal: Series;
  macdHist: Series;
  rsi14: Series;
  rsiSma14: Series;
}

export const TAB_KEYS = ["tab1", "tab2", "tab3", "tab4", "tab5", "sell1", "sell2", "sell3", "sell4"] as const;
export type TabKey = (typeof TAB_KEYS)[number];
export type Events = Record<TabKey, boolean[]>;

/** Simple moving average over a series that may contain nulls. A window with a null gives null. */
export function smaSeries(s: Series, n: number): Series {
  return s.map((_, i) => {
    if (i < n - 1) return null;
    const w = s.slice(i - n + 1, i + 1);
    if (w.some((v) => v == null)) return null;
    return (w as number[]).reduce((a, b) => a + b, 0) / n;
  });
}

export function computeFrame(candles: Candle[]): Frame {
  const closes = candles.map((c) => c.close);
  const m = macd(closes, 12, 26, 9);
  const rsi14 = rsi(closes, 14);
  return {
    closes,
    ema9: ema(closes, 9),
    ema21: ema(closes, 21),
    macdLine: m.macd,
    macdSignal: m.signal,
    macdHist: m.histogram,
    rsi14,
    rsiSma14: smaSeries(rsi14, 14),
  };
}

/** The last candle that is fully formed. Intraday bars can be partial while the market is open. */
export function lastClosedIndex(candles: Candle[]): number {
  let i = candles.length - 1;
  const last = candles[i] as Candle & { complete?: boolean } | undefined;
  if (last && last.complete === false) i -= 1;
  return i;
}

export function uptrendAt(f: Frame, i: number): boolean {
  const e9 = f.ema9[i], e21 = f.ema21[i];
  return e9 != null && e21 != null && e9 > e21 && f.closes[i] > e21;
}

export function downtrendAt(f: Frame, i: number): boolean {
  const e9 = f.ema9[i], e21 = f.ema21[i];
  return e9 != null && e21 != null && e9 < e21 && f.closes[i] < e21;
}

/** Every bar's event flags. Tab 4 / Sell 4 are true only on the bar where the second of the pair completes. */
/** tab5 comes from the hourly trend check (trend-pullback.ts); it is false when not supplied, e.g. on daily and weekly views. */
export function eventsFor(f: Frame, tab5?: boolean[]): Events {
  const n = f.closes.length;
  const ev = Object.fromEntries(TAB_KEYS.map((k) => [k, [] as boolean[]])) as Events;
  const anyIn = (arr: boolean[], i: number) => { for (let j = Math.max(0, i - WINDOW + 1); j <= i; j++) if (arr[j]) return true; return false; };
  const macdFromBelow: boolean[] = [], macdFromAbove: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const p = i >= 1 ? f.macdLine[i - 1] : null;
    macdFromBelow.push(crossedAbove(f.macdLine, f.macdSignal, i) && p != null && p < MACD_FLOOR);
    macdFromAbove.push(crossedBelow(f.macdLine, f.macdSignal, i) && p != null && p > MACD_CEILING);
  }
  for (let i = 0; i < n; i++) {
    const up = uptrendAt(f, i), down = downtrendAt(f, i);
    ev.tab1.push(crossedAbove(f.ema9, f.ema21, i) && up);
    ev.tab2.push(macdFromBelow[i] && up);
    const r1 = f.rsi14[i];
    ev.tab3.push(crossedAbove(f.rsi14, f.rsiSma14, i) && r1 != null && r1 >= RSI_MIN && r1 <= RSI_MAX && up);
    ev.sell1.push(crossedBelow(f.ema9, f.ema21, i) && down);
    ev.sell2.push(macdFromAbove[i] && down);
    ev.sell3.push(crossedBelow(f.rsi14, f.rsiSma14, i) && r1 != null && r1 >= RSI_SELL_MIN && r1 <= RSI_SELL_MAX && down);
  }
  for (let i = 0; i < n; i++) {
    ev.tab4.push((ev.tab1[i] && anyIn(ev.tab2, i)) || (ev.tab2[i] && anyIn(ev.tab1, i)));
    ev.sell4.push((ev.sell1[i] && anyIn(ev.sell2, i)) || (ev.sell2[i] && anyIn(ev.sell1, i)));
  }
  ev.tab5 = tab5 ?? new Array(n).fill(false);
  return ev;
}

export interface TabStatus { fired: boolean; at: number | null }

/** Whether each tab fired within the last WINDOW closed candles, and when it last fired. */
export function tabStatus(candles: Candle[], ev: Events): Record<TabKey, TabStatus> {
  const last = lastClosedIndex(candles);
  const out = {} as Record<TabKey, TabStatus>;
  for (const k of TAB_KEYS) {
    let at: number | null = null;
    for (let j = last; j >= Math.max(0, last - WINDOW + 1); j--) {
      if (ev[k]?.[j]) { at = candles[j].time; break; }
    }
    out[k] = { fired: at !== null, at };
  }
  return out;
}

export interface Checks { label: string; pass: boolean }
export interface TechnicalScore { score: number; max: number; label: "Strong" | "Moderate" | "Weak"; checks: Checks[] }

/** Six technical checks on the last closed candle. 5 or more is Strong, 3 to 4 is Moderate. */
export function technicalScore(f: Frame, i: number): TechnicalScore | null {
  if (i < MIN_BARS - 1 || i < 1) return null;
  const e9 = f.ema9[i], e21 = f.ema21[i], m = f.macdLine[i], s = f.macdSignal[i], r = f.rsi14[i], rp = f.rsi14[i - 1];
  if (e9 == null || e21 == null || m == null || s == null || r == null || rp == null) return null;
  const checks: Checks[] = [
    { label: "EMA 9 above EMA 21", pass: e9 > e21 },
    { label: "Price above EMA 21", pass: f.closes[i] > e21 },
    { label: "MACD above signal line", pass: m > s },
    { label: "MACD above zero", pass: m > 0 },
    { label: "RSI above 50", pass: r > 50 },
    { label: "RSI rising", pass: r > rp },
  ];
  const score = checks.filter((c) => c.pass).length;
  return { score, max: checks.length, label: score >= 5 ? "Strong" : score >= 3 ? "Moderate" : "Weak", checks };
}

export interface Snapshot {
  time: number; close: number; changePct: number | null;
  ema9: number | null; ema21: number | null;
  macd: number | null; signal: number | null; histogram: number | null;
  rsi14: number | null; rsiSma14: number | null;
  uptrend: boolean;
}

export function snapshotAt(candles: Candle[], f: Frame, i: number): Snapshot {
  const prev = i >= 1 ? candles[i - 1].close : null;
  return {
    time: candles[i].time,
    close: candles[i].close,
    changePct: prev ? ((candles[i].close - prev) / prev) * 100 : null,
    ema9: f.ema9[i], ema21: f.ema21[i],
    macd: f.macdLine[i], signal: f.macdSignal[i], histogram: f.macdHist[i],
    rsi14: f.rsi14[i], rsiSma14: f.rsiSma14[i],
    uptrend: uptrendAt(f, i),
  };
}
