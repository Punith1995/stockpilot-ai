/**
 * Per-stock analysis from daily bars: a technical snapshot and score, the weekly long-term trend,
 * and a fundamentals score from your fundamentals.csv (the app does not download fundamentals).
 * Describes where things stand now; it does not forecast returns.
 */
import { adx, atr, ema, macd, rollingMax, rollingMin, rsi, supertrend } from "./indicators.js";
import type { Bars, FundamentalRow, FundamentalsTable } from "./types.js";
import { emptyBars, istDay } from "./data/bars.js";

const r2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** Weekly bars (Monday-start IST weeks) from daily bars. The last week may be partial. */
export function weeklyBars(b: Bars): Bars {
  const keys: number[] = [];
  const idx: number[][] = [];
  for (let i = 0; i < b.length; i++) {
    const wk = Math.floor((b.day[i] + 3) / 7); // day 0 was a Thursday; +3 starts weeks on Monday
    if (!keys.length || keys[keys.length - 1] !== wk) { keys.push(wk); idx.push([]); }
    idx[idx.length - 1].push(i);
  }
  const w = emptyBars(b.symbol, keys.length);
  idx.forEach((ids, k) => {
    const f = ids[0], l = ids[ids.length - 1];
    w.day[k] = b.day[f]; w.o[k] = b.o[f]; w.c[k] = b.c[l];
    w.h[k] = Math.max(...ids.map((i) => b.h[i])); w.l[k] = Math.min(...ids.map((i) => b.l[i]));
    w.v[k] = ids.reduce((a, i) => a + b.v[i], 0);
  });
  return w;
}

export interface TechnicalSnapshot {
  close: number; changePct: number | null;
  ema9: number | null; ema21: number | null; ema50: number | null; ema200: number | null;
  macd: number | null; macdSignal: number | null; rsi14: number | null; adx14: number | null; atr14: number | null; atrPct: number | null;
  supertrendBullish: boolean | null; high52: number | null; low52: number | null; fromHigh52Pct: number | null;
  score: number; max: number; label: "Strong" | "Moderate" | "Weak"; checks: { label: string; pass: boolean }[];
}

/** Snapshot at the last bar, with six trend checks (5+ Strong, 3 to 4 Moderate). */
export function technicalSnapshot(b: Bars): TechnicalSnapshot | null {
  const i = b.length - 1;
  if (i < 60) return null;
  const e9 = ema(b.c, 9), e21 = ema(b.c, 21), e50 = ema(b.c, 50), e200 = ema(b.c, 200);
  const m = macd(b.c), r = rsi(b.c, 14), dx = adx(b.h, b.l, b.c, 14), a = atr(b.h, b.l, b.c, 14), st = supertrend(b.h, b.l, b.c, 10, 3);
  const hi = rollingMax(b.h, Math.min(252, b.length)), lo = rollingMin(b.l, Math.min(252, b.length));
  const checks = [
    { label: "EMA 9 above EMA 21", pass: e9[i] > e21[i] },
    { label: "Price above EMA 21", pass: b.c[i] > e21[i] },
    { label: "Price above EMA 200", pass: b.c[i] > e200[i] },
    { label: "MACD above signal line", pass: m.line[i] > m.signal[i] },
    { label: "RSI above 50 and rising", pass: r[i] > 50 && r[i] > r[i - 1] },
    { label: "ADX above 20 with +DI leading", pass: dx.adx[i] > 20 && dx.plusDI[i] > dx.minusDI[i] },
  ];
  const score = checks.filter((c) => c.pass).length;
  return {
    close: b.c[i], changePct: r2((b.c[i] / b.c[i - 1] - 1) * 100),
    ema9: r2(e9[i]), ema21: r2(e21[i]), ema50: r2(e50[i]), ema200: r2(e200[i]),
    macd: r2(m.line[i]), macdSignal: r2(m.signal[i]), rsi14: r2(r[i]), adx14: r2(dx.adx[i]), atr14: r2(a[i]), atrPct: r2((a[i] / b.c[i]) * 100),
    supertrendBullish: Number.isFinite(st.dir[i]) ? st.dir[i] === 1 : null,
    high52: r2(hi[i]), low52: r2(lo[i]), fromHigh52Pct: r2((b.c[i] / hi[i] - 1) * 100),
    score, max: checks.length, label: score >= 5 ? "Strong" : score >= 3 ? "Moderate" : "Weak", checks,
  };
}

export interface LongTerm {
  weeklyUptrend: boolean; weeklySupertrendUp: boolean; weeklyMacdUp: boolean;
  weeklyRsi: number | null; weeklyAdx: number | null; techScore: number; max: number;
}

/** Weekly trend strength: uptrend, MACD, RSI 50 to 75, ADX 20+ with +DI leading, Supertrend. Past returns are not used. */
export function longTermMetrics(daily: Bars): LongTerm | null {
  const w = weeklyBars(daily);
  const i = w.length - 1;
  if (i < 30) return null;
  const e9 = ema(w.c, 9), e21 = ema(w.c, 21), m = macd(w.c), r = rsi(w.c, 14), dx = adx(w.h, w.l, w.c, 14), st = supertrend(w.h, w.l, w.c, 10, 3);
  const up = e9[i] > e21[i] && w.c[i] > e21[i];
  const macdUp = m.line[i] > m.signal[i] && m.hist[i] > 0;
  const superUp = st.dir[i] === 1;
  const checks = [up, macdUp, r[i] >= 50 && r[i] <= 75, dx.adx[i] > 20 && dx.plusDI[i] > dx.minusDI[i], superUp];
  return { weeklyUptrend: up, weeklySupertrendUp: superUp, weeklyMacdUp: macdUp, weeklyRsi: r2(r[i]), weeklyAdx: r2(dx.adx[i]), techScore: checks.filter(Boolean).length, max: checks.length };
}

export interface FundScore { score: number; max: number; known: number; label: string; asOf: number | null; checks: { label: string; pass: boolean | null }[] }

/** Six checks from your fundamentals.csv rows (newest fiscal year first). */
export function fundamentalScore(rows: FundamentalRow[], price: number): FundScore | null {
  if (!rows.length) return null;
  const [cur, prev] = rows;
  const growth = prev && cur.epsTtm != null && prev.epsTtm != null && prev.epsTtm > 0 ? (cur.epsTtm / prev.epsTtm - 1) * 100 : null;
  const pe = cur.epsTtm != null && cur.epsTtm > 0 ? price / cur.epsTtm : null;
  const roe3 = rows.slice(0, 3);
  const checks = [
    { label: "ROE 15% or more", pass: cur.roe == null ? null : cur.roe >= 15 },
    { label: "ROE 15%+ in each of the last 3 years", pass: roe3.length < 3 || roe3.some((x) => x.roe == null) ? null : roe3.every((x) => x.roe! >= 15) },
    { label: "Debt/equity 1 or less", pass: cur.debtToEquity == null ? null : cur.debtToEquity <= 1 },
    { label: "Positive operating cash flow", pass: cur.operatingCashFlow == null ? null : cur.operatingCashFlow > 0 },
    { label: "EPS growth 10%+", pass: growth == null ? null : growth >= 10 },
    { label: "P/E between 0 and 40", pass: pe == null ? null : pe > 0 && pe <= 40 },
  ];
  const known = checks.filter((c) => c.pass != null).length;
  const score = checks.filter((c) => c.pass).length;
  return { score, max: checks.length, known, asOf: cur.published, checks, label: known < 4 ? "Not enough data" : score >= 5 ? "Strong" : score >= 3 ? "Moderate" : "Weak" };
}

export function fundamentalsFor(table: FundamentalsTable | null, symbol: string, price: number, today = istDay(Date.now())): FundScore | null {
  return table ? fundamentalScore(table.asOf(symbol, today), price) : null;
}
