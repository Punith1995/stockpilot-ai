/** The three strategies as the app shows them: short names, colours, the ranking. */
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Leaderboard, RankRow, ScanResponse, Strategy } from "../types";

export const SHORT: Record<string, string> = { "multi-factor-momentum": "MOM", "momentum-swing": "MOM-S", "ema-pullback": "PULL" };
export const COLOR: Record<string, string> = { "multi-factor-momentum": "#6E9BF5", "momentum-swing": "#B49CF5", "ema-pullback": "#4FC3D9" };
export const ORDER = ["multi-factor-momentum", "momentum-swing", "ema-pullback"];
export const HOLDING: Record<string, string> = { "multi-factor-momentum": "1 to 6 months", "momentum-swing": "2 to 10 trading days", "ema-pullback": "1 week to 3 months" };

export const useStrategies = () => useQuery({ queryKey: ["strategies"], queryFn: () => api<{ items: Strategy[]; note: string }>("/engine/strategies") });

export const useScan = () => useQuery({
  queryKey: ["scan"],
  queryFn: () => api<ScanResponse>("/engine/scan"),
  refetchInterval: (q) => (q.state.data?.job?.status === "running" ? 2500 : false),
});

const CACHE = "stockpilot.leaderboard.v2";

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

export function rankOf(board: Leaderboard | null, id: string): RankRow | null {
  return board?.rows.find((r) => r.id === id) ?? null;
}

export const STATUS_TEXT: Record<RankRow["status"], string> = {
  top: "Top ranked", ranked: "Ranked", weak: "Weak out of sample", "too-few-trades": "Too few trades", "not-run": "Not run",
};

export function StrategyDot({ id, size = 8 }: { id: string; size?: number }) {
  return <span aria-hidden="true" className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: COLOR[id] ?? "#8B9BB4" }} />;
}
