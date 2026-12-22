import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { fmt } from "./ui";

/** The live 1-hour EMA 9/21 cross, checked for the stocks of the last scan. Alerts only: nothing is bought or sold. */
export interface HourlyAlert { symbol: string; alert: "BUY" | "SELL"; ago: number | null; fast: number | null; slow: number | null; lastCandleTime: number | null }
export interface HourlyResult { asOf: string; note?: string; timeframe?: string; rule?: string; checked?: number; alerts?: HourlyAlert[]; failed?: string[] }

/** One check per finished scan: the key includes the scan's finish time, so a new scan replaces the old alerts. */
export function useHourlyAlerts(scanKey: string | null) {
  return useQuery({
    queryKey: ["hourly-alerts", scanKey],
    queryFn: () => api<HourlyResult>("/engine/hourly-alerts"),
    enabled: !!scanKey,
    staleTime: Infinity,
  });
}

export function HourlyAlerts({ scanKey }: { scanKey: string | null }) {
  const q = useHourlyAlerts(scanKey);
  if (!scanKey) return null;
  if (q.isPending) return <p className="mt-2 text-xs text-muted">Checking the 1-hour EMA 9/21 cross…</p>;
  if (q.isError) return <p className="mt-2 text-xs text-down">Could not check the 1-hour alerts: {(q.error as Error).message}</p>;
  const r = { checked: 0, alerts: [], failed: [], ...q.data };
  return (
    <div className="mt-3 rounded-lg border border-line p-3" aria-live="polite">
      <div className="text-sm font-medium">1-hour EMA 9/21 alerts</div>
      <p className="mt-0.5 text-xs text-muted">
        {r.note ?? `Checked ${r.checked} stocks at ${fmt.when(r.asOf)} IST. A BUY alert means the 9 EMA crossed above the 21 EMA on the latest or previous hourly candle.`}
      </p>
      {r.alerts.length === 0 ? (
        <p className="mt-2 text-xs text-muted">No 1-hour cross right now.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {r.alerts.map((a) => (
            <li key={a.symbol} className="flex items-center justify-between text-sm">
              <span className="font-medium">{a.symbol}</span>
              <span className={a.alert === "BUY" ? "text-gold" : "text-down"}>
                {a.alert === "BUY" ? "BUY alert" : "SHORT alert"} · {a.ago === 0 ? "latest candle" : "previous candle"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.failed.length > 0 && <p className="mt-2 text-xs text-muted">Could not check: {r.failed.join(", ")}</p>}
    </div>
  );
}
