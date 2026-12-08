/**
 * Ranks strategies on real history from the comparison backtest (every strategy run on its own,
 * same period and capital, after costs).
 *
 * Score = Sharpe ratio of the out-of-sample period (the last 30%, never used to set parameters).
 * A strategy needs at least `minPositions` closed trades and `minYears` of history to be ranked:
 * fewer trades is too little evidence. "Top" means one of the best `topCount` that also made money
 * out of sample. Ranking describes the past; it does not promise future returns.
 */
import type { EngineConfig } from "./config.js";
import type { Metrics } from "./backtest/metrics.js";

export interface CompareRow { id: string; name: string; kind: "swing" | "portfolio"; blocked: string | null; warnings: string[]; metrics: Metrics | null; outOfSample: Metrics | null }

export type RankStatus = "top" | "ranked" | "weak" | "too-few-trades" | "not-run";

export interface RankRow extends CompareRow { rank: number | null; score: number | null; status: RankStatus; why: string }

export function rankStrategies(rows: CompareRow[], cfg: EngineConfig["ranking"]): RankRow[] {
  const scored = rows.map((r): RankRow => {
    if (!r.metrics) return { ...r, rank: null, score: null, status: "not-run", why: r.blocked ?? "Not run" };
    if (r.metrics.positions < cfg.minPositions) return { ...r, rank: null, score: null, status: "too-few-trades", why: `Only ${r.metrics.positions} closed trades (needs ${cfg.minPositions}).` };
    if (r.metrics.years < cfg.minYears) return { ...r, rank: null, score: null, status: "too-few-trades", why: `Only ${r.metrics.years} years tested (needs ${cfg.minYears}).` };
    const score = r.outOfSample?.sharpe ?? r.metrics.sharpe;
    return { ...r, rank: null, score, status: "ranked", why: "" };
  });
  const ranked = scored.filter((r) => r.status === "ranked").sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
  let top = 0;
  ranked.forEach((r, k) => {
    r.rank = k + 1;
    const oos = r.outOfSample;
    const madeMoney = (oos?.cagrPct ?? r.metrics!.cagrPct ?? -1) > 0 && (r.score ?? -1) > 0;
    if (!madeMoney) { r.status = "weak"; r.why = "Lost money or trailed cash out of sample."; }
    else if (top < cfg.topCount) { r.status = "top"; top++; r.why = `Rank ${k + 1}: best out-of-sample Sharpe after costs.`; }
    else r.why = `Rank ${k + 1}.`;
  });
  const order = (r: RankRow) => (r.rank ?? 1000) + (r.status === "too-few-trades" ? 100 : r.status === "not-run" ? 200 : 0);
  return [...scored].sort((a, b) => order(a) - order(b));
}
