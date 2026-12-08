/**
 * The app's earlier alert types, now backtestable strategies (long only, daily):
 *  9.  STRONG: EMA 9/21 cross and MACD cross from below zero within 3 candles, in an uptrend.
 *  10. BUY ALL (confluence): EMA cross, MACD cross, RSI cross above its 14-day average (RSI ≥ 50) and STRONG,
 *      all within 3 candles; fires on the candle that completes the set.
 *  11. RSI + ADX + Supertrend: trend-following entry with a Supertrend trailing stop, targets at 2R and 3R.
 *  12. Donchian breakout: close above the prior 20-day high with trend, ADX and volume confirmation,
 *      ATR trailing stop, targets at 2R and 3R.
 * "Uptrend" = 9 EMA above 21 EMA and close above 21 EMA.
 */
import { adx, atr, avgPrior, crossedAbove, crossedBelow, ema, macd, rollingMax, rollingMin, rsi, sma, supertrend } from "../indicators.js";
import { membersOf, resultsSoon, swingStrategy } from "../strategy.js";
import type { Bars, UniverseId } from "../types.js";
import { fmt } from "./common.js";

const UNIVERSES = ["nifty50", "nifty200", "nifty500"] as const;

// ------------------------------------------------------------------ shared crossover events (9 and 10)

export interface CrossEvents {
  e9: Float64Array; e21: Float64Array; atr: Float64Array;
  emaUp: Uint8Array; macdUp: Uint8Array; rsiUp: Uint8Array; strong: Uint8Array; confluence: Uint8Array;
}

/** The crossover events of the old alert tabs, per bar. Each uses bars up to i only. */
export function crossEvents(b: Bars, window: number): CrossEvents {
  const n = b.length;
  const e9 = ema(b.c, 9), e21 = ema(b.c, 21);
  const m = macd(b.c, 12, 26, 9);
  const r = rsi(b.c, 14), rs = sma(r, 14);
  const up = (i: number) => e9[i] > e21[i] && b.c[i] > e21[i];
  const emaUp = new Uint8Array(n), macdUp = new Uint8Array(n), rsiUp = new Uint8Array(n), strong = new Uint8Array(n), confluence = new Uint8Array(n);
  const anyIn = (a: Uint8Array, i: number) => { for (let j = Math.max(0, i - window + 1); j <= i; j++) if (a[j]) return true; return false; };
  for (let i = 1; i < n; i++) {
    if (!up(i)) continue;
    emaUp[i] = crossedAbove(e9, e21, i) ? 1 : 0;
    macdUp[i] = crossedAbove(m.line, m.signal, i) && m.line[i - 1] < 0 ? 1 : 0;
    rsiUp[i] = crossedAbove(r, rs, i) && r[i] >= 50 ? 1 : 0;
  }
  for (let i = 1; i < n; i++) strong[i] = (emaUp[i] && anyIn(macdUp, i)) || (macdUp[i] && anyIn(emaUp, i)) ? 1 : 0;
  let prev = false;
  for (let i = 0; i < n; i++) {
    const raw = anyIn(emaUp, i) && anyIn(macdUp, i) && anyIn(rsiUp, i) && anyIn(strong, i);
    confluence[i] = raw && !prev ? 1 : 0;
    prev = raw;
  }
  return { e9, e21, atr: atr(b.h, b.l, b.c, 14), emaUp, macdUp, rsiUp, strong, confluence };
}

const CROSS_DEFAULTS = {
  universe: "nifty500",
  window: 3,
  stopAtr: 2,
  exit: "emaCross", // emaCross or close21
  resultsBlackoutDays: 0,
};
type CP = typeof CROSS_DEFAULTS;

function crossStrategy(id: string, name: string, summary: string, which: "strong" | "confluence") {
  return swingStrategy<CP, CrossEvents>({
    id, name, summary,
    defaults: CROSS_DEFAULTS,
    choices: { universe: UNIVERSES, exit: ["emaCross", "close21"] },
    scenarios: [
      { name: "Exit on close below 21 EMA", params: { exit: "close21" } },
      { name: "Stop 1.5 ATR", params: { stopAtr: 1.5 } },
      { name: "Stop 3 ATR", params: { stopAtr: 3 } },
      { name: "Window 2 candles", params: { window: 2 } },
    ],
    requires: { results: "optional" },
    universes: (p) => [p.universe as UniverseId],
    usesRegimeFilter: () => true,
  }, {
    prepareSymbol: (b, p) => crossEvents(b, p.window),
    candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
    entry(s, { b, i, ctx, symbol }) {
      if (!s[which][i]) return null;
      if (resultsSoon(ctx, symbol, ctx.params.resultsBlackoutDays)) return null;
      return {
        reason: which === "strong"
          ? `EMA 9/21 and MACD (from below zero) crossed up within ${ctx.params.window} candles, in an uptrend`
          : `EMA, MACD, RSI and STRONG signals all fired within ${ctx.params.window} candles`,
        stop: { atr: s.atr[i], atrMult: ctx.params.stopAtr },
        rank: b.v[i],
      };
    },
    exit(s, { b, i, ctx }) {
      if (ctx.params.exit === "close21") return b.c[i] < s.e21[i] ? { reason: "closed below the 21 EMA" } : null;
      return crossedBelow(s.e9, s.e21, i) ? { reason: "9 EMA crossed below the 21 EMA" } : null;
    },
  });
}

export const strongEmaMacd = crossStrategy("strong-ema-macd", "STRONG: EMA + MACD",
  "Daily: buy when the 9/21 EMA cross and a MACD cross from below zero happen within 3 candles, in an uptrend. Exit on the 9/21 cross down; stop 2 ATR.", "strong");
export const confluence = crossStrategy("confluence", "BUY ALL: EMA + MACD + RSI + STRONG",
  "Daily: buy when the EMA cross, MACD cross, RSI cross above its average (RSI 50+) and STRONG all fire within 3 candles. Exit on the 9/21 cross down; stop 2 ATR.", "confluence");

// ------------------------------------------------------------------ 11. RSI + ADX + Supertrend

export const RAS_DEFAULTS = {
  universe: "nifty500",
  rsiLevel: 50,
  rsiMax: 70,
  crossWindow: 3,
  adxMin: 25,
  volMult: 1.2,
  volAvgDays: 20,
  trendMa: 200,
  stopAtr: 1.5,
  targetR: 2,
  secondR: 3,
  partialFraction: 0.5,
};
type RAP = typeof RAS_DEFAULTS;
interface RAS { rsi: Float64Array; adx: Float64Array; pdi: Float64Array; mdi: Float64Array; stDir: Float64Array; stLine: Float64Array; atr: Float64Array; volAvg: Float64Array; ma: Float64Array; raw: Uint8Array }

export const rsiAdxSupertrend = swingStrategy<RAP, RAS>({
  id: "rsi-adx-supertrend",
  name: "RSI + ADX + Supertrend",
  summary: "Daily: close above the 200-day average, Supertrend bullish, ADX above 25 with +DI above −DI, RSI crossed above 50 and below 70, volume 1.2× average. Stop 1.5 ATR, half at 2R, rest at 3R, trailing stop on the Supertrend line. Sell when Supertrend turns bearish or RSI drops below 50 with −DI above +DI.",
  defaults: RAS_DEFAULTS,
  choices: { universe: UNIVERSES },
  scenarios: [
    { name: "ADX 20", params: { adxMin: 20 } },
    { name: "ADX 30", params: { adxMin: 30 } },
    { name: "Stop 2 ATR", params: { stopAtr: 2 } },
    { name: "Targets 3R / 4R", params: { targetR: 3, secondR: 4 } },
    { name: "Volume 1.5×", params: { volMult: 1.5 } },
  ],
  requires: {},
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b, p): RAS {
    const r = rsi(b.c, 14), dx = adx(b.h, b.l, b.c, 14), st = supertrend(b.h, b.l, b.c, 10, 3);
    const ma = sma(b.c, p.trendMa), volAvg = avgPrior(b.v, p.volAvgDays);
    const raw = new Uint8Array(b.length);
    for (let i = 1; i < b.length; i++) {
      let crossed = false;
      for (let j = Math.max(1, i - p.crossWindow + 1); j <= i; j++) if (r[j - 1] <= p.rsiLevel && r[j] > p.rsiLevel) crossed = true;
      raw[i] = b.c[i] > ma[i] && st.dir[i] === 1 && dx.adx[i] > p.adxMin && dx.plusDI[i] > dx.minusDI[i]
        && r[i] > p.rsiLevel && r[i] < p.rsiMax && crossed && b.v[i] > p.volMult * volAvg[i] ? 1 : 0;
    }
    return { rsi: r, adx: dx.adx, pdi: dx.plusDI, mdi: dx.minusDI, stDir: st.dir, stLine: st.line, atr: atr(b.h, b.l, b.c, 14), volAvg, ma, raw };
  },
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, { b, i, ctx }) {
    if (!s.raw[i] || s.raw[i - 1]) return null; // once, on the first candle that qualifies
    const p = ctx.params;
    return {
      reason: `RSI ${fmt(s.rsi[i], 1)} above ${p.rsiLevel}, ADX ${fmt(s.adx[i], 0)} (+DI over −DI), Supertrend bullish, ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`,
      stop: { atr: s.atr[i], atrMult: p.stopAtr },
      target: { r: p.targetR, fraction: p.partialFraction, breakeven: false, secondR: p.secondR },
      rank: s.adx[i],
    };
  },
  exit(s, { i, ctx }) {
    if (s.stDir[i - 1] === 1 && s.stDir[i] === -1) return { reason: "Supertrend turned bearish" };
    if (s.rsi[i - 1] >= ctx.params.rsiLevel && s.rsi[i] < ctx.params.rsiLevel && s.mdi[i] > s.pdi[i]) return { reason: "RSI fell below 50 with −DI above +DI" };
    return null;
  },
  trail: (s, { i }) => (s.stDir[i] === 1 ? s.stLine[i] : null),
});

// ------------------------------------------------------------------ 12. Donchian breakout

export const DONCHIAN_DEFAULTS = {
  universe: "nifty500",
  period: 20,
  adxMin: 20,
  volMult: 1.5,
  volAvgDays: 20,
  trendMa: 200,
  stopAtr: 2,
  targetR: 2,
  secondR: 3,
  partialFraction: 0.5,
  trailAtr: 2,
};
type DP = typeof DONCHIAN_DEFAULTS;
interface DS { upper: Float64Array; lower: Float64Array; adx: Float64Array; pdi: Float64Array; mdi: Float64Array; stDir: Float64Array; atr: Float64Array; volAvg: Float64Array; ma: Float64Array; raw: Uint8Array }

/** Index of the bar on `day` (or the last bar before it). */
function barIndex(b: Bars, day: number): number {
  let lo = 0, hi = b.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (b.day[mid] <= day) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export const donchianBreakout = swingStrategy<DP, DS>({
  id: "donchian-breakout",
  name: "Donchian breakout",
  summary: "Daily: close above the prior 20-day high, above the 200-day average, ADX above 20 with +DI above −DI, volume 1.5× average. Once per breakout. Stop 2 ATR, half at 2R, rest at 3R, trailing stop at the highest high since entry minus 2 ATR. Sell on a close below the prior 20-day low with Supertrend bearish.",
  defaults: DONCHIAN_DEFAULTS,
  choices: { universe: UNIVERSES },
  scenarios: [
    { name: "55-day channel", params: { period: 55 } },
    { name: "ADX 25", params: { adxMin: 25 } },
    { name: "Volume 2×", params: { volMult: 2 } },
    { name: "Trail 3 ATR", params: { trailAtr: 3 } },
  ],
  requires: {},
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b, p): DS {
    const upper = rollingMax(b.h, p.period, false), lower = rollingMin(b.l, p.period, false);
    const dx = adx(b.h, b.l, b.c, 14), ma = sma(b.c, p.trendMa), volAvg = avgPrior(b.v, p.volAvgDays);
    const raw = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) {
      raw[i] = b.c[i] > upper[i] && b.c[i] > ma[i] && dx.adx[i] > p.adxMin && dx.plusDI[i] > dx.minusDI[i] && b.v[i] > p.volMult * volAvg[i] ? 1 : 0;
    }
    return { upper, lower, adx: dx.adx, pdi: dx.plusDI, mdi: dx.minusDI, stDir: supertrend(b.h, b.l, b.c, 10, 3).dir, atr: atr(b.h, b.l, b.c, 14), volAvg, ma, raw };
  },
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, { b, i, ctx }) {
    if (!s.raw[i] || s.raw[i - 1]) return null;
    const p = ctx.params;
    return {
      reason: `closed above the ${p.period}-day high ${fmt(s.upper[i])}, ADX ${fmt(s.adx[i], 0)}, ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`,
      stop: { atr: s.atr[i], atrMult: p.stopAtr },
      target: { r: p.targetR, fraction: p.partialFraction, breakeven: false, secondR: p.secondR },
      rank: b.c[i] / s.upper[i],
    };
  },
  exit(s, { b, i, ctx }) {
    return b.c[i] < s.lower[i] && s.stDir[i] === -1 ? { reason: `closed below the ${ctx.params.period}-day low with Supertrend bearish` } : null;
  },
  trail(s, { b, i, ctx }, pos) {
    const from = barIndex(b, pos.entryDay);
    let hi = -Infinity;
    for (let j = from; j <= i; j++) hi = Math.max(hi, b.h[j]);
    return hi - ctx.params.trailAtr * s.atr[i];
  },
});
