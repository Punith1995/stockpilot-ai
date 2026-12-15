/**
 * The daily scan. All enabled strategies are replayed together over the last year of completed
 * daily candles in one Book, with the real risk limits (capital split, open-position limit, per-stock
 * and sector caps, market filter): the same code the backtests use. From that replay:
 *  - BUY: an entry signal at one of the last `lookback` closes (buy at the next open)
 *  - EXIT: a strategy exit at one of those closes, or a stop or target hit on one of those days
 *  - WATCH: a stock whose setup passes without the entry trigger, or an entry a risk rule rejected
 *  - simulated open positions, exposure, the momentum ranking and a row per stock
 * Each signal carries its levels, a suggested quantity, the conditions that passed and failed.
 * Informational only: nothing here places an order.
 */
import { Book, newBookState, type SignalRecord, type StrategyInstance } from "./book.js";
import type { EngineConfig } from "./config.js";
import { readiness } from "./backtest/run.js";
import { ema, sma } from "./indicators.js";
import { regimeMultiplier, stopFor, swingQty } from "./risk.js";
import { barToday, type Evaluation, type StrategyCtx } from "./strategy.js";
import { marketCtx, relStrength, ret } from "./strategies/market.js";
import { momentumTable, type MomentumRow } from "./strategies/momentum.js";
import type { Check, Dataset, Signal } from "./types.js";

export interface Levels {
  entry: number; entryKind: "filled" | "estimate"; stop: number | null;
  target1: number | null; target2: number | null; targetsKind: "strategy" | "reference" | "none";
  riskPerShare: number | null; rewardRisk: number | null; // target 1 reward ÷ risk
}

export interface Sizing {
  method: "risk" | "equal-weight";
  qty: number; capital: number; maxLoss: number | null; riskPctOfCapital: number | null;
  limitedBy: string | null;
}

export type SignalType = "BUY" | "EXIT" | "WATCH";

export interface ScanSignal {
  key: string; // strategy|symbol|day|type: one alert per stock, strategy, date and type
  strategyId: string; symbol: string; type: SignalType;
  day: number; barsAgo: number; fresh: boolean;
  reason: string; tag: string | null; close: number; changePct: number | null;
  levels: Levels | null; sizing: Sizing | null; score: number | null;
  checks: Check[]; failed: Check[]; note: string | null; remainingQty: number | null;
}

export interface SimPosition {
  strategyId: string; symbol: string; tag: string | null; sector: string | null; entryDay: number; entry: number; qty: number;
  stop: number | null; target1: number | null; target2: number | null; close: number; value: number; pnlPct: number; daysHeld: number;
}

export interface Exposure {
  capital: number; equity: number; invested: number; investedPct: number; cash: number;
  openPositions: number; maxOpenPositions: number;
  bySector: { sector: string; value: number; pct: number }[];
  byStrategy: { strategyId: string; value: number; pct: number; capitalPct: number; positions: number }[];
}

export interface StockRow {
  symbol: string; close: number; changePct: number | null;
  sma50: number | null; sma200: number | null; trend: "Uptrend" | "Downtrend" | "Sideways";
  rsNifty: number | null; rsPercentile: number | null;
  momentumRank: number | null; momentumScore: number | null;
  strategies: { strategyId: string; status: "BUY" | "WATCH" | "HOLD" | "no"; passed: number; total: number }[];
}

export interface MarketRegime {
  close: number; changePct: number | null; ema200: number | null; sma200: number | null; aboveEma200: boolean; aboveSma200: boolean;
  maPeriod: number; ma: number | null; aboveMa: boolean; multiplier: number; filterEnabled: boolean;
}

export interface MarkerRec { day: number; strategyId: string; action: "BUY" | "SELL"; reason: string }

export interface ScanResult {
  lastDay: number; lookback: number; regime: MarketRegime | null;
  strategies: { id: string; capitalShare: number }[];
  signals: ScanSignal[]; positions: SimPosition[]; exposure: Exposure;
  ranking: (MomentumRow & { rank: number })[]; rankingTotal: number;
  stocks: StockRow[]; skipped: { strategyId: string; why: string }[]; warnings: string[];
  markers: Map<string, MarkerRec[]>;
  /** Prepared indicators per strategy, kept for stock pages (not sent to the browser). */
  preps: Map<string, unknown>;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const n2 = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? r2(v) : null);
const EXIT_REASONS = ["stop", "breakeven stop", "target", "second target"];
const MAX_WATCH = 30; // per strategy

/** Levels for a signal before it fills, with the signal close as the entry estimate. */
export function estimateLevels(sig: Signal, close: number, defaultAtr: number): Levels {
  const stop = stopFor(sig.stop, close, defaultAtr);
  const risk = stop != null && stop < close ? close - stop : null;
  const t = sig.target;
  let target1: number | null = null, target2: number | null = null, kind: Levels["targetsKind"] = "none";
  if (risk && t) { target1 = close + t.r * risk; target2 = t.secondR != null ? close + t.secondR * risk : null; kind = "strategy"; }
  else if (risk && sig.targetWeight == null) { target1 = close + 2 * risk; target2 = close + 3 * risk; kind = "reference"; }
  return {
    entry: r2(close), entryKind: "estimate", stop: n2(stop), target1: n2(target1), target2: n2(target2), targetsKind: kind,
    riskPerShare: n2(risk), rewardRisk: risk && target1 != null ? r2((target1 - close) / risk) : null,
  };
}

export interface ScanInput { def: StrategyInstance["def"]; params: StrategyInstance["params"]; capitalShare: number }

export function runScan(cfg: EngineConfig, data: Dataset, strategies: ScanInput[], symbolsForRows: string[]): ScanResult {
  const lastD = data.days.length - 1;
  const lastDay = data.days[lastD];
  const lookback = cfg.scan.lookback;
  const fromD = Math.max(1, lastD - cfg.scan.holdWindowDays);
  const bar = (sym: string, d: number) => { const b = data.bars.get(sym); const i = data.last.get(sym)?.[d] ?? -1; return b && i >= 0 ? { b, i } : null; };
  const closeAt = (sym: string, d: number) => { const x = bar(sym, d); return x ? x.b.c[x.i] : NaN; };
  const changeAt = (sym: string, d: number) => { const x = bar(sym, d); return x && x.i > 0 ? r2((x.b.c[x.i] / x.b.c[x.i - 1] - 1) * 100) : null; };
  const dOf = (day: number) => { let lo = 0, hi = data.days.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (data.days[m] <= day) lo = m; else hi = m - 1; } return lo; };

  const skipped: { strategyId: string; why: string }[] = [];
  const warnings = new Set<string>();
  const runnable: StrategyInstance[] = [];
  for (const s of strategies) {
    const ready = readiness(s.def, s.params, data);
    ready.warnings.forEach((w) => warnings.add(w));
    if (ready.blocked) { skipped.push({ strategyId: s.def.id, why: ready.blocked }); continue; }
    runnable.push({ def: s.def, params: s.params, capitalShare: s.capitalShare });
  }

  const book = new Book(cfg, data, runnable, newBookState("scan", cfg.capital), { journalLimit: 50_000, recordSignals: true, holidays: cfg.data.holidays });
  book.run(fromD, lastD);
  const st = book.state;
  const equity = book.equityAt(lastD);

  const ctxFor = (inst: StrategyInstance): StrategyCtx => ({
    d: lastD, day: lastDay, data, params: inst.params, prep: book.preps.get(inst.def.id),
    positions: st.positions.filter((p) => p.strategyId === inst.def.id),
    bookSymbols: new Set(st.positions.map((p) => p.symbol)), holidays: cfg.data.holidays,
  });

  /** Suggested size for a not-yet-filled entry, against the simulated portfolio as it stands today. */
  const sizeNow = (inst: StrategyInstance, sig: Signal, levels: Levels, regime: number): Sizing => {
    const held = st.positions.find((p) => p.symbol === sig.symbol);
    if (sig.targetWeight != null) {
      const qty = Math.floor((sig.targetWeight * equity) / levels.entry);
      return { method: "equal-weight", qty, capital: r2(qty * levels.entry), maxLoss: levels.stop != null ? r2(qty * (levels.entry - levels.stop)) : null, riskPctOfCapital: null, limitedBy: held ? "already held" : null };
    }
    let limitedBy: string | null = null, qty = 0;
    if (held && held.strategyId !== inst.def.id) limitedBy = `already held by another strategy`;
    else if (st.positions.length >= cfg.risk.maxOpenPositions) limitedBy = `${cfg.risk.maxOpenPositions} open positions already (the limit)`;
    else if (levels.stop == null) limitedBy = "no stop";
    else {
      const sector = book.sector(sig.symbol);
      const share = inst.capitalShare ?? 1;
      const r = swingQty(cfg.risk, {
        equity, cash: st.cash, fill: levels.entry, stop: levels.stop, regimeMultiplier: regime,
        sectorValue: book.sectorExposure(sector, lastD), exemptFromSector: sector == null, estCostPct: 0.2,
        ...(share < 1 ? { strategyCapital: equity * share, strategyInvested: book.investedBy(inst.def.id, lastD) } : {}),
      });
      qty = r.qty; limitedBy = r.limitedBy;
    }
    const maxLoss = levels.stop != null ? r2(qty * (levels.entry - levels.stop)) : null;
    return { method: "risk", qty, capital: r2(qty * levels.entry), maxLoss, riskPctOfCapital: maxLoss != null ? r2((maxLoss / cfg.capital) * 100) : null, limitedBy };
  };

  const signals: ScanSignal[] = [];
  const keys = new Set<string>();
  // a strategy with its own alert window (e.g. "crossed within 3 candles") keeps its alerts fresh that long
  const freshFor = new Map(runnable.map((i) => [i.def.id, Math.max(lookback, i.def.alertWindow?.(i.params) ?? 0)]));
  const push = (x: Omit<ScanSignal, "key" | "fresh" | "failed"> & { failed?: Check[] }) => {
    const key = `${x.strategyId}|${x.symbol}|${x.day}|${x.type}`;
    if (keys.has(key)) return;
    keys.add(key);
    signals.push({ ...x, key, fresh: x.barsAgo < (freshFor.get(x.strategyId) ?? lookback), failed: x.failed ?? x.checks.filter((c) => !c.pass) });
  };
  const markers = new Map<string, MarkerRec[]>();
  const mark = (sym: string, m: MarkerRec) => { const a = markers.get(sym); if (a) a.push(m); else markers.set(sym, [m]); };

  // ---- BUY and EXIT from the replay
  for (const s of book.signals as SignalRecord[]) {
    if (s.action === "STOP") continue;
    const inst = runnable.find((x) => x.def.id === s.strategyId)!;
    const close = closeAt(s.symbol, s.d);
    const barsAgo = lastD - s.d;
    const checks = s.signal.checks ?? [];
    if (s.action === "SELL") {
      mark(s.symbol, { day: s.day, strategyId: s.strategyId, action: "SELL", reason: s.reason });
      const done = st.trades.find((t) => t.strategyId === s.strategyId && t.symbol === s.symbol && t.exitDay > s.day);
      const pos = st.positions.find((p) => p.strategyId === s.strategyId && p.symbol === s.symbol);
      push({ strategyId: s.strategyId, symbol: s.symbol, type: "EXIT", day: s.day, barsAgo, reason: s.reason, tag: s.tag, close: r2(close), changePct: changeAt(s.symbol, s.d), levels: null, sizing: null, score: null, checks, failed: checks.filter((c) => !c.pass), note: done ? `Sold at the next open (${done.exitPrice}).` : pos ? "Sell at the next open." : null, remainingQty: done ? done.remainingQty : 0 });
      continue;
    }
    mark(s.symbol, { day: s.day, strategyId: s.strategyId, action: "BUY", reason: s.reason });
    const pos = st.positions.find((p) => p.strategyId === s.strategyId && p.symbol === s.symbol && p.entryDay > s.day);
    const closed = st.trades.find((t) => t.strategyId === s.strategyId && t.symbol === s.symbol && t.entryDay > s.day);
    let levels = estimateLevels(s.signal, close, cfg.risk.defaultStopAtr);
    let sizing: Sizing | null = null, note: string | null = null, type: SignalType = "BUY";
    let failed: Check[] | undefined;
    if (pos) {
      const risk = pos.riskPerShare ?? (levels.stop != null ? pos.entryPrice - levels.stop : null);
      levels = {
        ...levels, entry: r2(pos.entryPrice), entryKind: "filled", stop: n2(pos.stop),
        ...(pos.target ? { target1: n2(pos.target.price), target2: n2(pos.target.secondPrice), targetsKind: "strategy" as const } : {}),
        riskPerShare: n2(risk),
      };
      sizing = { method: s.signal.targetWeight != null ? "equal-weight" : "risk", qty: pos.qty, capital: r2(pos.qty * pos.entryPrice), maxLoss: pos.stop != null ? r2(pos.qty * Math.max(0, pos.entryPrice - pos.stop)) : null, riskPctOfCapital: null, limitedBy: null };
      note = `Bought at the next open (${r2(pos.entryPrice)}).`;
    } else if (closed) {
      note = `Bought at the next open and already sold (${closed.exitReason}).`;
    } else if (s.d === lastD) {
      sizing = sizeNow(inst, s.signal, levels, s.regime);
      if (sizing.qty <= 0) { type = "WATCH"; failed = [{ label: `Not bought: ${sizing.limitedBy ?? "size is zero"}`, pass: false, kind: "risk" }]; }
      else if (sizing.limitedBy) note = `Size limited by ${sizing.limitedBy}.`;
    } else {
      const skip = st.journal.find((j) => j.kind === "SKIP" && j.symbol === s.symbol && j.strategyId === s.strategyId && j.day > s.day);
      type = "WATCH";
      failed = [{ label: skip ? skip.text.replace(/^Entry skipped: /, "Not bought: ") : "Not bought at the next open", pass: false, kind: "risk" }];
    }
    push({ strategyId: s.strategyId, symbol: s.symbol, type, day: s.day, barsAgo, reason: s.reason, tag: s.tag, close: r2(close), changePct: changeAt(s.symbol, s.d), levels, sizing, score: n2(s.signal.score), checks, failed, note, remainingQty: null });
  }

  // ---- stops and targets hit inside the window are EXIT alerts too
  for (const t of st.trades) {
    if (!EXIT_REASONS.includes(t.exitReason)) continue;
    const d = dOf(t.exitDay);
    if (d < fromD) continue;
    mark(t.symbol, { day: t.exitDay, strategyId: t.strategyId, action: "SELL", reason: t.exitReason });
    const what = t.exitReason === "target" ? `target 1 reached at ${t.exitPrice}: sold ${t.qty}, ${t.remainingQty} left` : t.exitReason === "second target" ? `target 2 reached at ${t.exitPrice}: sold the rest` : `${t.exitReason} hit at ${t.exitPrice}`;
    push({ strategyId: t.strategyId, symbol: t.symbol, type: "EXIT", day: t.exitDay, barsAgo: lastD - d, reason: what, tag: t.tag, close: r2(closeAt(t.symbol, d)), changePct: changeAt(t.symbol, d), levels: null, sizing: null, score: null, checks: [], note: null, remainingQty: t.remainingQty });
  }

  // ---- WATCH: setups without a trigger today, and today's stock rows
  const evals = new Map<string, Map<string, Evaluation | null>>(); // strategy → symbol → evaluation
  const ctxs = new Map(runnable.map((i) => [i.def.id, ctxFor(i)]));
  const universe = [...data.universe.members("selected", lastDay)].filter((s) => data.bars.has(s));
  for (const inst of runnable) {
    const ctx = ctxs.get(inst.def.id)!;
    const m = new Map<string, Evaluation | null>();
    const watch: { sym: string; ev: Evaluation }[] = [];
    for (const sym of universe) {
      const ev = inst.def.explain?.(ctx, sym) ?? null;
      m.set(sym, ev);
      if (!ev?.watch) continue;
      if (st.positions.some((p) => p.symbol === sym && p.strategyId === inst.def.id)) continue;
      if (keys.has(`${inst.def.id}|${sym}|${lastDay}|BUY`) || keys.has(`${inst.def.id}|${sym}|${lastDay}|WATCH`)) continue;
      watch.push({ sym, ev });
    }
    // the strongest setups first; a long watchlist is not useful
    watch.sort((a, b) => (b.ev.score ?? -Infinity) - (a.ev.score ?? -Infinity));
    for (const { sym, ev } of watch.slice(0, MAX_WATCH)) {
      push({ strategyId: inst.def.id, symbol: sym, type: "WATCH", day: lastDay, barsAgo: 0, reason: ev.watch!, tag: null, close: r2(closeAt(sym, lastD)), changePct: changeAt(sym, lastD), levels: null, sizing: null, score: n2(ev.score), checks: ev.checks, note: null, remainingQty: null });
    }
    evals.set(inst.def.id, m);
  }

  // ---- simulated positions and exposure
  const positions: SimPosition[] = st.positions.map((p) => {
    const close = closeAt(p.symbol, lastD);
    return {
      strategyId: p.strategyId, symbol: p.symbol, tag: p.tag, sector: book.sector(p.symbol), entryDay: p.entryDay, entry: r2(p.entryPrice), qty: p.qty,
      stop: n2(p.stop), target1: p.target && !p.target.done ? n2(p.target.price) : null, target2: n2(p.target?.secondPrice),
      close: r2(close), value: r2(close * p.qty), pnlPct: r2((close / p.entryPrice - 1) * 100), daysHeld: lastD - dOf(p.entryDay),
    };
  });
  const invested = positions.reduce((a, p) => a + p.value, 0);
  const sectors = new Map<string, number>();
  for (const p of positions) if (p.sector) sectors.set(p.sector, (sectors.get(p.sector) ?? 0) + p.value);
  const exposure: Exposure = {
    capital: cfg.capital, equity: r2(equity), invested: r2(invested), investedPct: r2((invested / equity) * 100), cash: r2(st.cash),
    openPositions: positions.length, maxOpenPositions: cfg.risk.maxOpenPositions,
    bySector: [...sectors].map(([sector, value]) => ({ sector, value: r2(value), pct: r2((value / equity) * 100) })).sort((a, b) => b.value - a.value),
    byStrategy: runnable.map((i) => {
      const ps = positions.filter((p) => p.strategyId === i.def.id);
      const value = ps.reduce((a, p) => a + p.value, 0);
      return { strategyId: i.def.id, value: r2(value), pct: r2((value / equity) * 100), capitalPct: r2((i.capitalShare ?? 1) * 100), positions: ps.length };
    }),
  };

  // ---- momentum ranking (also shown when the strategy is switched off, for the Stocks page)
  const momInst = strategies.find((s) => s.def.id === "multi-factor-momentum");
  let rankRows: MomentumRow[] = [];
  let rankingTotal = 0;
  if (momInst) {
    const prep = book.preps.get(momInst.def.id) ?? momInst.def.prepare(data, momInst.params);
    const table = momentumTable(data, lastD, momInst.params as never, prep as never);
    rankRows = table.rows;
    rankingTotal = table.ranked.length;
  }
  const momBy = new Map(rankRows.map((r) => [r.symbol, r]));

  // ---- one row per stock
  const mkt = marketCtx(data);
  const stocks: StockRow[] = [];
  for (const sym of symbolsForRows) {
    const x = bar(sym, lastD);
    if (!x || x.b.length < 2) continue;
    const { b, i } = x;
    const s50 = sma(b.c, 50)[i], s200 = sma(b.c, 200)[i];
    const c = b.c[i];
    const trend = c > s50 && s50 > s200 ? "Uptrend" : c < s50 && s50 < s200 ? "Downtrend" : "Sideways";
    const rsN = relStrength(ret(b.c, i, 126), mkt.indexRet(lastD, 126));
    const mr = momBy.get(sym);
    stocks.push({
      symbol: sym, close: r2(c), changePct: changeAt(sym, lastD), sma50: n2(s50), sma200: n2(s200), trend,
      rsNifty: Number.isFinite(rsN) ? r2(rsN * 100) : null, rsPercentile: n2(mkt.rsPercentile(sym, lastD)),
      momentumRank: mr?.rank ?? null, momentumScore: mr?.score ?? null,
      strategies: runnable.map((inst) => {
        const ev = evals.get(inst.def.id)?.get(sym) ?? null;
        const held = st.positions.some((p) => p.symbol === sym && p.strategyId === inst.def.id);
        const passed = ev ? ev.checks.filter((k) => k.pass).length : 0, total = ev ? ev.checks.length : 0;
        const status = held ? "HOLD" : ev?.entry ? "BUY" : ev?.watch ? "WATCH" : "no";
        return { strategyId: inst.def.id, status, passed, total };
      }),
    });
  }

  // history keeps what the simulated portfolio did (bought and sold); entries it skipped matter only when fresh
  const kept = signals.filter((x) => x.fresh || x.type !== "WATCH");
  signals.length = 0;
  signals.push(...kept);
  signals.sort((a, b) => b.day - a.day || (a.type === b.type ? 0 : a.type === "BUY" ? -1 : b.type === "BUY" ? 1 : a.type === "EXIT" ? -1 : 1) || (b.score ?? -Infinity) - (a.score ?? -Infinity));
  return {
    lastDay, lookback, regime: marketRegime(cfg, data),
    strategies: runnable.map((i) => ({ id: i.def.id, capitalShare: i.capitalShare ?? 1 })),
    signals, positions, exposure,
    ranking: rankRows.filter((r): r is MomentumRow & { rank: number } => r.rank != null).sort((a, b) => a.rank - b.rank), rankingTotal,
    stocks, skipped, warnings: [...warnings, ...data.warnings], markers, preps: book.preps,
  };
}

export function marketRegime(cfg: EngineConfig, data: Dataset): MarketRegime | null {
  const c = data.index.c;
  const i = data.index.length - 1;
  if (i < 1) return null;
  const e = ema(c, 200)[i], s = sma(c, 200)[i], m = sma(c, cfg.risk.regimeFilter.maPeriod)[i];
  return {
    close: r2(c[i]), changePct: r2((c[i] / c[i - 1] - 1) * 100),
    ema200: n2(e), sma200: n2(s), aboveEma200: Number.isFinite(e) && c[i] > e, aboveSma200: Number.isFinite(s) && c[i] > s,
    maPeriod: cfg.risk.regimeFilter.maPeriod, ma: n2(m), aboveMa: Number.isFinite(m) && c[i] > m,
    multiplier: regimeMultiplier(cfg.risk, c[i], m, true), filterEnabled: cfg.risk.regimeFilter.enabled,
  };
}

/** Today's view of every strategy for one stock (stock page): checks, BUY/WATCH, held or not. */
export function explainStock(cfg: EngineConfig, data: Dataset, strategies: ScanInput[], symbol: string, preps?: Map<string, unknown>): { strategyId: string; evaluation: Evaluation | null }[] {
  const d = data.days.length - 1;
  return strategies.map((s) => {
    if (barToday(data, symbol, d) < 0 || !s.def.explain) return { strategyId: s.def.id, evaluation: null };
    const prep = preps?.get(s.def.id) ?? s.def.prepare(data, s.params);
    const ctx: StrategyCtx = { d, day: data.days[d], data, params: s.params, prep, positions: [], bookSymbols: new Set(), holidays: cfg.data.holidays };
    return { strategyId: s.def.id, evaluation: s.def.explain(ctx, symbol) };
  });
}
