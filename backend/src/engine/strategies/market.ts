/**
 * Market-wide numbers shared by the strategies, computed once per dataset and cached:
 *  - NIFTY 50 returns, for relative strength against the index
 *  - an equal-weighted index per sector, built from the stocks of that sector in your lists
 *    (Kite's sector index symbols vary, so this is the sector benchmark used here)
 *  - relative-strength percentiles across the selected stock lists
 * Every value for calendar day d uses bars up to d only.
 */
import { percentileRanks, rsScore, sma } from "../indicators.js";
import type { Bars, Dataset, UniverseId } from "../types.js";

export interface MarketCtx {
  /** NIFTY 50 return over n of its bars, ending on calendar day d. */
  indexRet(d: number, n: number): number;
  /** True when NIFTY 50 closed above its n-day SMA on calendar day d (false while the SMA is still warming up). */
  indexAboveSma(d: number, n: number): boolean;
  /** Sector return over n calendar trading days ending at d (equal-weighted sector index). */
  sectorRet(sector: string, d: number, n: number): number;
  /** Relative-strength percentile (0 to 100) of a stock among the selected lists on day d. */
  rsPercentile(symbol: string, d: number): number;
}

const cache = new WeakMap<Dataset, MarketCtx>();

export function marketCtx(data: Dataset): MarketCtx {
  const hit = cache.get(data);
  if (hit) return hit;
  const idx = data.index;
  const sectorLevels = buildSectorIndices(data);
  let rsPct: Map<string, Float32Array> | null = null;
  const smas = new Map<number, Float64Array>();
  const ctx: MarketCtx = {
    indexAboveSma(d, n) {
      let avg = smas.get(n);
      if (!avg) { avg = sma(idx.c, n); smas.set(n, avg); }
      const j = data.indexLast[d];
      return j >= 0 && Number.isFinite(avg[j]) && idx.c[j] > avg[j];
    },
    indexRet(d, n) {
      const j = data.indexLast[d];
      return j >= n ? idx.c[j] / idx.c[j - n] - 1 : NaN;
    },
    sectorRet(sector, d, n) {
      const lv = sectorLevels.get(sector);
      if (!lv || d < n) return NaN;
      return lv[d] / lv[d - n] - 1;
    },
    rsPercentile(symbol, d) {
      rsPct ??= rsPercentiles(data, "selected");
      return rsPct.get(symbol)?.[d] ?? NaN;
    },
  };
  cache.set(data, ctx);
  return ctx;
}

/** Cumulative equal-weighted index per sector, one value per calendar day (1 at the start). */
function buildSectorIndices(data: Dataset): Map<string, Float64Array> {
  const bySector = new Map<string, Bars[]>();
  for (const [sym, b] of data.bars) {
    const sec = data.sectors.get(sym);
    if (!sec || data.etfs.has(sym)) continue;
    bySector.set(sec, [...(bySector.get(sec) ?? []), b]);
  }
  const out = new Map<string, Float64Array>();
  for (const [sec, list] of bySector) {
    const lv = new Float64Array(data.days.length);
    lv[0] = 1;
    for (let d = 1; d < data.days.length; d++) {
      let sum = 0, n = 0;
      for (const b of list) {
        const i = data.last.get(b.symbol)![d];
        if (i < 1 || b.day[i] !== data.days[d]) continue; // traded today, with a previous bar
        sum += b.c[i] / b.c[i - 1] - 1;
        n++;
      }
      lv[d] = lv[d - 1] * (1 + (n ? sum / n : 0));
    }
    out.set(sec, lv);
  }
  return out;
}

/** RS percentile of every member of a universe on every calendar day (cross-sectional). */
export function rsPercentiles(data: Dataset, universe: UniverseId): Map<string, Float32Array> {
  const scores = new Map<string, Float64Array>();
  for (const [sym, b] of data.bars) scores.set(sym, rsScore(b.c));
  const out = new Map<string, Float32Array>();
  for (const sym of data.bars.keys()) out.set(sym, new Float32Array(data.days.length).fill(NaN));
  for (let d = 0; d < data.days.length; d++) {
    const members = [...data.universe.members(universe, data.days[d])].filter((s) => data.bars.has(s));
    const vals = members.map((s) => {
      const i = data.last.get(s)![d];
      return i >= 0 && data.bars.get(s)!.day[i] === data.days[d] ? scores.get(s)![i] : NaN;
    });
    const ranks = percentileRanks(vals);
    members.forEach((s, k) => { out.get(s)![d] = ranks[k]; });
  }
  return out;
}

/** Average traded value (close × volume) over the last n bars including today, in ₹ crore. */
export function tradedValueCr(b: Bars, n: number): Float64Array {
  const out = new Float64Array(b.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < b.length; i++) {
    sum += b.c[i] * b.v[i];
    if (i >= n) sum -= b.c[i - n] * b.v[i - n];
    if (i >= n - 1) out[i] = sum / n / 1e7;
  }
  return out;
}

/** Return over n bars ending at i. */
export const ret = (c: ArrayLike<number>, i: number, n: number): number => (i >= n ? c[i] / c[i - n] - 1 : NaN);

/** Relative strength: how much a return beat a benchmark return, (1 + r) / (1 + bench) − 1. */
export const relStrength = (r: number, bench: number): number => (Number.isFinite(r) && Number.isFinite(bench) ? (1 + r) / (1 + bench) - 1 : NaN);

export const pct = (v: number, dp = 1) => (Number.isFinite(v) ? `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(dp)}%` : "—");
export const fmt = (v: number, dp = 2) => (Number.isFinite(v) ? v.toFixed(dp) : "—");
