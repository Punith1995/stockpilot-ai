import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { ORDER, SHORT, StrategyDot } from "../lib/strategies";
import { Chip, Empty, Panel, Seg, Select, fmt, tone } from "./ui";
import { ErrorLine } from "./AdminNote";
import { WatchButton } from "./WatchButton";
import { COLORS, PaneChart, PriceChart, type Line, type Pane, type PriceLevel } from "./PriceChart";
import { OVERLAYS, type Overlay } from "./overlays";
import { HourlyChart } from "./HourlyChart";
import type { LogicalRange } from "lightweight-charts";
import type { ChartData } from "../types";

export type Tf = "1D" | "1W" | "1H";
type PaneKey = "rsi" | "macd" | "adx" | "atr";

const PANES: Record<PaneKey, string> = { rsi: "RSI 14", macd: "MACD", adx: "ADX 14", atr: "ATR 14" };

/** The indicators each strategy trades on, shown by default when it is selected. */
const DEFAULTS: Record<string, { overlays: Overlay[]; panes: PaneKey[] }> = {
  all: { overlays: ["ema9", "ema21", "sma50", "sma200"], panes: ["rsi", "macd"] },
  "mfm-original": { overlays: ["sma50", "sma200"], panes: ["rsi"] },
  "mfm-improved": { overlays: ["sma50", "sma200"], panes: ["rsi"] },
  "swing-improved": { overlays: ["ema20", "ema50"], panes: ["rsi"] },
  "ema-daily-9-21": { overlays: ["ema9", "ema21"], panes: ["rsi"] },
};
const narrow = () => typeof window !== "undefined" && window.innerWidth < 640;

/**
 * One stock's chart, the same on the Charts, Stocks and Backtest pages: daily, weekly or 1-hour candles, the
 * indicators (each with an on/off button), the buy and sell points from the same rules as the alerts, and the
 * signals list. Strategy and timeframe are controlled by the parent when it passes onStrategy/onTf, otherwise kept here.
 */
export function StockChart({ symbol, strategy: strategyProp, tf: tfProp, onStrategy, onTf }: {
  symbol: string; strategy?: string; tf?: Tf; onStrategy?: (v: string) => void; onTf?: (v: Tf) => void;
}) {
  const [ls, setLs] = useState(strategyProp ?? "all");
  const [lt, setLt] = useState<Tf>(tfProp ?? "1D");
  useEffect(() => { if (strategyProp) setLs(strategyProp); }, [strategyProp]);
  useEffect(() => { if (tfProp) setLt(tfProp); }, [tfProp]);
  const strategy = onStrategy && strategyProp ? strategyProp : ls;
  const tf: Tf = onTf && tfProp ? tfProp : lt;
  const setStrategy = onStrategy ?? setLs;
  const setTf = onTf ?? setLt;

  const [overlays, setOverlays] = useState<Overlay[]>(DEFAULTS[strategy]?.overlays ?? DEFAULTS.all.overlays);
  const [panes, setPanes] = useState<PaneKey[]>(DEFAULTS[strategy]?.panes ?? DEFAULTS.all.panes);
  const [range, setRange] = useState<LogicalRange | null>(null);
  useEffect(() => { const d = DEFAULTS[strategy] ?? DEFAULTS.all; setOverlays(d.overlays); setPanes(d.panes); }, [strategy]);

  const q = useQuery({ queryKey: ["chart", symbol, tf], queryFn: () => api<ChartData>(`/engine/chart/${encodeURIComponent(symbol)}?tf=${tf}`), enabled: tf !== "1H", retry: false, staleTime: 5 * 60_000 });
  const d = q.data;

  const lines: Line[] = useMemo(() => (d ? overlays.map((k) => ({ name: OVERLAYS[k].label, color: OVERLAYS[k].color, width: OVERLAYS[k].width, values: d[k] })) : []), [d, overlays]);
  const markers = useMemo(() => (d ? d.markers.filter((m) => strategy === "all" || m.strategyId === strategy) : []), [d, strategy]);
  const levels: PriceLevel[] = useMemo(() => {
    if (!d) return [];
    const lv = d.levels.filter((l) => strategy === "all" || l.strategyId === strategy);
    return lv.flatMap((l) => {
      const tag = strategy === "all" ? `${SHORT[l.strategyId]} ` : "";
      return [
        { price: l.entry, color: COLORS.pale, title: `${tag}entry`, dashed: true },
        ...(l.stop != null ? [{ price: l.stop, color: COLORS.down, title: `${tag}stop` }] : []),
        ...(l.target1 != null ? [{ price: l.target1, color: COLORS.up, title: `${tag}target 1`, dashed: true }] : []),
        ...(l.target2 != null ? [{ price: l.target2, color: COLORS.up, title: `${tag}target 2`, dashed: true }] : []),
      ];
    });
  }, [d, strategy]);
  const paneData: Record<PaneKey, { panes: Pane[]; levels?: number[] }> = useMemo(() => (d ? {
    rsi: { panes: [{ name: "RSI 14", color: COLORS.violet, values: d.rsi14 }], levels: [30, 50, 70] },
    macd: { panes: [{ name: "Histogram", color: "", values: d.macdHist, kind: "hist" }, { name: "MACD", color: COLORS.blue, values: d.macd }, { name: "Signal", color: COLORS.gold, values: d.macdSignal }] },
    adx: { panes: [{ name: "ADX 14", color: COLORS.gold, values: d.adx14 }], levels: [20, 25] },
    atr: { panes: [{ name: "ATR 14", color: COLORS.cyan, values: d.atr14 }] },
  } : { rsi: { panes: [] }, macd: { panes: [] }, adx: { panes: [] }, atr: { panes: [] } }), [d]);

  const live = useLive([symbol]);
  const lp = live.data?.prices[symbol];
  const last = d?.candles.at(-1), prev = d?.candles.at(-2);
  const chg = last && prev ? ((last.close - prev.close) / prev.close) * 100 : null;
  const recent = [...markers].sort((a, b) => b.time - a.time).slice(0, 10);
  const toggle = <T,>(list: T[], k: T) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select label="Strategy" value={strategy} onChange={setStrategy}>
          <option value="all">All strategies</option>
          {ORDER.map((id, k) => <option key={id} value={id}>{k + 1}. {d?.names[id] ?? SHORT[id]}</option>)}
        </Select>
        <Seg<Tf> label="Timeframe" value={tf} onChange={setTf} options={[{ value: "1D", label: "Daily" }, { value: "1W", label: "Weekly" }, { value: "1H", label: "1 hour" }]} />
      </div>
      <ErrorLine error={q.error} />

      <Panel
        title={<span className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><span className="wide text-xl font-bold tracking-tight">{symbol}</span>
          {lp ? <span className="tnum text-sm font-normal">{fmt.inr(lp.last)} <span className={tone(lp.changePct)}>{fmt.pct(lp.changePct)}</span> <span className="text-xs text-dim">{live.data?.marketOpen ? "live" : "last price"}</span></span>
            : last && <span className="tnum text-sm font-normal">{fmt.inr(last.close)} <span className={tone(chg)}>{fmt.pct(chg)}</span> <span className="text-xs text-dim">scan close</span></span>}</span>}
        aside={d && <span className="flex flex-wrap gap-2">{d.name && <span>{d.name}</span>}{d.sector && <span>{d.sector}</span>}<WatchButton symbol={symbol} /><Link to={`/stocks?symbol=${symbol}`} className="text-gold underline">Stock page</Link></span>}
      >
        {tf === "1H" ? <HourlyChart symbol={symbol} /> : q.isLoading ? <p className="py-24 text-center text-sm text-muted">Loading candles…</p> : !d ? <Empty>Type an NSE symbol above. Charts need Kite to be connected.</Empty> : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
              {(Object.keys(OVERLAYS) as Overlay[]).map((k) => (
                <button key={k} type="button" aria-pressed={overlays.includes(k)} onClick={() => setOverlays(toggle(overlays, k))}
                  className={`inline-flex items-center gap-1.5 rounded-chip border px-2 py-1 ${overlays.includes(k) ? "border-line bg-raised text-fg" : "border-line/60 text-dim"}`}>
                  <span className="h-0.5 w-3 rounded" style={{ background: OVERLAYS[k].color }} aria-hidden="true" />{OVERLAYS[k].label}
                </button>
              ))}
            </div>
            <PriceChart candles={d.candles} lines={lines} markers={markers} levels={levels} height={narrow() ? 320 : 460} onRange={setRange} />
            <p className="mt-2 text-xs text-muted">
              {tf === "1W" ? "Weekly candles: complete weeks only. " : ""}
              {d.markerSource === "scan" ? "Green arrows are buys and red arrows exits, from the same engine as the alerts (last scan)." : "Run a scan to see the strategies' buy and exit points on this chart."}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
              {(Object.keys(PANES) as PaneKey[]).map((k) => (
                <button key={k} type="button" aria-pressed={panes.includes(k)} onClick={() => setPanes(toggle(panes, k))}
                  className={`rounded-chip border px-2.5 py-1 ${panes.includes(k) ? "border-gold/60 bg-gold/10 text-gold" : "border-line text-muted"}`}>{PANES[k]}</button>
              ))}
            </div>
            <div className="mt-3 grid gap-4 lg:grid-cols-2">
              {panes.map((k) => <div key={k}><div className="mb-1 text-xs text-muted">{PANES[k]}{k === "macd" ? " (12, 26, 9)" : ""}</div><PaneChart candles={d.candles} panes={paneData[k].panes} levels={paneData[k].levels} height={narrow() ? 110 : 130} range={range} /></div>)}
            </div>
          </>
        )}
      </Panel>

      {d && (
        <Panel title="Signals on this chart" className="mt-4" aside={<span className="flex flex-wrap gap-3">{ORDER.map((id) => <span key={id} className="inline-flex items-center gap-1"><StrategyDot id={id} />{SHORT[id]} {d.names[id]}</span>)}</span>}>
          {!recent.length ? <Empty>{d.markerSource === "scan" ? "No buy or exit signals for this stock in the last year." : "No scan yet."}</Empty> : (
            <ul className="divide-y divide-line text-sm">
              {recent.map((m, k) => (
                <li key={`${m.time}-${m.strategyId}-${k}`} className="flex items-start gap-3 py-2">
                  <span className="tnum w-14 shrink-0 text-muted">{fmt.date(m.day)}</span>
                  <Chip tone={m.action === "BUY" ? "buy" : "sell"}>{m.action === "BUY" ? "Buy" : "Exit"}</Chip>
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
