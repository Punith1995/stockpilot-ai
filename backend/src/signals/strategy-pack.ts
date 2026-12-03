/**
 * Two alert strategies on daily candles. Alert only: nothing here places an order.
 *
 *  Strategy 1 "RSI + ADX + Supertrend" (trend-following swing and long-term)
 *    BUY on the candle that closes with all of: close above SMA 200, Supertrend bullish,
 *    ADX(14) above 25, +DI above -DI, RSI(14) between 50 and 70 after crossing above 50 within the
 *    last 3 candles, and volume above 1.2 × its 20-candle average. Fires once, on the first candle where all hold.
 *    SELL when Supertrend flips bullish to bearish, or when RSI falls below 50 while -DI is above +DI.
 *    Stop = entry − 1.5 × ATR(14). Targets at 2R and 3R. Trailing stop = Supertrend line.
 *
 *  Strategy 2 "Donchian breakout"
 *    BUY on the candle that closes above the previous 20-candle high, with close above SMA 200,
 *    ADX(14) above 20, +DI above -DI, and volume above 1.5 × its 20-candle average. Fires once per breakout.
 *    SELL when the close falls below the previous 20-candle low while Supertrend is bearish.
 *    Stop = entry − 2 × ATR(14). Targets at 2R and 3R. Trailing stop = highest high since entry − 2 × ATR.
 *
 * Every decision uses only candles up to and including the signal candle. The caller passes
 * completed candles only (see lastClosedIndex).
 */
import type { Candle } from "../domain/candles.js";
import { adx, atr, donchian, rsi, sma, supertrend, type Series } from "../indicators/index.js";
import { lastClosedIndex } from "./evaluate.js";

export type StrategyId = "rsi-adx-supertrend" | "donchian";
export type Signal = "BUY" | "SELL" | "HOLD" | "WAIT";

export interface StrategyRun {
  buy: boolean[];
  sell: boolean[];
  long: boolean[]; // in a trade on this candle (after a BUY, before a SELL)
  bullish: boolean[]; // Supertrend bullish on this candle
  entry: Series; stop: Series; target1: Series; target2: Series; trailing: Series; // levels of the open trade, per candle
  lines: Record<string, Series>; // chart overlays
  values: Record<string, Series>; // indicator values for the table
}

export interface StrategyStatus {
  id: StrategyId;
  signal: Signal;
  fresh: boolean; // a BUY or SELL fired within the lookback window
  at: number | null; // time of the latest BUY or SELL
  barsAgo: number | null;
  trend: "Bullish" | "Bearish";
  levels: { entry: number; stop: number; target1: number; target2: number; trailingStop: number } | null;
  values: Record<string, number | null>; // latest values for the table
  history: { signals: number; avgForward20Pct: number | null; winRatePct: number | null }; // historical check, no costs
}

const nulls = (n: number): Series => new Array<number | null>(n).fill(null);
const FORWARD_BARS = 20;

/** Walks the signals into trades, so HOLD and the risk levels follow from the latest BUY. */
function walkTrades(
  candles: Candle[], buy: boolean[], sell: boolean[], atr14: Series, stopAtr: number,
  trail: (i: number, entryIdx: number, stop: number) => number,
): Pick<StrategyRun, "long" | "entry" | "stop" | "target1" | "target2" | "trailing"> {
  const n = candles.length;
  const long: boolean[] = [], entry = nulls(n), stop = nulls(n), target1 = nulls(n), target2 = nulls(n), trailing = nulls(n);
  let on = false, eIdx = -1, e = 0, s = 0, R = 0;
  for (let i = 0; i < n; i++) {
    if (sell[i]) on = false;
    if (buy[i] && !on && atr14[i] != null) {
      on = true; eIdx = i; e = candles[i].close; R = stopAtr * atr14[i]!; s = e - R;
    }
    long.push(on);
    if (on) {
      entry[i] = e; stop[i] = s; target1[i] = e + 2 * R; target2[i] = e + 3 * R;
      trailing[i] = trail(i, eIdx, s);
    }
  }
  return { long, entry, stop, target1, target2, trailing };
}

export function runRsiAdxSupertrend(candles: Candle[]): StrategyRun {
  const n = candles.length;
  const closes = candles.map((c) => c.close), vols = candles.map((c) => c.volume);
  const r = rsi(closes, 14);
  const { adx: adx14, plusDI, minusDI } = adx(candles, 14);
  const st = supertrend(candles, 10, 3);
  const s200 = sma(closes, 200);
  const a14 = atr(candles, 14);
  const v20 = sma(vols, 20);

  const crossedUp50 = (j: number) => j >= 1 && r[j] != null && r[j - 1] != null && r[j - 1]! <= 50 && r[j]! > 50;
  const buyRaw: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const ok =
      s200[i] != null && closes[i] > s200[i]! &&
      st.dir[i] === 1 &&
      adx14[i] != null && adx14[i]! > 25 &&
      plusDI[i] != null && minusDI[i] != null && plusDI[i]! > minusDI[i]! &&
      r[i] != null && r[i]! > 50 && r[i]! < 70 &&
      [i, i - 1, i - 2].some((j) => crossedUp50(j)) &&
      v20[i] != null && vols[i] > 1.2 * v20[i]!;
    buyRaw.push(ok);
  }
  const buy = buyRaw.map((v, i) => v && !(i > 0 && buyRaw[i - 1]));
  const sell = closes.map((_, i) =>
    i >= 1 &&
    ((st.dir[i - 1] === 1 && st.dir[i] === -1) ||
      (r[i - 1] != null && r[i] != null && r[i - 1]! >= 50 && r[i]! < 50 && plusDI[i] != null && minusDI[i] != null && minusDI[i]! > plusDI[i]!)));

  const trades = walkTrades(candles, buy, sell, a14, 1.5, (i, _e, s) => Math.max(s, st.line[i] ?? s));
  return {
    buy, sell, ...trades, bullish: st.dir.map((d) => d === 1),
    lines: { supertrend: st.line },
    values: { rsi14: r, adx14, plusDI, minusDI, supertrend: st.line, sma200: s200, atr14: a14, volumeRatio: closes.map((_, i) => (v20[i] ? vols[i] / v20[i]! : null)) },
  };
}

export function runDonchian(candles: Candle[]): StrategyRun {
  const n = candles.length;
  const closes = candles.map((c) => c.close), vols = candles.map((c) => c.volume), highs = candles.map((c) => c.high);
  const dc = donchian(candles, 20);
  const { adx: adx14, plusDI, minusDI } = adx(candles, 14);
  const st = supertrend(candles, 10, 3);
  const s200 = sma(closes, 200);
  const a14 = atr(candles, 14);
  const v20 = sma(vols, 20);

  const buyRaw: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const ok =
      dc.upper[i] != null && closes[i] > dc.upper[i]! &&
      s200[i] != null && closes[i] > s200[i]! &&
      adx14[i] != null && adx14[i]! > 20 &&
      plusDI[i] != null && minusDI[i] != null && plusDI[i]! > minusDI[i]! &&
      v20[i] != null && vols[i] > 1.5 * v20[i]!;
    buyRaw.push(ok);
  }
  const buy = buyRaw.map((v, i) => v && !(i > 0 && buyRaw[i - 1]));
  const sellRaw = closes.map((_, i) => dc.lower[i] != null && closes[i] < dc.lower[i]! && st.dir[i] === -1);
  const sell = sellRaw.map((v, i) => v && !(i > 0 && sellRaw[i - 1]));

  const trades = walkTrades(candles, buy, sell, a14, 2, (i, eIdx, s) => {
    let hi = -Infinity;
    for (let j = eIdx; j <= i; j++) hi = Math.max(hi, highs[j]);
    return Math.max(s, hi - 2 * (a14[i] ?? 0));
  });
  return {
    buy, sell, ...trades, bullish: st.dir.map((d) => d === 1),
    lines: { donchianUpper: dc.upper, donchianMiddle: dc.middle, donchianLower: dc.lower },
    values: { upper: dc.upper, middle: dc.middle, lower: dc.lower, adx14, plusDI, minusDI, supertrend: st.line, sma200: s200, atr14: a14, volumeRatio: closes.map((_, i) => (v20[i] ? vols[i] / v20[i]! : null)) },
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Signal status on the latest completed candle, plus a historical check on the BUY signals. */
export function strategyStatus(id: StrategyId, candles: Candle[], run: StrategyRun, lookback: number): StrategyStatus {
  const i = lastClosedIndex(candles);
  let ev = -1, kind: "BUY" | "SELL" | null = null;
  for (let j = i; j >= 0; j--) {
    if (run.buy[j] || run.sell[j]) { ev = j; kind = run.buy[j] ? "BUY" : "SELL"; break; }
  }
  const fresh = kind !== null && i - ev < lookback;
  const signal: Signal = fresh ? kind! : run.long[i] ? "HOLD" : "WAIT";
  const inTrade = run.long[i] && run.entry[i] != null;

  const latest: Record<string, number | null> = {};
  for (const [k, s] of Object.entries(run.values)) latest[k] = s[i] == null ? null : round2(s[i]!);

  const buys: number[] = [];
  for (let j = 0; j + FORWARD_BARS <= i; j++) if (run.buy[j]) buys.push(j);
  const fwd = buys.map((j) => ((candles[j + FORWARD_BARS].close - candles[j].close) / candles[j].close) * 100);
  const avg = fwd.length ? fwd.reduce((a, b) => a + b, 0) / fwd.length : null;

  return {
    id, signal, fresh,
    at: ev >= 0 ? candles[ev].time : null,
    barsAgo: ev >= 0 ? i - ev : null,
    trend: run.bullish[i] ? "Bullish" : "Bearish",
    levels: inTrade ? {
      entry: round2(run.entry[i]!), stop: round2(run.stop[i]!), target1: round2(run.target1[i]!), target2: round2(run.target2[i]!), trailingStop: round2(run.trailing[i]!),
    } : null,
    values: latest,
    history: {
      signals: buys.length,
      avgForward20Pct: avg == null ? null : round2(avg),
      winRatePct: fwd.length ? round2((fwd.filter((v) => v > 0).length / fwd.length) * 100) : null,
    },
  };
}

