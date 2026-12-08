import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { SHORT } from "../lib/strategies";
import { Chip, Empty, PageTitle, Panel, fmt, tone } from "../components/ui";
import { ErrorLine } from "../components/AdminNote";
import { SymbolSearch } from "../components/SymbolSearch";
import { COLORS, PaneChart, PriceChart, type Line, type Pane } from "../components/PriceChart";
import type { ChartData } from "../types";

type Overlay = "ema" | "supertrend" | "donchian";
const narrow = () => typeof window !== "undefined" && window.innerWidth < 640;

export function Charts() {
  const [params, setParams] = useSearchParams();
  const symbol = (params.get("symbol") ?? "RELIANCE").toUpperCase();
  const [on, setOn] = useState<Record<Overlay, boolean>>({ ema: true, supertrend: false, donchian: false });
  const [only, setOnly] = useState<string>("all");

  const q = useQuery({ queryKey: ["chart", symbol], queryFn: () => api<ChartData>(`/engine/chart/${encodeURIComponent(symbol)}`), retry: false, staleTime: 5 * 60_000 });
  const d = q.data;

  const lines: Line[] = useMemo(() => {
    if (!d) return [];
    const out: Line[] = [];
    if (on.ema) out.push({ name: "EMA 9", color: COLORS.gold, values: d.ema9, width: 1 }, { name: "EMA 21", color: COLORS.blue, values: d.ema21, width: 1 }, { name: "EMA 200", color: COLORS.grey, values: d.ema200, width: 2 });
    if (on.supertrend) {
      out.push({ name: "Supertrend up", color: COLORS.up, values: d.supertrend.map((v, i) => (d.supertrendDir[i] === 1 ? v : null)), width: 2 });
      out.push({ name: "Supertrend down", color: COLORS.down, values: d.supertrend.map((v, i) => (d.supertrendDir[i] === -1 ? v : null)), width: 2 });
    }
    if (on.donchian) out.push({ name: "20-day high", color: COLORS.violet, values: d.donchianUpper, width: 1, dashed: true }, { name: "20-day low", color: COLORS.violet, values: d.donchianLower, width: 1, dashed: true });
    return out;
  }, [d, on]);
  const markers = useMemo(() => (d ? d.markers.filter((m) => only === "all" || m.strategyId === only) : []), [d, only]);
  const macd: Pane[] = useMemo(() => (d ? [{ name: "Histogram", color: "", values: d.macdHist, kind: "hist" }, { name: "MACD", color: COLORS.blue, values: d.macd }, { name: "Signal", color: COLORS.gold, values: d.macdSignal }] : []), [d]);
  const rsi: Pane[] = useMemo(() => (d ? [{ name: "RSI 14", color: COLORS.violet, values: d.rsi14 }, { name: "SMA 14", color: COLORS.gold, values: d.rsiSma14 }] : []), [d]);
  const used = useMemo(() => (d ? [...new Set(d.markers.map((m) => m.strategyId))] : []), [d]);

  const last = d?.candles.at(-1), prev = d?.candles.at(-2);
  const chg = last && prev ? ((last.close - prev.close) / prev.close) * 100 : null;
  const recent = [...markers].sort((a, b) => b.time - a.time).slice(0, 10);

  return (
    <div>
      <PageTitle title="Charts">Daily candles with the strategies' buy and sell points marked.</PageTitle>
      <div className="mb-4"><SymbolSearch current={symbol} onPick={(s) => setParams({ symbol: s })} /></div>
      <ErrorLine error={q.error} />

      <Panel
        title={<span className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><span className="wide text-xl font-bold tracking-tight">{symbol}</span>
          {last && <span className="tnum text-sm font-normal">{fmt.inr(last.close)} <span className={tone(chg)}>{fmt.pct(chg)}</span></span>}</span>}
        aside={d && <span className="flex flex-wrap gap-2">{d.group && <span>{d.group === "large" ? "Large cap" : d.group === "mid" ? "Mid cap" : "Small cap"}</span>}{d.sector && <span>{d.sector}</span>}<Link to={`/stocks?symbol=${symbol}`} className="text-gold underline">Stock report</Link></span>}
      >
        {q.isLoading ? <p className="py-24 text-center text-sm text-muted">Loading candles…</p> : !d ? <Empty>Type an NSE symbol above. Charts need Kite to be connected.</Empty> : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
              {(["ema", "supertrend", "donchian"] as Overlay[]).map((k) => (
                <button key={k} type="button" aria-pressed={on[k]} onClick={() => setOn((o) => ({ ...o, [k]: !o[k] }))}
                  className={`rounded-chip border px-2.5 py-1 ${on[k] ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-muted"}`}>
                  {k === "ema" ? "EMA 9, 21, 200" : k === "supertrend" ? "Supertrend 10, 3" : "Donchian 20"}
                </button>
              ))}
              <select aria-label="Markers" value={only} onChange={(e) => setOnly(e.target.value)} className="rounded-chip border border-line bg-ink px-2 py-1">
                <option value="all">Markers: all strategies</option>
                {used.map((id) => <option key={id} value={id}>{SHORT[id] ?? id}: {d.names[id] ?? id}</option>)}
              </select>
            </div>
            <PriceChart candles={d.candles} lines={lines} markers={markers} height={narrow() ? 320 : 440} />
            <p className="mt-2 text-xs text-muted">
              Green arrows under a candle are buys and red arrows over it are sells, labelled by strategy.{" "}
              {d.markerSource === "scan" ? "Markers come from the last scan, so they match the Signals page." : "Run a scan to see the markers exactly as the Signals page shows them; these come from this stock alone."}
            </p>
            <div className="mt-5 grid gap-5 lg:grid-cols-2">
              <div><div className="mb-1 text-xs text-muted">MACD 12, 26, 9</div><PaneChart candles={d.candles} panes={macd} height={narrow() ? 110 : 140} /></div>
              <div><div className="mb-1 text-xs text-muted">RSI 14 with its 14-day average, lines at 30, 50 and 70</div><PaneChart candles={d.candles} panes={rsi} levels={[30, 50, 70]} height={narrow() ? 110 : 140} /></div>
            </div>
          </>
        )}
      </Panel>

      {d && (
        <Panel title="Signals on this chart" className="mt-4" aside={<span>Short names: {Object.entries(SHORT).filter(([id]) => used.includes(id)).map(([id, s]) => `${s} ${d.names[id] ?? id}`).join("; ")}</span>}>
          {!recent.length ? <Empty>No buy or sell signals in these 300 days.</Empty> : (
            <ul className="divide-y divide-line text-sm">
              {recent.map((m, k) => (
                <li key={`${m.time}-${m.strategyId}-${k}`} className="flex items-start gap-3 py-2">
                  <span className="tnum w-14 shrink-0 text-muted">{fmt.date(m.day)}</span>
                  <Chip tone={m.action === "BUY" ? "buy" : "sell"}>{m.action === "BUY" ? "Buy" : "Sell"}</Chip>
                  <span className="min-w-0"><span className="font-semibold">{d.names[m.strategyId] ?? m.strategyId}</span>{m.reason && <span className="text-muted">: {m.reason}</span>}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  );
}
