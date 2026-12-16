import { COLORS } from "./PriceChart";

/** Moving averages that can be drawn over the candles. */
export type Overlay = "ema9" | "ema20" | "ema21" | "ema50" | "sma9" | "sma21" | "sma20" | "sma50" | "sma150" | "sma200";

export const OVERLAYS: Record<Overlay, { label: string; color: string; width: 1 | 2 }> = {
  ema9: { label: "EMA 9", color: COLORS.gold, width: 1 }, ema20: { label: "EMA 20", color: COLORS.cyan, width: 1 }, ema21: { label: "EMA 21", color: COLORS.blue, width: 1 },
  ema50: { label: "EMA 50", color: COLORS.violet, width: 1 }, sma9: { label: "SMA 9", color: COLORS.gold, width: 2 }, sma21: { label: "SMA 21", color: COLORS.cyan, width: 2 }, sma20: { label: "SMA 20", color: COLORS.pale, width: 1 }, sma50: { label: "SMA 50", color: COLORS.blue, width: 2 },
  sma150: { label: "SMA 150", color: COLORS.violet, width: 2 }, sma200: { label: "SMA 200", color: COLORS.grey, width: 2 },
};
