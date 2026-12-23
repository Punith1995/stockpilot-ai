/**
 * The daily scan, on completed daily candles over the last year, with the same code the backtests use.
 *  - Alerts: each strategy is replayed on its own with no position or cash limit, so every entry it
 *    makes and every exit that follows is an alert, whatever the other strategies hold.
 *  - Portfolio: the strategies are also replayed together within your limits (capital split, position
 *    places split by capital share, per-stock and sector caps, market filter) for exposure and notes.
 * From these:
 *  - BUY: an entry signal at one of the last `lookback` closes (buy at the next open)
 *  - EXIT: a strategy exit at one of those closes, or a stop or target hit on one of those days
 *  - WATCH: a stock whose setup passes without the entry trigger, or an entry a risk rule rejected
 *  - simulated open positions, exposure, the momentum ranking and a row per stock
 * Each signal carries its levels, a suggested quantity, the conditions that passed and failed.
 * Informational only: nothing here places an order.
 */
import { Book, Breather, newBookState, type SignalRecord, type StrategyInstance } from "./book.js";
import type { EngineConfig } from "./config.js";
import { readiness } from "./backtest/run.js";
import { ema, sma } from "./indicators.js";
import { regimeMultiplier, stopFor } from "./risk.js";
import { barToday, type Evaluation, type StrategyCtx } from "./strategy.js";
import { marketCtx, relStrength, ret } from "./strategies/market.js";
import { momentumTable, type MomentumRow } from "./strategies/momentum.js";
import type { Check, Dataset, Position, Signal } from "./types.js";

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
  byStrategy: { strategyId: string; value: number; pct: number; capitalPct: number; positions: number; places: number }[];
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
  /** positions: open trades from the alerts (what you hold if you follow them); portfolioPositions: the portfolio within your limits. */
  signals: ScanSignal[]; positions: SimPosition[]; portfolioPositions: SimPosition[]; exposure: Exposure;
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

/** Alerts run each strategy alone with no position, sector or cash limit, so no signal is hidden by another strategy. */
function alertConfig(cfg: EngineConfig): EngineConfig {
  return { ...cfg, capital: 1e12, risk: { ...cfg.risk, maxOpenPositions: 100_000, maxPositionPct: 100, maxSectorPct: 100 } };
}

/**
 * The daily scan. It replays the last `holdWindowDays` candles day by day, pausing now and then (see
 * Breather) so the server keeps answering health checks and progress requests while it works; `progress`
 * gets "checking the strategies: day N / M" as it goes.
 */
export async function runScan(cfg: EngineConfig, data: Dataset, strategies: ScanInput[], symbolsForRows: string[], progress?: (text: string) => void): Promise<ScanResult> {
  const breather = new Breather();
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

  // 1. alerts: every strategy on its own, unlimited, so each BUY and its EXIT are tracked
  const aCfg = alertConfig(cfg);
  const alertBooks = new Map<string, Book>();
  for (const inst of runnable) {
    const b = new Book(aCfg, data, [{ def: inst.def, params: inst.params, capitalShare: 1 }], newBookState(`alerts-${inst.def.id}`, aCfg.capital), { journalLimit: 20_000, recordSignals: true, holidays: cfg.data.holidays });
    alertBooks.set(inst.def.id, b);
    await breather.maybe();
  }
  const preps = new Map<string, unknown>();
  for (const [id, b] of alertBooks) preps.set(id, b.preps.get(id));

  // 2. the portfolio within your limits: all strategies together, capital split, position places split, sector cap
  const book = new Book(cfg, data, runnable, newBookState("scan", cfg.capital), { journalLimit: 5_000, recordSignals: false, holidays: cfg.data.holidays, preps });

  // replay both side by side, a day at a time: the books share each day's work (e.g. the momentum ranking)
  const total = lastD - fromD + 1;
  for (let d = fromD; d <= lastD; d++) {
    for (const b of alertBooks.values()) b.run(d, d);
    book.run(d, d);
    if ((d - fromD) % 10 === 0 || d === lastD) progress?.(`checking the strategies: day ${d - fromD + 1} / ${total}`);
    await breather.maybe();
  }
  progress?.("preparing the alerts");
  const pst = book.state;
  const equity = book.equityAt(lastD);

  /** Suggested size from your capital and risk settings; the note says when your portfolio limits are already full. */
  const sizeFor = (inst: StrategyInstance, sig: Signal, levels: Levels, regime: number): Sizing => {
    const share = inst.capitalShare ?? 1;
    const capCap = Math.floor((cfg.capital * cfg.risk.maxPositionPct) / 100 / levels.entry);
    let qty: number, method: Sizing["method"], limitedBy: string | null = null;
    if (sig.targetWeight != null) {
      method = "equal-weight";
      qty = Math.floor((sig.targetWeight * share * cfg.capital) / levels.entry);
    } else {
      method = "risk";
      const risk = levels.stop != null ? levels.entry - levels.stop : 0;
      if (regime <= 0) { qty = 0; limitedBy = "the market filter (no new positions while NIFTY 50 is below its average)"; }
      else if (risk <= 0) { qty = 0; limitedBy = "no stop"; }
      else {
        qty = Math.floor((cfg.capital * share * (cfg.risk.riskPerTradePct / 100) * regime) / risk);
        if (regime < 1) limitedBy = `the market filter (size × ${regime})`;
      }
    }
    if (qty > capCap) { qty = capCap; limitedBy = `the ${cfg.risk.maxPositionPct}% per-stock limit`; }
    const maxLoss = levels.stop != null ? r2(qty * Math.max(0, levels.entry - levels.stop)) : null;
    return { method, qty, capital: r2(qty * levels.entry), maxLoss, riskPctOfCapital: maxLoss != null ? r2((maxLoss / cfg.capital) * 100) : null, limitedBy };
  };
  const portfolioNote = (inst: StrategyInstance, symbol: string): string | null => {
    const held = pst.positions.find((p) => p.symbol === symbol);
    if (held && held.strategyId !== inst.def.id) return "Your simulated portfolio already holds this stock through another strategy.";
    if (pst.positions.length >= cfg.risk.maxOpenPositions) return `Your simulated portfolio is full (${cfg.risk.maxOpenPositions} positions): take this only if you sell something or raise the limit in Settings.`;
    const mine = pst.positions.filter((p) => p.strategyId === inst.def.id).length;
    if (mine >= book.slotsFor(inst.def.id)) return `This strategy's ${book.slotsFor(inst.def.id)} position places in your simulated portfolio are full.`;
    return null;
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

  // ---- BUY and EXIT alerts
  for (const inst of runnable) {
    const ab = alertBooks.get(inst.def.id)!;
    const st = ab.state;
    for (const s of ab.signals as SignalRecord[]) {
      if (s.action === "STOP") continue;
      const close = closeAt(s.symbol, s.d);
      const barsAgo = lastD - s.d;
      const checks = s.signal.checks ?? [];
      if (s.action === "SELL") {
        mark(s.symbol, { day: s.day, strategyId: s.strategyId, action: "SELL", reason: s.reason });
        const done = st.trades.find((t) => t.symbol === s.symbol && t.exitDay > s.day);
        const pos = st.positions.find((p) => p.symbol === s.symbol);
        push({ strategyId: s.strategyId, symbol: s.symbol, type: "EXIT", day: s.day, barsAgo, reason: s.reason, tag: s.tag, close: r2(close), changePct: changeAt(s.symbol, s.d), levels: null, sizing: null, score: null, checks, failed: checks.filter((c) => !c.pass), note: done ? `Sold at the next open (${done.exitPrice}).` : pos ? "Sell at the next open." : null, remainingQty: done ? done.remainingQty : 0 });
        continue;
      }
      mark(s.symbol, { day: s.day, strategyId: s.strategyId, action: "BUY", reason: s.reason });
      const pos = st.positions.find((p) => p.symbol === s.symbol && p.entryDay > s.day);
      const closed = st.trades.find((t) => t.symbol === s.symbol && t.entryDay > s.day);
      let levels = estimateLevels(s.signal, close, cfg.risk.defaultStopAtr);
      let note: string | null = null, type: SignalType = "BUY";
      let failed: Check[] | undefined;
      if (pos) {
        const risk = pos.riskPerShare ?? (levels.stop != null ? pos.entryPrice - levels.stop : null);
        levels = {
          ...levels, entry: r2(pos.entryPrice), entryKind: "filled", stop: n2(pos.stop),
          ...(pos.target ? { target1: n2(pos.target.price), target2: n2(pos.target.secondPrice), targetsKind: "strategy" as const } : {}),
          riskPerShare: n2(risk), rewardRisk: risk && pos.target ? r2((pos.target.price - pos.entryPrice) / risk) : levels.rewardRisk,
        };
        note = `Entry at the next open: ${r2(pos.entryPrice)}. The stop shown is the current one.`;
      } else if (closed) {
        note = `Bought at the next open and already closed (${closed.exitReason}).`;
      } else if (s.d < lastD) {
        const skip = st.journal.find((j) => j.kind === "SKIP" && j.symbol === s.symbol && j.day > s.day);
        type = "WATCH";
        failed = [{ label: skip ? skip.text.replace(/^Entry skipped: /, "Not bought: ") : "Not bought at the next open", pass: false, kind: "risk" }];
      }
      const sizing = type === "BUY" ? sizeFor(inst, s.signal, levels, s.regime) : null;
      if (type === "BUY" && s.d === lastD) {
        const pn = portfolioNote(inst, s.symbol);
        note = [note, pn].filter(Boolean).join(" ") || null;
      }
      push({ strategyId: s.strategyId, symbol: s.symbol, type, day: s.day, barsAgo, reason: s.reason, tag: s.tag, close: r2(close), changePct: changeAt(s.symbol, s.d), levels, sizing, score: n2(s.signal.score), checks, failed, note, remainingQty: null });
    }
    // stops and targets hit inside the window are EXIT alerts too
    for (const t of st.trades) {
      if (!EXIT_REASONS.includes(t.exitReason)) continue;
      const d = dOf(t.exitDay);
      if (d < fromD) continue;
      mark(t.symbol, { day: t.exitDay, strategyId: t.strategyId, action: "SELL", reason: t.exitReason });
      const what = t.exitReason === "target" ? `target 1 reached at ${t.exitPrice}: sell part (${Math.round((t.qty / (t.qty + t.remainingQty)) * 100)}%), keep the rest` : t.exitReason === "second target" ? `target 2 reached at ${t.exitPrice}: sell the rest` : `${t.exitReason} hit at ${t.exitPrice}`;
      push({ strategyId: t.strategyId, symbol: t.symbol, type: "EXIT", day: t.exitDay, barsAgo: lastD - d, reason: what, tag: t.tag, close: r2(closeAt(t.symbol, d)), changePct: changeAt(t.symbol, d), levels: null, sizing: null, score: null, checks: [], note: null, remainingQty: t.remainingQty > 0 ? null : 0 });
    }
  }

  // ---- WATCH: setups without a trigger today, and today's stock rows
  const evals = new Map<string, Map<string, Evaluation | null>>(); // strategy → symbol → evaluation
  const universe = [...data.universe.members("selected", lastDay)].filter((s) => data.bars.has(s));
  const alertOpen = (id: string) => alertBooks.get(id)!.state.positions;
  for (const inst of runnable) {
    const ctx: StrategyCtx = {
      d: lastD, day: lastDay, data, params: inst.params, prep: preps.get(inst.def.id),
      positions: alertOpen(inst.def.id), bookSymbols: new Set(alertOpen(inst.def.id).map((p) => p.symbol)), holidays: cfg.data.holidays,
    };
    const m = new Map<string, Evaluation | null>();
    const watch: { sym: string; ev: Evaluation }[] = [];
    for (const sym of universe) {
      await breather.maybe();
      const ev = inst.def.explain?.(ctx, sym) ?? null;
      m.set(sym, ev);
      if (!ev?.watch) continue;
      if (alertOpen(inst.def.id).some((p) => p.symbol === sym)) continue;
      if (keys.has(`${inst.def.id}|${sym}|${lastDay}|BUY`) || keys.has(`${inst.def.id}|${sym}|${lastDay}|WATCH`)) continue;
      watch.push({ sym, ev });
    }
    // the strongest setups first; a long watchlist is not useful
    watch.sort((a, b) => (b.ev.score ?? -Infinity) - (a.ev.score ?? -Infinity));
    // SELL alerts (bearish EMA crosses) score below the others, so they are kept apart from the cap
    const isSell = (ev: Evaluation) => (ev.watch ?? "").startsWith("SELL alert");
    const shown = [...watch.filter((w) => isSell(w.ev)), ...watch.filter((w) => !isSell(w.ev)).slice(0, MAX_WATCH)];
    for (const { sym, ev } of shown) {
      push({ strategyId: inst.def.id, symbol: sym, type: "WATCH", day: lastDay, barsAgo: 0, reason: ev.watch!, tag: null, close: r2(closeAt(sym, lastD)), changePct: changeAt(sym, lastD), levels: null, sizing: null, score: n2(ev.score), checks: ev.checks, note: null, remainingQty: null });
    }
    evals.set(inst.def.id, m);
  }

  // ---- open trades: from the alerts (what you hold if you follow them) and the portfolio within your limits
  const toPos = (p: Position, qty = p.qty): SimPosition => {
    const close = closeAt(p.symbol, lastD);
    return {
      strategyId: p.strategyId, symbol: p.symbol, tag: p.tag, sector: book.sector(p.symbol), entryDay: p.entryDay, entry: r2(p.entryPrice), qty,
      stop: n2(p.stop), target1: p.target && !p.target.done ? n2(p.target.price) : null, target2: n2(p.target?.secondPrice),
      close: r2(close), value: r2(close * qty), pnlPct: r2((close / p.entryPrice - 1) * 100), daysHeld: lastD - dOf(p.entryDay),
    };
  };
  const positions: SimPosition[] = runnable.flatMap((inst) => alertOpen(inst.def.id).map((p) => {
    const sp = toPos(p, 0);
    const lv: Levels = { entry: sp.entry, entryKind: "filled", stop: sp.stop, target1: null, target2: null, targetsKind: "none", riskPerShare: p.riskPerShare, rewardRisk: null };
    const sig: Signal = { symbol: p.symbol, action: "BUY", reason: "", ...(inst.def.kind === "portfolio" ? { targetWeight: 1 / Math.max(1, alertOpen(inst.def.id).length) } : {}) };
    const lvForSize = p.riskPerShare ? { ...lv, stop: r2(p.entryPrice - p.riskPerShare) } : lv;
    const qty = sizeFor(inst, sig, lvForSize, 1).qty;
    return { ...sp, qty, value: r2(sp.close * qty) };
  }));
  const portfolioPositions: SimPosition[] = pst.positions.map((p) => toPos(p));
  const invested = portfolioPositions.reduce((a, p) => a + p.value, 0);
  const sectors = new Map<string, number>();
  for (const p of portfolioPositions) if (p.sector) sectors.set(p.sector, (sectors.get(p.sector) ?? 0) + p.value);
  const exposure: Exposure = {
    capital: cfg.capital, equity: r2(equity), invested: r2(invested), investedPct: r2((invested / equity) * 100), cash: r2(pst.cash),
    openPositions: portfolioPositions.length, maxOpenPositions: cfg.risk.maxOpenPositions,
    bySector: [...sectors].map(([sector, value]) => ({ sector, value: r2(value), pct: r2((value / equity) * 100) })).sort((a, b) => b.value - a.value),
    byStrategy: runnable.map((i) => {
      const ps = portfolioPositions.filter((p) => p.strategyId === i.def.id);
      const value = ps.reduce((a, p) => a + p.value, 0);
      return { strategyId: i.def.id, value: r2(value), pct: r2((value / equity) * 100), capitalPct: r2((i.capitalShare ?? 1) * 100), positions: ps.length, places: book.slotsFor(i.def.id) };
    }),
  };

  // ---- momentum ranking (also shown when the strategy is switched off, for the Stocks page)
  const momInst = strategies.find((s) => s.def.id === "mfm-improved");
  let rankRows: MomentumRow[] = [];
  let rankingTotal = 0;
  if (momInst) {
    const prep = preps.get(momInst.def.id) ?? momInst.def.prepare(data, momInst.params);
    if (!preps.has(momInst.def.id)) preps.set(momInst.def.id, prep);
    const table = momentumTable(data, lastD, momInst.params as never, prep as never);
    rankRows = table.rows;
    rankingTotal = table.ranked.length;
  }
  const momBy = new Map(rankRows.map((r) => [r.symbol, r]));

  // ---- one row per stock
  const mkt = marketCtx(data);
  const stocks: StockRow[] = [];
  for (const sym of symbolsForRows) {
    await breather.maybe();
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
        const held = alertOpen(inst.def.id).some((p) => p.symbol === sym);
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
    signals, positions, portfolioPositions, exposure,
    ranking: rankRows.filter((r): r is MomentumRow & { rank: number } => r.rank != null).sort((a, b) => a.rank - b.rank), rankingTotal,
    stocks, skipped, warnings: [...warnings, ...data.warnings], markers, preps,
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
