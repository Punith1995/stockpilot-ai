/** Candles for each timeframe, built only from live Kite data. Never falls back to sample data. */
import { aggregate, DAY_MS, IST_OFFSET_MS, type AggregatedCandle, type Candle } from "../domain/candles.js";
import type { MarketData } from "../data/market.js";
import { AppError } from "../utils/errors.js";

export const TIMEFRAMES = ["5m", "15m", "1h", "4h", "1D", "1W"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

/** Groups daily candles into IST weeks that start on Monday. */
export function aggregateWeekly(daily: Candle[]): AggregatedCandle[] {
  const WEEK = 7 * DAY_MS;
  const buckets = new Map<number, AggregatedCandle>();
  for (const c of [...daily].sort((a, b) => a.time - b.time)) {
    // Epoch day 0 was a Thursday; shifting by 3 days makes each bucket start on a Monday in IST.
    const key = Math.floor((c.time + IST_OFFSET_MS + 3 * DAY_MS) / WEEK);
    const b = buckets.get(key);
    if (!b) {
      buckets.set(key, { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, complete: true, count: 1 });
    } else {
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.close = c.close;
      b.volume += c.volume;
      b.count += 1;
    }
  }
  return [...buckets.values()];
}

/** Candles for one timeframe. Assumes the stock has already been loaded. */
export function candlesFor(market: MarketData, sym: string, tf: Timeframe): Candle[] {
  switch (tf) {
    case "5m": return aggregate(market.bars(sym, 60), 1, 5);
    case "15m": return aggregate(market.bars(sym, 60), 1, 15);
    case "1h": return aggregate(market.bars(sym, 60), 1, 60);
    case "4h": return aggregate(market.bars(sym, 60), 1, 240);
    case "1D": return market.dailyBars(sym, 400);
    case "1W": return aggregateWeekly(market.dailyBars(sym, 400));
  }
}

/** Loads a stock from Kite if needed, then returns its candles for the timeframe. */
export async function loadedCandles(market: MarketData, sym: string, tf: Timeframe): Promise<Candle[]> {
  await market.loadSymbols([sym]);
  if (!market.live) throw new AppError(409, "NOT_CONNECTED", "Connect Kite to load live candles");
  if (!market.hasLoaded(sym)) throw new AppError(404, "NOT_LOADED", `${sym} is not an NSE equity or could not be loaded`);
  return candlesFor(market, sym, tf);
}
