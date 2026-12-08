import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";
import { Card, Empty, Pill, fmt, tone } from "../components/ui";
import { PaneChart, PriceChart, type Line, type Pane } from "../components/PriceChart";
import type { ChartData } from "../types";

const TFS = ["1D"];
const phone = () => typeof window !== "undefined" && window.innerWidth < 640;

export function Charts() {
  const [params, setParams] = useSearchParams();
  const symbol = (params.get("symbol") ?? "RELIANCE").toUpperCase();
  const tf = TFS.includes(params.get("tf") ?? "") ? (params.get("tf") as string) : "1D";
  const [draft, setDraft] = useState("");
  const [overlay, setOverlay] = useState({ donchian: false, supertrend: false });

  const data = useQuery({
    queryKey: ["chart-data", symbol, tf],
    queryFn: () => api<ChartData>(`/chart-data/${symbol}?timeframe=${tf}`),
    retry: false,
  });

  const d = data.data;
  const lines: Line[] = useMemo(() => d ? [
    { name: "EMA 9", color: "#f5b942", values: d.ema9 },
    { name: "EMA 21", color: "#3b6cf5", values: d.ema21 },
    ...(overlay.donchian ? [
      { name: "Donchian upper", color: "#22c58b", values: d.bands.donchianUpper },
      { name: "Donchian middle", color: "#8a94a6", values: d.bands.donchianMiddle },
      { name: "Donchian lower", color: "#ef4a5c", values: d.bands.donchianLower },
    ] : []),
    ...(overlay.supertrend ? [{ name: "Supertrend", color: "#e879f9", values: d.bands.supertrend }] : []),
  ] : [], [d, overlay]);
  const recentSignals = useMemo(() => d ? [...d.markers].sort((a, b) => b.time - a.time).slice(0, 12) : [], [d]);
  const macdPane: Pane[] = useMemo(() => d ? [
    { name: "Histogram", color: "", values: d.macdHist, kind: "hist" },
    { name: "MACD", color: "#3b6cf5", values: d.macd },
    { name: "Signal", color: "#f5b942", values: d.macdSignal },
  ] : [], [d]);
  const rsiPane: Pane[] = useMemo(() => d ? [
    { name: "RSI 14", color: "#b9a6ff", values: d.rsi14 },
    { name: "SMA 14", color: "#f5b942", values: d.rsiSma14 },
  ] : [], [d]);

  const last = d?.candles.at(-1);
  const prev = d?.candles.at(-2);
  const change = last && prev ? last.close - prev.close : null;
  const changePct = change !== null && prev ? (change / prev.close) * 100 : null;
  const latestIdx = d?.lastClosedIndex ?? -1;
  const uptrend = d && latestIdx >= 0 ? (d.ema9[latestIdx] ?? 0) > (d.ema21[latestIdx] ?? Infinity) && last!.close > (d.ema21[latestIdx] ?? Infinity) : false;

  const setSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const s = draft.trim().toUpperCase();
    if (s) setParams({ symbol: s, tf });
    setDraft("");
  };
  const setTf = (t: string) => setParams({ symbol, tf: t });

  const errMsg = data.error instanceof ApiError ? data.error.message : data.error ? (data.error as Error).message : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <form onSubmit={setSymbol} className="flex gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Stock (now ${symbol})`} aria-label="Stock symbol"
            className="w-56 rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
        </form>
        <div className="flex flex-wrap gap-1">
          {TFS.map((t) => (
            <button key={t} onClick={() => setTf(t)} aria-pressed={tf === t}
              className={`rounded-md px-3 py-1.5 text-xs ${tf === t ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{t}</button>
          ))}
        </div>
      </div>

      {errMsg && <Card><p className="text-sm text-down">{errMsg}</p></Card>}

      <Card title={
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-lg font-bold">{symbol}</span>
          {d?.group && <Pill tone="blue">{d.group} cap</Pill>}
          <span className="text-xs font-normal text-muted">{tf}</span>
          {last && <span className="text-sm font-semibold">{fmt.inr(last.close)} <span className={`text-xs ${tone(changePct)}`}>{fmt.pct(changePct)}</span></span>}
          {d && latestIdx >= 0 && <Pill tone={uptrend ? "up" : "muted"}>{uptrend ? "Uptrend" : "No uptrend"}</Pill>}
        </div>
      }>
        {data.isLoading ? <p className="py-20 text-center text-sm text-muted">Loading candles…</p> : !d ? <Empty>Pick a stock.</Empty> : (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#f5b942]" />EMA 9</span>
              <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-[#3b6cf5]" />EMA 21</span>
              <button onClick={() => setOverlay((o) => ({ ...o, donchian: !o.donchian }))} aria-pressed={overlay.donchian}
                className={`rounded-md border px-2 py-1 ${overlay.donchian ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line"}`}>Donchian bands</button>
              <button onClick={() => setOverlay((o) => ({ ...o, supertrend: !o.supertrend }))} aria-pressed={overlay.supertrend}
                className={`rounded-md border px-2 py-1 ${overlay.supertrend ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line"}`}>Supertrend</button>
            </div>
            <PriceChart candles={d.candles} lines={lines} markers={d.markers} height={phone() ? 300 : 420} />
            <p className="mt-2 text-xs text-muted">Signals: green arrow under the candle = BUY (name shown), red arrow over the candle = SELL (name shown). Covers the EMA trend and MACD pullback strategies, STRONG, BUY ALL, Supertrend and Donchian, on completed daily candles. Alerts only: nothing is ordered.</p>
            {d.tabNote && <p className="mt-2 text-xs text-amber">{d.tabNote}</p>}
            {recentSignals.length > 0 ? (
              <div className="mt-3 overflow-x-auto">
                <p className="mb-1 text-xs text-muted">Latest signals on this chart</p>
                <table className="w-full text-xs">
                  <tbody>
                    {recentSignals.map((m) => (
                      <tr key={`${m.time}-${m.label}`} className="border-t border-line">
                        <td className="py-1.5 text-muted">{fmt.time(m.time)}</td>
                        <td className={`py-1.5 font-semibold ${m.side === "buy" ? "text-up" : "text-down"}`}>{m.side === "buy" ? "BUY" : "SELL"}</td>
                        <td className="py-1.5">{m.label}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="mt-3 text-xs text-muted">No BUY or SELL signals on this chart yet.</p>}
            <div className="mt-4 mb-1 text-xs text-muted">MACD 12, 26, 9</div>
            <PaneChart candles={d.candles} panes={macdPane} height={phone() ? 120 : 150} />
            <div className="mt-4 mb-1 text-xs text-muted">RSI 14 and its SMA 14 (level 32 marked)</div>
            <PaneChart candles={d.candles} panes={rsiPane} levels={[32]} height={phone() ? 120 : 150} />
          </>
        )}
      </Card>
    </div>
  );
}
