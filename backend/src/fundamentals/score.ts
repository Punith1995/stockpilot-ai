/**
 * Long-term fundamentals check. Five checks with fixed thresholds, plus valuation.
 * These are simple rules of thumb to sort stocks, not a valuation or a recommendation.
 */
import type { Fundamentals } from "./yahoo.js";

export interface FundCheck { label: string; value: string; pass: boolean | null }
export interface FundScore { score: number; known: number; max: number; label: "Strong" | "Moderate" | "Weak" | "Not enough data"; checks: FundCheck[] }

const fmt = (v: number | null, suffix = "") => (v === null ? "n/a" : `${v}${suffix}`);

export function scoreFundamentals(f: Fundamentals): FundScore {
  const checks: FundCheck[] = [
    { label: "Return on equity at least 15%", value: fmt(f.roePct, "%"), pass: f.roePct === null ? null : f.roePct >= 15 },
    { label: "Debt to equity at most 1", value: fmt(f.debtToEquity), pass: f.debtToEquity === null ? null : f.debtToEquity <= 1 },
    { label: "Profit margin at least 10%", value: fmt(f.profitMarginPct, "%"), pass: f.profitMarginPct === null ? null : f.profitMarginPct >= 10 },
    { label: "Revenue growth at least 10%", value: fmt(f.revenueGrowthPct, "%"), pass: f.revenueGrowthPct === null ? null : f.revenueGrowthPct >= 10 },
    { label: "Earnings growth at least 10%", value: fmt(f.earningsGrowthPct, "%"), pass: f.earningsGrowthPct === null ? null : f.earningsGrowthPct >= 10 },
    { label: "P/E between 0 and 40", value: fmt(f.trailingPE), pass: f.trailingPE === null ? null : f.trailingPE > 0 && f.trailingPE <= 40 },
  ];
  const known = checks.filter((c) => c.pass !== null).length;
  const score = checks.filter((c) => c.pass === true).length;
  const label = known < 4 ? "Not enough data" : score >= 5 ? "Strong" : score >= 3 ? "Moderate" : "Weak";
  return { score, known, max: checks.length, label, checks };
}
