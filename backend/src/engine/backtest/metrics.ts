/**
 * Backtest metrics, after all costs and slippage. Definitions:
 *  CAGR        (end ÷ start)^(1 ÷ years) − 1
 *  Max DD      largest fall from a peak in daily equity (marked to market)
 *  Sharpe      (mean daily return − daily risk-free) ÷ stdev × √252
 *  Sortino     same, divided by downside deviation (returns below risk-free only)
 *  Calmar      CAGR ÷ max drawdown
 *  Win rate    positions closed with a net profit ÷ positions closed (partial exits of one position count once)
 *  Turnover    rupees traded (buys + sells) ÷ average equity, per year
 *  Exposure    average share of equity invested
 *  Cost drag   (charges + slippage) ÷ average equity, per year
 */
import type { EquityPoint, Trade } from "../types.js";

export interface Metrics {
  startEquity: number;
  endEquity: number;
  totalReturnPct: number;
  cagrPct: number | null;
  maxDrawdownPct: number;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  positions: number;
  winRatePct: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  avgWinPct: number | null;
  avgLossPct: number | null;
  turnoverPerYear: number | null;
  exposurePct: number | null;
  costDragPctPerYear: number | null;
  costs: number;
  slippage: number;
  years: number;
  days: number;
  profitFactor: number | null; // gross profit of winning positions ÷ gross loss of losing ones, after costs
  avgHoldingDays: number | null; // trading days, per position
  grossReturnPct: number; // total return with costs and slippage added back (approximate: sizes are as traded)
}

const r = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const rn = (v: number | null, d = 2) => (v == null || !Number.isFinite(v) ? null : r(v, d));

export function computeMetrics(equity: EquityPoint[], trades: Trade[], totals: { costs: number; slippage: number; traded: number }, startEquity: number, riskFreePct: number): Metrics {
  const end = equity.length ? equity[equity.length - 1].equity : startEquity;
  const years = equity.length >= 2 ? (equity[equity.length - 1].day - equity[0].day) / 365.25 : 0;
  const rets: number[] = [];
  let prev = startEquity;
  for (const p of equity) { rets.push(p.equity / prev - 1); prev = p.equity; }
  const rfDaily = (1 + riskFreePct / 100) ** (1 / 252) - 1;
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const sd = rets.length > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) : 0;
  const down = rets.length ? Math.sqrt(rets.reduce((a, b) => a + Math.min(0, b - rfDaily) ** 2, 0) / rets.length) : 0;

  let peak = startEquity, maxDd = 0;
  for (const p of equity) { peak = Math.max(peak, p.equity); maxDd = Math.max(maxDd, (peak - p.equity) / peak); }
  const cagr = years > 0 && end > 0 ? (end / startEquity) ** (1 / years) - 1 : null;
  const avgEq = equity.length ? equity.reduce((a, p) => a + p.equity, 0) / equity.length : startEquity;

  // one result per position (a partial exit and the rest of the same position are combined)
  const byPos = new Map<string, { net: number; cost: number; days: number }>();
  for (const t of trades) {
    const x = byPos.get(t.positionId) ?? { net: 0, cost: 0, days: 0 };
    x.net += t.netPnl;
    x.cost += t.entryPrice * t.qty;
    x.days = Math.max(x.days, t.daysHeld);
    byPos.set(t.positionId, x);
  }
  const results = [...byPos.values()];
  const wins = results.filter((x) => x.net > 0), losses = results.filter((x) => x.net <= 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

  return {
    startEquity: r(startEquity), endEquity: r(end),
    totalReturnPct: r((end / startEquity - 1) * 100),
    cagrPct: rn(cagr == null ? null : cagr * 100),
    maxDrawdownPct: r(maxDd * 100),
    sharpe: rn(sd > 0 ? ((mean - rfDaily) / sd) * Math.sqrt(252) : null),
    sortino: rn(down > 0 ? ((mean - rfDaily) / down) * Math.sqrt(252) : null),
    calmar: rn(cagr != null && maxDd > 0 ? cagr / maxDd : null),
    positions: results.length,
    winRatePct: rn(results.length ? (wins.length / results.length) * 100 : null, 1),
    avgWin: rn(avg(wins.map((x) => x.net))),
    avgLoss: rn(avg(losses.map((x) => x.net))),
    avgWinPct: rn(avg(wins.map((x) => (x.net / x.cost) * 100))),
    avgLossPct: rn(avg(losses.map((x) => (x.net / x.cost) * 100))),
    turnoverPerYear: rn(years > 0 ? totals.traded / avgEq / years : null),
    exposurePct: rn(equity.length ? (equity.reduce((a, p) => a + (p.equity > 0 ? p.invested / p.equity : 0), 0) / equity.length) * 100 : null, 1),
    costDragPctPerYear: rn(years > 0 ? ((totals.costs + totals.slippage) / avgEq / years) * 100 : null),
    costs: r(totals.costs), slippage: r(totals.slippage),
    years: r(years), days: equity.length,
    profitFactor: rn((() => { const g = wins.reduce((a, x) => a + x.net, 0), l = -losses.reduce((a, x) => a + x.net, 0); return l > 0 ? g / l : null; })()),
    avgHoldingDays: rn(avg(results.map((x) => x.days)), 1),
    grossReturnPct: r(((end + totals.costs + totals.slippage) / startEquity - 1) * 100),
  };
}
