/**
 * The strategy registry. Order here is the order shown in the app.
 * Parameters: each strategy's defaults, then engine.json "strategies.<id>", then edits made in the app.
 */
import type { EngineConfig } from "../config.js";
import type { ParamValue, Params, StrategyDef } from "../strategy.js";
import { multiFactorMomentumOriginal, multiFactorMomentumImproved } from "./momentum.js";
import { momentumSwingOriginal, momentumSwingImproved, emaDaily921 } from "./momentum-swing.js";
import { emaCross } from "./ema-cross.js";

/**
 * Every configuration the engine knows, originals included. The originals are kept as the rule
 * definitions the improved versions build on, and for their own tests; they are not run in the app.
 */
export const ALL_CONFIGURATIONS: StrategyDef[] = [
  multiFactorMomentumOriginal, momentumSwingOriginal, emaCross,
  multiFactorMomentumImproved, momentumSwingImproved, emaDaily921,
].map((s) => s as unknown as StrategyDef);

/**
 * The strategies the app runs, in the order shown: 1 multi-factor momentum (original), 2 multi-factor
 * momentum (improved), 3 momentum swing (improved). The EMA 9/21 1-hour alert is live only (hourly.ts). Each has its own
 * parameters, signals, backtests and switch.
 */
export const STRATEGIES: StrategyDef[] = [multiFactorMomentumOriginal, multiFactorMomentumImproved, momentumSwingImproved, emaDaily921].map((s) => s as unknown as StrategyDef);

export function registerStrategy(def: StrategyDef): void {
  if (STRATEGIES.some((s) => s.id === def.id)) throw new Error(`Strategy ${def.id} is already registered`);
  STRATEGIES.push(def);
}

export const strategyById = (id: string): StrategyDef | undefined => STRATEGIES.find((s) => s.id === id);

/**
 * Merges parameter layers over the defaults. Unknown keys and values of the wrong type are rejected,
 * so a typo in engine.json fails loudly instead of being ignored.
 */
export function mergeParams(def: StrategyDef, ...layers: (Record<string, unknown> | undefined)[]): Params {
  const out: Params = { ...def.defaults };
  for (const layer of layers) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (k.startsWith("_")) continue;
      if (!(k in def.defaults)) throw new Error(`${def.id}: unknown parameter "${k}"`);
      const want = typeof def.defaults[k];
      if (typeof v !== want) throw new Error(`${def.id}: "${k}" must be a ${want}`);
      if (want === "number" && !Number.isFinite(v)) throw new Error(`${def.id}: "${k}" must be a finite number`);
      const choices = def.choices?.[k];
      if (choices && !choices.includes(v as string)) throw new Error(`${def.id}: "${k}" must be one of ${choices.join(", ")}`);
      out[k] = v as ParamValue;
    }
  }
  return out;
}

export function configParams(cfg: EngineConfig, def: StrategyDef): Record<string, unknown> | undefined {
  return cfg.strategies[def.id];
}
