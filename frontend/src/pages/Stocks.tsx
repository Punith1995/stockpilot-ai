import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { ORDER, SHORT, StrategyDot, useLeaderboard, useScan } from "../lib/strategies";
import { ErrorLine } from "../components/AdminNote";
import { Chip, Empty, Figure, PageTitle, Panel, Seg, Select, fmt, tone } from "../components/ui";
import { Icon } from "../components/Icon";
import { SymbolSearch } from "../components/SymbolSearch";
import { SignalCard } from "../components/SignalCard";
import { WatchButton } from "../components/WatchButton";
import { COLORS, PriceChart } from "../components/PriceChart";
import type { ChartData, Check, Group, StockReport, StockRow, StrategyStatus } from "../types";

export function Stocks() {
  const [params, setParams] = useSearchParams();
  const symbol = params.get("symbol")?.toUpperCase() ?? null;
  return (
    <div>
      <PageTitle title="Stocks">Every stock in your lists with its trend, relative strength, momentum score and what each strategy says about it.</PageTitle>
      <div className="mb-4"><SymbolSearch current={symbol ?? undefined} onPick={(s) => setParams({ symbol: s })} /></div>
      {symbol && <Report symbol={symbol} onClose={() => setParams({})} />}
      <StockList onPick={(s) => { setParams({ symbol: s }); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
    </div>
  );
}

const STATUS_CHIP: Record<StrategyStatus, { tone: "buy" | "gold" | "line" | "muted"; text: string }> = {
  BUY: { tone: "buy", text: "Buy" }, WATCH: { tone: "gold", text: "Watch" }, HOLD: { tone: "line", text: "Holding" }, no: { tone: "muted", text: "No" },
};

function CheckRow({ c }: { c: Check | { label: string; pass: boolean | null } }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <span className={`mt-0.5 shrink-0 ${c.pass == null ? "text-dim" : c.pass ? "text-up" : "text-down"}`}>{c.pass == null ? "–" : <Icon name={c.pass ? "check" : "x"} size={16} />}</span>
      <span className={c.pass == null ? "text-dim" : c.pass ? "text-muted" : ""}>{c.label}</span>
    </li>
  );
}

function Report({ symbol, onClose }: { symbol: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["stock", symbol], queryFn: () => api<StockReport>(`/engine/stock/${encodeURIComponent(symbol)}`), retry: false, staleTime: 5 * 60_000 });
  const chart = useQuery({ queryKey: ["chart", symbol, "1D"], queryFn: () => api<ChartData>(`/engine/chart/${encodeURIComponent(symbol)}?tf=1D`), retry: false, staleTime: 5 * 60_000 });
  const board = useLeaderboard().data?.board ?? null;
  const live = useLive([symbol]);
  const lp = live.data?.prices[symbol];
  const r = q.data, t = r?.technical, row = r?.row, m = r?.momentum;
  const fresh = r?.signals.filter((s) => s.fresh) ?? [];
  return (
    <Panel className="mb-4"
      title={<span className="flex flex-wrap items-baseline gap-x-3"><span className="wide text-xl font-bold tracking-tight">{symbol}</span>{lp ? <span className="tnum text-sm font-normal">{fmt.inr(lp.last)} <span className={tone(lp.changePct)}>{fmt.pct(lp.changePct)}</span> <span className="text-xs text-dim">{live.data?.marketOpen ? "live" : "last price"}</span></span> : t && <span className="tnum text-sm font-normal">{fmt.inr(t.close)} <span className={tone(t.changePct)}>{fmt.pct(t.changePct)}</span></span>}</span>}
      aside={<span className="flex flex-wrap items-center gap-3">{r?.name && <span>{r.name}</span>}{r?.sector && <span>{r.sector}</span>}<WatchButton symbol={symbol} /><Link to={`/charts?symbol=${symbol}`} className="text-gold underline">Full chart</Link><button type="button" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></span>}>
      {q.isLoading ? <p className="py-10 text-sm text-muted">Loading {symbol}…</p> : <ErrorLine error={q.error} />}
      {r && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 lg:grid-cols-6">
            <Figure label="Trend" value={row?.trend ?? "—"} className={row?.trend === "Uptrend" ? "text-up" : row?.trend === "Downtrend" ? "text-down" : ""} />
            <Figure label="vs NIFTY 50, 6 months" value={fmt.pct(row?.rsNifty, 1)} className={tone(row?.rsNifty)} />
            <Figure label="RS percentile" value={row?.rsPercentile != null ? fmt.n(row.rsPercentile, 0) : "—"} />
            <Figure label="Momentum rank" value={m?.rank != null ? `${m.rank} of ${m.total}` : m ? "Not eligible" : "—"} />
            <Figure label="Momentum score" value={m?.score != null ? fmt.n(m.score, 1) : "—"} />
            <Figure label="52-week high" value={t ? `${fmt.inr(t.high52)} (${fmt.pct(t.fromHigh52Pct, 1)})` : "—"} />
          </div>
          {chart.data && <PriceChart candles={chart.data.candles.slice(-160)} lines={[{ name: "SMA 50", color: COLORS.blue, values: chart.data.sma50.slice(-160), width: 1 }, { name: "SMA 200", color: COLORS.grey, values: chart.data.sma200.slice(-160) }]} markers={chart.data.markers} height={240} />}

          {fresh.length > 0 && <div className="grid gap-3 lg:grid-cols-2">{fresh.map((s) => <SignalCard key={s.key} s={s} board={board} />)}</div>}
          {r.positions.map((p) => (
            <p key={p.strategyId} className="text-sm"><Chip tone="line">Open trade</Chip> <span className="font-semibold">{p.strategyName}</span> <span className="tnum text-muted">bought {fmt.date(p.entryDate)} at {fmt.inr(p.entry)}, <span className={tone(p.pnlPct)}>{fmt.pct(p.pnlPct, 1)}</span>, stop now {fmt.inr(p.stop)}</span></p>
          ))}
          <p className="text-sm"><Link to={`/charts?symbol=${encodeURIComponent(symbol)}`} className="text-gold underline">Open the chart</Link> <span className="text-dim">or</span> <Link to={`/backtest?symbol=${encodeURIComponent(symbol)}`} className="text-gold underline">backtest {symbol}</Link></p>

          <div>
            <h3 className="mb-2 text-sm font-semibold">Strategy eligibility today</h3>
            {!r.strategies.length ? <p className="text-sm text-muted">{r.scannedAt ? "This stock is not in your selected lists." : "Run a scan to see each strategy's conditions for this stock."}</p> : (
              <div className="grid gap-4 lg:grid-cols-3">
                {r.strategies.map((s) => (
                  <section key={s.strategyId} className="rounded-lg border border-line p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-semibold"><StrategyDot id={s.strategyId} />{s.number}. {s.strategyName}</span>
                      <Chip tone={STATUS_CHIP[s.status].tone}>{STATUS_CHIP[s.status].text}</Chip>
                    </div>
                    {(s.entry || s.watch) && <p className="mb-2 text-xs text-gold">{s.entry ?? s.watch}</p>}
                    {s.checks.length ? <ul className="space-y-1">{s.checks.map((c, k) => <CheckRow key={k} c={c} />)}</ul> : <p className="text-xs text-muted">Not enough price history today.</p>}
                  </section>
                ))}
              </div>
            )}
          </div>

          {m && m.m6 != null && (
            <div>
              <h3 className="mb-2 text-sm font-semibold">Momentum and relative strength</h3>
              <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
                <Figure label="1 month" value={fmt.pct(pc(m.m1), 1)} className={tone(m.m1)} />
                <Figure label="6 months" value={fmt.pct(pc(m.m6), 1)} className={tone(m.m6)} />
                <Figure label="12 months" value={fmt.pct(pc(m.m12), 1)} className={tone(m.m12)} />
                <Figure label="6 months, last month left out" value={fmt.pct(pc(m.m6x), 1)} className={tone(m.m6x)} />
                <Figure label="12 months, last month left out" value={fmt.pct(pc(m.m12x), 1)} className={tone(m.m12x)} />
                <Figure label="vs its sector, 6 months" value={fmt.pct(pc(m.rsSector), 1)} className={tone(m.rsSector)} />
                <Figure label="Volatility-adjusted momentum" value={fmt.n(m.volAdj, 2)} />
                <Figure label="Traded value a day" value={m.tradedValueCr != null ? `₹${fmt.n(m.tradedValueCr, 1)} cr` : "—"} />
                <Figure label="Average volume, 20 days" value={m.avgVol20 != null ? Math.round(m.avgVol20).toLocaleString("en-IN") : "—"} />
                <Figure label="Average volume, 50 days" value={m.avgVol50 != null ? Math.round(m.avgVol50).toLocaleString("en-IN") : "—"} />
              </div>
              <p className="mt-2 text-[11px] text-dim">Sector strength is measured against an equal-weighted average of that sector's stocks in your lists.</p>
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <section>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">Weekly trend (complete weeks) {r.longTerm && <span className="tnum font-normal text-muted">{r.longTerm.techScore} of {r.longTerm.max}</span>}</h3>
              {!r.longTerm ? <p className="text-sm text-muted">Needs about 30 complete weeks of prices.</p> : (
                <ul className="space-y-1.5">
                  <CheckRow c={{ label: "Weekly EMA 9 above EMA 21, close above both", pass: r.longTerm.weeklyUptrend }} />
                  <CheckRow c={{ label: "Weekly MACD above its signal line", pass: r.longTerm.weeklyMacdUp }} />
                  <CheckRow c={{ label: `Weekly RSI between 50 and 75 (now ${fmt.n(r.longTerm.weeklyRsi, 0)})`, pass: r.longTerm.weeklyRsi != null ? r.longTerm.weeklyRsi >= 50 && r.longTerm.weeklyRsi <= 75 : null }} />
                  <CheckRow c={{ label: "Weekly Supertrend is up", pass: r.longTerm.weeklySupertrendUp }} />
                </ul>
              )}
            </section>
            <section>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">Fundamentals {r.fundamentals && <span className="tnum font-normal text-muted">{r.fundamentals.known >= 3 ? `${r.fundamentals.label} · ${r.fundamentals.score} of ${r.fundamentals.known} known` : r.fundamentals.label}</span>}</h3>
              {!r.fundamentals ? <p className="text-sm text-muted">No fundamentals for {symbol}. Add your fundamentals file in Settings to see growth, ROE, debt, cash flow and earnings yield.</p> : <><ul className="space-y-1.5">{r.fundamentals.checks.map((c) => <CheckRow key={c.label} c={c} />)}</ul>{r.fundamentals.known < r.fundamentals.max && <p className="mt-2 text-xs text-muted">{r.fundamentals.max - r.fundamentals.known} of {r.fundamentals.max} checks need figures your file does not have (growth needs two fiscal years of revenue, profit or EPS; cash flow needs operating_cash_flow).</p>}</>}
            </section>
          </div>
        </div>
      )}
    </Panel>
  );
}

const pc = (v: number | null) => (v != null ? v * 100 : null);

type Sort = "momentum" | "rs" | "symbol";

function StockList({ onPick }: { onPick: (s: string) => void }) {
  const live = useLive();
  const scan = useScan();
  const res = scan.data?.result;
  const [group, setGroup] = useState<"all" | Group>("all");
  const [sort, setSort] = useState<Sort>("momentum");
  const [filter, setFilter] = useState<"all" | "eligible" | "uptrend">("all");
  const [q, setQ] = useState("");
  const [n, setN] = useState(40);
  const rows = useMemo(() => {
    const term = q.trim().toUpperCase();
    const list = (res?.stocks ?? []).filter((s) => (group === "all" || s.group === group) && (!term || s.symbol.includes(term) || (s.name ?? "").toUpperCase().includes(term))
      && (filter === "all" || (filter === "uptrend" ? s.trend === "Uptrend" : s.strategies.some((x) => x.status === "BUY" || x.status === "WATCH"))));
    const key = (s: StockRow) => (sort === "momentum" ? (s.momentumRank != null ? 10_000 - s.momentumRank : -1) : sort === "rs" ? s.rsPercentile ?? -1 : 0);
    return [...list].sort((a, b) => key(b) - key(a) || a.symbol.localeCompare(b.symbol));
  }, [res, group, sort, filter, q]);
  return (
    <Panel title="Stock lists" aside={res ? `${res.stocks.length} stocks at the close of ${fmt.date(res.lastDate)}` : undefined}>
      <div className="mb-3 flex flex-wrap gap-2">
        <Seg<"all" | Group> label="Stock list" value={group} onChange={setGroup} options={[{ value: "all", label: "All" }, { value: "large", label: "NIFTY 100" }, { value: "mid", label: "Midcap 150" }, { value: "small", label: "Smallcap 250" }]} />
        <label className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-ink px-3 focus-within:border-gold">
          <Icon name="stock" size={16} className="text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name" aria-label="Filter stocks" className="w-36 bg-transparent py-2 text-sm outline-none placeholder:text-dim" />
        </label>
        <Select label="Show" value={filter} onChange={(v) => setFilter(v as typeof filter)}><option value="all">All stocks</option><option value="eligible">Buy or watch in any strategy</option><option value="uptrend">Uptrend only</option></Select>
        <Select label="Sort by" value={sort} onChange={(v) => setSort(v as Sort)}><option value="momentum">Sort: momentum rank</option><option value="rs">Sort: relative strength</option><option value="symbol">Sort: symbol</option></Select>
      </div>
      {!res ? <Empty>Run a scan to fill the lists.</Empty> : !rows.length ? <Empty>No stocks match.</Empty> : (
        <>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="narrow tnum w-full min-w-[760px] text-sm">
              <thead className="text-left text-xs text-muted"><tr>{["Stock", "Close", "Live", "Day", "Trend", "vs NIFTY", "RS", "Momentum", ...ORDER.map((id) => SHORT[id])].map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
              <tbody>{rows.slice(0, n).map((s) => (
                <tr key={s.symbol} className="cursor-pointer border-t border-line hover:bg-raised/40" onClick={() => onPick(s.symbol)}>
                  <td className="py-2 pl-4 pr-3 sm:pl-5"><button type="button" className="font-semibold hover:text-gold" onClick={(e) => { e.stopPropagation(); onPick(s.symbol); }}>{s.symbol}</button><div className="max-w-[12rem] truncate text-xs text-dim">{s.name ?? s.sector}</div></td>
                  <td className="px-3 py-2">{fmt.inr(s.close)}</td>
                  <td className="px-3 py-2">{live.data?.prices[s.symbol] ? <span className="font-semibold">{fmt.inr(live.data.prices[s.symbol].last)}</span> : <span className="text-muted">—</span>}</td>
                  <td className={`px-3 py-2 ${tone(s.changePct)}`}>{fmt.pct(s.changePct, 1)}</td>
                  <td className={`px-3 py-2 ${s.trend === "Uptrend" ? "text-up" : s.trend === "Downtrend" ? "text-down" : "text-muted"}`}>{s.trend}</td>
                  <td className={`px-3 py-2 ${tone(s.rsNifty)}`}>{fmt.pct(s.rsNifty, 0)}</td>
                  <td className="px-3 py-2">{s.rsPercentile != null ? fmt.n(s.rsPercentile, 0) : "—"}</td>
                  <td className="px-3 py-2">{s.momentumRank != null ? <>#{s.momentumRank} <span className="text-dim">({fmt.n(s.momentumScore, 0)})</span></> : <span className="text-dim">—</span>}</td>
                  {ORDER.map((id) => {
                    const x = s.strategies.find((y) => y.strategyId === id);
                    return <td key={id} className="px-3 py-2">{!x ? <span className="text-dim">off</span> : x.status === "no" ? <span className="text-dim">{x.passed}/{x.total}</span> : <Chip tone={STATUS_CHIP[x.status].tone}>{STATUS_CHIP[x.status].text}</Chip>}</td>;
                  })}
                </tr>
              ))}</tbody>
            </table>
          </div>
          {rows.length > n && <button type="button" onClick={() => setN(n + 60)} className="mt-3 text-sm text-muted underline hover:text-fg">Show more ({rows.length - n} left)</button>}
          <p className="mt-3 text-[11px] text-dim">Strategy columns: Buy, Watch, Holding (simulated), or how many of the strategy's conditions pass today. Past returns are not a buy reason here.</p>
        </>
      )}
      <ErrorLine error={scan.error} />
    </Panel>
  );
}
