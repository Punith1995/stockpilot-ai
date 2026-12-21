import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { ORDER, SHORT } from "../lib/strategies";
import { ErrorLine } from "../components/AdminNote";
import { useWatchlist } from "../components/WatchButton";
import { Empty, PageTitle, Panel, fmt, tone } from "../components/ui";
import type { StrategyStatus } from "../types";

const STATUS_LABEL: Record<Exclude<StrategyStatus, "no">, { text: string; cls: string }> = {
  BUY: { text: "Buy", cls: "text-up" },
  WATCH: { text: "Watch", cls: "text-gold" },
  HOLD: { text: "Hold", cls: "text-muted" },
};

/** Stocks you are following today: live prices every minute, and strategy results from the last scan. */
export function Watchlist() {
  const qc = useQueryClient();
  const wl = useWatchlist();
  const symbols = wl.data?.symbols ?? [];
  const live = useLive(symbols);
  const remove = useMutation({
    mutationFn: (s: string) => api(`/engine/watchlist/${encodeURIComponent(s)}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["watchlist"] }),
  });
  const rowFor = Object.fromEntries((wl.data?.rows ?? []).map((r) => [r.symbol, r]));

  return (
    <div>
      <PageTitle title="Watchlist">Stocks you are following today. Prices update every minute. The list clears at the start of each trading day and when the server restarts.</PageTitle>
      <ErrorLine error={wl.error ?? remove.error} />
      {!symbols.length ? (
        <Empty>Nothing here yet. Open a stock on the Charts or Stocks page and press Add to watchlist.</Empty>
      ) : (
        <Panel title="Today" aside={wl.data?.scannedAt ? `Strategies from the scan at ${fmt.when(wl.data.scannedAt)} IST` : "Run a scan to see strategy results"}>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>{["Stock", "Live", "Change", "Trend", ...ORDER.map((id) => SHORT[id]), ""].map((h, k) => <th key={k} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr>
              </thead>
              <tbody>
                {symbols.map((sym) => {
                  const p = live.data?.prices[sym];
                  const row = rowFor[sym];
                  return (
                    <tr key={sym} className="border-t border-line">
                      <td className="py-2 pl-4 pr-3 sm:pl-5"><Link to={`/charts?symbol=${sym}`} className="font-semibold hover:text-gold">{sym}</Link></td>
                      <td className="px-3 py-2 tnum font-semibold">{p ? fmt.inr(p.last) : "—"}</td>
                      <td className={`px-3 py-2 tnum ${tone(p?.changePct ?? null)}`}>{p ? fmt.pct(p.changePct) : "—"}</td>
                      <td className="px-3 py-2">{row?.trend ?? "—"}</td>
                      {ORDER.map((id) => {
                        const st = row?.strategies.find((x) => x.strategyId === id);
                        if (!st) return <td key={id} className="px-3 py-2 text-xs text-dim">—</td>;
                        if (st.status === "no") return <td key={id} className="px-3 py-2 text-xs text-dim">{st.passed}/{st.total}</td>;
                        return <td key={id} className={`px-3 py-2 text-xs font-semibold ${STATUS_LABEL[st.status].cls}`}>{STATUS_LABEL[st.status].text}</td>;
                      })}
                      <td className="px-3 py-2"><button type="button" onClick={() => remove.mutate(sym)} className="text-xs text-muted underline hover:text-gold">Remove</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}
