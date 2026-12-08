import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiUrl } from "../lib/api";
import { rankOf, rankSortKey, useLeaderboard, STATUS_TEXT } from "../lib/strategies";
import { AdminNote, ErrorLine, useAdminToken } from "../components/AdminNote";
import { Button, Chip, Empty, Figure, LineChart, PageTitle, Panel, Progress, fmt, tone } from "../components/ui";
import { Icon } from "../components/Icon";
import type { BacktestView, DataStatus, Job, Leaderboard, Metrics, ParamValue, Strategy } from "../types";

const YEARS = 11;

export function Backtest() {
  const [jobId, setJobId] = useState<string | null>(null);
  return (
    <div>
      <PageTitle title="Backtest">
        Test each strategy on up to 10 years of NSE daily prices, after Zerodha delivery costs and slippage. The ranking decides which strategies' alerts come first on the Signals page.
      </PageTitle>
      <AdminNote />
      <div className="flex flex-col gap-4">
        <History />
        <Ranking />
        <StrategyList onRun={setJobId} />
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
  const d = q.data, job = d?.job, running = job?.status === "running";
  const years = d?.firstDate && d.lastDate ? (Date.parse(d.lastDate) - Date.parse(d.firstDate)) / (365.25 * 86_400_000) : 0;
  return (
    <Panel title="Step 1: price history" aside={d?.symbols ? `${d.symbols} stocks, ${fmt.date(d.firstDate)} ${d.firstDate?.slice(0, 4)} to ${fmt.date(d.lastDate)} ${d.lastDate?.slice(0, 4)}` : "Not loaded"}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted">
          {years >= 9 ? `${years.toFixed(1)} years loaded: ready to backtest and rank.` : `Backtests need about ${YEARS} years of daily prices for every stock. Loading takes about 6 to 10 minutes with Kite connected, and stays until the server restarts.`}
        </p>
        <div className="flex shrink-0 gap-2">
          {running ? <Button variant="quiet" disabled={!token} onClick={() => stop.mutate()}>Stop</Button>
            : <Button variant={years >= 9 ? "quiet" : "primary"} disabled={!token || load.isPending} onClick={() => load.mutate()}>{years >= 9 ? "Update history" : `Load ${YEARS} years`}</Button>}
        </div>
      </div>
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
    <Panel title="Step 2: rank the strategies" aside={board && `Tested ${fmt.date(board.from)} ${board.from.slice(0, 4)} to ${fmt.date(board.to)} ${board.to.slice(0, 4)}${lb.data?.cached ? ", saved in this browser" : ""}`}>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted">
          Each strategy is backtested over 10 years. Ranking uses the Sharpe ratio on the last 30% of the period, which the settings were never tuned on. A strategy needs at least 20 trades and 3 years to be ranked; the top 3 that made money there are marked.
        </p>
        <Button className="shrink-0" disabled={!token || running || run.isPending} onClick={() => run.mutate()}>{running ? "Ranking…" : board ? "Rank again" : "Rank all strategies"}</Button>
      </div>
      {running && <p className="mb-3 text-xs text-muted">{poll.data?.progress}… This takes a few minutes.</p>}
      {poll.data?.status === "failed" && <p className="mb-3 text-sm text-down">{poll.data.error}</p>}
      <ErrorLine error={run.error} />
      {!board ? <Empty>No ranking yet. Load the price history, then rank. Until then, alerts are listed by strategy number.</Empty> : <BoardTable board={board} />}
    </Panel>
  );
}

function BoardTable({ board }: { board: Leaderboard }) {
  const rows = [...board.rows].sort((a, b) => rankSortKey(a) - rankSortKey(b));
  return (
    <>
      <div className="-mx-4 overflow-x-auto sm:-mx-5">
        <table className="narrow tnum w-full min-w-[720px] text-sm">
          <thead className="text-left text-xs text-muted">
            <tr>{["Rank", "Strategy", "Sharpe, test", "Yearly return", "Worst fall", "Trades", "Win rate", "Costs per year"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`border-t border-line ${r.status === "top" ? "bg-gold/[0.04]" : ""}`}>
                <td className="px-4 py-2.5 sm:px-5">{r.status === "top" ? <Chip tone="gold">{r.rank}</Chip> : r.rank ?? <span className="text-dim">—</span>}</td>
                <td className="px-4 py-2.5 sm:px-5"><div className="font-semibold">{r.name}</div><div className="text-xs text-muted">{r.status === "ranked" || r.status === "top" ? (r.kind === "portfolio" ? "Monthly list" : "Daily signals") : `${STATUS_TEXT[r.status]}. ${r.why}`}</div></td>
                <td className={`px-4 py-2.5 font-semibold sm:px-5 ${r.outOfSample ? "" : "text-dim"}`}>{fmt.n(r.outOfSample?.sharpe)}</td>
                <td className={`px-4 py-2.5 sm:px-5 ${tone(r.metrics?.cagrPct)}`}>{fmt.pct(r.metrics?.cagrPct, 1)}</td>
                <td className={`px-4 py-2.5 sm:px-5 ${r.metrics ? "text-down" : "text-dim"}`}>{r.metrics ? fmt.pct(-r.metrics.maxDrawdownPct, 1) : "—"}</td>
                <td className="px-4 py-2.5 sm:px-5">{r.metrics?.positions ?? "—"}</td>
                <td className="px-4 py-2.5 sm:px-5">{r.metrics?.winRatePct != null ? `${r.metrics.winRatePct.toFixed(0)}%` : "—"}</td>
                <td className="px-4 py-2.5 text-muted sm:px-5">{r.metrics?.costDragPctPerYear != null ? `${r.metrics.costDragPctPerYear.toFixed(2)}%` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {board.warnings.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-gold">{board.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <p className="mt-3 text-xs text-dim">Past results do not promise future returns. Stock lists are today's members, so delisted stocks are missing (survivorship bias) unless you add dated lists.</p>
    </>
  );
}

// ------------------------------------------------------------------ strategies

function StrategyList({ onRun }: { onRun: (id: string) => void }) {
  const q = useQuery({ queryKey: ["strategies"], queryFn: () => api<{ items: Strategy[]; note: string }>("/engine/strategies") });
  const lb = useLeaderboard();
  const [open, setOpen] = useState<string | null>(null);
  const items = useMemo(() => [...(q.data?.items ?? [])].sort((a, b) => a.number - b.number), [q.data]);
  return (
    <Panel title="Step 3: test one strategy" aside="Tap a strategy for its rules and settings">
      <ErrorLine error={q.error} />
      <ul className="-mx-4 divide-y divide-line sm:-mx-5">
        {items.map((s) => (
          <li key={s.id}>
            <button type="button" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raised/50 sm:px-5">
              <span className="tnum w-6 shrink-0 text-sm text-dim">{s.number}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{s.name}</span>
                <span className="block truncate text-xs text-muted">{s.kind === "portfolio" ? `Holds a list, rebalanced ${s.rebalance}` : "Daily buy and sell signals"}{s.edited ? ", settings edited" : ""}</span>
              </span>
              <RankChip board={lb.data?.board ?? null} id={s.id} />
              <Icon name="chevron" size={18} className={`shrink-0 text-muted transition-transform ${open === s.id ? "rotate-180" : ""}`} />
            </button>
            {open === s.id && <StrategyDetail s={s} onRun={onRun} />}
          </li>
        ))}
      </ul>
      {q.data && <p className="mt-3 text-xs text-dim">{q.data.note}</p>}
    </Panel>
  );
}

function RankChip({ board, id }: { board: Leaderboard | null; id: string }) {
  const r = rankOf(board, id);
  if (!r) return null;
  if (r.status === "top") return <Chip tone="gold">Rank {r.rank}</Chip>;
  if (r.rank) return <Chip tone="line">Rank {r.rank}</Chip>;
  return <Chip tone="line">{STATUS_TEXT[r.status]}</Chip>;
}

function StrategyDetail({ s, onRun }: { s: Strategy; onRun: (id: string) => void }) {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, ParamValue>>(s.params);
  const [years, setYears] = useState(10);
  const [extra, setExtra] = useState({ walkForward: false, sensitivity: false });
  useEffect(() => setDraft(s.params), [s.params]);
  const changed = JSON.stringify(draft) !== JSON.stringify(s.params);
  const save = useMutation({ mutationFn: () => api<Strategy>(`/engine/strategies/${s.id}/params`, { method: "PUT", body: { params: draft }, adminToken: token }), onSuccess: () => qc.invalidateQueries({ queryKey: ["strategies"] }) });
  const reset = useMutation({ mutationFn: () => api<Strategy>(`/engine/strategies/${s.id}/params`, { method: "DELETE", adminToken: token }), onSuccess: () => qc.invalidateQueries({ queryKey: ["strategies"] }) });
  const run = useMutation({
    mutationFn: () => api<{ id: string }>("/engine/backtests", { body: { strategies: [s.id], years, analyses: { split: true, ...extra } }, adminToken: token }),
    onSuccess: (r) => { onRun(r.id); setTimeout(() => document.getElementById("result")?.scrollIntoView({ behavior: "smooth" }), 50); },
  });
  const keys = Object.keys(s.defaults);
  return (
    <div className="border-t border-line bg-ink/40 px-4 py-4 sm:px-5">
      <p className="max-w-3xl text-sm text-muted">{s.summary}</p>
      {(s.requires.fundamentals || s.requires.results) && <p className="mt-2 text-xs text-gold">Needs your {[s.requires.fundamentals && "fundamentals", s.requires.results && "results dates"].filter(Boolean).join(" and ")} file (Settings, Data files).</p>}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {keys.map((k) => <ParamInput key={k} name={k} value={draft[k] ?? s.defaults[k]} def={s.defaults[k]} choices={s.choices[k]} onChange={(v) => setDraft({ ...draft, [k]: v })} />)}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="quiet" disabled={!token || !changed || save.isPending} onClick={() => save.mutate()}>Save settings</Button>
        <Button variant="quiet" disabled={!token || !s.edited || reset.isPending} onClick={() => reset.mutate()}>Back to defaults</Button>
      </div>
      <ErrorLine error={save.error ?? reset.error} />
      <div className="mt-5 flex flex-wrap items-end gap-4 border-t border-line pt-4">
        <label className="text-xs text-muted">Years
          <select value={years} onChange={(e) => setYears(Number(e.target.value))} className="mt-1 block rounded-lg border border-line bg-ink px-3 py-2 text-sm text-fg">
            {[3, 5, 7, 10].map((y) => <option key={y} value={y}>{y} years</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={extra.walkForward} onChange={(e) => setExtra({ ...extra, walkForward: e.target.checked })} className="accent-[#F2B84B]" />Walk-forward check</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={extra.sensitivity} onChange={(e) => setExtra({ ...extra, sensitivity: e.target.checked })} className="accent-[#F2B84B]" />Settings sensitivity</label>
        <Button disabled={!token || run.isPending || changed} onClick={() => run.mutate()}>Run backtest</Button>
        {changed && <span className="text-xs text-gold">Save the settings first.</span>}
      </div>
      <ErrorLine error={run.error} />
    </div>
  );
}

const label = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).replace(/\bAtr\b/, "ATR").replace(/\bRsi\b/, "RSI").replace(/\bAdx\b/, "ADX").replace(/\bMa\b/, "MA");

function ParamInput({ name, value, def, choices, onChange }: { name: string; value: ParamValue; def: ParamValue; choices?: string[]; onChange: (v: ParamValue) => void }) {
  const cls = "mt-1 block w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-fg";
  const hint = value !== def ? <span className="text-gold"> (default {String(def)})</span> : null;
  if (typeof def === "boolean") return <label className="flex items-center gap-2 self-end py-2 text-sm"><input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} className="accent-[#F2B84B]" />{label(name)}{hint}</label>;
  return (
    <label className="text-xs text-muted">{label(name)}{hint}
      {choices?.length ? (
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} className={cls}>{choices.map((c) => <option key={c} value={c}>{c}</option>)}</select>
      ) : typeof def === "number" ? (
        <input type="number" inputMode="decimal" step="any" value={String(value)} onChange={(e) => onChange(e.target.value === "" ? def : Number(e.target.value))} className={`tnum ${cls}`} />
      ) : (
        <input value={String(value)} onChange={(e) => onChange(e.target.value)} className={cls} />
      )}
    </label>
  );
}

// ------------------------------------------------------------------ result

function Result({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["job", id], queryFn: () => api<Job<BacktestView>>(`/engine/jobs/${id}`), refetchInterval: (s) => (s.state.data?.status === "running" ? 2000 : false) });
  const job = q.data, r = job?.result;
  return (
    <Panel id="result" title={r ? `Result: ${r.strategies.map((s) => s.name).join(", ")}` : "Backtest"} aside={<button type="button" onClick={onClose} className="inline-flex items-center gap-1 hover:text-fg"><Icon name="x" size={14} />Close</button>}>
      <ErrorLine error={q.error} />
      {!job || job.status === "running" ? <p className="py-8 text-sm text-muted">{job?.progress ?? "Starting"}… A 10-year test of 500 stocks takes about a minute.</p>
        : job.status === "failed" ? <p className="text-sm text-down">{job.error}</p>
        : r && <ResultBody id={id} r={r} />}
    </Panel>
  );
}

function MetricGrid({ m }: { m: Metrics }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
      <Figure label="Total return" value={fmt.pct(m.totalReturnPct, 1)} className={tone(m.totalReturnPct)} />
      <Figure label="Yearly return" value={fmt.pct(m.cagrPct, 1)} className={tone(m.cagrPct)} />
      <Figure label="Worst fall from a high" value={fmt.pct(-m.maxDrawdownPct, 1)} className="text-down" />
      <Figure label="Sharpe ratio" value={fmt.n(m.sharpe)} />
      <Figure label="Trades" value={m.positions} />
      <Figure label="Win rate" value={m.winRatePct != null ? `${m.winRatePct.toFixed(0)}%` : "—"} />
      <Figure label="Average win, loss" value={<><span className="text-up">{fmt.pct(m.avgWinPct, 1)}</span> <span className="text-down">{fmt.pct(m.avgLossPct, 1)}</span></>} />
      <Figure label="Costs per year" value={m.costDragPctPerYear != null ? `${m.costDragPctPerYear.toFixed(2)}%` : "—"} />
    </div>
  );
}

function ResultBody({ id, r }: { id: string; r: BacktestView }) {
  const m = r.run.metrics;
  const eq = r.run.equity;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted">{fmt.date(r.run.from)} {r.run.from.slice(0, 4)} to {fmt.date(r.run.to)} {r.run.to.slice(0, 4)}, starting with ₹{fmt.inr(m.startEquity, 0)} and ending with <span className={`font-semibold ${tone(m.endEquity - m.startEquity)}`}>₹{fmt.inr(m.endEquity, 0)}</span>, after ₹{fmt.inr(m.costs, 0)} in costs.</p>
      {r.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-gold">{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <MetricGrid m={m} />
      <div>
        <div className="mb-1 text-xs text-muted">Account value</div>
        <LineChart series={[{ name: "Account value", color: "#F2B84B", values: eq.map((p) => p.equity) }]} height={180} />
        <div className="mb-1 mt-3 text-xs text-muted">Fall from the previous high</div>
        <LineChart series={[{ name: "Drawdown", color: "#E5574F", values: eq.map((p) => -p.drawdownPct) }]} height={80} />
      </div>
      {r.split && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Before and after {fmt.date(r.split.splitDate)} {r.split.splitDate.slice(0, 4)}</h3>
          <p className="mb-3 text-xs text-muted">The later part is the honest test: settings were chosen without it. If it is much worse than the earlier part, the strategy may be fitted to the past.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {([["Earlier 70%", r.split.inSample], ["Later 30%", r.split.outOfSample]] as const).map(([t, x]) => (
              <div key={t} className="rounded-lg border border-line p-3">
                <div className="mb-2 text-xs text-muted">{t}</div>
                <div className="grid grid-cols-3 gap-3"><Figure label="Yearly" value={fmt.pct(x.cagrPct, 1)} className={tone(x.cagrPct)} /><Figure label="Sharpe" value={fmt.n(x.sharpe)} /><Figure label="Worst fall" value={fmt.pct(-x.maxDrawdownPct, 1)} className="text-down" /></div>
              </div>
            ))}
          </div>
        </div>
      )}
      {r.walkForward && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Walk-forward check</h3>
          <p className="mb-2 text-xs text-muted">{r.walkForward.note}</p>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="narrow tnum w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs text-muted"><tr>{["Test period", "Settings chosen", "Yearly", "Sharpe", "Worst fall"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
              <tbody>{r.walkForward.folds.map((f) => (
                <tr key={f.testFrom} className="border-t border-line"><td className="px-4 py-2 sm:px-5">{f.testFrom} to {f.testTo}</td><td className="px-4 py-2 text-muted sm:px-5">{f.chosen}</td><td className={`px-4 py-2 sm:px-5 ${tone(f.test.cagrPct)}`}>{fmt.pct(f.test.cagrPct, 1)}</td><td className="px-4 py-2 sm:px-5">{fmt.n(f.test.sharpe)}</td><td className="px-4 py-2 text-down sm:px-5">{fmt.pct(-f.test.maxDrawdownPct, 1)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
      {r.sensitivity && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Settings sensitivity</h3>
          <p className="mb-2 text-xs text-muted">Nearby settings should give similar results. A big swing means the result depends on luck in the exact numbers.</p>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="narrow tnum w-full min-w-[480px] text-sm">
              <thead className="text-left text-xs text-muted"><tr>{["Variant", "Yearly", "Sharpe", "Worst fall", "Trades"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
              <tbody>{r.sensitivity.map((x) => (
                <tr key={x.name} className="border-t border-line"><td className="px-4 py-2 sm:px-5">{x.name}</td><td className={`px-4 py-2 sm:px-5 ${tone(x.metrics.cagrPct)}`}>{fmt.pct(x.metrics.cagrPct, 1)}</td><td className="px-4 py-2 sm:px-5">{fmt.n(x.metrics.sharpe)}</td><td className="px-4 py-2 text-down sm:px-5">{fmt.pct(-x.metrics.maxDrawdownPct, 1)}</td><td className="px-4 py-2 sm:px-5">{x.metrics.positions}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
      <Trades id={id} r={r} />
    </div>
  );
}

function Trades({ id, r }: { id: string; r: BacktestView }) {
  const [n, setN] = useState(25);
  const trades = [...r.run.trades].reverse();
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Trades <span className="tnum font-normal text-muted">({r.run.tradeCount}, newest first)</span></h3>
        <div className="flex gap-4 text-xs">
          <a href={apiUrl(`/engine/jobs/${id}/trades.csv`)} className="inline-flex items-center gap-1 text-muted underline hover:text-fg"><Icon name="download" size={14} />Trades CSV</a>
          <a href={apiUrl(`/engine/jobs/${id}/equity.csv`)} className="inline-flex items-center gap-1 text-muted underline hover:text-fg"><Icon name="download" size={14} />Account value CSV</a>
        </div>
      </div>
      {!trades.length ? <Empty>No closed trades.</Empty> : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="narrow tnum w-full min-w-[680px] text-sm">
            <thead className="text-left text-xs text-muted"><tr>{["Stock", "Bought", "Sold", "Days", "Buy", "Sell", "Profit after costs", "Why it closed"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
            <tbody>{trades.slice(0, n).map((t, k) => (
              <tr key={`${t.positionId}-${t.exitDate}-${k}`} className="border-t border-line">
                <td className="px-4 py-2 font-semibold sm:px-5">{t.symbol}</td><td className="px-4 py-2 text-muted sm:px-5">{t.entryDate}</td><td className="px-4 py-2 text-muted sm:px-5">{t.exitDate}</td><td className="px-4 py-2 sm:px-5">{t.daysHeld}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(t.entryPrice)}</td><td className="px-4 py-2 sm:px-5">{fmt.inr(t.exitPrice)}</td>
                <td className={`px-4 py-2 font-semibold sm:px-5 ${tone(t.netPnl)}`}>{fmt.signed(t.netPnl, 0)}</td><td className="px-4 py-2 text-muted sm:px-5">{t.exitReason}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {trades.length > n && <Button variant="quiet" className="mt-3" onClick={() => setN(n + 50)}>Show more</Button>}
    </div>
  );
}
