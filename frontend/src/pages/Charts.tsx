import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button } from "../components/ui";
import { Card, Empty, Pill, fmt, tone } from "../components/ui";
import { PriceChart } from "../components/PriceChart";
import { NotAvailable, ErrorLine } from "../components/AdminNote";
import type { Candle, IndicatorSnapshot } from "../types";

const TIMEFRAMES = [
  { label: "1m", value: "1" }, { label: "5m", value: "5" }, { label: "15m", value: "15" }, { label: "30m", value: "30" },
  { label: "1h", value: "60" }, { label: "4h", value: "240" }, { label: "1D", value: "D" },
];
const EMA_OPTIONS = [20, 50, 200];

interface ChartResp { source: string; name: string; interval: string; candles: Candle[]; note: string }
interface InstrumentsResp { source: string; items: { symbol: string; name: string }[]; note: string }

export function Charts() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const symbol = (params.get("symbol") ?? "RELIANCE").toUpperCase();
  const [tf, setTf] = useState("5");
  const [emas, setEmas] = useState<number[]>([20, 50]);
  const [bands, setBands] = useState(false);
  const [draft, setDraft] = useState("");

  const chart = useQuery({
    queryKey: ["chart", symbol, tf],
    queryFn: () => api<ChartResp>(`/chart/${symbol}?interval=${tf}&days=${tf === "D" ? 60 : 20}`),
  });
  const instruments = useQuery({ queryKey: ["instruments"], queryFn: () => api<InstrumentsResp>("/instruments"), staleTime: 10 * 60_000 });
  const indicators = useQuery({
    queryKey: ["indicators", symbol, tf],
    queryFn: () => api<IndicatorSnapshot>(`/indicators/${symbol}?interval=${tf}`),
    retry: false,
  });

  const candles = chart.data?.candles ?? [];
  const last = candles.at(-1);
  const prev = candles.at(-2);
  const change = last && prev ? last.close - prev.close : null;
  const changePct = change !== null && prev ? (change / prev.close) * 100 : null;

  const toggleEma = (p: number) => setEmas((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));

  const submitSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const s = draft.trim().toUpperCase();
    if (s) setParams({ symbol: s });
    setDraft("");
  };

  return (
    <div className="flex flex-col gap-5">
      <form onSubmit={submitSymbol} className="flex flex-wrap items-center gap-3">
        <input
          list="symbol-options"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={`Search a symbol (current: ${symbol})`}
          aria-label="Search a symbol"
          className="w-full max-w-xs rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent"
        />
        <datalist id="symbol-options">
          {(instruments.data?.items ?? []).slice(0, 2000).map((i) => <option key={i.symbol} value={i.symbol}>{i.name}</option>)}
        </datalist>
        <Button type="submit" variant="ghost">Open</Button>
        <span className="text-xs text-muted">{instruments.data?.note}</span>
      </form>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card
          title={
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-lg font-bold">{symbol}</span>
              <Pill tone="blue">NSE</Pill>
              {last && (
                <span className="text-xs font-normal text-muted">
                  O {fmt.inr(last.open)} &nbsp;H {fmt.inr(last.high)} &nbsp;L {fmt.inr(last.low)} &nbsp;C {fmt.inr(last.close)}
                  {change !== null && <span className={`ml-2 ${tone(change)}`}>{fmt.signed(change)} ({fmt.pct(changePct)})</span>}
                </span>
              )}
            </div>
          }
          right={
            <div className="flex flex-wrap gap-1">
              {TIMEFRAMES.map((t) => (
                <button key={t.value} type="button" onClick={() => setTf(t.value)} aria-pressed={tf === t.value}
                  className={`rounded-md px-2.5 py-1 text-xs ${tf === t.value ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{t.label}</button>
              ))}
              {["1W", "1M"].map((t) => (
                <button key={t} type="button" disabled title="Weekly and monthly bars aren't available yet" className="rounded-md px-2.5 py-1 text-xs text-muted opacity-40">{t}</button>
              ))}
            </div>
          }
        >
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-white/5 px-2 py-1 text-muted">Candles</span>
            <NotAvailable>Line</NotAvailable>
            <NotAvailable>Heikin Ashi</NotAvailable>
          </div>
          {chart.isError ? <ErrorLine error={chart.error} /> : chart.isLoading ? <p className="py-20 text-center text-sm text-muted">Loading candles…</p> : (
            <PriceChart candles={candles} emas={emas} bands={bands} height={460} />
          )}
          {chart.data && <p className="mt-3 text-xs text-muted">Source: {chart.data.source}. {chart.data.note}</p>}
        </Card>

        <div className="flex flex-col gap-5">
          <Card title="Indicators">
            <div className="flex flex-wrap gap-2">
              {EMA_OPTIONS.map((p) => (
                <button key={p} type="button" aria-pressed={emas.includes(p)} onClick={() => toggleEma(p)}
                  className={`rounded-md border px-3 py-1.5 text-xs ${emas.includes(p) ? "border-accent bg-accent/20 text-[#7aa2ff]" : "border-line text-muted"}`}>EMA {p}</button>
              ))}
              <button type="button" aria-pressed={bands} onClick={() => setBands((b) => !b)}
                className={`rounded-md border px-3 py-1.5 text-xs ${bands ? "border-accent bg-accent/20 text-[#7aa2ff]" : "border-line text-muted"}`}>Bollinger 20, 2</button>
              <NotAvailable>RSI</NotAvailable>
              <NotAvailable>MACD</NotAvailable>
            </div>
          </Card>

          <Card title="Latest read">
            {indicators.isError ? <p className="text-sm text-muted">{(indicators.error as Error).message}</p> : !indicators.data ? <Empty>Loading indicators…</Empty> : (
              <div className="space-y-3 text-sm">
                <dl className="grid grid-cols-2 gap-y-2">
                  <dt className="text-muted">Trend</dt><dd className="text-right font-semibold">{indicators.data.summary.trend}</dd>
                  <dt className="text-muted">Momentum</dt><dd className="text-right font-semibold">{indicators.data.summary.momentum}</dd>
                  <dt className="text-muted">Volume</dt><dd className="text-right font-semibold">{indicators.data.summary.volume}</dd>
                  <dt className="text-muted">EMA alignment</dt><dd className="text-right font-semibold">{indicators.data.summary.emaAlignment}</dd>
                  <dt className="text-muted">Overall</dt><dd className="text-right font-semibold">{indicators.data.summary.final}</dd>
                </dl>
                <div className="text-xs text-muted">Support: {indicators.data.summary.supportLevels.map((v) => fmt.inr(v, 2)).join(", ") || "—"}</div>
                <div className="text-xs text-muted">Resistance: {indicators.data.summary.resistanceLevels.map((v) => fmt.inr(v, 2)).join(", ") || "—"}</div>
                <p className="text-xs text-muted">{indicators.data.note}</p>
              </div>
            )}
          </Card>

          <Card title="Actions">
            <div className="flex flex-col gap-2">
              <Button variant="ghost" onClick={() => navigate(`/alerts?symbol=${symbol}`)}>Set alert</Button>
              <Button variant="ghost" onClick={() => navigate(`/backtesting?symbol=${symbol}`)}>Backtest on this symbol</Button>
              <Button variant="ghost" onClick={() => navigate("/watchlist")}>Add to watchlist</Button>
            </div>
            {!last && chart.data && <div className="mt-4"><Empty>No candles for this symbol yet.</Empty></div>}
          </Card>
        </div>
      </div>
    </div>
  );
}
