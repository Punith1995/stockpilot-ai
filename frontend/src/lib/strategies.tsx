/** The six strategy configurations as the app shows them: short names, colours, the ranking. */
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Leaderboard, RankRow, ScanResponse, Strategy } from "../types";

export const SHORT: Record<string, string> = { "mfm-original": "MOM", "swing-original": "MOM-S", "ema-original": "CROSS", "mfm-improved": "MOM+", "swing-improved": "MOM-S+", "ema-improved": "TREND+" };
export const COLOR: Record<string, string> = { "mfm-original": "#6E9BF5", "swing-original": "#B49CF5", "ema-original": "#4FC3D9", "mfm-improved": "#9DB8F8", "swing-improved": "#D2C4FA", "ema-improved": "#9CE3F0" };
export const ORDER = ["mfm-original", "swing-original", "ema-original", "mfm-improved", "swing-improved", "ema-improved"];
export const HOLDING: Record<string, string> = { "mfm-original": "1 to 6 months", "swing-original": "2 to 10 trading days", "ema-original": "2 weeks to 3 months", "mfm-improved": "1 to 6 months", "swing-improved": "2 to 10 trading days", "ema-improved": "2 weeks to 3 months" };

export const useStrategies = () => useQuery({ queryKey: ["strategies"], queryFn: () => api<{ items: Strategy[]; note: string }>("/engine/strategies") });

const SCAN_CACHE = "stockpilot.scan.v1";

/** This browser's copy of a scan: fresh alerts, open trades and the stock rows; older history is left out to keep it small. */
function saveScan(r: NonNullable<ScanResponse["result"]>) {
  const slim = { ...r, signals: r.signals.filter((s) => s.fresh || s.barsAgo <= 20) };
  try { window.localStorage.setItem(SCAN_CACHE, JSON.stringify({ savedAt: new Date().toISOString(), result: slim })); }
  catch { try { window.localStorage.setItem(SCAN_CACHE, JSON.stringify({ savedAt: new Date().toISOString(), result: { ...slim, stocks: [], ranking: slim.ranking.slice(0, 25) } })); } catch { /* full: no copy */ } }
}

/**
 * The last scan: from the server, or, when the server has restarted since (the free Render plan restarts
 * it and puts it to sleep, and it keeps everything in memory), this browser's copy, marked with savedFrom.
 */
export const useScan = () => useQuery({
  queryKey: ["scan"],
  queryFn: async (): Promise<ScanResponse> => {
    const r = await api<ScanResponse>("/engine/scan");
    if (r.result) { saveScan(r.result); return r; }
    try {
      const t = window.localStorage.getItem(SCAN_CACHE);
      if (t) { const c = JSON.parse(t) as { savedAt: string; result: NonNullable<ScanResponse["result"]> }; return { ...r, result: c.result, savedFrom: c.savedAt }; }
    } catch { /* ignore */ }
    return r;
  },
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
  top: "Top ranked", ranked: "Ranked", unqualified: "UNQUALIFIED", "not-run": "Not run",
};

export function StrategyDot({ id, size = 8 }: { id: string; size?: number }) {
  return <span aria-hidden="true" className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: COLOR[id] ?? "#8B9BB4" }} />;
}
