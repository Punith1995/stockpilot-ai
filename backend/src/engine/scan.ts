/**
 * The daily scan. Every swing strategy is replayed over the last year of daily bars with the same
 * Book the backtester uses, so an alert is exactly what the backtested strategy would have done:
 *  - BUY: an entry signal at one of the last `lookback` closes (buy at the next open).
 *  - SELL: a strategy exit at one of those closes, or a stop or target hit on one of those days.
 *  - HOLD: a trade the strategy would still have open, with its current stop and targets.
 * Portfolio strategies report their current picks. Alerts only: nothing here places an order.
 */
import { Book, newBookState } from "./book.js";
import type { EngineConfig } from "./config.js";
import { readiness } from "./backtest/run.js";
import { longTermMetrics, technicalSnapshot, fundamentalsFor, type FundScore, type LongTerm } from "./analysis.js";
import { ema, sma } from "./indicators.js";
import { regimeMultiplier, stopFor } from "./risk.js";
import type { Params, StrategyCtx, StrategyDef } from "./strategy.js";
import type { Dataset, Signal } from "./types.js";

export interface Levels { entry: number; entryKind: "filled" | "estimate"; stop: number | null; target1: number | null; target2: number | null }

export interface ScanSignal {
  strategyId: string; symbol: string; action: "BUY" | "SELL";
  day: number; barsAgo: number; reason: string; tag: string | null;
  close: number; changePct: number | null; levels: Levels | null; note: string | null;
}

export interface ScanHolding {
  strategyId: string; symbol: string; tag: string | null; entryDay: number; entry: number;
  stop: number | null; target1: number | null; target2: number | null; close: number; pnlPct: number; daysHeld: number;
}

export interface PortfolioPicks {
  strategyId: string; name: string; rebalance: string; blocked: string | null; regimeMultiplier: number;
  picks: { symbol: string; weight: number; reason: string }[];
}

export interface StockRow {
  symbol: string; close: number; changePct: number | null;
  tech: { score: number; max: number; label: string } | null; long: LongTerm | null; fund: FundScore | null;
}

export interface MarketRegime { close: number; changePct: number | null; ema200: number | null; sma200: number | null; aboveEma200: boolean; aboveSma200: boolean }

/** Every signal of the replay window, per stock, for chart markers that match the alerts. */
export interface MarkerRec { day: number; strategyId: string; action: "BUY" | "SELL"; reason: string }

export interface ScanResult {
  lastDay: number;
  lookback: number;
  regime: MarketRegime | null;
  signals: ScanSignal[];
  holdings: ScanHolding[];
  portfolios: PortfolioPicks[];
  stocks: StockRow[];
  skipped: { strategyId: string; why: string }[];
  markers: Map<string, MarkerRec[]>;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Levels for a BUY signal before it fills, using the signal close as the entry estimate. */
export function estimateLevels(sig: Signal, close: number, defaultAtr: number): Levels {
  const stop = stopFor(sig.stop, close, defaultAtr);
  const risk = stop != null ? close - stop : null;
  const t = sig.target;
  return {
    entry: r2(close), entryKind: "estimate", stop: stop != null ? r2(stop) : null,
    target1: t && risk ? r2(close + t.r * risk) : null,
    target2: t?.secondR != null && risk ? r2(close + t.secondR * risk) : null,
  };
}

/** Config for replaying signals: capacity and capital never limit which signals appear. */
function unlimited(cfg: EngineConfig): EngineConfig {
  return { ...cfg, risk: { ...cfg.risk, maxSwingPositions: 1_000_000, maxPositionPct: 100, maxSectorPct: 100 } };
}

export function runScan(cfg: EngineConfig, data: Dataset, strategies: { def: StrategyDef; params: Params }[], symbolsForRows: string[]): ScanResult {
  const lastD = data.days.length - 1;
  const lastDay = data.days[lastD];
  const lookback = cfg.scan.lookback;
  const firstFresh = Math.max(0, lastD - lookback + 1);
  const fromD = Math.max(1, lastD - cfg.scan.holdWindowDays);
  const closeAt = (sym: string, d: number) => { const b = data.bars.get(sym); const i = data.last.get(sym)?.[d] ?? -1; return b && i >= 0 ? b.c[i] : NaN; };
  const changeAt = (sym: string) => {
    const b = data.bars.get(sym);
    return b && b.length > 1 ? r2((b.c[b.length - 1] / b.c[b.length - 2] - 1) * 100) : null;
  };

  const signals: ScanSignal[] = [], holdings: ScanHolding[] = [], portfolios: PortfolioPicks[] = [];
  const skipped: { strategyId: string; why: string }[] = [];
  const markers = new Map<string, MarkerRec[]>();
  const mark = (sym: string, m: MarkerRec) => { const a = markers.get(sym); if (a) a.push(m); else markers.set(sym, [m]); };
  const runCfg = unlimited(cfg);

  for (const { def, params } of strategies) {
    const ready = readiness(def, params, { ...data, fundamentals: data.fundamentals && { ...data.fundamentals, pointInTime: true } });
    if (ready.blocked) { skipped.push({ strategyId: def.id, why: ready.blocked }); continue; }

    if (def.kind === "portfolio") {
      const ctx: StrategyCtx = { d: lastD, day: lastDay, data, params, prep: def.prepare(data, params), positions: [], bookSymbols: new Set(), holidays: cfg.data.holidays };
      const picks = def.generateSignals(ctx).filter((s) => s.action === "BUY" && s.targetWeight != null);
      const ii = data.indexLast[lastD];
      const mult = ii >= 0 ? regimeMultiplier(cfg.risk, data.index.c[ii], sma(data.index.c, cfg.risk.regimeFilter.maPeriod)[ii], def.usesRegimeFilter(params)) : 1;
      portfolios.push({ strategyId: def.id, name: def.name, rebalance: def.rebalance, blocked: null, regimeMultiplier: mult, picks: picks.map((s) => ({ symbol: s.symbol, weight: r2(s.targetWeight! * 100), reason: s.reason })) });
      continue;
    }

    const book = new Book(runCfg, data, [{ def, params }], newBookState(`scan-${def.id}`, 1e12), { journalLimit: 20_000, recordSignals: true, holidays: cfg.data.holidays });
    book.run(fromD, lastD);
    const st = book.state;

    for (const s of book.signals) if (s.action !== "STOP") mark(s.symbol, { day: s.day, strategyId: def.id, action: s.action, reason: s.reason });
    for (const t of st.trades) if (["stop", "breakeven stop", "target", "second target"].includes(t.exitReason)) mark(t.symbol, { day: t.exitDay, strategyId: def.id, action: "SELL", reason: t.exitReason });
    for (const s of book.signals) {
      if (s.d < firstFresh || s.action === "STOP") continue;
      const close = closeAt(s.symbol, s.d);
      let levels: Levels | null = null, note: string | null = null;
      if (s.action === "BUY") {
        const pos = st.positions.find((p) => p.symbol === s.symbol && p.entryDay > s.day);
        const exited = st.trades.find((t) => t.symbol === s.symbol && t.entryDay > s.day);
        if (pos) levels = { entry: r2(pos.entryPrice), entryKind: "filled", stop: pos.stop != null ? r2(pos.stop) : null, target1: pos.target && !pos.target.done ? r2(pos.target.price) : null, target2: pos.target?.secondPrice != null ? r2(pos.target.secondPrice) : null };
        else if (exited) { levels = estimateLevels(s.signal, close, cfg.risk.defaultStopAtr); note = `Bought at the next open and already sold (${exited.exitReason}).`; }
        else {
          levels = estimateLevels(s.signal, close, cfg.risk.defaultStopAtr);
          const skip = st.journal.find((j) => j.kind === "SKIP" && j.symbol === s.symbol && j.day > s.day);
          if (skip) note = skip.text;
          else if (s.signal.maxEntryPrice != null) note = `Skip if it opens above ${s.signal.maxEntryPrice.toFixed(2)}.`;
        }
      }
      signals.push({ strategyId: def.id, symbol: s.symbol, action: s.action, day: s.day, barsAgo: lastD - s.d, reason: s.reason, tag: s.tag, close: r2(close), changePct: changeAt(s.symbol), levels, note });
    }
    // stops and targets hit on the last `lookback` days are SELL alerts too
    for (const t of st.trades) {
      if (t.exitDay < data.days[firstFresh] || !["stop", "breakeven stop", "target", "second target"].includes(t.exitReason)) continue;
      if (signals.some((x) => x.strategyId === def.id && x.symbol === t.symbol && x.action === "SELL" && x.day === t.exitDay)) continue;
      const what = t.exitReason === "target" ? `first target reached at ${t.exitPrice}: sell part` : t.exitReason === "second target" ? `second target reached at ${t.exitPrice}: sell the rest` : `${t.exitReason} hit at ${t.exitPrice}`;
      signals.push({ strategyId: def.id, symbol: t.symbol, action: "SELL", day: t.exitDay, barsAgo: lastD - data.days.indexOf(t.exitDay), reason: what, tag: t.tag, close: r2(closeAt(t.symbol, lastD)), changePct: changeAt(t.symbol), levels: null, note: null });
    }
    for (const p of st.positions) {
      const close = closeAt(p.symbol, lastD);
      holdings.push({
        strategyId: def.id, symbol: p.symbol, tag: p.tag, entryDay: p.entryDay, entry: r2(p.entryPrice),
        stop: p.stop != null ? r2(p.stop) : null, target1: p.target && !p.target.done ? r2(p.target.price) : null,
        target2: p.target?.secondPrice != null ? r2(p.target.secondPrice) : null,
        close: r2(close), pnlPct: r2((close / p.entryPrice - 1) * 100), daysHeld: lastD - data.days.indexOf(p.entryDay),
      });
    }
  }

  const stocks: StockRow[] = [];
  for (const sym of symbolsForRows) {
    const b = data.bars.get(sym);
    if (!b || b.length < 2) continue;
    const t = technicalSnapshot(b);
    stocks.push({
      symbol: sym, close: b.c[b.length - 1], changePct: changeAt(sym),
      tech: t && { score: t.score, max: t.max, label: t.label }, long: longTermMetrics(b), fund: fundamentalsFor(data.fundamentals, sym, b.c[b.length - 1]),
    });
  }

  return { lastDay, lookback, regime: marketRegime(data), signals, holdings, portfolios, stocks, skipped, markers };
}

export function marketRegime(data: Dataset): MarketRegime | null {
  const c = data.index.c;
  const i = data.index.length - 1;
  if (i < 1) return null;
  const e = ema(c, 200)[i], s = sma(c, 200)[i];
  return {
    close: r2(c[i]), changePct: r2((c[i] / c[i - 1] - 1) * 100),
    ema200: Number.isFinite(e) ? r2(e) : null, sma200: Number.isFinite(s) ? r2(s) : null,
    aboveEma200: Number.isFinite(e) && c[i] > e, aboveSma200: Number.isFinite(s) && c[i] > s,
  };
}
