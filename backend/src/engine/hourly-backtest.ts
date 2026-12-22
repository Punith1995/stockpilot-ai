/**
 * Single-stock backtest of the 1-hour EMA 9/21 cross (long only).
 *
 * Signal: the 9 EMA crosses above the 21 EMA on a completed hourly candle. Entry: the open of the next candle.
 * Exit: the 9 EMA crosses below the 21 EMA; the sale is at the open of the next candle. Costs: slippage of
 * COST_PCT per side. No brokerage or taxes are included. Nothing here places an order.
 */
import { crossedAbove, crossedBelow, ema } from "./indicators.js";
import type { Candle } from "../domain/candles.js";

export const HOURLY_BT_FAST = 9;
export const HOURLY_BT_SLOW = 21;
export const COST_PCT = 0.1; // slippage per side, in percent
const YEAR_MS = 365.25 * 864e5;

export interface HourlyTrade { entryTime: number; entryPrice: number; exitTime: number; exitPrice: number; returnPct: number; candles: number; openAtEnd: boolean }
export interface HourlyBacktest {
  candles: number;
  from: number | null;
  to: number | null;
  trades: HourlyTrade[];
  winRatePct: number | null;
  totalReturnPct: number;
  cagrPct: number | null;
  maxDrawdownPct: number;
  buyHoldReturnPct: number | null;
  avgWinPct: number | null;
  avgLossPct: number | null;
  note: string;
}

const pct = (x: number) => Math.round(x * 100) / 100;

export function backtestHourlyCross(candles: Candle[], costPct = COST_PCT): HourlyBacktest {
  const n = candles.length;
  const base = { candles: n, from: n ? candles[0].time : null, to: n ? candles[n - 1].time : null };
  const note = `Long only. Entry at the next hourly candle's open after the 9 EMA crosses above the 21 EMA; exit at the next open after it crosses below. Slippage ${costPct}% per side, no brokerage or taxes.`;
  if (n < HOURLY_BT_SLOW + 3) return { ...base, trades: [], winRatePct: null, totalReturnPct: 0, cagrPct: null, maxDrawdownPct: 0, buyHoldReturnPct: null, avgWinPct: null, avgLossPct: null, note: "Not enough hourly candles for this stock." };

  const close = Float64Array.from(candles, (c) => c.close);
  const open = Float64Array.from(candles, (c) => c.open);
  const fast = ema(close, HOURLY_BT_FAST), slow = ema(close, HOURLY_BT_SLOW);
  const trades: HourlyTrade[] = [];
  let inPos = false, entryIdx = -1, entryPx = 0;
  const frac = costPct / 100;

  for (let i = HOURLY_BT_SLOW + 1; i < n - 1; i++) {
    if (!inPos && crossedAbove(fast, slow, i)) {
      inPos = true; entryIdx = i + 1; entryPx = open[i + 1] * (1 + frac);
    } else if (inPos && crossedBelow(fast, slow, i)) {
      const exitPx = open[i + 1] * (1 - frac);
      trades.push({ entryTime: candles[entryIdx].time, entryPrice: entryPx, exitTime: candles[i + 1].time, exitPrice: exitPx, returnPct: pct((exitPx / entryPx - 1) * 100), candles: i + 1 - entryIdx, openAtEnd: false });
      inPos = false;
    }
  }
  if (inPos) {
    const last = n - 1;
    const exitPx = close[last] * (1 - frac);
    trades.push({ entryTime: candles[entryIdx].time, entryPrice: entryPx, exitTime: candles[last].time, exitPrice: exitPx, returnPct: pct((exitPx / entryPx - 1) * 100), candles: last - entryIdx, openAtEnd: true });
  }

  // compound the trades; drawdown is measured between closed trades
  let equity = 1, peak = 1, maxDd = 0;
  for (const t of trades) {
    equity *= 1 + t.returnPct / 100;
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, equity / peak - 1);
  }
  const wins = trades.filter((t) => t.returnPct > 0), losses = trades.filter((t) => t.returnPct <= 0);
  const years = n > 1 ? (candles[n - 1].time - candles[0].time) / YEAR_MS : 0;
  const totalPct = (equity - 1) * 100;
  const cagr = years >= 0.5 && equity > 0 ? (Math.pow(equity, 1 / years) - 1) * 100 : null;
  const avg = (xs: HourlyTrade[]) => (xs.length ? pct(xs.reduce((a, t) => a + t.returnPct, 0) / xs.length) : null);
  return {
    ...base,
    trades,
    winRatePct: trades.length ? pct((wins.length / trades.length) * 100) : null,
    totalReturnPct: pct(totalPct),
    cagrPct: cagr == null ? null : pct(cagr),
    maxDrawdownPct: pct(maxDd * 100),
    buyHoldReturnPct: pct((close[n - 1] / close[HOURLY_BT_SLOW] - 1) * 100),
    avgWinPct: avg(wins),
    avgLossPct: avg(losses),
    note,
  };
}
