/**
 * Strategy 2: Momentum swing (2 to 10 trading days).
 *
 * Strategy 1's multi-factor momentum ranking (the same code: stronger than NIFTY 50 over 6 months,
 * positive 6 and 12-month momentum, enough liquidity, ranked by the same composite score), with
 * short-term averages for the trend instead of the 50 and 200-day SMAs: the 9-day SMA above the
 * 21-day SMA and the 21-day SMA rising over 3 days. The close may dip under the averages, so dips can
 * be bought. Only the top 25 are traded, for days, on either entry:
 *  - Dip: RSI(2) fell to 20 or lower in the last 3 candles and today the close is above the previous
 *    candle's high: the short dip has turned back up.
 *  - Breakout: the close is above the highest high of the previous 10 candles, on volume at least
 *    1.3× the 20-day average.
 * One alert per move (no other entry signal in the 3 candles before). The buy is skipped when the next
 * open gaps more than 1 ATR above the signal close.
 * Stop 1.5 ATR below entry (a stop more than 6% away rejects the trade). Half is sold at 1.5R (the stop
 * then moves to breakeven), the rest at 3R or on a trailing stop 2 ATR below the highest close. The
 * trade is closed after 10 trading days at the latest, and earlier when the stock drops out of the top
 * 40 or fails a filter (for example the 9-day SMA falling below the 21-day SMA).
 */
import { adx, atr, avgPrior, crossedAbove, crossedBelow, ema, rollingMax, rsi } from "../indicators.js";
import { membersOf, swingStrategy, type Evaluation } from "../strategy.js";
import type { Bars, Check, Dataset } from "../types.js";
import { fmt, marketCtx, pct } from "./market.js";
import { crossAgo } from "./ema-cross.js";
import { MOMENTUM_DEFAULTS, momentumPrep, momentumTable, type MomentumParams, type MomentumRow, type MomPrep } from "./momentum.js";

export const MOMENTUM_SWING_DEFAULTS = {
  fastSma: 9, // short-term trend: the 9-day SMA above the 21-day SMA ...
  slowSma: 21,
  slowRisingDays: 3, // the 21-day SMA rising over this many days
  topRank: 25, // trade only the top 25 of the momentum ranking (the stocks strategy 1 holds)
  keepRank: 40, // sell when the stock drops out of the top 40
  entry: "dipOrBreakout", // "dip", "breakout" or "dipOrBreakout"
  dipRsi: 20, // RSI(2) at or below this ...
  dipDays: 3, // ... in the last 3 candles, then a close above the previous candle's high
  breakoutDays: 10, // close above the highest high of the previous 10 candles
  volMult: 1.3, // breakout volume at least this × the 20-day average; 0 = off
  cooldown: 3, // one alert per move: no other entry signal in this many candles before
  minTradedValueCr: 5,
  maxGapAtr: 1, // skip the buy when the next open is more than this many ATR above the close; 0 = off
  stopAtr: 1.5,
  maxStopPct: 6,
  target1R: 1.5,
  partialFraction: 0.5,
  target2R: 3, // 0 = no fixed second target: the rest rides the trailing stop
  trailAtr: 2, // after target 1: stop at the highest close since entry minus this many ATR; 0 = off
  maxHoldDays: 10, // sell what is left after this many trading days
  // improved-version filters (all off in the original)
  dipRsi14Min: 0, // dip: RSI(14) above this; 0 = off
  brkRsiMin: 0, // breakout: RSI(14) between these; 0 = off
  brkRsiMax: 100,
  brkAdxMin: 0, // breakout: ADX(14) above this; 0 = off
  niftyTrend: false, // both entries: NIFTY 50 above its 50-day SMA
};
type SP = typeof MOMENTUM_SWING_DEFAULTS;

interface SS { rsi2: Float64Array; rsi14: Float64Array; adx14: Float64Array; atr: Float64Array; hiPrev: Float64Array; volAvg: Float64Array; e20: Float64Array; e50: Float64Array }
interface Day { rows: Map<string, MomentumRow>; total: number }
interface SM { mom: MomPrep; mp: MomentumParams; days: Map<number, Day> }

/** The momentum ranking of day d (the last few days are kept). */
function rankingAt(m: SM, data: Dataset, d: number): Day {
  let x = m.days.get(d);
  if (!x) {
    const t = momentumTable(data, d, m.mp, m.mom);
    m.mom.tables.delete(d); // keep memory small: a 10-year backtest ranks every day
    x = { rows: new Map(t.rows.map((r) => [r.symbol, r])), total: t.ranked.length };
    m.days.set(d, x);
    if (m.days.size > 8) m.days.delete(m.days.keys().next().value!);
  }
  return x;
}

/**
 * Which entry fired on candle i, if any. The NIFTY 50 state is the one for today: for earlier candles
 * (the duplicate check) it is an approximation, still causal.
 */
function trigger(s: SS, p: SP, b: Bars, i: number, niftyOk: boolean): { dip: boolean; breakout: boolean; dipRsi: number } {
  if (i < Math.max(p.dipDays, 2)) return { dip: false, breakout: false, dipRsi: NaN };
  let low = Infinity;
  for (let k = 0; k < p.dipDays; k++) low = Math.min(low, s.rsi2[i - k]);
  const market = !p.niftyTrend || niftyOk;
  const dip = p.entry !== "breakout" && low <= p.dipRsi && b.c[i] > b.h[i - 1] && (p.dipRsi14Min <= 0 || s.rsi14[i] > p.dipRsi14Min) && market;
  const rsiOk = (p.brkRsiMin <= 0 && p.brkRsiMax >= 100) || (s.rsi14[i] >= p.brkRsiMin && s.rsi14[i] <= p.brkRsiMax);
  const breakout = p.entry !== "dip" && b.c[i] > s.hiPrev[i] && (p.volMult <= 0 || b.v[i] >= p.volMult * s.volAvg[i]) && rsiOk && (p.brkAdxMin <= 0 || s.adx14[i] > p.brkAdxMin) && market;
  return { dip, breakout, dipRsi: low };
}
const fired = (t: { dip: boolean; breakout: boolean }) => t.dip || t.breakout;

export const momentumSwing = swingStrategy<SP, SS>({
  id: "momentum-swing",
  name: "Momentum swing",
  summary: "For 2 to 10 trading days: the top 25 of strategy 1's momentum ranking (stronger than NIFTY 50, positive 6 and 12-month momentum), with a short-term trend of the 9-day SMA above the 21-day SMA and the 21-day SMA rising. Buy when a short dip turns up (RSI(2) at 20 or lower in the last 3 candles, then a close above the previous high) or on a close above the 10-day high with 1.3× volume. One alert per move. Stop 1.5 ATR (max 6%); half at 1.5R, the rest at 3R or a 2 ATR trailing stop; sold after 10 days at the latest, or when the stock leaves the top 40 or fails a momentum filter.",
  defaults: MOMENTUM_SWING_DEFAULTS,
  choices: { entry: ["dipOrBreakout", "dip", "breakout"] },
  scenarios: [
    { name: "Alternative: all out at 2R", params: { target1R: 2, partialFraction: 1, target2R: 0 } },
    { name: "Dips only", params: { entry: "dip" } },
    { name: "Breakouts only", params: { entry: "breakout" } },
    { name: "Top 10 only", params: { topRank: 10, keepRank: 20 } },
    { name: "Top 50", params: { topRank: 50, keepRank: 75 } },
    { name: "Deeper dips (RSI(2) 10)", params: { dipRsi: 10 } },
    { name: "Hold up to 5 days", params: { maxHoldDays: 5 } },
    { name: "Hold up to 15 days", params: { maxHoldDays: 15 } },
    { name: "Targets 1R and 2R", params: { target1R: 1, target2R: 2 } },
    { name: "Trail only, no 3R target", params: { target2R: 0 } },
    { name: "Stop 2 ATR", params: { stopAtr: 2, maxStopPct: 8 } },
    { name: "Breakout volume 2×", params: { volMult: 2 } },
    { name: "10 and 20-day SMAs", params: { fastSma: 10, slowSma: 20 } },
    { name: "20 and 50-day SMAs", params: { fastSma: 20, slowSma: 50, slowRisingDays: 10 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: SP): SS {
    return { rsi2: rsi(b.c, 2), rsi14: rsi(b.c, 14), adx14: adx(b.h, b.l, b.c, 14).adx, atr: atr(b.h, b.l, b.c, 14), hiPrev: rollingMax(b.h, Math.max(1, p.breakoutDays), false), volAvg: avgPrior(b.v, 20), e20: ema(b.c, 20), e50: ema(b.c, 50) };
  },
  prepareMarket(data: Dataset, p: SP): SM {
    // strategy 1's ranking, with the short-term SMAs for the trend filter
    const mp: MomentumParams = { ...MOMENTUM_DEFAULTS, minTradedValueCr: p.minTradedValueCr, fastSma: p.fastSma, slowSma: p.slowSma, ma200RisingDays: p.slowRisingDays, trendRule: "fastAboveSlow" };
    return { mom: momentumPrep(data, mp), mp, days: new Map() };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx, symbol }, market): Evaluation {
    const p = ctx.params;
    const day = rankingAt(market as SM, ctx.data, ctx.d);
    const row = day.rows.get(symbol);
    if (!row) return { checks: [{ label: "In the selected stock lists today", pass: false, kind: "setup" }], entry: null, watch: null };
    const checks: Check[] = [...row.checks];
    if (!row.eligible) return { checks, entry: null, watch: null };
    checks.push({ label: `Momentum rank ${row.rank} of ${day.total} (top ${p.topRank} traded)`, pass: row.rank! <= p.topRank, kind: "setup" });
    const niftyOk = marketCtx(ctx.data).indexAboveSma(ctx.d, 50);
    if (p.niftyTrend) checks.push({ label: `NIFTY 50 above its 50-day SMA`, pass: niftyOk, kind: "setup" });
    const t = trigger(s, p, b, i, niftyOk);
    const c = b.c[i], a = s.atr[i];
    const dipText = `dip turned up: RSI(2) ${fmt(t.dipRsi, 0)} in the last ${p.dipDays} candles, close ${fmt(c)} above the previous high ${fmt(b.h[i - 1])}`;
    const brkText = `close ${fmt(c)} above the ${p.breakoutDays}-day high ${fmt(s.hiPrev[i])} on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`;
    const want = p.entry === "dip" ? `a dip that turns up (RSI(2) ${p.dipRsi} or lower, then a close above the previous high)` : p.entry === "breakout" ? `a close above the ${p.breakoutDays}-day high on ${p.volMult}× volume` : `a dip that turns up (RSI(2) ${p.dipRsi} or lower, then a close above the previous high) or a close above the ${p.breakoutDays}-day high on ${p.volMult}× volume`;
    const what = t.dip && t.breakout ? `${dipText}; ${brkText}` : t.dip ? dipText : t.breakout ? brkText : "";
    checks.push({ label: fired(t) ? what.charAt(0).toUpperCase() + what.slice(1) : `Waiting for ${want}`, pass: fired(t), kind: "trigger" });
    let before = 0;
    for (let k = 1; k <= p.cooldown && i - k >= 0; k++) if (fired(trigger(s, p, b, i - k, niftyOk))) { before = k; break; }
    if (p.cooldown > 0) checks.push({ label: before ? `Already signalled ${before} candle${before === 1 ? "" : "s"} ago (one alert per move)` : `First signal of this move (none in the ${p.cooldown} candles before)`, pass: !before, kind: "trigger" });
    const stopPct = ((p.stopAtr * a) / c) * 100;
    checks.push({ label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: stopPct > 0 && stopPct <= p.maxStopPct, kind: "risk" });
    const score = row.score ?? 0;
    const failed = checks.filter((k) => !k.pass);
    if (!failed.length) {
      const tag = t.dip && t.breakout ? "Dip and breakout" : t.dip ? "Dip" : "Breakout";
      return {
        checks, watch: null, score,
        entry: {
          reason: `momentum rank ${row.rank} of ${day.total} (6m ${pct(row.m6x)}, vs NIFTY ${pct(row.rsNifty)}): ${what}`,
          stop: { atr: a, atrMult: p.stopAtr },
          target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
          maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
          maxEntryPrice: p.maxGapAtr > 0 ? c + p.maxGapAtr * a : undefined,
          tag, rank: score, checks,
        },
      };
    }
    if (failed.every((k) => k.kind === "risk")) return { checks, entry: null, score, watch: `signal rejected: ${failed[0].label.toLowerCase()}` };
    // top-ranked and dipping now: buy if it turns up
    if (row.rank! <= p.topRank && !fired(t) && !before && p.entry !== "breakout" && s.rsi2[i] <= p.dipRsi) {
      return { checks, entry: null, score, watch: `momentum rank ${row.rank}, dipping (RSI(2) ${fmt(s.rsi2[i], 0)}): buy on a close above today's high ${fmt(b.h[i])}` };
    }
    return { checks, entry: null, watch: null, score };
  },
  exit(_s, { ctx, symbol }, _pos, market) {
    const p = ctx.params;
    const row = rankingAt(market as SM, ctx.data, ctx.d).rows.get(symbol);
    if (!row) return null;
    if (!row.eligible) return { reason: `no longer eligible: ${row.checks.find((c) => !c.pass)?.label.toLowerCase() ?? "momentum filters"}` };
    if (row.rank! > p.keepRank) return { reason: `momentum rank ${row.rank} is outside the top ${p.keepRank}` };
    return null;
  },
  trail(s, { b, i, ctx }, pos) {
    const p = ctx.params;
    if (p.trailAtr <= 0 || !pos.target?.done) return null; // trail the rest only after target 1
    let hc = -Infinity;
    for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) hc = Math.max(hc, b.c[j]);
    return hc - p.trailAtr * s.atr[i];
  },
});

/** A named version of the strategy: the same code with its own defaults (the original never changes). */
const swingVariant = (id: string, name: string, summary: string, over: Partial<SP>) => ({ ...momentumSwing, id, name, summary, defaults: { ...MOMENTUM_SWING_DEFAULTS, ...over } });

export const momentumSwingOriginal = swingVariant("swing-original", "Momentum swing – Original", momentumSwing.summary, {});
/**
 * Daily EMA cross swing, built for a pair of EMA periods: the fast EMA crosses above the slow EMA on the
 * closed daily candle today or 1 candle ago (one alert per cross). A cross below shows as a short alert only.
 * Stop, targets and exits as for the momentum swing. The forming candle of a live scan is never used.
 */
const EMA_WINDOW = 2;
const emaRisk = (s: SS, p: SP, b: Bars, j: number) => {
  const pct = ((p.stopAtr * s.atr[j]) / b.c[j]) * 100;
  return pct > 0 && pct <= p.maxStopPct;
};
/** Candles since the fast EMA crossed below the slow EMA (0 = today), within the window and still below; else −1. */
function shortCrossAgo(e20: Float64Array, e50: Float64Array, i: number, window: number): number {
  if (!(e20[i] < e50[i])) return -1;
  for (let k = 0; k < window && i - k >= 1; k++) if (crossedBelow(e20, e50, i - k)) return k;
  return -1;
}
/** True when candle i is today's candle and it is still forming from live quotes. */
const formingToday = (ctx: { data: Dataset; d: number }, b: Bars, i: number) => ctx.data.liveDay != null && b.day[i] === ctx.data.liveDay && ctx.data.days[ctx.d] === ctx.data.liveDay;

export interface EmaCrossConfig { id: string; name: string; summary: string; fast: number; slow: number }

export const emaCrossSwing = (cfg: EmaCrossConfig) => {
  const pair = `${cfg.fast}/${cfg.slow}`;
  const crossText = (k: number, dir: "above" | "below") => `${cfg.fast} EMA crossed ${dir} the ${cfg.slow} EMA ${k === 0 ? "today" : "1 candle ago"}`;
  return swingStrategy<SP, SS>({
    id: cfg.id,
    name: cfg.name,
    summary: cfg.summary,
    defaults: MOMENTUM_SWING_DEFAULTS,
    choices: {},
    scenarios: [],
    requires: {},
    universes: () => ["selected"],
    usesRegimeFilter: () => false,
    alertWindow: () => EMA_WINDOW, // the cross stays a fresh alert on the same or next closed candle
  }, {
    prepareSymbol(b: Bars): SS {
      return { rsi2: rsi(b.c, 2), rsi14: rsi(b.c, 14), adx14: adx(b.h, b.l, b.c, 14).adx, atr: atr(b.h, b.l, b.c, 14), hiPrev: rollingMax(b.h, 10, false), volAvg: avgPrior(b.v, 20), e20: ema(b.c, cfg.fast), e50: ema(b.c, cfg.slow) };
    },
    candidates: (ctx) => membersOf(ctx, ["selected"]),
    evaluate(s, { b, i, ctx }): Evaluation {
      const p = ctx.params;
      const c = b.c[i], a = s.atr[i];
      const score = Math.round(((s.e20[i] - s.e50[i]) / s.e50[i]) * 10000) / 100;
      // today's candle is still forming while the market is open: the cross is checked on closed candles only
      if (formingToday(ctx, b, i)) return { checks: [{ label: `Waiting for today's close: the ${pair} cross is checked on closed daily candles`, pass: false, kind: "trigger" }], entry: null, watch: null, score };
      const up = crossAgo(s.e20, s.e50, i, EMA_WINDOW);
      const down = shortCrossAgo(s.e20, s.e50, i, EMA_WINDOW);
      // one alert per cross: skip when the same cross already passed the stop check on the candle before
      const upFires = up >= 0 && emaRisk(s, p, b, i) && !(i >= 1 && crossAgo(s.e20, s.e50, i - 1, EMA_WINDOW) >= 0 && emaRisk(s, p, b, i - 1));
      const downFires = down >= 0 && !(i >= 1 && shortCrossAgo(s.e20, s.e50, i - 1, EMA_WINDOW) >= 0);
      const stopPct = ((p.stopAtr * a) / c) * 100;
      const checks: Check[] = [
        { label: up >= 0 ? `${crossText(up, "above")} (${fmt(s.e20[i])} vs ${fmt(s.e50[i])})` : `No ${pair} EMA cross up in the last ${EMA_WINDOW} candles (${cfg.fast} EMA ${fmt(s.e20[i])}, ${cfg.slow} EMA ${fmt(s.e50[i])})`, pass: up >= 0, kind: "trigger" },
        { label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: emaRisk(s, p, b, i), kind: "risk" },
      ];
      if (upFires) {
        const risk = p.stopAtr * a;
        return {
          checks, watch: null, score,
          entry: {
            reason: `${crossText(up, "above")}; sell half near ${fmt(c + p.target1R * risk)} (target 1), the rest near ${fmt(c + p.target2R * risk)} (target 2), stop ${fmt(c - risk)} (levels from the next open)`,
            stop: { atr: a, atrMult: p.stopAtr },
            target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
            maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
            maxEntryPrice: p.maxGapAtr > 0 ? c + p.maxGapAtr * a : undefined,
            tag: `EMA ${pair} cross`, rank: score, checks,
          },
        };
      }
      if (up >= 0 && !emaRisk(s, p, b, i)) return { checks, entry: null, score, watch: `cross rejected: stop ${fmt(stopPct, 1)}% is above the ${p.maxStopPct}% limit` };
      if (downFires) return { checks, entry: null, score, watch: `SELL alert: ${crossText(down, "below")} (${fmt(s.e20[i])} vs ${fmt(s.e50[i])}). Alert only, no trade is simulated.` };
      return { checks, entry: null, score, watch: null };
    },
    exit(s, { i, b, ctx }) {
      if (formingToday(ctx, b, i)) return null;
      if (crossedBelow(s.e20, s.e50, i)) return { reason: `${cfg.fast} EMA crossed below the ${cfg.slow} EMA` };
      return null;
    },
    trail(s, { b, i, ctx }, pos) {
      const p = ctx.params;
      if (p.trailAtr <= 0 || !pos.target?.done) return null; // trail the rest only after target 1
      let hc = -Infinity;
      for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) hc = Math.max(hc, b.c[j]);
      return hc - p.trailAtr * s.atr[i];
    },
  });
};

const DAILY_SUMMARY = (fast: number, slow: number) => `Buy alert when the ${fast}-day EMA crosses above the ${slow}-day EMA on the closed daily candle today or 1 candle ago, with the stop 1.5 ATR below entry (max 6%). Half is sold at 1.5R, the rest at 3R or on a trailing stop. Sold when the ${fast} EMA crosses below the ${slow} EMA, or after 10 days. Short alert: the ${fast} EMA crossing below the ${slow} EMA shows as an alert only; no short trade is simulated. Checked on closed candles only.`;

/** The two daily EMA strategies and their pairs (fast, slow). */
export const EMA_CROSS_STRATEGIES = [
  { id: "swing-improved", fast: 20, slow: 50 },
  { id: "ema-daily-9-21", fast: 9, slow: 21 },
] as const;

/** Indexes of the candles on which the fast EMA crosses above the slow EMA (a BUY cross). */
export function emaCrossUps(b: Bars, fast: number, slow: number): number[] {
  const e1 = ema(b.c, fast), e2 = ema(b.c, slow);
  const out: number[] = [];
  for (let i = slow; i < b.length; i++) if (crossedAbove(e1, e2, i)) out.push(i);
  return out;
}

/**
 * Indexes of the candles on which the fast EMA crosses below the slow EMA (a SELL cross). The same cross the
 * SELL alerts and the exits use, so the charts show every sell signal, held or not.
 */
export function emaCrossDowns(b: Bars, fast: number, slow: number): number[] {
  const e1 = ema(b.c, fast), e2 = ema(b.c, slow);
  const out: number[] = [];
  for (let i = slow; i < b.length; i++) if (crossedBelow(e1, e2, i)) out.push(i);
  return out;
}

export const momentumSwingImproved = emaCrossSwing({
  id: "swing-improved",
  name: "EMA 20/50 crossover – Daily",
  summary: DAILY_SUMMARY(20, 50),
  fast: 20,
  slow: 50,
});

export const emaDaily921 = emaCrossSwing({
  id: "ema-daily-9-21",
  name: "EMA 9/21 crossover – Daily",
  summary: DAILY_SUMMARY(9, 21),
  fast: 9,
  slow: 21,
});
