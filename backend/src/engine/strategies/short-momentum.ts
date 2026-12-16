/**
 * Strategy 2: Short-term momentum (swing, about 2 to 10 trading days).
 *
 * The momentum strategy's idea on a short clock: every day the stocks in the selected lists are
 * checked against the same kind of trend filters, the eligible ones are ranked by a composite score,
 * and a BUY is given when a top-ranked leader pushes to a new short-term high.
 *
 * Eligible (all on completed daily candles): close above the 50 and 200-day SMAs, the 50 above the 200,
 * stronger than NIFTY 50 over 3 months, momentum positive (1 and 3 months, last week left out), and
 * enough liquidity.
 * Composite score (0 to 100), a weighted average of percentile ranks among eligible stocks of
 *  - 3-month and 1-month return, each leaving out the last 5 candles (short-term noise)
 *  - relative strength against NIFTY 50 over 3 months
 *  - volatility-adjusted momentum (3-month return ÷ annualised volatility)
 *  - trend strength (close ÷ 50-day SMA)
 * BUY: ranked in the top 20, and the close above the highest close of the previous 10 candles on at
 * least 1.2× the 20-day average volume, RSI(14) at most 80, the close at most 3 ATR above the 20 EMA,
 * NIFTY 50 above its 50-day EMA. One alert per push (none in the 5 candles before); it stays fresh
 * today and 1 candle ago. Optionally, buy dips in leaders instead (RSI(3) at or below 25).
 * Exits: stop 1.5 ATR below entry (max 6%); half at 1.5R (stop to breakeven), the rest at 3R or a
 * trailing stop 1.5 ATR below the highest close; sell when the rank falls below 50 or the stock is no
 * longer eligible, on a close below the 10 EMA, or after 10 trading days at the latest.
 */
import { atr, avgPrior, ema, percentileRanks, rollingMax, rollingVol, rsi, sma } from "../indicators.js";
import { barToday, membersOf, swingStrategy, type Evaluation, type StrategyCtx } from "../strategy.js";
import type { Bars, Check, Dataset } from "../types.js";
import { fmt, marketCtx, pct, relStrength, ret, tradedValueCr } from "./market.js";

export const SHORT_MOMENTUM_DEFAULTS = {
  topN: 20, // buy only stocks ranked this high
  keepRank: 50, // sell when the rank falls below this
  skipDays: 5, // the last candles left out of the 1 and 3-month returns
  shortDays: 21,
  longDays: 63,
  rsDays: 63,
  minTradedValueCr: 5,
  w3: 30, w1: 25, wRs: 20, wVolAdj: 15, wTrend: 10,
  entry: "breakout", // "breakout", "pullback" or "both"
  highDays: 10, // breakout: close above the highest close of this many previous candles
  volMult: 1.2, // breakout volume at least this × the 20-day average; 0 = off
  rsiMax: 80,
  dipRsi: 25, // pullback: RSI(3) at or below this
  maxExtAtr: 3, // close at most this many ATR above the 20 EMA; 0 = off
  marketEma: 50, // NIFTY 50 must close above its N-day EMA; 0 = off
  firstWithin: 5, // one alert per push: no earlier signal in this many candles; 0 = off
  window: 2, // the alert stays fresh this many candles, today included
  maxGapAtr: 1, // skip the buy when the next open is more than this many ATR above the close; 0 = off
  stopAtr: 1.5,
  maxStopPct: 6,
  target1R: 1.5,
  partialFraction: 0.5,
  target2R: 3, // 0 = no fixed second target: the rest rides the trailing stop
  trailAtr: 1.5, // after target 1: stop at the highest close since entry minus this many ATR; 0 = off
  exitEma: 10, // sell on a close below this EMA; 0 = off
  maxHoldDays: 10, // sell what is left after this many trading days; 0 = no limit
  nearPct: 2, // WATCH a top-ranked stock within this % below its breakout level
};
type SP = typeof SHORT_MOMENTUM_DEFAULTS;

interface SS {
  sma50: Float64Array; sma200: Float64Array; e10: Float64Array | null; e20: Float64Array; atr: Float64Array;
  rsi14: Float64Array; rsi3: Float64Array; volAvg: Float64Array; tv: Float64Array; vol: Float64Array; hiPrev: Float64Array;
  qual: Int8Array; // cache: 0 unknown, 1 every condition passes on this candle, 2 not
}
interface Facts {
  ok: boolean; enough: boolean; c: number; m1x: number; m3x: number; rs: number; volAdj: number; trend: number;
  above50: boolean; above200: boolean; s50above200: boolean; strong: boolean; positive: boolean; liquid: boolean;
}
interface RankRow { rank: number; score: number }
interface RankTable { rows: Map<string, RankRow>; eligible: number }
interface SM { tables: Map<number, RankTable>; emaAt: (d: number) => number; closeAt: (d: number) => number }

const need = (p: SP) => Math.max(200, p.skipDays + p.longDays, p.rsDays) + 1;

/** Trend and momentum numbers for one stock at bar i (calendar day d). */
function factsAt(s: SS, p: SP, b: Bars, i: number, d: number, data: Dataset): Facts {
  const c = b.c[i];
  if (i < need(p)) return { ok: false, enough: false, c, m1x: NaN, m3x: NaN, rs: NaN, volAdj: NaN, trend: NaN, above50: false, above200: false, s50above200: false, strong: false, positive: false, liquid: false };
  const m3x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.longDays] - 1;
  const m1x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.shortDays] - 1;
  const rs = relStrength(ret(b.c, i, p.rsDays), marketCtx(data).indexRet(d, p.rsDays));
  const annVol = s.vol[i] * Math.sqrt(252);
  const volAdj = annVol > 0 ? m3x / annVol : NaN;
  const trend = c / s.sma50[i] - 1;
  const f = {
    c, m1x, m3x, rs, volAdj, trend, enough: true,
    above50: c > s.sma50[i], above200: c > s.sma200[i], s50above200: s.sma50[i] > s.sma200[i],
    strong: rs > 0, positive: m3x > 0 && m1x > 0, liquid: s.tv[i] >= p.minTradedValueCr,
  };
  return { ...f, ok: f.above50 && f.above200 && f.s50above200 && f.strong && f.positive && f.liquid };
}

/** The composite rank of every eligible stock on calendar day d (worked out once per day). */
function rankTable(ctx: StrategyCtx<SP>, m: SM, d: number): RankTable {
  const hit = m.tables.get(d);
  if (hit) return hit;
  const p = ctx.params, data = ctx.data;
  const per = (ctx.prep as { perSymbol: Map<string, SS> }).perSymbol;
  const elig: { sym: string; f: Facts }[] = [];
  for (const sym of data.universe.members("selected", data.days[d])) {
    const b = data.bars.get(sym), s = per.get(sym);
    const i = barToday(data, sym, d);
    if (!b || !s || i < 0) continue;
    const f = factsAt(s, p, b, i, d, data);
    if (f.ok) elig.push({ sym, f });
  }
  const parts: [number, (f: Facts) => number][] = [[p.w3, (f) => f.m3x], [p.w1, (f) => f.m1x], [p.wRs, (f) => f.rs], [p.wVolAdj, (f) => f.volAdj], [p.wTrend, (f) => f.trend]];
  const totalW = parts.reduce((a, [w]) => a + Math.max(0, w), 0) || 1;
  const pcts = parts.map(([, fn]) => percentileRanks(elig.map((x) => fn(x.f))));
  const scored = elig.map((x, k) => {
    let sc = 0;
    parts.forEach(([w], j) => { sc += Math.max(0, w) * (Number.isFinite(pcts[j][k]) ? pcts[j][k] : 0); });
    return { sym: x.sym, score: Math.round((sc / totalW) * 10) / 10 };
  }).sort((a, b) => b.score - a.score || a.sym.localeCompare(b.sym));
  const t: RankTable = { rows: new Map(scored.map((x, k) => [x.sym, { rank: k + 1, score: x.score }])), eligible: scored.length };
  m.tables.set(d, t);
  if (m.tables.size > 400) m.tables.delete(m.tables.keys().next().value!); // keep memory bounded in long backtests
  return t;
}

/** Calendar index of a bar's day (a stock's previous candle may be on an earlier calendar day than ctx.d − 1). */
function dayIndexOf(ctx: StrategyCtx, day: number): number {
  let lo = 0, hi = ctx.d;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.data.days[m] <= day) lo = m; else hi = m - 1; }
  return lo;
}

/** Every condition for candle i, grouped. */
function conditions(s: SS, p: SP, b: Bars, i: number, ctx: StrategyCtx<SP>, m: SM) {
  const d = b.day[i] === ctx.day ? ctx.d : dayIndexOf(ctx, b.day[i]);
  const f = factsAt(s, p, b, i, d, ctx.data);
  const c = b.c[i], a = s.atr[i];
  const setup: Check[] = !f.enough ? [{ label: `${Math.ceil(need(p) / 21)} months of price history`, pass: false, kind: "setup" }] : [
    { label: `Close above the 50-day SMA (${fmt(s.sma50[i])})`, pass: f.above50, kind: "setup" },
    { label: `Close above the 200-day SMA (${fmt(s.sma200[i])})`, pass: f.above200, kind: "setup" },
    { label: "50-day SMA above the 200-day SMA", pass: f.s50above200, kind: "setup" },
    { label: `Stronger than NIFTY 50 over 3 months (${pct(f.rs)})`, pass: f.strong, kind: "setup" },
    { label: `Momentum positive (1 and 3 months, last week left out: ${pct(f.m1x)}, ${pct(f.m3x)})`, pass: f.positive, kind: "setup" },
    { label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: f.liquid, kind: "setup" },
  ];
  const t = f.ok ? rankTable(ctx, m, d) : null;
  const row = t?.rows.get(b.symbol) ?? null;
  if (f.enough) setup.push({ label: row ? `Rank ${row.rank} of ${t!.eligible} by short-term momentum, score ${fmt(row.score, 1)} (top ${p.topN} are bought)` : "Not ranked: not eligible today", pass: !!row && row.rank <= p.topN, kind: "setup" });
  if (p.marketEma > 0) setup.push({ label: `NIFTY 50 above its ${p.marketEma}-day EMA (${fmt(m.closeAt(d))} vs ${fmt(m.emaAt(d))})`, pass: m.closeAt(d) > m.emaAt(d), kind: "setup" });

  const breakout = c > s.hiPrev[i];
  const volOk = p.volMult <= 0 || b.v[i] >= p.volMult * s.volAvg[i];
  const dip = s.rsi3[i] <= p.dipRsi;
  const trigger: Check[] = [];
  if (p.entry === "breakout") {
    trigger.push({ label: `New ${p.highDays}-day high: close ${fmt(c)} above ${fmt(s.hiPrev[i])}`, pass: breakout, kind: "trigger" });
    if (p.volMult > 0) trigger.push({ label: `Volume ${fmt(b.v[i] / s.volAvg[i], 1)}× the 20-day average (needs ${p.volMult}×)`, pass: volOk, kind: "trigger" });
  } else if (p.entry === "pullback") {
    trigger.push({ label: `Dip: RSI(3) ${fmt(s.rsi3[i], 0)} at or below ${p.dipRsi}`, pass: dip, kind: "trigger" });
  } else {
    trigger.push({ label: breakout ? `New ${p.highDays}-day high: close ${fmt(c)} above ${fmt(s.hiPrev[i])}${p.volMult > 0 ? ` on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume (needs ${p.volMult}×)` : ""}` : `Dip: RSI(3) ${fmt(s.rsi3[i], 0)} (needs ${p.dipRsi} or less), or a new ${p.highDays}-day high above ${fmt(s.hiPrev[i])}`, pass: (breakout && volOk) || dip, kind: "trigger" });
  }
  trigger.push({ label: `RSI(14) ${fmt(s.rsi14[i], 1)} at most ${p.rsiMax}`, pass: s.rsi14[i] <= p.rsiMax, kind: "trigger" });

  const risk: Check[] = [];
  if (p.maxExtAtr > 0) {
    const ext = (c - s.e20[i]) / a;
    risk.push({ label: `Not stretched: close ${fmt(ext, 1)} ATR above the 20 EMA (limit ${p.maxExtAtr})`, pass: ext <= p.maxExtAtr, kind: "risk" });
  }
  const stopPct = ((p.stopAtr * a) / c) * 100;
  risk.push({ label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: stopPct > 0 && stopPct <= p.maxStopPct, kind: "risk" });
  return { setup, trigger, risk, all: [...setup, ...trigger, ...risk], row, f, breakout, dip };
}

/** True when every condition passes on candle i (cached per stock). */
function qualifies(s: SS, p: SP, b: Bars, i: number, ctx: StrategyCtx<SP>, m: SM): boolean {
  if (i < 1) return false;
  if (!s.qual[i]) s.qual[i] = conditions(s, p, b, i, ctx, m).all.every((k) => k.pass) ? 1 : 2;
  return s.qual[i] === 1;
}

export const shortMomentum = swingStrategy<SP, SS>({
  id: "short-momentum",
  name: "Short-term momentum",
  summary: "For about 2 to 10 trading days: the momentum strategy on a short clock. Daily, stocks above their 50 and 200-day SMAs (50 above 200), stronger than NIFTY 50 over 3 months, with positive 1 and 3-month momentum and enough liquidity are ranked by a composite of 3 and 1-month returns (last week left out), relative strength, volatility-adjusted momentum and trend strength. Buy a top-20 leader that closes at a new 10-day high on 1.2× volume, with RSI at most 80 and NIFTY 50 above its 50-day EMA. Stop 1.5 ATR (max 6%); half at 1.5R, the rest at 3R or a 1.5 ATR trailing stop; sell when the rank falls below 50, on a close below the 10 EMA, or after 10 days.",
  defaults: SHORT_MOMENTUM_DEFAULTS,
  choices: { entry: ["breakout", "pullback", "both"] },
  scenarios: [
    { name: "Buy dips in leaders instead (RSI 3 at or below 25)", params: { entry: "pullback" } },
    { name: "Breakouts and dips", params: { entry: "both" } },
    { name: "Top 10 only", params: { topN: 10 } },
    { name: "Top 30", params: { topN: 30, keepRank: 60 } },
    { name: "New 20-day high", params: { highDays: 20 } },
    { name: "No volume rule", params: { volMult: 0 } },
    { name: "No market filter", params: { marketEma: 0 } },
    { name: "Hold up to 5 days", params: { maxHoldDays: 5 } },
    { name: "Targets 2R and 4R", params: { target1R: 2, target2R: 4 } },
    { name: "Trail only, no 3R target", params: { target2R: 0 } },
    { name: "No 10 EMA exit", params: { exitEma: 0 } },
    { name: "Stop 2 ATR", params: { stopAtr: 2, maxStopPct: 8 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
  alertWindow: (p) => Math.max(1, p.window),
}, {
  prepareSymbol(b: Bars, p: SP): SS {
    return {
      sma50: sma(b.c, 50), sma200: sma(b.c, 200), e10: p.exitEma > 0 ? ema(b.c, p.exitEma) : null, e20: ema(b.c, 20), atr: atr(b.h, b.l, b.c, 14),
      rsi14: rsi(b.c, 14), rsi3: rsi(b.c, 3), volAvg: avgPrior(b.v, 20), tv: tradedValueCr(b, 20), vol: rollingVol(b.c, p.longDays),
      hiPrev: rollingMax(b.c, Math.max(1, p.highDays), false), qual: new Int8Array(b.length),
    };
  },
  prepareMarket(data: Dataset, p: SP): SM {
    const idx = data.index;
    const e = p.marketEma > 0 ? ema(idx.c, p.marketEma) : null;
    return {
      tables: new Map(),
      emaAt: (d) => { const j = data.indexLast[d]; return e && j >= 0 ? e[j] : NaN; },
      closeAt: (d) => { const j = data.indexLast[d]; return j >= 0 ? idx.c[j] : NaN; },
    };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx }, market): Evaluation {
    const p = ctx.params;
    const m = market as SM;
    const k = conditions(s, p, b, i, ctx, m);
    if (!s.qual[i] && i >= 1) s.qual[i] = k.all.every((x) => x.pass) ? 1 : 2;
    const score = k.row?.score ?? 0;
    let before = 0;
    if (p.firstWithin > 0) {
      for (let j = 1; j <= p.firstWithin && i - j >= 1; j++) if (qualifies(s, p, b, i - j, ctx, m)) { before = j; break; }
      const first: Check = { label: before ? `Already signalled ${before} candle${before === 1 ? "" : "s"} ago (one alert per push)` : `First signal of this push (none in the ${p.firstWithin} candles before)`, pass: !before, kind: "trigger" };
      k.trigger.push(first);
      k.all.splice(k.setup.length + k.trigger.length - 1, 0, first);
    }
    const failed = k.all.filter((x) => !x.pass);
    if (!failed.length) {
      const c = b.c[i], a = s.atr[i];
      const how = k.breakout && p.entry !== "pullback" ? `closed at a new ${p.highDays}-day high on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume` : `dipped (RSI 3 at ${fmt(s.rsi3[i], 0)})`;
      return {
        checks: k.all, watch: null, score,
        entry: {
          reason: `rank ${k.row!.rank} of ${rankTable(ctx, m, ctx.d).eligible} by short-term momentum (score ${fmt(score, 1)}), ${how}, ${pct(k.f.rs)} vs NIFTY 50 over 3 months`,
          stop: { atr: a, atrMult: p.stopAtr },
          target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
          maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
          maxEntryPrice: p.maxGapAtr > 0 ? c + p.maxGapAtr * a : undefined,
          tag: k.breakout && p.entry !== "pullback" ? "Momentum breakout" : "Momentum dip", rank: score, checks: k.all,
        },
      };
    }
    if (failed.every((x) => x.kind === "risk")) return { checks: k.all, entry: null, score, watch: `signal rejected: ${failed[0].label.toLowerCase()}` };
    if (k.setup.every((x) => x.pass) && !before && p.entry !== "pullback" && !k.breakout) {
      const gap = ((s.hiPrev[i] - b.c[i]) / s.hiPrev[i]) * 100;
      if (gap >= 0 && gap <= p.nearPct) return { checks: k.all, entry: null, score, watch: `rank ${k.row!.rank} leader ${fmt(gap, 1)}% below its ${p.highDays}-day high ${fmt(s.hiPrev[i])}: buy on a close above it with volume` };
    }
    return { checks: k.all, entry: null, watch: null, score };
  },
  exit(s, { b, i, ctx }, _pos, market) {
    const p = ctx.params;
    const m = market as SM;
    if (s.e10 && b.c[i] < s.e10[i]) return { reason: `closed below the ${p.exitEma} EMA` };
    if (p.keepRank > 0) {
      const t = rankTable(ctx, m, ctx.d);
      const row = t.rows.get(b.symbol);
      if (!row) return { reason: "no longer a momentum leader (trend or strength filters failed)" };
      if (row.rank > p.keepRank) return { reason: `momentum rank fell to ${row.rank} (keep within ${p.keepRank})` };
    }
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
