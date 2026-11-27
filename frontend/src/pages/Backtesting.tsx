import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, fmt, tone } from "../components/ui";
import { LineChart } from "../components/ui";
import { AdminNote, ErrorLine, NotAvailable, errorText, useAdminToken } from "../components/AdminNote";
import type { BacktestResult } from "../types";

interface RegistryItem { id: string; name: string; enabled: boolean }
interface Registry { items: RegistryItem[] }
interface BacktestsResp { items: BacktestResult[] }

export function Backtesting() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [symbol, setSymbol] = useState((params.get("symbol") ?? "RELIANCE").toUpperCase());
  const [strategyId, setStrategyId] = useState(params.get("strategy") ?? "ema-momentum-pro");
  const [days, setDays] = useState(40);
  const [interval, setInterval_] = useState("5");
  const [capital, setCapital] = useState(100000);
  const [productType, setProductType] = useState<"DELIVERY" | "INTRADAY">("DELIVERY");
  const [slippageBps, setSlippageBps] = useState(5);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const registry = useQuery({ queryKey: ["registry"], queryFn: () => api<Registry>("/strategy-registry") });
  const history = useQuery({ queryKey: ["backtests"], queryFn: () => api<BacktestsResp>("/backtests") });
  const enabled = (registry.data?.items ?? []).filter((s) => s.enabled);

  const run = useMutation({
    mutationFn: () => api<BacktestResult>("/backtests", {
      method: "POST",
      adminToken: token,
      body: { symbol, strategyId, days, interval, capital, productType, slippageBps },
    }),
    onSuccess: (r) => { setSelectedId(r.id); qc.invalidateQueries({ queryKey: ["backtests"] }); },
  });

  const items = history.data?.items ?? [];
  const shown = items.find((b) => b.id === selectedId) ?? run.data ?? items.at(-1) ?? null;
  const m = shown?.metrics;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Test a strategy on historical data before turning on its alerts.</p>
        <div className="flex gap-2"><NotAvailable>Compare runs</NotAvailable><NotAvailable>Export report</NotAvailable></div>
      </div>
      <AdminNote />

      <div className="grid gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
        <Card title="Configuration">
          <form className="flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
            <label className="flex flex-col gap-1"><span className="text-xs text-muted">Symbol</span>
              <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
            <label className="flex flex-col gap-1"><span className="text-xs text-muted">Strategy</span>
              <select value={strategyId} onChange={(e) => setStrategyId(e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                {enabled.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Days</span>
                <input type="number" min={5} max={60} value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Candle (min)</span>
                <select value={interval} onChange={(e) => setInterval_(e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                  {["1", "3", "5", "10", "15", "30", "60", "240"].map((v) => <option key={v} value={v}>{v === "60" ? "1h" : v === "240" ? "4h" : `${v}m`}</option>)}
                </select></label>
            </div>
            <label className="flex flex-col gap-1"><span className="text-xs text-muted">Capital (₹)</span>
              <input type="number" min={10000} step={10000} value={capital} onChange={(e) => setCapital(Number(e.target.value))} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Product</span>
                <select value={productType} onChange={(e) => setProductType(e.target.value as "DELIVERY" | "INTRADAY")} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                  <option value="DELIVERY">Delivery</option><option value="INTRADAY">Intraday</option>
                </select></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Slippage (bps)</span>
                <input type="number" min={0} max={100} value={slippageBps} onChange={(e) => setSlippageBps(Number(e.target.value))} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
            </div>
            <Button type="submit" disabled={!token || run.isPending || !enabled.length}>{run.isPending ? "Running…" : "▶ Run Backtest"}</Button>
            {!enabled.length && registry.data && <p className="text-xs text-muted">Turn on a strategy in Strategies first.</p>}
            <ErrorLine error={run.error} />
          </form>
        </Card>

        <div className="flex flex-col gap-5">
          {!shown || !m ? (
            <Card title="Results"><Empty>No backtest yet. Run one to see metrics, the equity curve and each trade.</Empty></Card>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[
                  { label: "Total profit", value: fmt.pct(m.netReturnPct), cls: tone(m.netReturnPct) },
                  { label: "Win rate", value: m.winRate === null ? "—" : `${m.winRate.toFixed(1)}%`, cls: "" },
                  { label: "Profit factor", value: m.profitFactor === null ? "—" : m.profitFactor.toFixed(2), cls: "" },
                  { label: "Max drawdown", value: fmt.pct(m.maxDrawdownPct), cls: "text-down" },
                  { label: "Total trades", value: String(m.trades), cls: "" },
                  { label: "Expectancy (R)", value: m.expectancyR === null ? "—" : m.expectancyR.toFixed(2), cls: "" },
                  { label: "CAGR / Sharpe", value: "—", cls: "" },
                  { label: "Avg hold", value: "—", cls: "" },
                ].map((t) => (
                  <Card key={t.label} className="p-4">
                    <div className="text-xs text-muted">{t.label}</div>
                    <div className={`mt-1 text-xl font-bold ${t.cls}`}>{t.value}</div>
                  </Card>
                ))}
              </div>
              <p className="text-xs text-muted">{shown.symbol} · {shown.strategyName ?? "EMA Momentum Pro"} · {shown.bars} bars · {shown.signals} signals · {shown.source} data</p>
              {m.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-amber">{m.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

              <Card title="Equity curve">
                <LineChart series={[{ name: "equity", color: "#22c58b", values: (shown.equity ?? []).map((p) => p.equity) }]} height={220} />
                <p className="mt-2 text-xs text-muted">Benchmark comparison: <NotAvailable>Not available yet</NotAvailable></p>
              </Card>

              <Card title={`Trades · ${shown.trades.length}`}>
                {shown.trades.length === 0 ? <Empty>No trades in this run.</Empty> : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-left text-xs text-muted"><tr><th className="pb-2 font-medium">Exit time</th><th className="pb-2 font-medium">Symbol</th><th className="pb-2 font-medium">Entry ₹</th><th className="pb-2 font-medium">Exit ₹</th><th className="pb-2 font-medium">Qty</th><th className="pb-2 font-medium">Bars</th><th className="pb-2 font-medium">Reason</th><th className="pb-2 text-right font-medium">Net P/L</th></tr></thead>
                      <tbody>
                        {shown.trades.slice(-100).reverse().map((t, i) => (
                          <tr key={i} className="border-t border-line">
                            <td className="py-2 text-muted">{fmt.time(t.exitTime)}</td>
                            <td className="py-2 font-semibold">{t.symbol}</td>
                            <td className="py-2">{fmt.inr(t.entryPrice)}</td>
                            <td className="py-2">{fmt.inr(t.exitPrice)}</td>
                            <td className="py-2">{t.qty}</td>
                            <td className="py-2">{t.barsHeld}</td>
                            <td className="py-2 text-muted">{t.exitReason}</td>
                            <td className={`py-2 text-right font-semibold ${tone(t.netPnl)}`}>{fmt.signed(t.netPnl)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          )}

          <Card title="Previous runs" right={<span className="text-xs text-muted">{items.length} saved</span>}>
            {history.isError ? <ErrorLine error={history.error} /> : items.length === 0 ? <Empty>No runs yet.</Empty> : (
              <ul className="divide-y divide-line">
                {items.slice().reverse().map((b) => (
                  <li key={b.id}>
                    <button type="button" onClick={() => setSelectedId(b.id)} className={`flex w-full items-center justify-between py-2.5 text-left text-sm hover:text-[#7aa2ff] ${shown?.id === b.id ? "text-[#7aa2ff]" : ""}`}>
                      <span>{b.symbol} · {b.strategyName ?? "EMA Momentum Pro"}</span>
                      <span className={tone(b.metrics.netReturnPct)}>{fmt.pct(b.metrics.netReturnPct)} · {b.metrics.trades} trades</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      {run.isError && <p className="text-xs text-muted">{errorText(run.error)}</p>}
    </div>
  );
}
