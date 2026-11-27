import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Card, Empty, LineChart, Pill, Ring, Stat, fmt, tone } from "../components/ui";
import { Icon } from "../components/Icon";
import { PriceChart } from "../components/PriceChart";
import type { AlertRuleView, BacktestResult, Candle, NotificationView, PaperReport, QuotesResponse } from "../types";

interface Registry { items: { id: string; name: string; enabled: boolean }[] }
interface ChartResp { source: string; candles: Candle[]; note: string }
const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M"];

export function Dashboard() {
  const navigate = useNavigate();
  const notes = useQuery({ queryKey: ["notifications"], queryFn: () => api<{ items: NotificationView[] }>("/notifications"), refetchInterval: 30_000 });
  const registry = useQuery({ queryKey: ["registry"], queryFn: () => api<Registry>("/strategy-registry") });
  const backtests = useQuery({ queryKey: ["backtests"], queryFn: () => api<{ items: BacktestResult[] }>("/backtests") });
  const paper = useQuery({ queryKey: ["paper-report", "monthly"], queryFn: () => api<PaperReport>("/reports/paper?period=monthly") });
  const alerts = useQuery({ queryKey: ["alerts"], queryFn: () => api<{ items: AlertRuleView[] }>("/alerts") });
  const quotes = useQuery({ queryKey: ["quotes"], queryFn: () => api<QuotesResponse>("/market/quotes"), refetchInterval: 30_000 });
  const chart = useQuery({ queryKey: ["chart", "RELIANCE", "D"], queryFn: () => api<ChartResp>("/chart/RELIANCE?interval=D&days=60") });

  const latestBt = backtests.data?.items.at(-1);
  const enabledCount = registry.data?.items.filter((s) => s.enabled).length ?? 0;
  const totalStrategies = registry.data?.items.length ?? 0;
  const paperWinRate = paper.data && paper.data.totals.trades > 0 ? paper.data.totals.winRate : null;
  const winRate = latestBt?.metrics.winRate ?? paperWinRate;
  const ruleType = useMemo(() => new Map((alerts.data?.items ?? []).map((r) => [r.id, r.type])), [alerts.data]);
  const recent = notes.data?.items.slice(0, 5) ?? [];
  const closes = chart.data?.candles.map((c) => c.close) ?? [];
  const equity = (latestBt?.equity ?? []).map((p) => p.equity);
  const stocks = quotes.data?.stocks ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={<Icon name="chart" />} label="Total Signals" value={notes.data ? notes.data.items.length : "—"} sub="Since the server started" />
        <Stat icon={<Icon name="target" />} label="Active Strategies" value={registry.data ? enabledCount : "—"} sub={registry.data ? `of ${totalStrategies} total` : undefined} />
        <Stat icon={<Icon name="check" />} label="Win Rate" value={winRate === null ? "—" : `${winRate.toFixed(1)}%`} sub={latestBt ? "From the last backtest" : "Run a backtest to see this"} subTone="text-up" />
        <Stat icon={<Icon name="file" />} label="Total Profit (Backtest)" value={latestBt ? fmt.pct(latestBt.metrics.netReturnPct) : "—"} subTone={tone(latestBt?.metrics.netReturnPct)} sub={latestBt ? `${latestBt.symbol} · ${latestBt.metrics.trades} trades` : "No backtest yet"} >
        </Stat>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card
          title={
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-lg font-bold">RELIANCE</span>
              <Pill tone="blue">NSE</Pill>
              <span className="text-xs font-normal text-muted">{chart.data?.note ?? ""}</span>
            </div>
          }
          right={
            <div className="flex gap-1 overflow-x-auto">
              {TIMEFRAMES.map((t, i) => (
                <button key={t} type="button" className={`rounded-md px-2.5 py-1 text-xs ${t === "1D" ? "bg-accent text-white" : "text-muted hover:bg-white/5"} ${i >= 7 ? "opacity-40" : ""}`} disabled={i >= 7} title={i >= 7 ? "Weekly and monthly bars aren't available yet" : undefined}>{t}</button>
              ))}
            </div>
          }
        >
          <PriceChart candles={chart.data?.candles ?? []} emas={[20, 50]} bands={false} height={360} />
          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 sm:grid-cols-4">
            <div><div className="text-xs text-muted">Last close</div><div className="font-semibold">{fmt.inr(closes.at(-1))}</div></div>
            <div><div className="text-xs text-muted">Change (sessions)</div><div className={`font-semibold ${tone(closes.length > 1 ? closes.at(-1)! - closes.at(-2)! : 0)}`}>{closes.length > 1 ? fmt.pct(((closes.at(-1)! - closes.at(-2)!) / closes.at(-2)!) * 100) : "—"}</div></div>
            <div><div className="text-xs text-muted">Bars loaded</div><div className="font-semibold">{chart.data?.candles.length ?? "—"}</div></div>
            <div><div className="text-xs text-muted">Source</div><div className="font-semibold">{chart.data?.source ?? "—"}</div></div>
          </div>
        </Card>

        <Card title="Watchlist" right={<Link to="/watchlist" className="text-sm text-[#7aa2ff] hover:underline">View all</Link>}>
          <ul className="divide-y divide-line">
            {stocks.length === 0 && <Empty>Prices show here once the market data loads.</Empty>}
            {stocks.slice(0, 10).map((s) => (
              <li key={s.symbol} className="flex items-center justify-between py-2.5">
                <button type="button" onClick={() => navigate(`/charts?symbol=${s.symbol}`)} className="text-left font-semibold hover:text-[#7aa2ff]">{s.symbol}</button>
                <div className="text-right">
                  <div className="text-sm font-semibold">{fmt.inr(s.last)}</div>
                  <div className={`text-xs ${tone(s.changePct)}`}>{fmt.pct(s.changePct)}</div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Recent Signals" right={<Link to="/alerts" className="text-sm text-[#7aa2ff] hover:underline">View all</Link>}>
          {recent.length === 0 ? <Empty>No signals yet. Create an alert or run a strategy.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted">
                  <tr><th className="pb-2 font-medium">Time</th><th className="pb-2 font-medium">Symbol</th><th className="pb-2 font-medium">Signal</th></tr>
                </thead>
                <tbody>
                  {recent.map((n, i) => {
                    const t = ruleType.get(n.ruleId);
                    return (
                      <tr key={i} className="border-t border-line">
                        <td className="py-2 text-muted">{fmt.clock(n.at)}</td>
                        <td className="py-2 font-semibold">{n.symbol}</td>
                        <td className="py-2"><Pill tone={t === "SIGNAL_BUY" ? "up" : "blue"}>{t === "SIGNAL_BUY" ? "BUY" : "Alert"}</Pill></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Strategy Performance" right={<span className="rounded-md border border-line px-2 py-1 text-xs text-muted">Last 1 Month</span>}>
          <div className="flex items-center gap-5">
            <div className="relative shrink-0">
              <Ring value={winRate ?? 0} size={120} />
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <div className="text-xl font-bold">{winRate === null ? "—" : `${winRate.toFixed(1)}%`}</div>
                <div className="text-[11px] text-muted">Win Rate</div>
              </div>
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-up" /><span className="text-muted">Profitable</span><span className="ml-auto font-semibold">{paper.data?.totals.wins ?? "—"}</span></div>
              <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-down" /><span className="text-muted">Losses</span><span className="ml-auto font-semibold">{paper.data?.totals.losses ?? "—"}</span></div>
              <div className="flex items-center gap-2 pt-1"><span className="text-muted">Paper P/L</span><span className={`ml-auto font-semibold ${tone(paper.data?.totals.netPnl)}`}>{paper.data ? fmt.signed(paper.data.totals.netPnl) : "—"}</span></div>
            </div>
          </div>
          <div className="mt-4"><LineChart series={[{ name: "equity", color: "#22c58b", values: equity }]} height={70} /></div>
        </Card>

        <Card title="Backtest Summary" right={<span className="rounded-md border border-line px-2 py-1 text-xs text-muted">{latestBt ? latestBt.symbol : "—"}</span>}>
          {!latestBt ? <Empty>No backtest yet. Run one from the Backtesting page.</Empty> : (
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Total trades</dt><dd className="font-semibold">{latestBt.metrics.trades}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Win rate</dt><dd className="font-semibold text-up">{latestBt.metrics.winRate === null ? "—" : `${latestBt.metrics.winRate.toFixed(1)}%`}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Profit factor</dt><dd className="font-semibold">{latestBt.metrics.profitFactor === null ? "—" : latestBt.metrics.profitFactor.toFixed(2)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Max drawdown</dt><dd className="font-semibold text-down">{fmt.pct(latestBt.metrics.maxDrawdownPct)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Total profit</dt><dd className={`font-semibold ${tone(latestBt.metrics.netReturnPct)}`}>{fmt.pct(latestBt.metrics.netReturnPct)}</dd></div>
            </dl>
          )}
          <button type="button" onClick={() => navigate("/backtesting")} className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-[#4b7cff]">
            <span aria-hidden="true">▶</span> Run Backtest
          </button>
        </Card>
      </div>
    </div>
  );
}
