/**
 * Buy tab 5: daily trend + 1-hour entry, scored. Pure functions, no network.
 *
 * Seven checks per 1-hour candle. Each check is worth one point:
 *  1. Daily close above daily EMA 200 (last completed daily candle before this hour's day, no look-ahead)
 *  2. Daily EMA 20 above daily EMA 50
 *  3. Uptrend: EMA 9 above EMA 21 and close above EMA 21
 *  4. Close above EMA 50
 *  5. MACD line above its signal line with a positive histogram
 *  6. Volume above its 20-bar average
 *  7. Entry trigger: EMA 9 crosses above EMA 21 on this candle, or a bullish pullback to EMA 9
 *     (EMA 9 above EMA 21, the candle's low touched EMA 9, and it closed above EMA 9 and above its open)
 *
 * Fires when the trigger (7) and the uptrend (3) are both present and the score is at least TREND_MIN_SCORE.
 */
import { crossedAbove, ema, macd } from "../indicators/index.js";
import { DAY_MS, IST_OFFSET_MS, type Candle } from "../domain/candles.js";
import { smaSeries } from "./evaluate.js";

export const VOLUME_AVG_BARS = 20;
export const TREND_CHECKS = 7;
export const TREND_MIN_SCORE = 4;

export interface TrendScan {
  fired: boolean[]; // alert on this completed candle
  score: number[]; // 0 to 7 checks passed on this candle
}

const dayKey = (t: number) => Math.floor((t + IST_OFFSET_MS) / DAY_MS);
const gt = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && a > b;

export function trendBuyEvents(hourly: Candle[], daily: Candle[]): TrendScan {
  const closes = hourly.map((c) => c.close);
  const e9 = ema(closes, 9), e21 = ema(closes, 21), e50 = ema(closes, 50);
  const m = macd(closes, 12, 26, 9);
  const volAvg = smaSeries(hourly.map((c) => c.volume), VOLUME_AVG_BARS);

  const dCloses = daily.map((c) => c.close);
  const d20 = ema(dCloses, 20), d50 = ema(dCloses, 50), d200 = ema(dCloses, 200);

  const out: TrendScan = { fired: [], score: [] };
  let j = -1; // last daily candle that closed before this hourly candle's day
  for (let i = 0; i < hourly.length; i++) {
    const k = dayKey(hourly[i].time);
    while (j + 1 < daily.length && dayKey(daily[j + 1].time) < k) j++;
    const c = hourly[i];

    const d1 = j >= 0 && gt(daily[j].close, d200[j]);
    const d2 = j >= 0 && gt(d20[j], d50[j]);
    const up = gt(e9[i], e21[i]) && gt(c.close, e21[i]);
    const above50 = gt(c.close, e50[i]);
    const macdBull = gt(m.macd[i], m.signal[i]) && m.histogram[i] != null && m.histogram[i]! > 0;
    const vol = volAvg[i] != null && c.volume > volAvg[i]!;
    const cross = crossedAbove(e9, e21, i);
    const pullback = gt(e9[i], e21[i]) && c.low <= e9[i]! && c.close > e9[i]! && c.close > c.open;
    const trigger = cross || pullback;

    const passed = [d1, d2, up, above50, macdBull, vol, trigger].filter(Boolean).length;
    out.score.push(passed);
    out.fired.push(trigger && up && passed >= TREND_MIN_SCORE);
  }
  return out;
}
