/**
 * Cost model for Indian equity delivery trades. Every rate comes from engine.json (costs section);
 * nothing is hard-coded here. Slippage is applied to the fill price, and the rupee amount is
 * reported separately so the cost drag can include it.
 */
import type { CostConfig } from "./config.js";

export interface FillCosts {
  brokerage: number; stt: number; exchange: number; sebi: number; ipft: number; stamp: number; gst: number; dp: number;
  total: number;
}

const CRORE = 1e7;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Charges for one executed order of `value` rupees on the buy or sell side. */
export function fillCosts(cfg: CostConfig, side: "BUY" | "SELL", value: number): FillCosts {
  const pct = (p: number) => (p / 100) * value;
  let brokerage = pct(cfg.brokeragePct);
  if (cfg.brokerageMaxPerOrder > 0) brokerage = Math.min(brokerage, cfg.brokerageMaxPerOrder);
  const stt = pct(cfg.sttPct);
  const exchange = pct(cfg.exchangePct);
  const sebi = (cfg.sebiPerCrore * value) / CRORE;
  const ipft = (cfg.ipftPerCrore * value) / CRORE;
  const stamp = side === "BUY" ? pct(cfg.stampBuyPct) : 0;
  const gst = (cfg.gstPct / 100) * (brokerage + exchange + sebi + ipft);
  const dp = side === "SELL" ? cfg.dpPerSell : 0; // per stock sold, already includes GST
  const parts = { brokerage: r2(brokerage), stt: r2(stt), exchange: r2(exchange), sebi: r2(sebi), ipft: r2(ipft), stamp: r2(stamp), gst: r2(gst), dp: r2(dp) };
  return { ...parts, total: r2(brokerage + stt + exchange + sebi + ipft + stamp + gst + dp) };
}

/** Fill price after slippage: buys pay more, sells receive less. */
export function slipped(cfg: CostConfig, side: "BUY" | "SELL", price: number): number {
  const s = cfg.slippageBps / 10_000;
  return side === "BUY" ? price * (1 + s) : price * (1 - s);
}
