/** Short names for chart markers, and the strategy ranking as the app uses it. */
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Leaderboard, RankRow } from "../types";

export const SHORT: Record<string, string> = {
  "momentum-30": "MOM", "quality-value": "QV", "dual-momentum": "DUAL", "trend-template": "TREND", "rsi2-pullback": "RSI2",
  "post-earnings-drift": "EARN", "ema-trend-cross": "EMA", "macd-trend-pullback": "MACD", "strong-ema-macd": "STRONG",
  confluence: "ALL", "rsi-adx-supertrend": "SUPER", "donchian-breakout": "DONCH",
};

const CACHE = "stockpilot.leaderboard";

/** The latest ranking: from the server, or this browser's copy when the server has restarted since. */
export function useLeaderboard() {
  return useQuery({
    queryKey: ["leaderboard"],
    queryFn: async () => {
      const r = await api<{ result: Leaderboard | null }>("/engine/leaderboard");
      if (r.result) { try { window.localStorage.setItem(CACHE, JSON.stringify(r.result)); } catch { /* ignore */ } return { board: r.result, cached: false }; }
      try { const t = window.localStorage.getItem(CACHE); if (t) return { board: JSON.parse(t) as Leaderboard, cached: true }; } catch { /* ignore */ }
      return { board: null, cached: false };
    },
  });
}

/** Sort key: top-ranked strategies first, then other ranked ones, then unranked. */
export function rankOf(board: Leaderboard | null, id: string): RankRow | null {
  return board?.rows.find((r) => r.id === id) ?? null;
}
export function rankSortKey(row: RankRow | null): number {
  if (!row || row.rank == null) return 1000;
  return (row.status === "top" ? 0 : row.status === "ranked" ? 100 : 200) + row.rank;
}

export const STATUS_TEXT: Record<RankRow["status"], string> = {
  top: "Top ranked", ranked: "Ranked", weak: "Weak", "too-few-trades": "Too few trades", "not-run": "Not run",
};
