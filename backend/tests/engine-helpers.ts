/** Test helpers for the engine: synthetic bars, datasets and a scripted strategy. */
import { parseEngineConfig, type EngineConfig } from "../src/engine/config.js";
import { emptyBars } from "../src/engine/data/bars.js";
import { buildDataset } from "../src/engine/data/dataset.js";
import { buildUniverse } from "../src/engine/data/reference.js";
import type { Params, StrategyCtx, StrategyDef } from "../src/engine/strategy.js";
import type { Bars, Dataset, FundamentalsTable, ResultsCalendar, Signal, UniverseId } from "../src/engine/types.js";

export const DAY0 = 20_000; // an IST day number (2024-10-04); weekends are ignored in synthetic data

/** Bars from rows of [open, high, low, close, volume]. Days are consecutive from DAY0. */
export function bars(symbol: string, rows: [number, number, number, number, number][], start = DAY0): Bars {
  const b = emptyBars(symbol, rows.length);
  rows.forEach(([o, h, l, c, v], i) => { b.day[i] = start + i; b.o[i] = o; b.h[i] = h; b.l[i] = l; b.c[i] = c; b.v[i] = v; });
  return b;
}

/** Bars from closes: open = previous close, high/low ± spread. */
export function barsFromCloses(symbol: string, closes: number[], volumes?: number[], spread = 0.5, start = DAY0): Bars {
  return bars(symbol, closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    return [o, Math.max(o, c) + spread, Math.min(o, c) - spread, c, volumes?.[i] ?? 1000];
  }), start);
}

export function flatIndex(n: number, start = DAY0, rising = true): Bars {
  return barsFromCloses("NIFTY 50", Array.from({ length: n }, (_, i) => 10_000 + (rising ? i * 5 : -i * 5)), undefined, 10, start);
}

export function dataset(stocks: Bars[], opts: { index?: Bars; members?: Partial<Record<UniverseId, string[]>>; sectors?: Record<string, string>; etfs?: string[]; results?: ResultsCalendar | null; fundamentals?: FundamentalsTable | null } = {}): Dataset {
  const n = Math.max(...stocks.map((b) => b.length));
  const index = opts.index ?? flatIndex(n);
  const all = stocks.map((b) => b.symbol);
  return buildDataset({
    bars: new Map(stocks.map((b) => [b.symbol, b])),
    index,
    universe: buildUniverse(opts.members ?? { large: all, nifty50: all, nifty200: all, nifty500: all }),
    sectors: new Map(Object.entries(opts.sectors ?? {})),
    etfs: opts.etfs ?? [],
    results: opts.results ?? null,
    fundamentals: opts.fundamentals ?? null,
  });
}

export function testConfig(over: Record<string, unknown> = {}): EngineConfig {
  return parseEngineConfig({ costs: { slippageBps: 0 }, risk: { regimeFilter: { enabled: false } }, ...over });
}

/** A strategy that emits pre-set signals on given calendar indexes. */
export function scripted(id: string, script: Record<number, Signal[]>, kind: "swing" | "portfolio" = "swing", extra: Partial<StrategyDef> = {}): StrategyDef {
  return {
    id, name: id, summary: "test", kind, rebalance: "daily", defaults: {} as Params, scenarios: [], requires: {},
    universes: () => ["selected"], usesRegimeFilter: () => false, prepare: () => null,
    isRebalanceDay: (ctx: StrategyCtx) => kind === "swing" || ctx.d in script,
    generateSignals: (ctx: StrategyCtx) => script[ctx.d] ?? [],
    ...extra,
  };
}
