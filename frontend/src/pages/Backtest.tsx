import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiText, apiUrl } from "../lib/api";
import { ORDER, STATUS_TEXT, StrategyDot, useLeaderboard, useStrategies } from "../lib/strategies";
import { AdminNote, ErrorLine, useAdminToken } from "../components/AdminNote";
import { ParamEditor } from "../components/ParamEditor";
import { Button, Chip, Empty, Figure, LineChart, PageTitle, Panel, Progress, Seg, fmt, tone } from "../components/ui";
import { SymbolSearch } from "../components/SymbolSearch";
import { rememberSettings } from "../lib/settings-sync";
import { Icon } from "../components/Icon";
import { TradeChart } from "../components/TradeChart";
import { HourlyBacktest } from "../components/HourlyBacktest";
import type { BacktestView, Benchmark, DataStatus, Group, Job, Leaderboard, Metrics, PeriodReturn, PriceImportResult, SettingsResponse } from "../types";

const YEARS = 11;
const GROUPS: { id: Group; name: string }[] = [{ id: "large", name: "NIFTY 100" }, { id: "mid", name: "Midcap 150" }, { id: "small", name: "Smallcap 250" }];

export function Backtest() {
  const [jobId, setJobId] = useState<string | null>(null);
  return (
    <div>
      <HourlyBacktest />
      <PageTitle title="Backtest">
        Test the strategies on up to 10 years of NSE daily prices: signals at the close, fills at the next open with slippage, Zerodha delivery charges, and the same risk limits as the alerts.
      </PageTitle>
      <AdminNote />
      <div className="flex flex-col gap-4">
        <History />
        <Ranking />
        <RunForm onRun={setJobId} />
        {jobId && <Result id={jobId} onClose={() => setJobId(null)} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ price history

function History() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["data"], queryFn: () => api<DataStatus>("/engine/data"), refetchInterval: (s) => (s.state.data?.job?.status === "running" ? 3000 : false) });
  const load = useMutation({ mutationFn: () => api("/engine/data/load", { body: { years: YEARS }, adminToken: token }), onSuccess: () => qc.invalidateQueries({ queryKey: ["data"] }) });
  const stop = useMutation({ mutationFn: () => api("/engine/data/stop", { body: {}, adminToken: token }), onSuccess: () => qc.invalidateQueries({ queryKey: ["data"] }) });
  const upload = useMutation({ mutationFn: async (file: File) => apiText<PriceImportResult>("/engine/data/prices", await file.text(), token), onSuccess: () => qc.invalidateQueries({ queryKey: ["data"] }) });
  const picker = useRef<HTMLInputElement>(null);
  const d = q.data, job = d?.job, running = job?.status === "running";
  const hasPrices = (d?.symbols ?? 0) > 0 || (d?.indexBars ?? 0) > 0;
  const years = d?.years ?? 0;
  return (
    <Panel title="Price history" aside={d?.symbols ? `${d.symbols} stocks, ${d.firstDate} to ${d.lastDate}` : "Not loaded"}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted">
          {years >= 9 ? `${years} years of daily prices loaded: ready to backtest.` : `Backtests need about ${YEARS} years of daily prices for every stock (10 years tested after a year of warm-up). Loading takes 6 to 10 minutes with Kite connected and stays until the server restarts. A stock listed more recently is tested from its first day; no prices are invented.`}
        </p>
        <div className="flex shrink-0 gap-2">
          {running ? <Button variant="quiet" disabled={!token} onClick={() => stop.mutate()}>Stop</Button>
            : <Button variant={years >= 9 ? "quiet" : "primary"} disabled={!token || load.isPending} onClick={() => load.mutate()}>{years >= 9 ? "Update history" : `Load ${YEARS} years`}</Button>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {hasPrices ? <a href={apiUrl("/engine/data/prices.csv")} className="inline-flex items-center gap-1 text-gold underline"><Icon name="download" size={14} />Download prices CSV</a> : <span className="text-muted">Download is available once prices are loaded.</span>}
        <input ref={picker} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
        <button type="button" disabled={!token || upload.isPending || running} onClick={() => picker.current?.click()} className="rounded-md border border-line px-3 py-1.5 text-gold hover:border-gold disabled:opacity-50">{upload.isPending ? "Uploading…" : "Upload prices CSV"}</button>
        <span className="text-muted">Same format as the download. Replaces the days it lists; run a scan to use them.</span>
      </div>
      {upload.data && (
        <div className="mt-2 text-xs">
          <p className="text-up">Added {upload.data.rows.toLocaleString("en-IN")} price rows for {upload.data.stocks} stocks{upload.data.index ? " and the index" : ""}.{upload.data.skipped ? ` ${upload.data.skipped.toLocaleString("en-IN")} rows were skipped.` : ""}</p>
          {upload.data.errors.length > 0 && <ul className="mt-1 list-disc pl-5 text-gold">{upload.data.errors.slice(0, 5).map((x) => <li key={x}>{x}</li>)}</ul>}
        </div>
      )}
      <ErrorLine error={upload.error} />
      {running && job && <div className="mt-3"><div className="tnum mb-1 text-xs text-muted">{job.done} of {job.total} stocks</div><Progress value={job.done} max={job.total} /></div>}
      {job?.failed.length ? <p className="mt-2 text-xs text-gold">Could not load {job.failed.length}: {job.failed.slice(0, 12).join(", ")}{job.failed.length > 12 ? "…" : ""}</p> : null}
      {job?.error && <p className="mt-2 text-xs text-down">{job.error}</p>}
      <ErrorLine error={load.error ?? stop.error} />
    </Panel>
  );
}

// ------------------------------------------------------------------ ranking

function Ranking() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const lb = useLeaderboard();
  const [job, setJob] = useState<string | null>(null);
  const run = useMutation({ mutationFn: () => api<{ id: string }>("/engine/compare", { body: { years: 10 }, adminToken: token }), onSuccess: (r) => setJob(r.id) });
  const poll = useQuery({ queryKey: ["job", job], queryFn: () => api<Job<Leaderboard>>(`/engine/jobs/${job}`), enabled: !!job, refetchInterval: (s) => (s.state.data?.status === "running" ? 2500 : false) });
  useEffect(() => { if (poll.data?.status === "done") { void qc.invalidateQueries({ queryKey: ["leaderboard"] }); void qc.invalidateQueries({ queryKey: ["strategies"] }); } }, [poll.data?.status, qc]);
  const board = lb.data?.board ?? null;
  const running = poll.data?.status === "running";
  return (
    <Panel title="Compare and rank the three strategies" aside={board && `Tested ${board.from} to ${board.to}${lb.data?.cached ? ", saved in this browser" : ""}`}>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted">
          Each strategy runs alone on the same 10 years and capital. The ranking uses the Sharpe ratio of the last 30% of the period, which was never used to choose settings. A strategy needs 20 closed trades and 3 years to be ranked, and is marked as a leader only if it made money out of sample.
        </p>
        <Button className="shrink-0" disabled={!token || running || run.isPending} onClick={() => run.mutate()}>{running ? "Testing…" : board ? "Run again" : "Compare all three"}</Button>
      </div>
      {running && <p className="mb-3 text-xs text-muted">{poll.data?.progress}… This takes a few minutes.</p>}
      {poll.data?.status === "failed" && <p className="mb-3 text-sm text-down">{poll.data.error}</p>}
      <ErrorLine error={run.error} />
      {!board ? <Empty>No comparison yet. Load the price history first. Until there are real results, no strategy is called better than another.</Empty> : <BoardTable board={board} />}
    </Panel>
  );
}

function BoardTable({ board }: { board: Leaderboard }) {
  const rows = [...board.rows].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  const head = ["Rank", "Strategy", "Sharpe (test)", "Yearly (test)", "Yearly (all)", "Worst fall", "Profit factor", "Win rate", "Trades"];
  return (
    <>
      <div className="-mx-4 overflow-x-auto sm:-mx-5">
        <table className="narrow tnum w-full min-w-[760px] text-sm">
          <thead className="text-left text-xs text-muted"><tr>{head.map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`border-t border-line ${r.status === "top" ? "bg-gold/[0.04]" : ""}`}>
                <td className="px-4 py-2.5 sm:px-5">{r.status === "top" ? <Chip tone="gold">{r.rank}</Chip> : r.rank ?? <span className="text-dim">—</span>}</td>
                <td className="px-4 py-2.5 sm:px-5"><div className="flex items-center gap-2 font-semibold"><StrategyDot id={r.id} />{r.name}</div><div className="text-xs text-muted">{r.status === "top" || r.status === "ranked" ? STATUS_TEXT[r.status] : `${STATUS_TEXT[r.status]}. ${r.why}`}</div></td>
                <td className="px-4 py-2.5 font-semibold sm:px-5">{fmt.n(r.outOfSample?.sharpe)}</td>
                <td className={`px-4 py-2.5 sm:px-5 ${tone(r.outOfSample?.cagrPct)}`}>{fmt.pct(r.outOfSample?.cagrPct, 1)}</td>
                <td className={`px-4 py-2.5 sm:px-5 ${tone(r.metrics?.cagrPct)}`}>{fmt.pct(r.metrics?.cagrPct, 1)}</td>
                <td className={`px-4 py-2.5 sm:px-5 ${r.metrics ? "text-down" : "text-dim"}`}>{r.metrics ? fmt.pct(-r.metrics.maxDrawdownPct, 1) : "—"}</td>
                <td className="px-4 py-2.5 sm:px-5">{fmt.n(r.metrics?.profitFactor)}</td>
                <td className="px-4 py-2.5 sm:px-5">{r.metrics?.winRatePct != null ? `${r.metrics.winRatePct.toFixed(0)}%` : "—"}</td>
                <td className="px-4 py-2.5 sm:px-5">{r.metrics?.positions ?? "—"}</td>
              </tr>
            ))}
            {board.benchmark && <BenchRow b={board.benchmark} />}
          </tbody>
        </table>
      </div>
      {board.warnings.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-gold">{board.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <p className="mt-3 text-xs text-dim">Results after costs and slippage. Past results do not promise future returns.</p>
    </>
  );
}

const BenchRow = ({ b }: { b: Benchmark }) => (
  <tr className="border-t border-line text-muted">
    <td className="px-4 py-2.5 sm:px-5" />
    <td className="px-4 py-2.5 sm:px-5">{b.name} bought and held</td>
    <td className="px-4 py-2.5 sm:px-5">—</td><td className="px-4 py-2.5 sm:px-5">—</td>
    <td className={`px-4 py-2.5 sm:px-5 ${tone(b.cagrPct)}`}>{fmt.pct(b.cagrPct, 1)}</td>
    <td className="px-4 py-2.5 sm:px-5">{fmt.pct(-b.maxDrawdownPct, 1)}</td>
    <td className="px-4 py-2.5 sm:px-5" colSpan={3} />
  </tr>
);

// ------------------------------------------------------------------ run a backtest

function RunForm({ onRun }: { onRun: (id: string) => void }) {
  const token = useAdminToken();
  const strategies = useStrategies();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<SettingsResponse>("/engine/settings") });
  const items = useMemo(() => [...(strategies.data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)), [strategies.data]);
  const [params] = useSearchParams();
  const [pick, setPick] = useState<string>(ORDER.includes(params.get("strategy") ?? "") ? params.get("strategy")! : "swing-improved");
  const [groups, setGroups] = useState<Group[]>(["large", "mid", "small"]);
  const [scope, setScope] = useState<"lists" | "stocks">(params.get("symbol") ? "stocks" : "lists");
  const [symbols, setSymbols] = useState<string[]>(params.get("symbol") ? [params.get("symbol")!.toUpperCase()] : []);
  const [capital, setCapital] = useState<string>("");
  const [period, setPeriod] = useState<"years" | "dates">("years");
  const [years, setYears] = useState(1);
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [extra, setExtra] = useState({ walkForward: false, sensitivity: false });
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (settings.data && !capital) setCapital(String(settings.data.settings.capital)); }, [settings.data, capital]);
  const together = pick === "all";
  const s = items.find((x) => x.id === pick);
  const run = useMutation({
    mutationFn: () => api<{ id: string }>("/engine/backtests", {
      body: {
        strategies: together ? items.filter((x) => x.enabled).map((x) => x.id) : [pick],
        ...(scope === "stocks" ? { symbols } : { universes: groups }), capital: Number(capital) || undefined,
        ...(period === "years" ? { years } : { from: from || undefined, to: to || undefined }),
        analyses: { split: true, ...(together ? {} : extra) },
      }, adminToken: token,
    }),
    onSuccess: (r) => { onRun(r.id); setTimeout(() => document.getElementById("result")?.scrollIntoView({ behavior: "smooth" }), 50); },
  });
  const field = "mt-1 block rounded-lg border border-line bg-ink px-3 py-2 text-sm text-fg";
  return (
    <Panel title="Run a backtest">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Strategy">
        {items.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={pick === x.id} onClick={() => setPick(x.id)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${pick === x.id ? "border-gold/60 bg-gold/10 text-fg" : "border-line text-muted hover:text-fg"}`}>
            <StrategyDot id={x.id} />{x.number}. {x.name}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={together} onClick={() => setPick("all")} className={`rounded-lg border px-3 py-2 text-sm ${together ? "border-gold/60 bg-gold/10 text-fg" : "border-line text-muted hover:text-fg"}`}>All three together</button>
      </div>
      <p className="mt-3 max-w-3xl text-sm text-muted">
        {together ? `The enabled strategies share one account, split as in Settings (${items.filter((x) => x.enabled).map((x) => `${x.name} ${x.capitalPct}%`).join(", ")}), with the shared position limit and sector cap: the same way the alerts are worked out.` : s?.summary}
      </p>

      <div className="mt-4">
        <div className="mb-2 text-xs text-muted">Stocks to test</div>
        <Seg<"lists" | "stocks"> label="Stocks to test" value={scope} onChange={setScope} options={[{ value: "lists", label: "Stock lists" }, { value: "stocks", label: "Chosen stocks" }]} />
        {scope === "stocks" ? (
          <div className="mt-3">
            <SymbolSearch label="Add a stock" placeholder="Add a stock: symbol or company" keepOpen onPick={(x) => setSymbols((list) => (list.includes(x) || list.length >= 30 ? list : [...list, x]))} />
            <div className="mt-2 flex flex-wrap gap-2">
              {symbols.map((x) => (
                <span key={x} className="inline-flex items-center gap-1.5 rounded-chip border border-line bg-raised px-2 py-1 text-sm">
                  {x}<button type="button" aria-label={`Remove ${x}`} onClick={() => setSymbols(symbols.filter((y) => y !== x))} className="text-muted hover:text-fg"><Icon name="x" size={14} /></button>
                </span>
              ))}
              {!symbols.length && <span className="text-xs text-dim">No stocks yet. Search above; any NSE stock works while Kite is connected (up to 30).</span>}
            </div>
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap gap-4">
            {GROUPS.map((g) => (
              <label key={g.id} className="flex items-center gap-2 text-sm text-fg">
                <input type="checkbox" className="accent-[#F2B84B]" checked={groups.includes(g.id)} onChange={(e) => setGroups(e.target.checked ? [...groups, g.id] : groups.filter((x) => x !== g.id))} />{g.name}
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label className="text-xs text-muted">Capital (₹)
          <input type="number" inputMode="numeric" min={10000} step={10000} value={capital} onChange={(e) => setCapital(e.target.value)} className={`tnum w-full ${field}`} />
        </label>
        <div className="text-xs text-muted">
          <span>Period</span>
          <div className="mt-1 flex gap-1">
            {(["years", "dates"] as const).map((k) => <button key={k} type="button" aria-pressed={period === k} onClick={() => setPeriod(k)} className={`rounded-md px-2 py-1 ${period === k ? "bg-raised text-fg" : "text-muted"}`}>{k === "years" ? "Last years" : "Dates"}</button>)}
          </div>
          {period === "years" ? (
            <select value={years} onChange={(e) => setYears(Number(e.target.value))} className={`w-full ${field}`} aria-label="Years">{[1, 3, 5, 7, 10].map((y) => <option key={y} value={y}>{y} years</option>)}</select>
          ) : (
            <div className="flex gap-2"><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className={`w-full ${field}`} /><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className={`w-full ${field}`} /></div>
          )}
        </div>
        <fieldset className="text-xs text-muted" disabled={together}>
          <legend>Extra checks{together ? " (one strategy only)" : ""}</legend>
          <div className="mt-1.5 flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-sm text-fg"><input type="checkbox" className="accent-[#F2B84B]" checked disabled />In-sample and out-of-sample</label>
            <label className="flex items-center gap-2 text-sm text-fg"><input type="checkbox" className="accent-[#F2B84B]" checked={extra.walkForward && !together} onChange={(e) => setExtra({ ...extra, walkForward: e.target.checked })} />Walk-forward</label>
            <label className="flex items-center gap-2 text-sm text-fg"><input type="checkbox" className="accent-[#F2B84B]" checked={extra.sensitivity && !together} onChange={(e) => setExtra({ ...extra, sensitivity: e.target.checked })} />Compare setting variants</label>
          </div>
        </fieldset>
      </div>

      {s && !together && (
        <details className="mt-4 rounded-lg border border-line px-3 py-2">
          <summary className="cursor-pointer text-sm">Strategy settings{s.edited ? " (edited)" : ""}</summary>
          <div className="pt-3"><ParamEditor s={s} onChanged={setDirty} /></div>
        </details>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button disabled={!token || run.isPending || dirty || (scope === "lists" ? !groups.length : !symbols.length)} onClick={() => run.mutate()}>Run backtest</Button>
        {dirty && <span className="text-xs text-gold">Save the strategy settings first.</span>}
        {scope === "lists" && !groups.length && <span className="text-xs text-gold">Choose at least one stock list.</span>}
        {scope === "stocks" && !symbols.length && <span className="text-xs text-gold">Add at least one stock.</span>}
        {scope === "stocks" && symbols.length > 0 && <span className="text-xs text-dim">Prices for these stocks are loaded from Kite first if needed.</span>}
      </div>
      <ErrorLine error={run.error ?? strategies.error} />
    </Panel>
  );
}

// ------------------------------------------------------------------ result

function Result({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["job", id], queryFn: () => api<Job<BacktestView>>(`/engine/jobs/${id}`), refetchInterval: (s) => (s.state.data?.status === "running" ? 2000 : false) });
  const job = q.data, r = job?.result;
  return (
    <Panel id="result" title={r ? `Result: ${r.strategies.map((s) => s.name).join(" + ")}` : "Backtest"} aside={<button type="button" onClick={onClose} className="inline-flex items-center gap-1 hover:text-fg"><Icon name="x" size={14} />Close</button>}>
      <ErrorLine error={q.error} />
      {!job || job.status === "running" ? <p className="py-8 text-sm text-muted">{job?.progress ?? "Starting"}… A 10-year test of 500 stocks takes about a minute.</p>
        : job.status === "failed" ? <p className="text-sm text-down">{job.error}</p>
          : r && <ResultBody id={id} r={r} />}
    </Panel>
  );
}

function MetricGrid({ m, b }: { m: Metrics; b: Benchmark | null }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
      <Figure label="Yearly return (CAGR)" value={fmt.pct(m.cagrPct, 1)} className={tone(m.cagrPct)} />
      <Figure label="Total return after costs" value={fmt.pct(m.totalReturnPct, 1)} className={tone(m.totalReturnPct)} />
      <Figure label="Before costs (approx.)" value={fmt.pct(m.grossReturnPct, 1)} />
      <Figure label={b ? `${b.name} yearly` : "Benchmark"} value={b ? fmt.pct(b.cagrPct, 1) : "—"} className="text-muted" />
      <Figure label="Worst fall from a high" value={fmt.pct(-m.maxDrawdownPct, 1)} className="text-down" />
      <Figure label="Sharpe ratio" value={fmt.n(m.sharpe)} />
      <Figure label="Sortino ratio" value={fmt.n(m.sortino)} />
      <Figure label="Calmar ratio" value={fmt.n(m.calmar)} />
      <Figure label="Trades" value={m.positions} />
      <Figure label="Win rate" value={m.winRatePct != null ? `${m.winRatePct.toFixed(0)}%` : "—"} />
      <Figure label="Profit factor" value={fmt.n(m.profitFactor)} />
      <Figure label="Average win, loss" value={<><span className="text-up">{fmt.pct(m.avgWinPct, 1)}</span> <span className="text-down">{fmt.pct(m.avgLossPct, 1)}</span></>} />
      <Figure label="Average holding" value={m.avgHoldingDays != null ? `${fmt.n(m.avgHoldingDays, 0)} days` : "—"} />
      <Figure label="Turnover per year" value={m.turnoverPerYear != null ? `${fmt.n(m.turnoverPerYear, 1)}×` : "—"} />
      <Figure label="Costs per year" value={m.costDragPctPerYear != null ? `${m.costDragPctPerYear.toFixed(2)}%` : "—"} />
      <Figure label="Time invested" value={m.exposurePct != null ? `${fmt.n(m.exposurePct, 0)}%` : "—"} />
    </div>
  );
}

function ResultBody({ id, r }: { id: string; r: BacktestView }) {
  const m = r.run.metrics, eq = r.run.equity;
  // the trade chart opens on the stock of the newest trade; tapping a trade below shows that one
  const newest = r.run.trades[r.run.trades.length - 1];
  const [pick, setPick] = useState<{ symbol: string; positionId?: string } | null>(newest ? { symbol: newest.symbol, positionId: newest.positionId } : r.run.traded?.[0] ? { symbol: r.run.traded[0].symbol } : null);
  const chartRef = useRef<HTMLDivElement>(null);
  const show = (symbol: string, positionId?: string) => {
    setPick({ symbol, positionId });
    chartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted">
        {r.run.from} to {r.run.to} on {r.symbols?.length ? r.symbols.join(", ") : r.universes.map((g) => GROUPS.find((x) => x.id === g)?.name).join(", ")} (prices available {r.dataFrom} to {r.dataTo}). ₹{fmt.inr(m.startEquity, 0)} became{" "}
        <span className={`font-semibold ${tone(m.endEquity - m.startEquity)}`}>₹{fmt.inr(m.endEquity, 0)}</span> after ₹{fmt.inr(m.costs, 0)} in charges and ₹{fmt.inr(m.slippage, 0)} of slippage.
      </p>
      {r.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-gold">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <MetricGrid m={m} b={r.benchmark} />
      {r.split && (
        <div className="grid gap-4 sm:grid-cols-2">
          {([["Earlier 70% (in-sample)", r.split.inSample], [`Later 30% from ${r.split.splitDate} (out-of-sample)`, r.split.outOfSample]] as const).map(([t, x]) => (
            <div key={t} className="rounded-lg border border-line p-3">
              <div className="mb-2 text-xs text-muted">{t}</div>
              <div className="grid grid-cols-3 gap-3"><Figure label="Yearly" value={fmt.pct(x.cagrPct, 1)} className={tone(x.cagrPct)} /><Figure label="Sharpe" value={fmt.n(x.sharpe)} /><Figure label="Worst fall" value={fmt.pct(-x.maxDrawdownPct, 1)} className="text-down" /></div>
            </div>
          ))}
          <p className="text-xs text-muted sm:col-span-2">The later part is the honest test: no setting was chosen on it. Much worse results there suggest the strategy is fitted to the past.</p>
        </div>
      )}
      <div>
        <div className="mb-1 text-xs text-muted">Account value</div>
        <LineChart series={[{ name: "Account value", color: "#F2B84B", values: eq.map((p) => p.equity) }]} height={180} />
        <div className="mb-1 mt-3 text-xs text-muted">Fall from the previous high</div>
        <LineChart series={[{ name: "Drawdown", color: "#E5574F", values: eq.map((p) => -p.drawdownPct) }]} height={80} />
      </div>
      <Returns yearly={r.run.yearly} monthly={r.run.monthly} bench={r.benchmark?.name ?? "NIFTY 50"} />
      {r.walkForward && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Walk-forward</h3>
          <p className="mb-2 text-xs text-muted">{r.walkForward.note}</p>
          <SmallTable head={["Test period", "Settings chosen", "Yearly", "Sharpe", "Worst fall"]} rows={r.walkForward.folds.map((f) => [`${f.testFrom} to ${f.testTo}`, f.chosen, <span key="c" className={tone(f.test.cagrPct)}>{fmt.pct(f.test.cagrPct, 1)}</span>, fmt.n(f.test.sharpe), fmt.pct(-f.test.maxDrawdownPct, 1)])} />
        </div>
      )}
      {r.sensitivity && r.strategies.length === 1 && <Variants r={r} />}
      <div ref={chartRef} className="scroll-mt-24"><TradeChart id={id} r={r} pick={pick} onPick={setPick} /></div>
      <Trades id={id} r={r} onChart={show} />
    </div>
  );
}

/** Setting variants side by side, best out-of-sample Sharpe first, with a button to use one. */
function Variants({ r }: { r: BacktestView }) {
  const token = useAdminToken();
  const qc = useQueryClient();
  const id = r.strategies[0].id;
  const [done, setDone] = useState<string | null>(null);
  const apply = useMutation({
    mutationFn: (params: Record<string, unknown>) => api(`/engine/strategies/${id}/params`, { method: "PUT", body: { params }, adminToken: token }),
    onSuccess: (_d, params) => { setDone(JSON.stringify(params)); void qc.invalidateQueries({ queryKey: ["strategies"] }); void rememberSettings(); },
  });
  const rows = [...(r.sensitivity ?? [])].sort((a, b) => (b.outOfSample?.sharpe ?? -99) - (a.outOfSample?.sharpe ?? -99));
  const best = rows[0];
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">Setting variants</h3>
      <p className="mb-2 max-w-3xl text-xs text-muted">Each variant changes one or two settings. They are sorted by the Sharpe ratio of the last 30% of the period, the fairest test here. Prefer a variant that is also good over the whole period and has enough trades; a winner by a small margin may be luck.</p>
      <div className="-mx-4 overflow-x-auto sm:-mx-5">
        <table className="narrow tnum w-full min-w-[680px] text-sm [&_td]:align-top">
          <thead className="text-left text-xs text-muted"><tr>{["Variant", "Sharpe (last 30%)", "Yearly (last 30%)", "Yearly (all)", "Worst fall", "Profit factor", "Trades"].map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
          <tbody>{rows.map((x) => {
            const current = x.name === "Current settings";
            const applied = done === JSON.stringify(x.params);
            return (
              <tr key={x.name} className={`border-t border-line ${x === best ? "bg-gold/[0.05]" : ""}`}>
                <td className="py-2 pl-4 pr-3 align-top sm:pl-5">
                  <div className="flex flex-wrap items-center gap-2">{x.name}{x === best && <Chip tone="gold">Best</Chip>}</div>
                  <div className="mt-1.5">{current ? <span className="text-xs text-dim">In use now</span> : applied ? <span className="text-xs text-up">Applied. New scans use these settings.</span> : <Button variant="quiet" className="px-2.5 py-1 text-xs" disabled={!token || apply.isPending} onClick={() => apply.mutate(x.params)}>Use these settings</Button>}</div>
                </td>
                <td className="px-3 py-2 font-semibold">{fmt.n(x.outOfSample?.sharpe)}</td>
                <td className={`px-3 py-2 ${tone(x.outOfSample?.cagrPct)}`}>{fmt.pct(x.outOfSample?.cagrPct, 1)}</td>
                <td className={`px-3 py-2 ${tone(x.metrics.cagrPct)}`}>{fmt.pct(x.metrics.cagrPct, 1)}</td>
                <td className="px-3 py-2 text-down">{fmt.pct(-x.metrics.maxDrawdownPct, 1)}</td>
                <td className="px-3 py-2">{fmt.n(x.metrics.profitFactor)}</td>
                <td className="px-3 py-2">{x.metrics.positions}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <ErrorLine error={apply.error} />
    </div>
  );
}

function SmallTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-5">
      <table className="narrow tnum w-full min-w-[480px] text-sm">
        <thead className="text-left text-xs text-muted"><tr>{head.map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
        <tbody>{rows.map((row, k) => <tr key={k} className="border-t border-line">{row.map((c, j) => <td key={j} className="px-4 py-2 sm:px-5">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function Returns({ yearly, monthly, bench }: { yearly: PeriodReturn[]; monthly: PeriodReturn[]; bench: string }) {
  const byYear = new Map<string, Map<number, number>>();
  for (const m of monthly) { const [y, mo] = m.period.split("-"); if (!byYear.has(y)) byYear.set(y, new Map()); byYear.get(y)!.set(Number(mo) - 1, m.returnPct); }
  const cell = (v: number | undefined) => {
    if (v == null) return <td className="px-1.5 py-1 text-center text-dim">·</td>;
    const a = Math.min(1, Math.abs(v) / 8);
    return <td className="px-1.5 py-1 text-center" style={{ background: v >= 0 ? `rgba(45,184,157,${0.1 + a * 0.45})` : `rgba(229,87,79,${0.1 + a * 0.45})` }}>{v.toFixed(1)}</td>;
  };
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">Returns by year and month</h3>
      <div className="-mx-4 overflow-x-auto sm:-mx-5">
        <table className="narrow tnum w-full min-w-[720px] text-xs">
          <thead className="text-muted"><tr><th className="px-4 pb-2 text-left font-medium sm:px-5">Year</th>{MONTHS.map((m) => <th key={m} className="px-1.5 pb-2 font-medium">{m}</th>)}<th className="px-3 pb-2 text-right font-medium">Year</th><th className="px-4 pb-2 text-right font-medium sm:px-5">{bench}</th></tr></thead>
          <tbody>
            {yearly.map((y) => (
              <tr key={y.period} className="border-t border-line">
                <td className="px-4 py-1 font-semibold sm:px-5">{y.period}</td>
                {MONTHS.map((_, k) => <Cell key={k}>{cell(byYear.get(y.period)?.get(k))}</Cell>)}
                <td className={`px-3 py-1 text-right font-semibold ${tone(y.returnPct)}`}>{fmt.pct(y.returnPct, 1)}</td>
                <td className={`px-4 py-1 text-right sm:px-5 ${tone(y.benchmarkPct)}`}>{fmt.pct(y.benchmarkPct, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] text-dim">Monthly returns in %, after costs. The first and last years may be part-years.</p>
    </div>
  );
}
const Cell = ({ children }: { children: React.ReactNode }) => <>{children}</>;

function Trades({ id, r, onChart }: { id: string; r: BacktestView; onChart: (symbol: string, positionId: string) => void }) {
  const [n, setN] = useState(25);
  const trades = [...r.run.trades].reverse();
  const head = ["Stock", "Strategy", "Bought", "Sold", "Days", "Buy", "Stop", "Targets", "Sell", "Qty", "Charges", "Profit after costs", "Why it closed"];
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Trades <span className="tnum font-normal text-muted">({r.run.tradeCount}, newest first; tap a stock for its chart)</span></h3>
        <div className="flex flex-wrap gap-4 text-xs">
          {[["trades.csv", "Trades"], ["equity.csv", "Account value"], ["returns.csv", "Yearly and monthly returns"]].map(([f, t]) => (
            <a key={f} href={apiUrl(`/engine/jobs/${id}/${f}`)} className="inline-flex items-center gap-1 text-muted underline hover:text-fg"><Icon name="download" size={14} />{t} CSV</a>
          ))}
        </div>
      </div>
      {!trades.length ? <Empty>No closed trades.</Empty> : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="narrow tnum w-full min-w-[1080px] text-sm">
            <thead className="text-left text-xs text-muted"><tr>{head.map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
            <tbody>{trades.slice(0, n).map((t, k) => (
              <tr key={`${t.positionId}-${t.exitDate}-${k}`} className="border-t border-line">
                <td className="py-2 pl-4 pr-3 font-semibold sm:pl-5"><button type="button" onClick={() => onChart(t.symbol, t.positionId)} className="inline-flex items-center gap-1 text-left text-gold underline decoration-gold/40 underline-offset-2" aria-label={`Chart of ${t.symbol}, trade of ${t.entryDate}`}>{t.symbol}<Icon name="chart" size={13} /></button></td>
                <td className="px-3 py-2"><StrategyDot id={t.strategyId} /></td>
                <td className="whitespace-nowrap px-3 py-2 text-muted">{t.entryDate}</td><td className="whitespace-nowrap px-3 py-2 text-muted">{t.exitDate}</td><td className="px-3 py-2">{t.daysHeld}</td>
                <td className="px-3 py-2">{fmt.inr(t.entryPrice)}</td><td className="px-3 py-2 text-down">{fmt.inr(t.initialStop)}</td>
                <td className="px-3 py-2 text-up">{t.target1 != null ? `${fmt.inr(t.target1)}${t.target2 != null ? `, ${fmt.inr(t.target2)}` : ""}` : "—"}</td>
                <td className="px-3 py-2">{fmt.inr(t.exitPrice)}</td><td className="px-3 py-2">{t.qty}{t.remainingQty > 0 ? <span className="text-dim"> ({t.remainingQty} left)</span> : null}</td>
                <td className="px-3 py-2 text-muted">{fmt.inr(t.costs, 0)}</td>
                <td className={`px-3 py-2 font-semibold ${tone(t.netPnl)}`}>{fmt.signed(t.netPnl, 0)}</td><td className="px-3 py-2 text-muted">{t.exitReason}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {trades.length > n && <Button variant="quiet" className="mt-3" onClick={() => setN(n + 50)}>Show more</Button>}
    </div>
  );
}
