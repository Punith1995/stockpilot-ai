import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Empty, fmt } from "./ui";
import { ErrorLine } from "./AdminNote";
import { PriceChart, candleDate, type Line } from "./PriceChart";
import { OVERLAYS } from "./overlays";
import type { Candle, ChartMarker } from "../types";

interface HourlyChartData {
  symbol: string; days: number; rule: string; candles: Candle[]; ema9: (number | null)[]; ema21: (number | null)[];
  markers: { time: number; action: "BUY" | "SELL"; strategyId: string; reason: string }[];
}

const narrow = () => typeof window !== "undefined" && window.innerWidth < 640;

/**
 * 1-hour candles with EMA 9 and EMA 21 and the BUY/SELL crosses, from the same rule as the 1-hour alerts.
 * Used on the Charts page (1 hour) and under the one-stock backtest, so both show the same signals.
 */
export function HourlyChart({ symbol, days = 60 }: { symbol: string; days?: number }) {
  const q = useQuery({
    queryKey: ["hourly-chart", symbol, days],
    queryFn: () => api<HourlyChartData>(`/engine/hourly-chart/${encodeURIComponent(symbol)}?days=${days}`),
    enabled: !!symbol,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const d = q.data;
  const lines: Line[] = useMemo(() => (d ? [
    { name: OVERLAYS.ema9.label, color: OVERLAYS.ema9.color, width: 1, values: d.ema9 },
    { name: OVERLAYS.ema21.label, color: OVERLAYS.ema21.color, width: 1, values: d.ema21 },
  ] : []), [d]);
  const markers: ChartMarker[] = useMemo(() => (d ? d.markers.map((m) => ({ time: m.time, day: candleDate(m.time), strategyId: m.strategyId, action: m.action, reason: m.reason })) : []), [d]);
  const recent = [...markers].sort((a, b) => b.time - a.time).slice(0, 10);

  if (q.isLoading) return <p className="py-24 text-center text-sm text-muted">Loading hourly candles…</p>;
  if (q.error) return <ErrorLine error={q.error} />;
  if (!d) return <Empty>Type an NSE symbol above. Hourly charts need Kite to be connected.</Empty>;
  return (
    <>
      <PriceChart candles={d.candles} lines={lines} markers={markers} height={narrow() ? 320 : 460} />
      <p className="mt-2 text-xs text-muted">
        Hourly candles, last {d.days} days, closed candles only. Green arrows are BUY crosses (EMA 9 above EMA 21) and red arrows SELL crosses (EMA 9 below EMA 21).
      </p>
      <div className="mt-3 text-sm">
        {!recent.length ? <Empty>No EMA 9/21 crosses in this period.</Empty> : (
          <ul className="divide-y divide-line">
            {recent.map((m, k) => (
              <li key={`${m.time}-${k}`} className="flex items-start gap-3 py-2">
                <span className="tnum w-36 shrink-0 text-muted">{fmt.when(new Date(m.time).toISOString())} IST</span>
                <span className={m.action === "BUY" ? "text-up" : "text-down"}>{m.action === "BUY" ? "BUY" : "SELL"}</span>
                <span className="text-muted">{m.reason}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
