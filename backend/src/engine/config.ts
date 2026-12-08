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
  maxSwingPositions: z.number().int().positive().default(10),
  regimeFilter: z.object({
    enabled: z.boolean().default(true),
    maPeriod: z.number().int().positive().default(200),
    exposureMultiplier: z.number().min(0).max(1).default(0.5),
  }).default({}),
});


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
    etfs: z.array(z.string()).default(["NIFTYBEES", "GOLDBEES", "BANKBEES", "JUNIORBEES"]),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  }).default({}),
  scan: z.object({
    lookback: z.number().int().min(1).max(10).default(2), // a signal counts as new for this many daily candles
    historyYears: z.number().min(1.2).max(5).default(1.6), // daily history kept for the scan (indicators need about 300 bars)
    holdWindowDays: z.number().int().min(60).max(600).default(260), // days replayed to know which trades are still open
  }).default({}),
  ranking: z.object({
    minPositions: z.number().int().min(1).default(20), // fewer closed trades than this is too little evidence to rank
    minYears: z.number().min(1).default(3),
    topCount: z.number().int().min(1).max(12).default(3),
  }).default({}),
  strategies: z.record(z.record(z.unknown())).default({}),
});

export type EngineConfig = z.infer<typeof engineConfigSchema>;
export type CostConfig = EngineConfig["costs"];
export type RiskConfig = EngineConfig["risk"];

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
