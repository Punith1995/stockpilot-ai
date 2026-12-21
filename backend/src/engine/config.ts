/**
 * Loads backend/config/engine.json, the single config file for the strategy engine.
 * Missing keys fall back to the defaults below, so a partial file still works.
 * Strategy parameters are merged over each strategy's own defaults (see strategies/index.ts).
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const costs = z.object({
  brokeragePct: z.number().min(0).default(0),
  brokerageMaxPerOrder: z.number().min(0).default(0), // 0 = no cap
  sttPct: z.number().min(0).default(0.1),
  exchangePct: z.number().min(0).default(0.00307),
  sebiPerCrore: z.number().min(0).default(10),
  ipftPerCrore: z.number().min(0).default(0.01),
  stampBuyPct: z.number().min(0).default(0.015),
  gstPct: z.number().min(0).default(18),
  dpPerSell: z.number().min(0).default(15.34),
  slippageBps: z.number().min(0).default(10),
}).passthrough();

const risk = z.object({
  riskPerTradePct: z.number().positive().max(10).default(1),
  defaultStopAtr: z.number().positive().default(2),
  maxPositionPct: z.number().positive().max(100).default(20),
  maxSectorPct: z.number().positive().max(100).default(25),
  maxOpenPositions: z.number().int().positive().max(200).default(10), // across all strategies, momentum holdings included
  regimeFilter: z.object({
    enabled: z.boolean().default(true),
    maPeriod: z.number().int().positive().default(200),
    exposureMultiplier: z.number().min(0).max(1).default(0.5), // 0 = no new positions while NIFTY 50 is below its average
  }).default({}),
});

const control = (capitalPct: number) => z.object({
  enabled: z.boolean().default(true),
  capitalPct: z.number().min(0).max(100).default(capitalPct), // share of capital when strategies run together
}).default({});


export const engineConfigSchema = z.object({
  capital: z.number().positive().default(1_000_000),
  costs: costs.default({}),
  risk: risk.default({}),
  backtest: z.object({
    years: z.number().positive().max(30).default(10),
    riskFreePct: z.number().min(0).default(6.5),
    oosFraction: z.number().min(0.1).max(0.6).default(0.3),
    walkForward: z.object({ trainYears: z.number().positive().default(3), testYears: z.number().positive().default(1) }).default({}),
  }).default({}),
  data: z.object({
    indexName: z.string().default("NIFTY 50"),
    historyYears: z.number().positive().max(25).default(11),
    suspectGapPct: z.number().positive().default(25),
    etfs: z.array(z.string()).default([]), // exempt from the sector cap (none of the three strategies trades ETFs)
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  }).default({}),
  scan: z.object({
    lookback: z.number().int().min(1).max(10).default(2), // a signal counts as fresh for this many completed daily candles
    historyYears: z.number().min(1.5).max(5).default(2.3), // daily history kept for the scan (momentum needs 13 months before the replay)
    holdWindowDays: z.number().int().min(60).max(600).default(250), // trading days replayed to know which trades are still open
  }).default({}),
  universes: z.object({ large: z.boolean().default(true), mid: z.boolean().default(true), small: z.boolean().default(true) }).default({}),
  strategyControl: z.object({
    "mfm-original": control(20),
    "swing-original": control(10),
    "ema-original": control(20),
    "mfm-improved": control(20),
    "swing-improved": control(10),
    "ema-improved": control(20),
  }).default({}),
  ranking: z.object({
    minPositions: z.number().int().min(1).default(100), // fewer closed trades than this is too little evidence to rank (spec: 100 where feasible)
    minYears: z.number().min(1).default(3),
    topCount: z.number().int().min(1).max(3).default(3),
  }).default({}),
  strategies: z.record(z.record(z.unknown())).default({}),
});

export type EngineConfig = z.infer<typeof engineConfigSchema>;
export type CostConfig = EngineConfig["costs"];
export type RiskConfig = EngineConfig["risk"];
export type StrategyId = keyof EngineConfig["strategyControl"];
export const STRATEGY_IDS: StrategyId[] = ["mfm-original", "swing-original", "ema-original", "mfm-improved", "swing-improved", "ema-improved"];

export const CONFIG_URL = new URL("../../config/engine.json", import.meta.url);

/** Reads and validates the config file. Keys starting with "_" are comments and ignored. */
export function loadEngineConfig(url: URL = CONFIG_URL): EngineConfig {
  let raw: unknown = {};
  try {
    raw = JSON.parse(readFileSync(url, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`engine.json is not valid JSON: ${(e as Error).message}`);
  }
  return engineConfigSchema.parse(stripComments(raw));
}

export function parseEngineConfig(raw: unknown): EngineConfig {
  return engineConfigSchema.parse(stripComments(raw));
}

function stripComments(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripComments);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith("_")).map(([k, x]) => [k, stripComments(x)]));
  }
  return v;
}

// ------------------------------------------------------------------ settings changed in the app

const n = (min: number, max: number) => z.number().min(min).max(max);

const ctlPatch = z.object({ enabled: z.boolean(), capitalPct: n(0, 100) }).partial().strict();

/** What the Settings page may change. Every field is optional; unknown keys are rejected. */
export const settingsPatchSchema = z.object({
  capital: n(10_000, 1e10),
  risk: z.object({
    riskPerTradePct: n(0.1, 5),
    maxPositionPct: n(1, 100),
    maxSectorPct: n(5, 100),
    maxOpenPositions: z.number().int().min(1).max(100),
    regimeFilter: z.object({ enabled: z.boolean(), maPeriod: z.number().int().min(20).max(300), exposureMultiplier: n(0, 1) }).partial().strict(),
  }).partial().strict(),
  costs: z.object({
    brokeragePct: n(0, 1), brokerageMaxPerOrder: n(0, 1000), sttPct: n(0, 1), exchangePct: n(0, 0.1), sebiPerCrore: n(0, 1000),
    ipftPerCrore: n(0, 100), stampBuyPct: n(0, 1), gstPct: n(0, 50), dpPerSell: n(0, 100), slippageBps: n(0, 200),
  }).partial().strict(),
  universes: z.object({ large: z.boolean(), mid: z.boolean(), small: z.boolean() }).partial().strict(),
  strategyControl: z.object({ "mfm-original": ctlPatch, "swing-original": ctlPatch, "ema-original": ctlPatch, "mfm-improved": ctlPatch, "swing-improved": ctlPatch, "ema-improved": ctlPatch }).partial().strict(),
  backtest: z.object({ riskFreePct: n(0, 20) }).partial().strict(),
}).partial().strict();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

/** Deep merge of plain objects (arrays and values replace). */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined) continue;
    const cur = out[k];
    out[k] = cur && typeof cur === "object" && !Array.isArray(cur) && v && typeof v === "object" && !Array.isArray(v) ? deepMerge(cur, v) : v;
  }
  return out as T;
}

/** Checks that need the whole config: at least one list and one strategy on, capital split at most 100%. */
export function checkSettings(cfg: EngineConfig): string | null {
  if (!cfg.universes.large && !cfg.universes.mid && !cfg.universes.small) return "Switch on at least one stock list.";
  const on = STRATEGY_IDS.filter((id) => cfg.strategyControl[id].enabled);
  if (!on.length) return "Switch on at least one strategy.";
  const total = on.reduce((a, id) => a + cfg.strategyControl[id].capitalPct, 0);
  if (total > 100.001) return `The capital split of the strategies that are on adds up to ${total}%; it must be 100% or less.`;
  if (on.some((id) => cfg.strategyControl[id].capitalPct <= 0)) return "A strategy that is on needs a capital share above 0%.";
  return null;
}
