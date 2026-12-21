/**
 * Ranks the six strategy configurations on their out-of-sample results (the last 30% of history,
 * parameters frozen before it, never used to set them).
 *
 * Qualification (all must hold, otherwise the row is UNQUALIFIED and gets no rank):
 *  - at least `minYears` of test history and `minPositions` closed trades
 *  - a positive out-of-sample return and a positive out-of-sample expectancy
 *
 * Score (0 to 100): each metric is scaled 0 to 1 across the qualified strategies, then weighted:
 * out-of-sample Sharpe 25, profit factor 20, expectancy 20, maximum drawdown 15 (smaller is better),
 * out-of-sample CAGR 10, win rate 10. A high win rate alone never ranks a strategy first.
 * Ranking describes the past; it does not promise future returns, and the history has no
 * index-constituent history yet (today's lists are used for every date), so it is optimistic.
 */
import type { EngineConfig } from "./config.js";
import type { Metrics } from "./backtest/metrics.js";

export interface CompareRow { id: string; name: string; kind: "swing" | "portfolio"; blocked: string | null; warnings: string[]; metrics: Metrics | null; outOfSample: Metrics | null }

export type RankStatus = "top" | "ranked" | "unqualified" | "not-run";

export interface RankRow extends CompareRow { rank: number | null; score: number | null; status: RankStatus; why: string; failed: string[] }

/** Weights of the out-of-sample evaluation (sum 100). */
export const RANK_WEIGHTS = { sharpe: 25, profitFactor: 20, expectancy: 20, maxDrawdown: 15, cagr: 10, winRate: 10 } as const;

/** Average profit or loss per closed trade, in percent of the capital put in it (after costs). */
export function expectancyPct(m: Metrics): number | null {
  if (m.winRatePct == null) return null;
  const w = m.winRatePct / 100;
  return w * (m.avgWinPct ?? 0) + (1 - w) * (m.avgLossPct ?? 0);
}

/** The requirements a strategy must meet to be ranked; an empty list means it qualifies. */
export function unmetRequirements(r: CompareRow, cfg: EngineConfig["ranking"]): string[] {
  const m = r.metrics, o = r.outOfSample;
  if (!m) return [r.blocked ?? "not run"];
  const out: string[] = [];
  if (m.years < cfg.minYears) out.push(`only ${m.years} years of history (needs ${cfg.minYears})`);
  if (m.positions < cfg.minPositions) out.push(`only ${m.positions} closed trades (needs ${cfg.minPositions})`);
  if (!o || o.positions === 0) out.push("no out-of-sample trades");
  else {
    if (!(o.totalReturnPct > 0)) out.push(`out-of-sample return ${o.totalReturnPct}% is not positive`);
    const e = expectancyPct(o);
    if (e == null || !(e > 0)) out.push("out-of-sample expectancy is not positive");
  }
  return out;
}

export function rankStrategies(rows: CompareRow[], cfg: EngineConfig["ranking"]): RankRow[] {
  const qualified: { row: CompareRow; values: Record<keyof typeof RANK_WEIGHTS, number> }[] = [];
  const out: RankRow[] = [];
  for (const r of rows) {
    if (!r.metrics) { out.push({ ...r, rank: null, score: null, status: "not-run", why: r.blocked ?? "Not run", failed: [] }); continue; }
    const failed = unmetRequirements(r, cfg);
    if (failed.length) { out.push({ ...r, rank: null, score: null, status: "unqualified", why: `UNQUALIFIED: ${failed.join("; ")}.`, failed }); continue; }
    const o = r.outOfSample!;
    qualified.push({ row: r, values: {
      sharpe: o.sharpe ?? -Infinity,
      profitFactor: o.profitFactor ?? 0,
      expectancy: expectancyPct(o) ?? 0,
      maxDrawdown: -o.maxDrawdownPct, // smaller drawdown is better
      cagr: o.cagrPct ?? -100,
      winRate: o.winRatePct ?? 0,
    } });
  }
  // scale each metric 0..1 across the qualified strategies (a metric that is the same for all counts as 1)
  const keys = Object.keys(RANK_WEIGHTS) as (keyof typeof RANK_WEIGHTS)[];
  const scale = new Map<keyof typeof RANK_WEIGHTS, { lo: number; hi: number }>();
  for (const k of keys) {
    const vs = qualified.map((q) => q.values[k]).map((v) => (Number.isFinite(v) ? v : -1e9));
    scale.set(k, { lo: Math.min(...vs), hi: Math.max(...vs) });
  }
  const scored = qualified.map(({ row, values }) => {
    let score = 0;
    for (const k of keys) {
      const { lo, hi } = scale.get(k)!;
      const v = Number.isFinite(values[k]) ? values[k] : -1e9;
      const n = hi === lo ? 1 : (v - lo) / (hi - lo);
      score += RANK_WEIGHTS[k] * n;
    }
    return { row, score: Math.round(score * 10) / 10 };
  });
  scored.sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
  scored.forEach(({ row, score }, k) => {
    out.push({
      ...row, rank: k + 1, score, failed: [],
      status: k < cfg.topCount ? "top" : "ranked",
      why: `Rank ${k + 1} of ${scored.length}: score ${score} out of 100 on out-of-sample results.`,
    });
  });
  const order = (r: RankRow) => (r.rank ?? 1000) + (r.status === "unqualified" ? 100 : r.status === "not-run" ? 200 : 0);
  return out.sort((a, b) => order(a) - order(b));
}
