import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { WatchlistView } from "../types";

export function useWatchlist() {
  return useQuery({ queryKey: ["watchlist"], queryFn: () => api<WatchlistView>("/engine/watchlist"), retry: false });
}

/** Adds the stock to today's watchlist, or removes it if it is already there. */
export function WatchButton({ symbol }: { symbol: string }) {
  const qc = useQueryClient();
  const wl = useWatchlist();
  const on = wl.data?.symbols.includes(symbol) ?? false;
  const toggle = useMutation({
    mutationFn: () => (on
      ? api(`/engine/watchlist/${encodeURIComponent(symbol)}`, { method: "DELETE" })
      : api("/engine/watchlist", { body: { symbol } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlist"] }),
  });
  return (
    <button type="button" onClick={() => toggle.mutate()} disabled={toggle.isPending || !wl.data} className="text-sm text-gold underline disabled:opacity-50">
      {on ? "Remove from watchlist" : "Add to watchlist"}
    </button>
  );
}
