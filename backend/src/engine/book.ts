/**
 * A book: one pot of capital shared by one or more strategies. The daily step is the same in
 * backtests and paper trading, so a backtest is just the step run over history.
 *
 * Timing (no look-ahead):
 *  1. Open of day d: orders made at the close of an earlier day fill at d's open (plus slippage).
 *     Sells go first, then portfolio rebalances, then swing entries.
 *  2. During day d: stops are checked before targets (the cautious order when both are touched).
 *     A gap through a stop fills at the open.
 *  3. Close of day d: equity is marked, time exits are queued, the kill switch is checked, and
 *     strategies generate signals using data up to d. Those fill at the next open.
 *
 * A book may hold several swing strategies (they share cash, position and sector limits) but at
 * most one portfolio strategy.
 */
import type { EngineConfig } from "./config.js";
import { fillCosts, slipped } from "./costs.js";
import { sma } from "./indicators.js";
import { adjustWeights, killSwitchTripped, regimeMultiplier, stopFor, swingQty } from "./risk.js";
import { barToday, type Params, type StrategyCtx, type StrategyDef } from "./strategy.js";
import { dayIndexOnOrAfter } from "./data/dataset.js";
import type { Dataset, EquityPoint, JournalEntry, PendingOrder, Position, Signal, Trade } from "./types.js";

export interface BookState {
  id: string;
  capital: number;
  cash: number;
  positions: Position[];
  pending: (PendingOrder & { regime: number })[];
  trades: Trade[];
  equity: EquityPoint[];
  journal: JournalEntry[];
  lastDay: number | null; // last day processed
  paused: string[];
  strategyPnl: Record<string, { peak: number; ddPct: number }>;
  totals: { costs: number; slippage: number; traded: number };
  nextId: number;
}

export interface StrategyInstance { def: StrategyDef; params: Params }

export interface BookOptions {
  journalLimit: number;
  recordSignals?: boolean;
  /** Prepared indicators by strategy id, to reuse across many runs on the same data (sensitivity, walk-forward). */
  preps?: Map<string, unknown>;
  /** Paper only: each strategy's backtest max drawdown %, for the kill switch. */
  backtestMaxDd?: Record<string, number | null>;
  holidays?: string[];
}

export interface SignalRecord { d: number; day: number; strategyId: string; symbol: string; action: "BUY" | "SELL"; reason: string; tag: string | null }

export function newBookState(id: string, capital: number): BookState {
  return {
    id, capital, cash: capital, positions: [], pending: [], trades: [], equity: [], journal: [],
    lastDay: null, paused: [], strategyPnl: {}, totals: { costs: 0, slippage: 0, traded: 0 }, nextId: 1,
  };
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const EST_COST_PCT = 0.2; // cash kept aside per buy for charges when sizing

export class Book {
  readonly signals: SignalRecord[] = [];
  readonly preps = new Map<string, unknown>();
  private indexMa: Float64Array;
  private portfolioId: string | null;

  constructor(
    private cfg: EngineConfig,
    private data: Dataset,
    private strategies: StrategyInstance[],
    readonly state: BookState,
    private opts: BookOptions,
  ) {
    const portfolios = strategies.filter((s) => s.def.kind === "portfolio");
    if (portfolios.length > 1) throw new Error("A book can hold at most one portfolio strategy");
    this.portfolioId = portfolios[0]?.def.id ?? null;
    for (const s of strategies) this.preps.set(s.def.id, opts.preps?.get(s.def.id) ?? s.def.prepare(data, s.params));
    this.indexMa = sma(data.index.c, cfg.risk.regimeFilter.maPeriod);
  }

  /** Runs every calendar day in [fromD, toD]. */
  run(fromD: number, toD: number): void {
    for (let d = Math.max(fromD, 1); d <= toD; d++) this.step(d);
  }

  step(d: number): void {
    const day = this.data.days[d];
    if (this.state.lastDay != null && day <= this.state.lastDay) return; // already processed
    this.openPhase(d);
    this.intradayPhase(d);
    this.closePhase(d);
    this.state.lastDay = day;
  }

  /** Calendar index of an IST day (positions are dated, so they survive a dataset with more or less history). */
  private indexOf(day: number): number { return dayIndexOnOrAfter(this.data.days, day); }

  // ------------------------------------------------------------------ prices

  private price(symbol: string, d: number, field: "o" | "c"): number {
    const i = barToday(this.data, symbol, d);
    const b = this.data.bars.get(symbol);
    if (!b) return NaN;
    if (i >= 0) return b[field][i];
    const last = this.data.last.get(symbol)?.[d] ?? -1;
    return last >= 0 ? b.c[last] : NaN;
  }

  private equity(d: number, field: "o" | "c"): number {
    let v = this.state.cash;
    for (const p of this.state.positions) {
      const px = this.price(p.symbol, d, field);
      v += p.qty * (Number.isFinite(px) ? px : p.entryPrice);
    }
    return v;
  }

  private regime(d: number, def: StrategyDef, params: Params): number {
    const i = this.data.indexLast[d];
    if (i < 0) return 1;
    return regimeMultiplier(this.cfg.risk, this.data.index.c[i], this.indexMa[i], def.usesRegimeFilter(params));
  }

  /** Sector for the cap. ETFs and stocks with no known sector are exempt. */
  private sectorOf = (s: string): string | null => (this.data.etfs.has(s) ? null : this.data.sectors.get(s) ?? null);

  private sectorValue(sector: string | null, d: number): number {
    if (sector == null) return 0;
    let v = 0;
    for (const p of this.state.positions) if (this.sectorOf(p.symbol) === sector) v += p.qty * this.price(p.symbol, d, "o");
    return v;
  }

  // ------------------------------------------------------------------ journal

  private log(day: number, kind: JournalEntry["kind"], text: string, strategyId: string | null = null, symbol: string | null = null): void {
    if (this.opts.journalLimit <= 0) return;
    this.state.journal.push({ day, strategyId, symbol, kind, text });
    if (this.state.journal.length > this.opts.journalLimit) this.state.journal.splice(0, this.state.journal.length - this.opts.journalLimit);
  }

  // ------------------------------------------------------------------ trading

  private buy(d: number, strategyId: string, symbol: string, qty: number, refPrice: number, extra: Partial<Position>, reason: string): Position | null {
    if (qty <= 0) return null;
    const fill = slipped(this.cfg.costs, "BUY", refPrice);
    const value = fill * qty;
    const costs = fillCosts(this.cfg.costs, "BUY", value).total;
    if (value + costs > this.state.cash + 1e-6) return null;
    this.state.cash -= value + costs;
    this.state.totals.costs += costs;
    this.state.totals.slippage += (fill - refPrice) * qty;
    this.state.totals.traded += value;
    const existing = this.state.positions.find((p) => p.strategyId === strategyId && p.symbol === symbol);
    if (existing) { // adding to a portfolio holding: average the entry price
      const q = existing.qty + qty;
      existing.entryPrice = (existing.entryPrice * existing.qty + fill * qty) / q;
      existing.qty = q;
      existing.costsPaid += costs;
      return existing;
    }
    const pos: Position = {
      id: `P${this.state.nextId++}`, strategyId, symbol, qty, entryPrice: fill, entryD: d, entryDay: this.data.days[d],
      stop: null, initialStop: null, riskPerShare: null, target: null, maxHoldDays: null, tag: null, reason, costsPaid: costs, ...extra,
    };
    this.state.positions.push(pos);
    return pos;
  }

  /** Sells `qty` of a position at refPrice (before slippage). Records the closed part as a trade. */
  private sell(d: number, pos: Position, qty: number, refPrice: number, exitReason: string): void {
    qty = Math.min(qty, pos.qty);
    if (qty <= 0) return;
    const fill = slipped(this.cfg.costs, "SELL", refPrice);
    const value = fill * qty;
    const sellCosts = fillCosts(this.cfg.costs, "SELL", value).total;
    const entryCostShare = pos.costsPaid * (qty / pos.qty);
    pos.costsPaid -= entryCostShare;
    this.state.cash += value - sellCosts;
    this.state.totals.costs += sellCosts;
    this.state.totals.slippage += (refPrice - fill) * qty;
    this.state.totals.traded += value;
    const gross = (fill - pos.entryPrice) * qty;
    const costs = entryCostShare + sellCosts;
    const net = gross - costs;
    this.state.trades.push({
      positionId: pos.id, strategyId: pos.strategyId, symbol: pos.symbol, tag: pos.tag, entryDay: pos.entryDay, entryPrice: r2(pos.entryPrice),
      exitDay: this.data.days[d], exitPrice: r2(fill), qty, grossPnl: r2(gross), costs: r2(costs), netPnl: r2(net),
      rMultiple: pos.riskPerShare ? r2(net / (pos.riskPerShare * qty)) : null, daysHeld: d - this.indexOf(pos.entryDay), exitReason,
    });
    pos.qty -= qty;
    if (pos.qty <= 0) this.state.positions = this.state.positions.filter((p) => p !== pos);
  }

  // ------------------------------------------------------------------ phases

  private openPhase(d: number): void {
    const day = this.data.days[d];
    const due = this.state.pending.filter((o) => o.signalDay < day);
    if (!due.length) return;
    const carry: typeof this.state.pending = this.state.pending.filter((o) => o.signalDay >= day);

    // 1. exits
    for (const o of due.filter((x) => x.signal.action === "SELL" && x.signal.targetWeight == null)) {
      const pos = this.state.positions.find((p) => p.strategyId === o.strategyId && p.symbol === o.signal.symbol);
      if (!pos) continue; // already closed (e.g. stopped out)
      if (barToday(this.data, pos.symbol, d) < 0) { carry.push(o); continue; } // not traded today: try again tomorrow
      const qty = o.signal.fraction != null && o.signal.fraction < 1 ? Math.max(1, Math.floor(pos.qty * o.signal.fraction)) : pos.qty;
      const px = this.price(pos.symbol, d, "o");
      this.sell(d, pos, qty, px, o.signal.reason);
      this.log(day, "EXIT", `Sold ${qty} at ${px.toFixed(2)} open: ${o.signal.reason}`, o.strategyId, pos.symbol);
    }

    // 2. portfolio rebalance
    const rebalance = due.filter((x) => x.signal.targetWeight != null);
    if (rebalance.length) this.rebalance(d, rebalance);

    // 3. swing entries
    let swingCount = this.state.positions.filter((p) => p.strategyId !== this.portfolioId).length;
    for (const o of due.filter((x) => x.signal.action === "BUY" && x.signal.targetWeight == null)) {
      const sym = o.signal.symbol;
      const skip = (why: string) => this.log(day, "SKIP", `Entry skipped: ${why}`, o.strategyId, sym);
      if (this.state.paused.includes(o.strategyId)) { skip("strategy paused by the kill switch"); continue; }
      if (this.state.positions.some((p) => p.symbol === sym)) { skip("already held in this book"); continue; }
      if (swingCount >= this.cfg.risk.maxSwingPositions) { skip(`max ${this.cfg.risk.maxSwingPositions} open positions`); continue; }
      if (barToday(this.data, sym, d) < 0) { skip("no trading on the fill day"); continue; }
      const open = this.price(sym, d, "o");
      if (o.signal.maxEntryPrice != null && open > o.signal.maxEntryPrice) { skip(`opened at ${open.toFixed(2)}, above the limit ${o.signal.maxEntryPrice.toFixed(2)}`); continue; }
      const fillEst = slipped(this.cfg.costs, "BUY", open);
      const stop = stopFor(o.signal.stop, fillEst, this.cfg.risk.defaultStopAtr);
      if (stop == null || stop >= fillEst) { skip("stop is not below the entry price"); continue; }
      const sector = this.sectorOf(sym);
      const size = swingQty(this.cfg.risk, {
        equity: this.equity(d, "o"), cash: this.state.cash, fill: fillEst, stop, regimeMultiplier: o.regime,
        sectorValue: this.sectorValue(sector, d), exemptFromSector: sector == null, estCostPct: EST_COST_PCT,
      });
      if (size.qty <= 0) { skip(size.limitedBy ?? "size is zero"); continue; }
      const risk = fillEst - stop;
      const t = o.signal.target;
      const pos = this.buy(d, o.strategyId, sym, size.qty, open, {
        stop, initialStop: stop, riskPerShare: risk,
        target: t ? { price: fillEst + t.r * risk, fraction: t.fraction, breakeven: t.breakeven, done: false } : null,
        maxHoldDays: o.signal.maxHoldDays ?? null, tag: o.signal.tag ?? null,
      }, o.signal.reason);
      if (!pos) { skip("not enough cash"); continue; }
      swingCount++;
      this.log(day, "FILL", `Bought ${size.qty} at ${pos.entryPrice.toFixed(2)}, stop ${stop.toFixed(2)}${size.limitedBy ? ` (size limited by ${size.limitedBy})` : ""}: ${o.signal.reason}`, o.strategyId, sym);
    }
    this.state.pending = carry;
  }

  private rebalance(d: number, orders: typeof this.state.pending): void {
    const day = this.data.days[d];
    const strategyId = orders[0].strategyId;
    const inst = this.strategies.find((s) => s.def.id === strategyId);
    const band = Number(inst?.params.rebalanceBandPct ?? 20) / 100;
    const equity = this.equity(d, "o");
    const targets = new Map(orders.map((o) => [o.signal.symbol, o.signal.targetWeight!]));
    const held = this.state.positions.filter((p) => p.strategyId === strategyId);
    for (const p of held) if (!targets.has(p.symbol)) targets.set(p.symbol, 0);
    const reasons = new Map(orders.map((o) => [o.signal.symbol, o.signal.reason]));
    const plan: { sym: string; delta: number; px: number }[] = [];
    for (const [sym, w] of targets) {
      if (barToday(this.data, sym, d) < 0) continue;
      const px = this.price(sym, d, "o");
      const want = Math.floor((w * equity) / slipped(this.cfg.costs, "BUY", px));
      const have = held.find((p) => p.symbol === sym)?.qty ?? 0;
      const delta = want - have;
      if (delta === 0) continue;
      if (want > 0 && have > 0 && Math.abs(delta) < band * want) continue; // small drift: leave it
      plan.push({ sym, delta, px });
    }
    for (const x of plan.filter((p) => p.delta < 0)) {
      const pos = this.state.positions.find((p) => p.strategyId === strategyId && p.symbol === x.sym)!;
      this.sell(d, pos, -x.delta, x.px, reasons.get(x.sym) ?? "rebalance: no longer in the target list");
      this.log(day, "EXIT", `Rebalance: sold ${-x.delta} at ${x.px.toFixed(2)}`, strategyId, x.sym);
    }
    for (const x of plan.filter((p) => p.delta > 0)) {
      if (this.state.paused.includes(strategyId)) { this.log(day, "SKIP", "Rebalance buy skipped: strategy paused", strategyId, x.sym); continue; }
      const affordable = Math.floor(this.state.cash / (x.px * (1 + EST_COST_PCT / 100) * (1 + this.cfg.costs.slippageBps / 10_000)));
      const qty = Math.min(x.delta, affordable);
      if (qty <= 0) continue;
      if (this.buy(d, strategyId, x.sym, qty, x.px, {}, reasons.get(x.sym) ?? "rebalance")) {
        this.log(day, "FILL", `Rebalance: bought ${qty} at ${x.px.toFixed(2)}: ${reasons.get(x.sym) ?? ""}`, strategyId, x.sym);
      }
    }
  }

  private intradayPhase(d: number): void {
    const day = this.data.days[d];
    for (const pos of [...this.state.positions]) {
      const i = barToday(this.data, pos.symbol, d);
      if (i < 0) continue;
      const b = this.data.bars.get(pos.symbol)!;
      if (pos.stop != null && b.l[i] <= pos.stop) {
        const px = b.o[i] < pos.stop ? b.o[i] : pos.stop;
        const why = pos.stop >= pos.entryPrice ? "breakeven stop" : "stop";
        const qty = pos.qty;
        this.sell(d, pos, qty, px, why);
        this.log(day, "STOP", `${why}: sold ${qty} at ${px.toFixed(2)}`, pos.strategyId, pos.symbol);
        continue;
      }
      const t = pos.target;
      if (t && !t.done && b.h[i] >= t.price) {
        const px = b.o[i] > t.price ? b.o[i] : t.price;
        const qty = t.fraction >= 1 ? pos.qty : Math.floor(pos.qty * t.fraction);
        t.done = true;
        if (qty > 0) {
          this.sell(d, pos, qty, px, "target");
          this.log(day, "TARGET", `Target reached: sold ${qty} at ${px.toFixed(2)}`, pos.strategyId, pos.symbol);
        }
        if (t.breakeven && pos.qty > 0) pos.stop = Math.max(pos.stop ?? -Infinity, pos.entryPrice); // applies from the next day
      }
    }
  }

  private closePhase(d: number): void {
    const day = this.data.days[d];
    // time exits
    for (const pos of this.state.positions) {
      if (pos.maxHoldDays != null && d - this.indexOf(pos.entryDay) >= pos.maxHoldDays && !this.state.pending.some((o) => o.signal.action === "SELL" && o.signal.symbol === pos.symbol && o.strategyId === pos.strategyId)) {
        this.state.pending.push({ strategyId: pos.strategyId, signalD: d, signalDay: day, regime: 1, signal: { symbol: pos.symbol, action: "SELL", reason: `time exit after ${pos.maxHoldDays} days` } });
      }
    }
    // cash yield (only when the strategy asks for it, e.g. dual momentum's cash leg)
    const yieldPct = Math.max(0, ...this.strategies.map((s) => s.def.cashYieldPct?.(s.params) ?? 0));
    if (yieldPct > 0 && this.state.lastDay != null && this.state.cash > 0) {
      this.state.cash *= (1 + yieldPct / 100) ** ((day - this.state.lastDay) / 365);
    }
    const equity = this.equity(d, "c");
    const invested = equity - this.state.cash;
    this.state.equity.push({ day, equity: r2(equity), invested: r2(invested) });
    this.checkKillSwitch(d);

    const bookSymbols = new Set<string>([...this.state.positions.map((p) => p.symbol), ...this.state.pending.filter((o) => o.signal.action === "BUY").map((o) => o.signal.symbol)]);
    for (const inst of this.strategies) {
      const ctx: StrategyCtx = {
        d, day, data: this.data, params: inst.params, prep: this.preps.get(inst.def.id),
        positions: this.state.positions.filter((p) => p.strategyId === inst.def.id),
        bookSymbols, holidays: this.opts.holidays ?? [],
      };
      if (!inst.def.isRebalanceDay(ctx)) continue;
      const sigs = inst.def.generateSignals(ctx);
      const regime = this.regime(d, inst.def, inst.params);
      if (inst.def.kind === "portfolio") this.queuePortfolio(d, inst, sigs, regime);
      else this.queueSwing(d, inst, sigs, regime, bookSymbols);
    }
  }

  private queuePortfolio(d: number, inst: StrategyInstance, sigs: Signal[], regime: number): void {
    const day = this.data.days[d];
    const weights = new Map<string, number>();
    for (const s of sigs) if (s.action === "BUY" && s.targetWeight != null) weights.set(s.symbol, s.targetWeight);
    const adj = adjustWeights(this.cfg.risk, weights, this.sectorOf, regime);
    for (const n of adj.notes) this.log(day, "INFO", `Sector cap: ${n}`, inst.def.id);
    if (regime < 1) this.log(day, "INFO", `NIFTY 50 below its ${this.cfg.risk.regimeFilter.maPeriod}-day average: exposure × ${regime}`, inst.def.id);
    this.state.pending = this.state.pending.filter((o) => !(o.strategyId === inst.def.id && o.signal.targetWeight != null));
    const reasons = new Map(sigs.map((s) => [s.symbol, s.reason]));
    for (const [symbol, w] of adj.weights) {
      const signal: Signal = { symbol, action: "BUY", reason: reasons.get(symbol) ?? "target", targetWeight: w };
      this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal });
      this.record(d, inst.def.id, signal);
    }
    // an empty target list still needs a rebalance order so holdings are sold
    if (adj.weights.size === 0) {
      for (const p of this.state.positions.filter((x) => x.strategyId === inst.def.id)) {
        const signal: Signal = { symbol: p.symbol, action: "SELL", reason: reasons.get(p.symbol) ?? "no longer selected", targetWeight: 0 };
        this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal });
        this.record(d, inst.def.id, signal);
      }
    }
    this.log(day, "SIGNAL", `Rebalance: ${adj.weights.size} targets`, inst.def.id);
  }

  private queueSwing(d: number, inst: StrategyInstance, sigs: Signal[], regime: number, bookSymbols: Set<string>): void {
    const day = this.data.days[d];
    const paused = this.state.paused.includes(inst.def.id);
    for (const s of sigs) {
      if (s.action === "SELL") {
        const dup = this.state.pending.some((o) => o.strategyId === inst.def.id && o.signal.action === "SELL" && o.signal.symbol === s.symbol);
        if (dup) continue;
      } else {
        if (bookSymbols.has(s.symbol) || paused) continue;
        bookSymbols.add(s.symbol);
      }
      this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal: s });
      this.record(d, inst.def.id, s);
      this.log(day, "SIGNAL", `${s.action}${s.tag ? ` (${s.tag})` : ""}: ${s.reason}`, inst.def.id, s.symbol);
    }
  }

  private record(d: number, strategyId: string, s: Signal): void {
    if (this.opts.recordSignals) this.signals.push({ d, day: this.data.days[d], strategyId, symbol: s.symbol, action: s.action, reason: s.reason, tag: s.tag ?? null });
  }

  private checkKillSwitch(d: number): void {
    const ref = this.opts.backtestMaxDd;
    if (!ref) return;
    for (const inst of this.strategies) {
      const id = inst.def.id;
      const realized = this.state.trades.filter((t) => t.strategyId === id).reduce((a, t) => a + t.netPnl, 0);
      let open = 0;
      for (const p of this.state.positions) if (p.strategyId === id) open += p.qty * (this.price(p.symbol, d, "c") - p.entryPrice) - p.costsPaid;
      const pnl = realized + open;
      const rec = this.state.strategyPnl[id] ?? { peak: 0, ddPct: 0 };
      rec.peak = Math.max(rec.peak, pnl);
      rec.ddPct = r2(((rec.peak - pnl) / (this.state.capital + rec.peak)) * 100);
      this.state.strategyPnl[id] = rec;
      if (!this.state.paused.includes(id) && killSwitchTripped(this.cfg.risk, rec.ddPct, ref[id] ?? null)) {
        this.state.paused.push(id);
        this.log(this.data.days[d], "PAUSE", `Kill switch: drawdown ${rec.ddPct}% is over ${this.cfg.risk.killSwitchMultiple} × the backtest's ${ref[id]}%. New entries paused.`, id);
      }
    }
  }
}
