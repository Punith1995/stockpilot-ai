/**
 * Risk manager shared by every strategy, for alerts and backtests alike.
 *  - Swing entries: risk amount = strategy capital × risk per trade; qty = floor(risk amount ÷ (entry − stop)),
 *    then capped by the max position size, the strategy's remaining capital, cash and the sector cap.
 *  - Sector cap: at most maxSectorPct of equity in one sector (ETFs are exempt: they are diversified baskets).
 *  - Max open positions across every strategy (checked by the book).
 *  - Market filter: when NIFTY 50 is below its average, new positions are sized × the multiplier
 *    (0 blocks new positions). Existing holdings are never sold because of it.
 */
import type { RiskConfig } from "./config.js";
import type { StopSpec } from "./types.js";

/** Stop for a fill at `fill`: the highest of the stop candidates. Null when the spec has none. */
export function stopFor(spec: StopSpec | undefined, fill: number, defaultAtrMult: number): number | null {
  if (!spec) return null;
  const c: number[] = [];
  if (spec.level != null && Number.isFinite(spec.level)) c.push(spec.level);
  if (spec.atr != null && Number.isFinite(spec.atr)) c.push(fill - (spec.atrMult ?? defaultAtrMult) * spec.atr);
  if (spec.maxPct != null) c.push(fill * (1 - spec.maxPct / 100));
  return c.length ? Math.max(...c) : null;
}

export interface SizingInput {
  equity: number;
  cash: number;
  fill: number;
  stop: number | null;
  regimeMultiplier: number; // 1 normally, e.g. 0.5 in a weak market
  sectorValue: number; // ₹ already held in this stock's sector (0 for ETFs)
  exemptFromSector: boolean;
  estCostPct: number; // rough % of value to keep aside for charges
  strategyCapital?: number; // capital given to this strategy (default: equity)
  strategyInvested?: number; // ₹ this strategy already holds
}

export interface SizingResult { qty: number; limitedBy: string | null }

export function swingQty(cfg: RiskConfig, x: SizingInput): SizingResult {
  if (x.fill <= 0) return { qty: 0, limitedBy: "bad price" };
  if (x.regimeMultiplier <= 0) return { qty: 0, limitedBy: "market filter: no new positions while NIFTY 50 is below its average" };
  const capital = x.strategyCapital ?? x.equity;
  const riskRupees = capital * (cfg.riskPerTradePct / 100) * x.regimeMultiplier;
  const perShare = x.stop != null ? x.fill - x.stop : NaN;
  if (!(perShare > 0)) return { qty: 0, limitedBy: "stop is not below the entry" };
  let qty = Math.floor(riskRupees / perShare);
  let limitedBy: string | null = null;
  const caps: [number, string][] = [
    [Math.floor((x.equity * cfg.maxPositionPct) / 100 / x.fill), `max position ${cfg.maxPositionPct}%`],
    [Math.floor(x.cash / (x.fill * (1 + x.estCostPct / 100))), "cash"],
  ];
  if (x.strategyCapital != null) caps.push([Math.floor(Math.max(0, x.strategyCapital - (x.strategyInvested ?? 0)) / x.fill), "strategy capital"]);
  if (!x.exemptFromSector) {
    const room = (x.equity * cfg.maxSectorPct) / 100 - x.sectorValue;
    caps.push([Math.floor(Math.max(0, room) / x.fill), `sector cap ${cfg.maxSectorPct}%`]);
  }
  for (const [cap, why] of caps) if (cap < qty) { qty = cap; limitedBy = why; }
  return { qty: Math.max(0, qty), limitedBy };
}

/**
 * Applies the regime multiplier and the sector cap to portfolio target weights.
 * Weight removed by the sector cap stays in cash (it is not given to other stocks).
 */
export function adjustWeights(
  cfg: RiskConfig, weights: Map<string, number>, sectorOf: (s: string) => string | null, regimeMultiplier: number,
): { weights: Map<string, number>; notes: string[] } {
  const out = new Map<string, number>();
  const notes: string[] = [];
  for (const [s, w] of weights) out.set(s, w * regimeMultiplier);
  const cap = cfg.maxSectorPct / 100;
  const bySector = new Map<string, string[]>();
  for (const s of out.keys()) {
    const sec = sectorOf(s);
    if (sec == null) continue; // exempt (ETF)
    bySector.set(sec, [...(bySector.get(sec) ?? []), s]);
  }
  for (const [sec, syms] of bySector) {
    const total = syms.reduce((a, s) => a + out.get(s)!, 0);
    if (total > cap + 1e-9) {
      const k = cap / total;
      for (const s of syms) out.set(s, out.get(s)! * k);
      notes.push(`${sec} trimmed from ${(total * 100).toFixed(1)}% to ${cfg.maxSectorPct}%`);
    }
  }
  return { weights: out, notes };
}

export function regimeMultiplier(cfg: RiskConfig, indexClose: number, indexMa: number, strategyUsesFilter: boolean): number {
  if (!cfg.regimeFilter.enabled || !strategyUsesFilter) return 1;
  if (!Number.isFinite(indexMa)) return 1;
  return indexClose < indexMa ? cfg.regimeFilter.exposureMultiplier : 1;
}
