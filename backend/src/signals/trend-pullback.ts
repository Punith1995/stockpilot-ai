/**
 * Buy tab 5: daily trend filter + 1-hour EMA entry. Pure functions, no network.
 *
 * Daily checks use the last completed daily candle before the hourly candle's day, so nothing looks ahead.
 *  D1  daily close > daily EMA 200
 *  D2  daily EMA 20 > daily EMA 50
 *  H1  hourly close > EMA 50
 *  H2  RSI(14) between 55 and 70
 *  H3  MACD line > signal line and histogram > 0
 *  H4  volume > 20-bar average volume
 * Entry (all of D1, D2, H1 to H4, plus one of):
 *  Cross entry: EMA 9 crosses above EMA 21 on this completed hourly candle.
 *  Pullback entry: EMA 9 is above EMA 21, the candle's low touched EMA 9, and the candle closed above EMA 9 and above its open (bullish).
 */
import { crossedAbove, ema, macd, rsi } from "../indicators/index.js";
import { DAY_MS, IST_OFFSET_MS, type Candle } from "../domain/candles.js";
import { smaSeries } from "./evaluate.js";

export const RSI_TREND_MIN = 55;
export const RSI_TREND_MAX = 70;
export const VOLUME_AVG_BARS = 20;

const dayKey = (t: number) => Math.floor((t + IST_OFFSET_MS) / DAY_MS);

/** One boolean per hourly candle: true when the buy tab 5 entry fires on that completed candle. */
export function trendBuyEvents(hourly: Candle[], daily: Candle[]): boolean[] {
  const closes = hourly.map((c) => c.close);
  const e9 = ema(closes, 9), e21 = ema(closes, 21), e50 = ema(closes, 50);
  const m = macd(closes, 12, 26, 9);
  const r = rsi(closes, 14);
  const volAvg = smaSeries(hourly.map((c) => c.volume), VOLUME_AVG_BARS);

  const dCloses = daily.map((c) => c.close);
  const d20 = ema(dCloses, 20), d50 = ema(dCloses, 50), d200 = ema(dCloses, 200);

  const out: boolean[] = [];
  let j = -1; // index of the last daily candle that closed before this hourly candle's day
  for (let i = 0; i < hourly.length; i++) {
    const k = dayKey(hourly[i].time);
    while (j + 1 < daily.length && dayKey(daily[j + 1].time) < k) j++;
    out.push(entryAt(i, j));
  }

  function entryAt(i: number, dj: number): boolean {
    if (dj < 0) return false;
    const dailyOk = d200[dj] != null && d20[dj] != null && d50[dj] != null
      && daily[dj].close > d200[dj]! && d20[dj]! > d50[dj]!;
    if (!dailyOk) return false;

    const c = hourly[i];
    const vals = [e9[i], e21[i], e50[i], m.macd[i], m.signal[i], m.histogram[i], r[i], volAvg[i]];
    if (vals.some((v) => v == null)) return false;
    const ema9 = e9[i]!, ema21 = e21[i]!, ema50 = e50[i]!, rsiNow = r[i]!, avgVol = volAvg[i]!;

    const common = c.close > ema50
      && rsiNow >= RSI_TREND_MIN && rsiNow <= RSI_TREND_MAX
      && m.macd[i]! > m.signal[i]! && m.histogram[i]! > 0
      && c.volume > avgVol;
    if (!common) return false;

    const cross = crossedAbove(e9, e21, i);
    const pullback = ema9 > ema21 && c.low <= ema9 && c.close > ema9 && c.close > c.open;
    return cross || pullback;
  }

  return out;
}
