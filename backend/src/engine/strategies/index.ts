/**
 * The strategy registry. Order here is the order shown in the app.
 * Parameters: each strategy's defaults, then engine.json "strategies.<id>", then edits made in the app.
 */
import type { EngineConfig } from "../config.js";
import type { ParamValue, Params, StrategyDef } from "../strategy.js";
import { emaTrendCross } from "./ema-trend-cross.js";
import { macdTrendPullback } from "./macd-trend-pullback.js";
import { dualMomentum, momentum30, qualityValue } from "./portfolio.js";
import { postEarningsDrift, rsi2Pullback, trendTemplate } from "./swing.js";
import { confluence, donchianBreakout, rsiAdxSupertrend, strongEmaMacd } from "./alert-strategies.js";

/**
 * 1 to 6 from the brief, 7 (EMA 9/21) and 8 (MACD pullback), then the app's earlier alert types:
 * 9 STRONG, 10 BUY ALL, 11 RSI + ADX + Supertrend, 12 Donchian breakout.
 */
export const STRATEGIES: StrategyDef[] = [
  momentum30, qualityValue, dualMomentum, trendTemplate, rsi2Pullback, postEarningsDrift, emaTrendCross, macdTrendPullback,
  strongEmaMacd, confluence, rsiAdxSupertrend, donchianBreakout,
].map((s) => s as unknown as StrategyDef);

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
