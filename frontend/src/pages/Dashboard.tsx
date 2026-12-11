import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { HOLDING, ORDER, rankOf, STATUS_TEXT, StrategyDot, useLeaderboard, useScan, useStrategies } from "../lib/strategies";
import { AdminNote } from "../components/AdminNote";
import { ScanControl } from "../components/ScanControl";
import { SignalCard } from "../components/SignalCard";
import { Chip, Empty, PageTitle, Panel, fmt, tone } from "../components/ui";
import type { BrokerStatus, Regime, ScanResult, SettingsResponse } from "../types";

export function Dashboard() {
  const scan = useScan();
  const res = scan.data?.result ?? null;
  const broker = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status") });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<SettingsResponse>("/engine/settings") });
  const lb = useLeaderboard();
  const board = lb.data?.board ?? null;
  const fresh = res?.signals.filter((s) => s.fresh) ?? [];
  const count = (t: string) => fresh.filter((s) => s.type === t).length;
  const latest = fresh.filter((s) => s.type !== "WATCH").slice(0, 4);

  return (
    <div>
      <PageTitle title="Dashboard">
        {res ? <>Signals from the close of {fmt.date(res.lastDate)}. Buy at the next open with the stop and targets shown; place trades in your broker app.</> : "Log in to Kite, then scan after the market closes to see today's alerts from the three strategies."}
      </PageTitle>
      <AdminNote />

      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_1fr_auto]">
        <MarketCard regime={res?.regime ?? null} />
        <div className="rounded-panel border border-line bg-panel px-4 py-3">
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <span className={`h-2.5 w-2.5 rounded-full ${broker.data?.connected ? "bg-up" : "bg-down"}`} aria-hidden="true" />
            {broker.data?.connected ? "Kite connected" : broker.data?.configured ? "Kite not connected" : "Kite not set up"}
          </p>
          <p className="mt-0.5 text-xs text-muted">{broker.data?.connected && broker.data.tokenExpiresAt ? `Valid until ${fmt.when(broker.data.tokenExpiresAt)} IST.` : <Link to="/settings" className="text-gold underline">Log in on the Settings page</Link>}</p>
        </div>
        <div className="rounded-panel border border-line bg-panel px-4 py-3"><ScanControl /></div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Buy alerts" value={res ? count("BUY") : "—"} to="/signals?type=BUY" className="text-up" />
        <Stat label="Exit alerts" value={res ? count("EXIT") : "—"} to="/signals?type=EXIT" className="text-down" />
        <Stat label="Watchlist" value={res ? count("WATCH") : "—"} to="/signals?type=WATCH" className="text-gold" />
        <Stat label="Open positions" value={res ? `${res.exposure.openPositions} of ${res.exposure.maxOpenPositions}` : "—"} />
        <Stat label="Invested" value={res ? `${fmt.n(res.exposure.investedPct, 0)}%` : "—"} />
        <Stat label="Risk per trade" value={settings.data ? `${settings.data.settings.risk.riskPerTradePct}%` : "—"} />
      </div>

      <Panel title="Latest alerts" aside={res && <Link to="/signals" className="text-gold underline">All signals</Link>}>
        {!res ? <Empty>No scan yet.</Empty> : !latest.length ? <Empty>No fresh buy or exit alerts. {count("WATCH") > 0 && <Link to="/signals?type=WATCH" className="text-gold underline">{count("WATCH")} stocks are on the watchlist.</Link>}</Empty> : (
          <div className="grid gap-3 lg:grid-cols-2">{latest.map((s) => <SignalCard key={s.key} s={s} board={board} compact />)}</div>
        )}
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <StrategyOverview res={res} />
        <TopRanked res={res} />
      </div>
      <div className="mt-4"><Positions res={res} /></div>
      {res && res.warnings.length > 0 && <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-dim">{res.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      {!board && <p className="mt-4 text-xs text-muted">The strategies are not ranked yet. <Link to="/backtest" className="text-gold underline">Rank them on real history</Link> to see which has held up best out of sample.</p>}
    </div>
  );
}

function Stat({ label, value, to, className = "" }: { label: string; value: React.ReactNode; to?: string; className?: string }) {
  const body = <><div className="text-xs text-muted">{label}</div><div className={`tnum wide mt-0.5 text-2xl font-bold ${className}`}>{value}</div></>;
  return to ? <Link to={to} className="rounded-panel border border-line bg-panel px-4 py-3 hover:border-gold/40">{body}</Link> : <div className="rounded-panel border border-line bg-panel px-4 py-3">{body}</div>;
}

export function MarketCard({ regime: r }: { regime: Regime | null }) {
  if (!r) return <div className="rounded-panel border border-line bg-panel px-4 py-3 text-sm text-muted">Market status appears after the first scan.</div>;
  const up = r.aboveMa;
  const sizing = !r.filterEnabled ? "The market filter is off: normal sizing." : up ? "Uptrend: new positions at full size." : r.multiplier === 0 ? "Weak market: no new positions until NIFTY 50 is back above its average." : `Weak market: new positions at ${Math.round(r.multiplier * 100)}% size. Holdings are not sold because of this.`;
  return (
    <div className="rounded-panel border border-line bg-panel px-4 py-3">
      <p className="text-[15px]">
        NIFTY 50 <span className="tnum font-semibold">{fmt.inr(r.close)}</span> <span className={`tnum ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</span>{" "}
        is <span className={up ? "font-semibold text-up" : "font-semibold text-down"}>{up ? "above" : "below"} its {r.maPeriod}-day SMA</span>
        {r.ma != null && <span className="tnum text-muted"> ({fmt.inr(r.ma)})</span>}.
      </p>
      <p className="mt-0.5 text-xs text-muted">{sizing}</p>
    </div>
  );
}

function StrategyOverview({ res }: { res: ScanResult | null }) {
  const strategies = useStrategies();
  const board = useLeaderboard().data?.board ?? null;
  const items = [...(strategies.data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  return (
    <Panel title="Strategies" aside={<Link to="/backtest" className="text-gold underline">Backtest</Link>}>
      <ul className="-mx-4 divide-y divide-line sm:-mx-5">
        {items.map((s) => {
          const sig = res?.signals.filter((x) => x.fresh && x.strategyId === s.id) ?? [];
          const ex = res?.exposure.byStrategy.find((x) => x.strategyId === s.id);
          const r = rankOf(board, s.id);
          const oos = r?.outOfSample;
          return (
            <li key={s.id} className="px-4 py-3 sm:px-5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2 font-semibold"><StrategyDot id={s.id} size={9} /><span className="truncate">{s.number}. {s.name}</span></span>
                {s.enabled ? <Chip tone="line">{s.capitalPct}% of capital</Chip> : <Chip tone="muted">Off</Chip>}
              </div>
              <div className="mt-1 text-xs text-muted">Holds {HOLDING[s.id]}{ex ? `, ${ex.positions} open (${fmt.n(ex.pct, 0)}% invested)` : ""}.</div>
              {s.enabled && res && (
                <div className="tnum mt-1.5 flex flex-wrap gap-3 text-xs">
                  <span className="text-up">{sig.filter((x) => x.type === "BUY").length} buy</span>
                  <span className="text-down">{sig.filter((x) => x.type === "EXIT").length} exit</span>
                  <span className="text-gold">{sig.filter((x) => x.type === "WATCH").length} watch</span>
                </div>
              )}
              {r && (
                <div className="tnum mt-1.5 text-xs text-muted">
                  {r.rank ? <>Rank {r.rank}{r.status === "top" ? " (top)" : ""}: out-of-sample Sharpe {fmt.n(oos?.sharpe)}, yearly {fmt.pct(oos?.cagrPct, 1)}, worst fall {fmt.pct(oos ? -oos.maxDrawdownPct : null, 1)}</> : `${STATUS_TEXT[r.status]}. ${r.why}`}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function Positions({ res }: { res: ScanResult | null }) {
  const ex = res?.exposure;
  return (
    <Panel title="Simulated portfolio" aside={ex && `₹${fmt.inr(ex.equity, 0)} value, ₹${fmt.inr(ex.cash, 0)} cash`}>
      <p className="mb-3 text-xs text-muted">What the three strategies would hold if every signal of the last year had been taken with your capital and limits. Use it to check exposure; your own broker holdings may differ.</p>
      {!res ? <Empty>No scan yet.</Empty> : !res.positions.length ? <Empty>No open positions.</Empty> : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="narrow tnum w-full min-w-[620px] text-sm">
            <thead className="text-left text-xs text-muted"><tr>{["Stock", "Strategy", "Qty", "Entry", "Close", "Gain", "Stop", "Value"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
            <tbody>{[...res.positions].sort((a, b) => b.value - a.value).map((p) => (
              <tr key={`${p.strategyId}-${p.symbol}`} className="border-t border-line">
                <td className="px-4 py-2 font-semibold sm:px-5"><Link to={`/charts?symbol=${p.symbol}&strategy=${p.strategyId}`} className="hover:text-gold">{p.symbol}</Link></td>
                <td className="whitespace-nowrap px-4 py-2 sm:px-5"><span className="inline-flex items-center gap-1.5 text-muted"><StrategyDot id={p.strategyId} />{p.strategyName}</span></td>
                <td className="px-4 py-2 sm:px-5">{p.qty.toLocaleString("en-IN")}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(p.entry)}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(p.close)}</td>
                <td className={`px-4 py-2 font-semibold sm:px-5 ${tone(p.pnlPct)}`}>{fmt.pct(p.pnlPct, 1)}</td>
                <td className="px-4 py-2 text-down sm:px-5">{fmt.inr(p.stop)}</td>
                <td className="px-4 py-2 sm:px-5">₹{fmt.inr(p.value, 0)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {ex && ex.bySector.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-xs text-muted">Sector exposure (limit applies per sector)</div>
          <ul className="space-y-1.5">
            {ex.bySector.slice(0, 6).map((x) => (
              <li key={x.sector} className="grid grid-cols-[minmax(0,10rem)_1fr_3.5rem] items-center gap-3 text-xs">
                <span className="truncate text-muted">{x.sector}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-ink"><span className="block h-full bg-gold/70" style={{ width: `${Math.min(100, x.pct * 4)}%` }} /></span>
                <span className="tnum text-right">{fmt.n(x.pct, 1)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function TopRanked({ res }: { res: ScanResult | null }) {
  return (
    <Panel title="Top-ranked stocks" aside={res && `Momentum score, ${res.rankingTotal} eligible`}>
      {!res ? <Empty>No scan yet.</Empty> : !res.ranking.length ? <Empty>No stock passes the momentum filters today.</Empty> : (
        <ol className="space-y-1.5">
          {res.ranking.slice(0, 10).map((r) => (
            <li key={r.symbol} className="grid grid-cols-[1.75rem_1fr_auto] items-baseline gap-2 border-b border-line/60 pb-1.5 text-sm">
              <span className="tnum text-dim">{r.rank}</span>
              <span className="min-w-0"><Link to={`/stocks?symbol=${r.symbol}`} className="font-semibold hover:text-gold">{r.symbol}</Link><span className="block truncate text-xs text-dim">{r.sector}</span></span>
              <span className="tnum text-xs"><span className="font-semibold">{fmt.n(r.score, 0)}</span> <span className={tone(r.rsNifty)}>{fmt.pct(r.rsNifty != null ? r.rsNifty * 100 : null, 0)} vs NIFTY</span></span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
