/**
 * The alert tabs and the technical score. Pure functions: no network, no state.
 *
 *  Buy (uptrend): EMA 9 > EMA 21 AND close > EMA 21 on the candle that fires.
 *  Sell (downtrend, the mirror): EMA 9 < EMA 21 AND close < EMA 21 on the candle that fires.
 *  Tab 1 / Tab 2 and Sell 1 / Sell 2: entries and exits of engine strategy 7 (EMA 9/21 trend cross) and 8 (MACD trend pullback),
 *    passed in as overrides by the scanner and the chart. Without overrides they fall back to the simple crosses below.
 *  Simple EMA cross: EMA 9 crosses above / below EMA 21. Simple MACD cross: MACD crosses its signal line, starting from the
 *    zero line (MACD was below 0 / above 0 on the candle before). STRONG and ALL always use these simple crosses.
 *  Tab 3 / Sell 3: RSI(14) crosses above / below its SMA(14) while RSI is at or above / below 50.
 *  Tab 4 / Sell 4 (strong): Tab 1 and Tab 2 (or Sell 1 and Sell 2) both fire within the last 3 candles, the second completing on this candle.
 *  Tab 5 / Sell 5 (all): Tab 1, Tab 2, Tab 3 and Tab 4 (or the sell mirrors) have all fired within the last 3 candles.
 *    It fires on the candle where that becomes true, so it is not repeated while the four stay in the window.
 *  A tab alert counts when it fired within the last LOOKBACK closed candles; barsAgo says how many candles ago.
 */
import { crossedAbove, crossedBelow, ema, macd, rsi, type Series } from "../indicators/index.js";
import type { Candle } from "../domain/candles.js";

export const RSI_MID = 50; // buy RSI must be at or above 50, sell RSI at or below 50
export const MIN_BARS = 40; // enough for MACD (26 + 9) and RSI SMA (14) to settle; the app loads about 57 weeks of daily bars
export const WINDOW = 3; // STRONG pairs Tab 1 and Tab 2 within this many candles
export const LOOKBACK = 2; // an alert counts only if it fired within this many closed candles (recent crosses only)

export const TAB_LABELS: Record<TabKey, string> = {
  tab1: "EMA TREND BUY", tab2: "MACD PULLBACK BUY", tab3: "BUY RSI", tab4: "BUY STRONG", tab5: "BUY ALL",
  sell1: "EMA TREND EXIT", sell2: "MACD PULLBACK EXIT", sell3: "SELL RSI", sell4: "SELL STRONG", sell5: "SELL ALL",
};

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

export const TAB_KEYS = ["tab1", "tab2", "tab3", "tab4", "tab5", "sell1", "sell2", "sell3", "sell4", "sell5"] as const;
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

export type EventOverrides = Partial<Record<"tab1" | "tab2" | "sell1" | "sell2", boolean[]>>;

/** Every bar's event flags. Tab 4 / Sell 4 are true only on the bar where the second of the pair completes. */
export function eventsFor(f: Frame, overrides: EventOverrides = {}): Events {
  const n = f.closes.length;
  const ev = Object.fromEntries(TAB_KEYS.map((k) => [k, [] as boolean[]])) as Events;
  const anyIn = (arr: boolean[], i: number) => { for (let j = Math.max(0, i - WINDOW + 1); j <= i; j++) if (arr[j]) return true; return false; };
  const macdFromBelow: boolean[] = [], macdFromAbove: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const p = i >= 1 ? f.macdLine[i - 1] : null;
    macdFromBelow.push(crossedAbove(f.macdLine, f.macdSignal, i) && p != null && p < 0);
    macdFromAbove.push(crossedBelow(f.macdLine, f.macdSignal, i) && p != null && p > 0);
  }
  for (let i = 0; i < n; i++) {
    const up = uptrendAt(f, i), down = downtrendAt(f, i);
    ev.tab1.push(crossedAbove(f.ema9, f.ema21, i) && up);
    ev.tab2.push(macdFromBelow[i] && up);
    const r1 = f.rsi14[i];
    ev.tab3.push(crossedAbove(f.rsi14, f.rsiSma14, i) && r1 != null && r1 >= RSI_MID && up);
    ev.sell1.push(crossedBelow(f.ema9, f.ema21, i) && down);
    ev.sell2.push(macdFromAbove[i] && down);
    ev.sell3.push(crossedBelow(f.rsi14, f.rsiSma14, i) && r1 != null && r1 <= RSI_MID && down);
  }
  for (let i = 0; i < n; i++) {
    ev.tab4.push((ev.tab1[i] && anyIn(ev.tab2, i)) || (ev.tab2[i] && anyIn(ev.tab1, i)));
    ev.sell4.push((ev.sell1[i] && anyIn(ev.sell2, i)) || (ev.sell2[i] && anyIn(ev.sell1, i)));
  }
  // All four at once: each must have fired within the window. Fires only on the candle where the set becomes complete.
  const buyRaw: boolean[] = [], sellRaw: boolean[] = [];
  for (let i = 0; i < n; i++) {
    buyRaw.push(anyIn(ev.tab1, i) && anyIn(ev.tab2, i) && anyIn(ev.tab3, i) && anyIn(ev.tab4, i));
    sellRaw.push(anyIn(ev.sell1, i) && anyIn(ev.sell2, i) && anyIn(ev.sell3, i) && anyIn(ev.sell4, i));
  }
  for (let i = 0; i < n; i++) {
    ev.tab5.push(buyRaw[i] && !(i > 0 && buyRaw[i - 1]));
    ev.sell5.push(sellRaw[i] && !(i > 0 && sellRaw[i - 1]));
  }
  for (const k of ["tab1", "tab2", "sell1", "sell2"] as const) {
    const o = overrides[k];
    if (o) ev[k] = Array.from({ length: n }, (_, i) => Boolean(o[i]));
  }
  return ev;
}

export interface TabStatus { fired: boolean; at: number | null; barsAgo: number | null }

/** Whether each tab fired within the last LOOKBACK closed candles, when it last fired, and how many candles ago. */
export function tabStatus(candles: Candle[], ev: Events): Record<TabKey, TabStatus> {
  const last = lastClosedIndex(candles);
  const out = {} as Record<TabKey, TabStatus>;
  for (const k of TAB_KEYS) {
    let at: number | null = null, barsAgo: number | null = null;
    for (let j = last; j >= Math.max(0, last - LOOKBACK + 1); j--) {
      if (ev[k]?.[j]) { at = candles[j].time; barsAgo = last - j; break; }
    }
    out[k] = { fired: at !== null, at, barsAgo };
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
