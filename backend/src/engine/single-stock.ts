/**
 * Runs one swing strategy over one stock's history with the real Book, so the alert tabs and chart
 * markers use exactly the code the backtester and paper trader use.
 * Sizing does not matter here (capital is effectively unlimited); only the signal days are kept.
 */
import type { Candle } from "../domain/candles.js";
import { Book, newBookState } from "./book.js";
import type { EngineConfig } from "./config.js";
import { barsFromCandles } from "./data/bars.js";
import { buildDataset } from "./data/dataset.js";
import { buildUniverse } from "./data/reference.js";
import type { Params, StrategyDef } from "./strategy.js";
import type { ResultsCalendar, UniverseId } from "./types.js";

export interface StockEvents {
  entry: boolean[]; // aligned to the candles passed in
  exit: boolean[];
  reasons: Map<number, string>; // candle index → reason of the latest event on that candle
}

export function singleStockEvents(
  cfg: EngineConfig, def: StrategyDef, params: Params, symbol: string, candles: Candle[], indexCandles: Candle[],
  opts: { inUniverse: boolean; results?: ResultsCalendar | null; sector?: string | null },
): StockEvents {
  const n = candles.length;
  const empty: StockEvents = { entry: new Array(n).fill(false), exit: new Array(n).fill(false), reasons: new Map() };
  if (!opts.inUniverse || n === 0 || indexCandles.length === 0) return empty;

  const bars = barsFromCandles(symbol, candles);
  const index = barsFromCandles("NIFTY 50", indexCandles);
  const current: Partial<Record<UniverseId, string[]>> = {};
  for (const u of def.universes(params)) current[u] = [symbol];
  const data = buildDataset({
    bars: new Map([[symbol, bars]]), index, universe: buildUniverse(current),
    sectors: opts.sector ? new Map([[symbol, opts.sector]]) : new Map(), results: opts.results ?? null,
  });
  const runCfg: EngineConfig = { ...cfg, risk: { ...cfg.risk, maxSwingPositions: 1_000_000, maxPositionPct: 100, maxSectorPct: 100, riskPerTradePct: 1 } };
  const book = new Book(runCfg, data, [{ def, params }], newBookState("single", 1e12), { journalLimit: 0, recordSignals: true });
  book.run(1, data.days.length - 1);

  // candle index by IST day
  const candleIdx = new Map<number, number>();
  candles.forEach((c, k) => candleIdx.set(Math.floor((c.time + 19_800_000) / 86_400_000), k));

  const out = empty;
  for (const s of book.signals) {
    const k = candleIdx.get(s.day);
    if (k == null) continue;
    if (s.action === "BUY") out.entry[k] = true; else out.exit[k] = true;
    out.reasons.set(k, `${s.tag ? `${s.tag}: ` : ""}${s.reason}`);
  }
  for (const t of book.state.trades) {
    if (t.exitReason !== "stop" && t.exitReason !== "breakeven stop") continue;
    const k = candleIdx.get(t.exitDay);
    if (k == null) continue;
    out.exit[k] = true;
    out.reasons.set(k, t.exitReason === "stop" ? "stop hit" : "breakeven stop hit");
  }
  return out;
}
