/**
 * A book: one pot of capital shared by one or more strategies. The daily step is the same for
 * backtests and for today's signals, so the alerts come from exactly the code that is backtested.
 *
 * Timing (no look-ahead):
 *  1. Open of day d: orders made at the close of an earlier day fill at d's open (plus slippage).
 *     Sells go first, then portfolio rebalances, then swing entries.
 *  2. During day d: stops are checked before targets (the cautious order when both are touched).
 *     A gap through a stop fills at the open.
 *  3. Close of day d: equity is marked, time exits are queued, trailing stops are raised, and
 *     strategies generate signals using data up to d. Those fill at the next open.
 *
 * A book may hold several swing strategies (they share cash, position and sector limits) but at
 * most one portfolio strategy. When strategies run together each gets a share of the capital
 * (capitalShare); the open-position limit, the per-stock cap and the sector cap are book-wide,
 * so two strategies never hold the same stock at once.
 */
import type { EngineConfig } from "./config.js";
import { fillCosts, slipped } from "./costs.js";
import { sma } from "./indicators.js";
import { adjustWeights, regimeMultiplier, stopFor, swingQty } from "./risk.js";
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
  totals: { costs: number; slippage: number; traded: number };
  nextId: number;
}

/** capitalShare: this strategy's share of the book's capital (1 when it runs alone). */
export interface StrategyInstance { def: StrategyDef; params: Params; capitalShare?: number }

export interface BookOptions {
  journalLimit: number;
  recordSignals?: boolean;
  /** Prepared indicators by strategy id, to reuse across many runs on the same data (sensitivity, walk-forward). */
  preps?: Map<string, unknown>;
  holidays?: string[];
}

export interface SignalRecord { d: number; day: number; strategyId: string; symbol: string; action: "BUY" | "SELL" | "STOP"; reason: string; tag: string | null; signal: Signal; regime: number }

export function newBookState(id: string, capital: number): BookState {
  return {
    id, capital, cash: capital, positions: [], pending: [], trades: [], equity: [], journal: [],
    lastDay: null, totals: { costs: 0, slippage: 0, traded: 0 }, nextId: 1,
  };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Keeps the server answering during a long replay. Node runs one thing at a time: a scan or backtest that
 * never pauses leaves health checks and other requests waiting, and Render restarts a server whose health
 * check has failed for 60 seconds (losing the result). maybe() pauses for other work every ~40 ms of real
 * time, which is cheap on a fast machine and keeps a slow free-plan server responsive.
 */
export class Breather {
  private last = Date.now();
  constructor(private sliceMs = 40) {}
  async maybe(): Promise<void> {
    if (Date.now() - this.last < this.sliceMs) return;
    await new Promise<void>((r) => setImmediate(r));
    this.last = Date.now();
  }
}

const EST_COST_PCT = 0.2; // cash kept aside per buy for charges when sizing

export class Book {
  readonly signals: SignalRecord[] = [];
  readonly preps = new Map<string, unknown>();
  private indexMa: Float64Array;

  constructor(
    private cfg: EngineConfig,
    private data: Dataset,
    private strategies: StrategyInstance[],
    readonly state: BookState,
    private opts: BookOptions,
  ) {
    const portfolios = strategies.filter((s) => s.def.kind === "portfolio");
    if (portfolios.length > 1) throw new Error("A book can hold at most one portfolio strategy");
    for (const s of strategies) this.preps.set(s.def.id, opts.preps?.get(s.def.id) ?? s.def.prepare(data, s.params));
    this.indexMa = sma(data.index.c, cfg.risk.regimeFilter.maPeriod);
    this.slots = splitSlots(cfg.risk.maxOpenPositions, strategies.map((s) => ({ id: s.def.id, share: s.capitalShare ?? 1 })));
  }

  /** Position places per strategy: the open-position limit split by capital share, so no strategy crowds out the others. */
  private slots: Map<string, number>;
  slotsFor(strategyId: string): number { return this.slots.get(strategyId) ?? this.cfg.risk.maxOpenPositions; }

  /** Runs every calendar day in [fromD, toD]. */
  run(fromD: number, toD: number): void {
    for (let d = Math.max(fromD, 1); d <= toD; d++) this.step(d);
  }

  /** The same as run(), pausing now and then so the server can answer other requests. */
  async runAsync(fromD: number, toD: number, breather = new Breather()): Promise<void> {
    for (let d = Math.max(fromD, 1); d <= toD; d++) {
      this.step(d);
      await breather.maybe();
    }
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

  shareOf(strategyId: string): number {
    const inst = this.strategies.find((s) => s.def.id === strategyId);
    return Math.min(1, Math.max(0, inst?.capitalShare ?? 1));
  }

  /** ₹ a strategy holds, at day d's open. */
  investedBy(strategyId: string, d: number): number {
    let v = 0;
    for (const p of this.state.positions) if (p.strategyId === strategyId) { const px = this.price(p.symbol, d, "o"); v += p.qty * (Number.isFinite(px) ? px : p.entryPrice); }
    return v;
  }

  regime(d: number, def: StrategyDef, params: Params): number {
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
      initialStop: pos.initialStop != null ? r2(pos.initialStop) : null, target1: pos.target ? r2(pos.target.price) : null,
      target2: pos.target?.secondPrice != null ? r2(pos.target.secondPrice) : null, remainingQty: pos.qty - qty,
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

    // 3. swing entries (the open-position limit counts every strategy, momentum holdings included)
    let openCount = this.state.positions.length;
    for (const o of due.filter((x) => x.signal.action === "BUY" && x.signal.targetWeight == null)) {
      const sym = o.signal.symbol;
      const skip = (why: string) => this.log(day, "SKIP", `Entry skipped: ${why}`, o.strategyId, sym);
      if (this.state.positions.some((p) => p.symbol === sym)) { skip("already held in this book"); continue; }
      if (openCount >= this.cfg.risk.maxOpenPositions) { skip(`max ${this.cfg.risk.maxOpenPositions} open positions`); continue; }
      if (this.state.positions.filter((p) => p.strategyId === o.strategyId).length >= this.slotsFor(o.strategyId)) { skip(`this strategy's ${this.slotsFor(o.strategyId)} position places are full`); continue; }
      if (barToday(this.data, sym, d) < 0) { skip("no trading on the fill day"); continue; }
      const open = this.price(sym, d, "o");
      if (o.signal.maxEntryPrice != null && open > o.signal.maxEntryPrice) { skip(`opened at ${open.toFixed(2)}, above the limit ${o.signal.maxEntryPrice.toFixed(2)}`); continue; }
      const fillEst = slipped(this.cfg.costs, "BUY", open);
      const stop = stopFor(o.signal.stop, fillEst, this.cfg.risk.defaultStopAtr);
      if (stop == null || stop >= fillEst) { skip("stop is not below the entry price"); continue; }
      const sector = this.sectorOf(sym);
      const equityNow = this.equity(d, "o");
      const share = this.shareOf(o.strategyId);
      const size = swingQty(this.cfg.risk, {
        equity: equityNow, cash: this.state.cash, fill: fillEst, stop, regimeMultiplier: o.regime,
        sectorValue: this.sectorValue(sector, d), exemptFromSector: sector == null, estCostPct: EST_COST_PCT,
        ...(share < 1 ? { strategyCapital: equityNow * share, strategyInvested: this.investedBy(o.strategyId, d) } : {}),
      });
      if (size.qty <= 0) { skip(size.limitedBy ?? "size is zero"); continue; }
      const risk = fillEst - stop;
      const t = o.signal.target;
      const pos = this.buy(d, o.strategyId, sym, size.qty, open, {
        stop, initialStop: stop, riskPerShare: risk,
        target: t ? { price: fillEst + t.r * risk, fraction: t.fraction, breakeven: t.breakeven, done: false, secondPrice: t.secondR != null ? fillEst + t.secondR * risk : null } : null,
        maxHoldDays: o.signal.maxHoldDays ?? null, tag: o.signal.tag ?? null,
      }, o.signal.reason);
      if (!pos) { skip("not enough cash"); continue; }
      openCount++;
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
      const keepsSome = (targets.get(x.sym) ?? 0) > 0;
      this.sell(d, pos, -x.delta, x.px, keepsSome ? "rebalance: trimmed to the target weight" : reasons.get(x.sym) ?? "rebalance: no longer in the target list");
      this.log(day, "EXIT", `Rebalance: sold ${-x.delta} at ${x.px.toFixed(2)}`, strategyId, x.sym);
    }
    for (const x of plan.filter((p) => p.delta > 0)) {
      const isNew = !this.state.positions.some((p) => p.strategyId === strategyId && p.symbol === x.sym);
      if (isNew && this.state.positions.length >= this.cfg.risk.maxOpenPositions) { this.log(day, "SKIP", `Rebalance: max ${this.cfg.risk.maxOpenPositions} open positions`, strategyId, x.sym); continue; }
      if (isNew && this.state.positions.some((p) => p.symbol === x.sym)) { this.log(day, "SKIP", "Rebalance: already held by another strategy", strategyId, x.sym); continue; }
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
      if (t && t.done && t.secondPrice != null && pos.qty > 0 && b.h[i] >= t.secondPrice) {
        const px = b.o[i] > t.secondPrice ? b.o[i] : t.secondPrice;
        const qty = pos.qty;
        this.sell(d, pos, qty, px, "second target");
        this.log(day, "TARGET", `Second target reached: sold ${qty} at ${px.toFixed(2)}`, pos.strategyId, pos.symbol);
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

    const bookSymbols = new Set<string>([...this.state.positions.map((p) => p.symbol), ...this.state.pending.filter((o) => o.signal.action === "BUY").map((o) => o.signal.symbol)]);
    for (const inst of this.strategies) {
      const ctx: StrategyCtx = {
        d, day, data: this.data, params: inst.params, prep: this.preps.get(inst.def.id),
        positions: this.state.positions.filter((p) => p.strategyId === inst.def.id),
        bookSymbols, holidays: this.opts.holidays ?? [],
      };
      const regime = this.regime(d, inst.def, inst.params);
      if (!inst.def.isRebalanceDay(ctx)) {
        // portfolio strategies may still exit a holding between rebalances (e.g. a close below the 50-day SMA)
        if (inst.def.kind === "portfolio" && inst.def.dailyExits) this.queueSwing(d, inst, inst.def.dailyExits(ctx).filter((s) => s.action === "SELL"), regime, bookSymbols);
        continue;
      }
      const sigs = inst.def.generateSignals(ctx);
      if (inst.def.kind === "portfolio") this.queuePortfolio(d, inst, sigs, regime);
      else this.queueSwing(d, inst, sigs, regime, bookSymbols);
    }
  }

  private queuePortfolio(d: number, inst: StrategyInstance, sigs: Signal[], regime: number): void {
    const day = this.data.days[d];
    const id = inst.def.id;
    const weights = portfolioWeights(this.cfg, sigs, {
      share: this.shareOf(id),
      slots: Math.min(this.slotsFor(id), this.cfg.risk.maxOpenPositions - this.state.positions.filter((p) => p.strategyId !== id).length),
      held: new Set(this.state.positions.filter((p) => p.strategyId === id).map((p) => p.symbol)),
      takenByOthers: new Set(this.state.positions.filter((p) => p.strategyId !== id).map((p) => p.symbol)),
      regime,
    });
    const adj = adjustWeights(this.cfg.risk, weights, this.sectorOf, 1);
    for (const n of adj.notes) this.log(day, "INFO", `Sector cap: ${n}`, id);
    if (regime < 1) this.log(day, "INFO", `NIFTY 50 below its ${this.cfg.risk.regimeFilter.maPeriod}-day average: new holdings × ${regime}`, id);
    this.state.pending = this.state.pending.filter((o) => !(o.strategyId === inst.def.id && o.signal.targetWeight != null));
    const reasons = new Map(sigs.map((s) => [s.symbol, s.reason]));
    const bySym = new Map(sigs.map((s) => [s.symbol, s]));
    for (const [symbol, w] of adj.weights) {
      const src = bySym.get(symbol);
      const signal: Signal = { symbol, action: "BUY", reason: reasons.get(symbol) ?? "target", targetWeight: w, checks: src?.checks, score: src?.score };
      this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal });
      if (!this.state.positions.some((p) => p.strategyId === inst.def.id && p.symbol === symbol)) this.record(d, inst.def.id, signal, regime); // new holdings only
    }
    // holdings that are no longer targets are sold at the rebalance, with the strategy's reason
    for (const p of this.state.positions.filter((x) => x.strategyId === inst.def.id)) {
      if (adj.weights.has(p.symbol)) continue;
      const exit = sigs.find((x) => x.action === "SELL" && x.symbol === p.symbol);
      const signal: Signal = { symbol: p.symbol, action: "SELL", reason: exit?.reason ?? "no longer selected", targetWeight: 0, checks: exit?.checks };
      this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal });
      this.record(d, inst.def.id, signal, regime);
    }
    this.log(day, "SIGNAL", `Rebalance: ${adj.weights.size} targets`, inst.def.id);
  }

  private queueSwing(d: number, inst: StrategyInstance, sigs: Signal[], regime: number, bookSymbols: Set<string>): void {
    const day = this.data.days[d];
    for (const s of sigs) {
      if (s.action === "STOP") {
        const pos = this.state.positions.find((p) => p.strategyId === inst.def.id && p.symbol === s.symbol);
        if (pos && s.stopLevel != null && Number.isFinite(s.stopLevel) && (pos.stop == null || s.stopLevel > pos.stop)) pos.stop = s.stopLevel;
        continue;
      }
      if (s.action === "SELL") {
        const dup = this.state.pending.some((o) => o.strategyId === inst.def.id && o.signal.action === "SELL" && o.signal.symbol === s.symbol);
        if (dup) continue;
      } else {
        if (bookSymbols.has(s.symbol)) continue;
        bookSymbols.add(s.symbol);
      }
      this.state.pending.push({ strategyId: inst.def.id, signalD: d, signalDay: day, regime, signal: s });
      this.record(d, inst.def.id, s, regime);
      this.log(day, "SIGNAL", `${s.action}${s.tag ? ` (${s.tag})` : ""}: ${s.reason}`, inst.def.id, s.symbol);
    }
  }

  private record(d: number, strategyId: string, s: Signal, regime = 1): void {
    if (this.opts.recordSignals && s.action !== "STOP") this.signals.push({ d, day: this.data.days[d], strategyId, symbol: s.symbol, action: s.action, reason: s.reason, tag: s.tag ?? null, signal: s, regime });
  }

  /** Read access for the scan: indicator prep and the risk numbers it shows with each signal. */
  sectorExposure(sector: string | null, d: number): number { return this.sectorValue(sector, d); }
  equityAt(d: number): number { return this.equity(d, "c"); }
  sector(s: string): string | null { return this.sectorOf(s); }
}

/**
 * Splits the open-position limit between strategies by capital share (largest remainder, at least 1 each).
 * A strategy running alone gets the whole limit.
 */
export function splitSlots(max: number, list: { id: string; share: number }[]): Map<string, number> {
  if (list.length <= 1) return new Map(list.map((x) => [x.id, max]));
  const total = list.reduce((a, x) => a + Math.max(0, x.share), 0) || 1;
  const raw = list.map((x) => ({ id: x.id, v: (max * Math.max(0, x.share)) / total }));
  const out = new Map(raw.map((x) => [x.id, Math.max(1, Math.floor(x.v))]));
  let left = max - [...out.values()].reduce((a, v) => a + v, 0);
  for (const x of [...raw].sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)))) {
    if (left <= 0) break;
    out.set(x.id, out.get(x.id)! + 1);
    left--;
  }
  return out;
}

/**
 * Target weights for a portfolio strategy: equal weight among its picks (held names first, in rank
 * order), limited to the free position slots, scaled by its capital share, capped per stock, and
 * with new names (not already held) sized × the market-filter multiplier.
 */
export function portfolioWeights(
  cfg: EngineConfig, sigs: Signal[],
  x: { share: number; slots: number; held: ReadonlySet<string>; takenByOthers: ReadonlySet<string>; regime: number },
): Map<string, number> {
  const picks = sigs.filter((s) => s.action === "BUY" && s.targetWeight != null && !x.takenByOthers.has(s.symbol)).map((s) => s.symbol);
  const chosen = picks.slice(0, Math.max(0, x.slots));
  const out = new Map<string, number>();
  if (!chosen.length) return out;
  const w = Math.min(x.share / chosen.length, cfg.risk.maxPositionPct / 100);
  for (const s of chosen) out.set(s, x.held.has(s) ? w : w * x.regime);
  return out;
}
