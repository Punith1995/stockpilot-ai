import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { fmt } from "./ui";

/** The live 1-hour EMA 9/21 cross, checked for the stocks of the last scan. Alerts only: nothing is bought or sold. */
export interface HourlyLevels { entry: number; stop: number; stopPct: number; target1: number; target2: number }
export interface HourlyAlert { symbol: string; alert: "BUY" | "SELL"; ago: number | null; fast: number | null; slow: number | null; lastCandleTime: number | null; levels: HourlyLevels | null }
export interface HourlyResult { asOf: string; note?: string; timeframe?: string; rule?: string; checked?: number; alerts?: HourlyAlert[]; failed?: string[] }

/** One check per finished scan: the key includes the scan's finish time, so a new scan replaces the old alerts. */
/** NSE trading hours, 9:15 to 15:30 IST on weekdays. */
export function inMarketHours(ms: number): boolean {
  const ist = new Date(ms + 19_800_000);
  const day = ist.getUTCDay(), minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && minute >= 555 && minute <= 930;
}

const REFRESH_MS = 5 * 60_000;

/** The 1-hour alerts load without a rescan, and refresh every 5 minutes while the market is open. */
export function useHourlyAlerts(scanKey: string | null) {
  return useQuery({
    queryKey: ["hourly-alerts", scanKey],
    queryFn: () => api<HourlyResult>("/engine/hourly-alerts"),
    enabled: !!scanKey,
    staleTime: REFRESH_MS,
    refetchInterval: () => (inMarketHours(Date.now()) ? REFRESH_MS : false),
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
            <li key={a.symbol} className="text-sm">
              <div className="flex items-center justify-between">
                <span className="font-medium">{a.symbol}</span>
                <span className={a.alert === "BUY" ? "text-gold" : "text-down"}>
                  {a.alert === "BUY" ? "BUY alert" : "SELL alert"} · {a.ago === 0 ? "latest candle" : "previous candle"}
                </span>
              </div>
              {a.levels && (
                <p className="tnum mt-0.5 text-xs text-muted">
                  Entry about ₹{fmt.inr(a.levels.entry, 2)} · <span className="text-down">Stop ₹{fmt.inr(a.levels.stop, 2)} (−{fmt.n(a.levels.stopPct, 1)}%)</span> · <span className="text-up">Target 1 ₹{fmt.inr(a.levels.target1, 2)}</span> · <span className="text-up">Target 2 ₹{fmt.inr(a.levels.target2, 2)}</span>
                  {a.levels.stopPct > 6 && <span className="text-down"> · stop wider than the daily 6% limit</span>}
                  <span className="block">Sell half at target 1, the rest at target 2. Levels are from the last closed hourly candle.</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {r.failed.length > 0 && <p className="mt-2 text-xs text-muted">Could not check: {r.failed.join(", ")}</p>}
    </div>
  );
}
