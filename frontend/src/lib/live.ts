import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { LiveAlert, LiveBoard } from "../types";

/**
 * Live prices for the last scan. Asks once when the page opens, and again every minute only while the market is
 * open (9:15 to 15:30 IST, weekdays). Scans are never run here: they stay manual.
 */
export function useLive(enabled = true) {
  return useQuery({
    queryKey: ["live"],
    queryFn: () => api<LiveBoard>("/engine/live"),
    enabled,
    retry: false,
    refetchInterval: (q) => (q.state.data?.marketOpen ? 60_000 : false),
  });
}

/** The words shown next to a live price, and which way they lean. */
export function liveText(alert: LiveAlert, kind: "BUY" | "POSITION"): { text: string; tone: "up" | "down" | "gold" } {
  if (kind === "BUY") {
    if (alert === "AT_BUY") return { text: "At the buy level: can buy", tone: "up" };
    if (alert === "ABOVE_BUY") return { text: "Above the buy level: don't chase", tone: "gold" };
    if (alert === "STOP_HIT") return { text: "Below the stop: skip", tone: "down" };
    return { text: "Above a target: skip", tone: "gold" };
  }
  if (alert === "STOP_HIT") return { text: "Stop hit: sell at the next open", tone: "down" };
  return { text: alert === "TARGET_2" ? "Target 2 reached: sell" : "Target 1 reached: sell part", tone: "gold" };
}
