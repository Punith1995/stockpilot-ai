/** Helpers shared by several strategies. */
import type { Dataset } from "../types.js";
import { ema, sma } from "../indicators.js";

/** NIFTY 50 above its moving average, per calendar day. kind "ema" or "sma". */
export function indexAboveMa(data: Dataset, period: number, kind: "ema" | "sma"): Uint8Array {
  const ma = kind === "ema" ? ema(data.index.c, period) : sma(data.index.c, period);
  const out = new Uint8Array(data.days.length);
  for (let d = 0; d < data.days.length; d++) {
    const i = data.indexLast[d];
    out[d] = i >= 0 && data.index.c[i] > ma[i] ? 1 : 0;
  }
  return out;
}

export const fmt = (v: number, dp = 2) => (Number.isFinite(v) ? v.toFixed(dp) : "—");
