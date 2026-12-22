import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Empty, Figure, Panel, Select, fmt, tone } from "./ui";

interface Trade { entryTime: number; entryPrice: number; exitTime: number; exitPrice: number; returnPct: number; candles: number; openAtEnd: boolean }
interface HourlyBacktestResult {
  symbol: string; years: number; candles: number; from: number | null; to: number | null; trades: Trade[];
  winRatePct: number | null; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number; buyHoldReturnPct: number | null;
  avgWinPct: number | null; avgLossPct: number | null; note: string;
}

const when = (ms: number | null) => (ms == null ? "—" : fmt.when(new Date(ms).toISOString()));

/** Single-stock backtest of the 1-hour EMA 9/21 cross. Fetched from Kite for this request only; nothing is stored. */
export function HourlyBacktest() {
  const [draft, setDraft] = useState("");
  const [asked, setAsked] = useState<{ symbol: string; years: number } | null>(null);
  const [years, setYears] = useState("3");
  const q = useQuery({
    queryKey: ["hourly-backtest", asked],
    queryFn: () => api<HourlyBacktestResult>(`/engine/hourly-backtest?symbol=${encodeURIComponent(asked!.symbol)}&years=${asked!.years}`),
    enabled: !!asked,
    staleTime: Infinity,
  });
  const run = () => {
    const symbol = draft.trim().toUpperCase();
    if (symbol) setAsked({ symbol, years: Number(years) });
  };
  return (
    <Panel title="EMA 9/21 crossover, 1-hour: one stock" aside="Long only">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Stock symbol
          <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} placeholder="TCS" className="rounded-md border border-line bg-transparent px-3 py-2 text-sm text-fg" />
        </label>
        <Select label="Years of history" value={years} onChange={setYears}>
          {["1", "3", "5", "10"].map((y) => <option key={y} value={y}>{y} {y === "1" ? "year" : "years"}</option>)}
        </Select>
        <Button disabled={!draft.trim() || q.isFetching} onClick={run}>{q.isFetching ? "Running…" : "Test this stock"}</Button>
      </div>
      {q.isError && <p className="mt-3 text-sm text-down">{(q.error as Error).message}</p>}
      {q.data && (
        <div className="mt-4">
          <p className="text-xs text-muted">{q.data.symbol}: {q.data.candles} hourly candles, {when(q.data.from)} to {when(q.data.to)}. {q.data.note}</p>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label="Total return" value={fmt.pct(q.data.totalReturnPct, 1)} className={tone(q.data.totalReturnPct)} />
            <Figure label="Yearly return (CAGR)" value={fmt.pct(q.data.cagrPct, 1)} className={tone(q.data.cagrPct)} />
            <Figure label="Max drawdown" value={fmt.pct(q.data.maxDrawdownPct, 1)} className="text-down" />
            <Figure label="Buy and hold" value={fmt.pct(q.data.buyHoldReturnPct, 1)} className={tone(q.data.buyHoldReturnPct)} />
            <Figure label="Trades" value={String(q.data.trades.length)} />
            <Figure label="Win rate" value={q.data.winRatePct == null ? "—" : `${q.data.winRatePct}%`} />
            <Figure label="Average win" value={fmt.pct(q.data.avgWinPct, 2)} className="text-up" />
            <Figure label="Average loss" value={fmt.pct(q.data.avgLossPct, 2)} className="text-down" />
          </div>
          {!q.data.trades.length ? <Empty>No 9/21 crosses in this period.</Empty> : (
            <div className="-mx-4 mt-4 overflow-x-auto sm:-mx-5">
              <table className="narrow tnum w-full min-w-[640px] text-sm">
                <thead className="text-left text-xs text-muted"><tr>{["Buy (IST)", "Buy price", "Sell (IST)", "Sell price", "Return", "Hours held"].map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
                <tbody>{q.data.trades.slice().reverse().map((t) => (
                  <tr key={t.entryTime} className="border-t border-line">
                    <td className="whitespace-nowrap py-2 pl-4 pr-3 text-muted sm:pl-5">{when(t.entryTime)}</td>
                    <td className="px-3 py-2">{fmt.inr(t.entryPrice)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{when(t.exitTime)}{t.openAtEnd ? " (still open)" : ""}</td>
                    <td className="px-3 py-2">{fmt.inr(t.exitPrice)}</td>
                    <td className={`px-3 py-2 font-semibold ${tone(t.returnPct)}`}>{fmt.pct(t.returnPct, 2)}</td>
                    <td className="px-3 py-2 text-muted">{t.candles}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
