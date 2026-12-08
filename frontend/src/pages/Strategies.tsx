import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiText, apiUrl } from "../lib/api";
import { Button, Card, Empty, LineChart, Pill, fmt, tone } from "../components/ui";
import { AdminNote, ErrorLine, useAdminToken } from "../components/AdminNote";
import type { BacktestView, CompareView, EngineDataStatus, EngineJob, EngineMetrics, EngineStrategy, ParamValue, ReferenceStatus } from "../types";

const FILE_LABEL: Record<ReferenceStatus["kind"], string> = {
  constituents: "Index history (dated members)",
  fundamentals: "Fundamentals",
  results: "Results calendar",
};
const n2 = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));

export function Strategies() {
  const token = useAdminToken();
  const [jobId, setJobId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-5">
      <AdminNote />
      <p className="text-sm text-muted">
        Eight rule-based strategies. Backtests and paper trading use the same code. Paper trading only: nothing here places a real order.
        Past results do not predict future returns.
      </p>
      <DataCard token={token} />
      <CompareCard token={token} jobId={compareId} setJobId={setCompareId} />
      <StrategyList token={token} onBacktest={setJobId} />
      {jobId && <BacktestCard jobId={jobId} onClose={() => setJobId(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ data

function DataCard({ token }: { token: string }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["engine-data"],
    queryFn: () => api<EngineDataStatus>("/engine/data"),
    refetchInterval: (q) => (q.state.data?.job?.status === "running" ? 3000 : false),
  });
  const load = useMutation({
    mutationFn: (years: number) => api("/engine/data/load", { body: { years }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-data"] }),
  });
  const stop = useMutation({ mutationFn: () => api("/engine/data/stop", { method: "POST", adminToken: token }) });
  const [upload, setUpload] = useState<{ kind: string; error: unknown } | null>(null);
  const onFile = async (kind: ReferenceStatus["kind"], file: File | undefined) => {
    if (!file) return;
    try {
      await apiText(`/engine/data/files/${kind}`, await file.text(), token);
      setUpload(null);
      qc.invalidateQueries({ queryKey: ["engine-data"] });
    } catch (e) { setUpload({ kind, error: e }); }
  };
  const d = status.data;
  const job = d?.job;
  const running = job?.status === "running";
  const [showGaps, setShowGaps] = useState(false);

  return (
    <Card title="Price history and your data files" right={d ? <span className="text-xs text-muted">{d.symbols} stocks{d.firstDate ? ` · ${d.firstDate} to ${d.lastDate}` : ""}</span> : null}>
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-muted">{d?.note ?? "Loading…"}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={!token || running || load.isPending} onClick={() => load.mutate(11)}>{running ? "Loading…" : "Load 11 years"}</Button>
          <Button variant="ghost" disabled={!token || running || load.isPending} onClick={() => load.mutate(5)}>Load 5 years</Button>
          {running && <Button variant="ghost" onClick={() => stop.mutate()}>Stop</Button>}
        </div>
        {job && (
          <div>
            <div className="h-2 overflow-hidden rounded-full bg-white/5"><div className="h-full bg-accent transition-all" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} /></div>
            <p className="mt-1 text-xs text-muted">
              {job.status === "running" ? `Loading ${job.done} / ${job.total} (about 3 a second)…` : `Last load: ${job.status}, ${job.done} / ${job.total}`}
              {job.failed.length ? ` · ${job.failed.length} failed: ${job.failed.slice(0, 8).join(", ")}${job.failed.length > 8 ? "…" : ""}` : ""}
              {job.error ? ` · ${job.error}` : ""}
            </p>
          </div>
        )}
        <ErrorLine error={load.error} />
        {d && d.suspectGapCount > 0 && (
          <div className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-xs text-amber">
            {d.suspectGapCount} one-day moves over 25% may be splits or bonuses Kite has not adjusted yet.{" "}
            <button className="underline" onClick={() => setShowGaps((v) => !v)}>{showGaps ? "Hide" : "Show"}</button>
            {showGaps && <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">{d.suspectGaps.map((g) => <li key={`${g.symbol}${g.date}`}>{g.symbol} · {g.date} · {g.movePct}%</li>)}</ul>}
          </div>
        )}
        {d && (
          <div className="flex flex-wrap gap-2 text-xs">
            {d.universes.map((u) => (
              <Pill key={u.id} tone={u.pointInTime ? "up" : "amber"}>{u.id}: {u.members} · {u.pointInTime ? "dated" : "today's list only"}</Pill>
            ))}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(d?.reference ?? []).map((r) => (
            <div key={r.kind} className="rounded-lg border border-line p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{FILE_LABEL[r.kind]}</span>
                <Pill tone={r.rows ? "up" : "amber"}>{r.rows ? `${r.rows} rows` : "missing"}</Pill>
              </div>
              <p className="mt-1 text-xs text-muted">{r.note}</p>
              {r.errors.length > 0 && <ul className="mt-1 text-xs text-down">{r.errors.slice(0, 3).map((e) => <li key={e}>{e}</li>)}</ul>}
              <label className={`mt-2 inline-block cursor-pointer text-xs underline ${token ? "" : "pointer-events-none opacity-50"}`}>
                Upload CSV
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => onFile(r.kind, e.target.files?.[0])} />
              </label>
              {upload?.kind === r.kind && <ErrorLine error={upload.error} />}
            </div>
          ))}
        </div>
        <p className="text-xs text-muted">Uploads last until the server restarts. To keep a file, put it in backend/data in your repository (see the README there).</p>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ compare

function CompareCard({ token, jobId, setJobId }: { token: string; jobId: string | null; setJobId: (id: string) => void }) {
  const [years, setYears] = useState(10);
  const start = useMutation({
    mutationFn: () => api<{ id: string }>("/engine/compare", { body: { years }, adminToken: token }),
    onSuccess: (r) => setJobId(r.id),
  });
  const job = useJob<CompareView>(jobId);
  const res = job.data?.result;
  return (
    <Card title="Compare all strategies (after costs)" right={res ? <span className="text-xs text-muted">{res.from} to {res.to}</span> : null}>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <label className="text-muted">Years
          <select value={years} onChange={(e) => setYears(Number(e.target.value))} className="ml-2 rounded-md border border-line bg-bg px-2 py-1">
            {[3, 5, 10].map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <Button disabled={!token || start.isPending || job.data?.status === "running"} onClick={() => start.mutate()}>Run comparison</Button>
        {job.data?.status === "running" && <span className="text-xs text-muted">{job.data.progress}…</span>}
      </div>
      <ErrorLine error={start.error ?? (job.data?.error ? new Error(job.data.error) : null)} />
      {!res ? <Empty>Load price history, then run the comparison. Each strategy runs on its own with the same capital and period.</Empty> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>{["Strategy", "CAGR", "Max DD", "Sharpe", "Sortino", "Calmar", "Win rate", "Avg win", "Avg loss", "Turnover/yr", "Exposure", "Cost drag/yr", "Out-of-sample CAGR"].map((h) => <th key={h} className="whitespace-nowrap pb-2 pr-3 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {res.rows.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="py-2 pr-3 font-medium">{r.name}</td>
                    {r.metrics ? <MetricCells m={r.metrics} oos={r.outOfSample} /> : <td colSpan={12} className="py-2 text-xs text-amber">Not run: {r.blocked}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Risk-free rate for Sharpe and Sortino is in engine.json. Out-of-sample = the last 30% of the period with the same settings.</p>
          {[...new Set(res.rows.flatMap((r) => r.warnings))].slice(0, 6).map((w) => <p key={w} className="text-xs text-amber">{w}</p>)}
        </>
      )}
    </Card>
  );
}

function MetricCells({ m, oos }: { m: EngineMetrics; oos?: EngineMetrics | null }) {
  return (
    <>
      <td className={`py-2 pr-3 ${tone(m.cagrPct)}`}>{fmt.pct(m.cagrPct, 1)}</td>
      <td className="py-2 pr-3 text-down">{n2(m.maxDrawdownPct, 1)}%</td>
      <td className="py-2 pr-3">{n2(m.sharpe)}</td>
      <td className="py-2 pr-3">{n2(m.sortino)}</td>
      <td className="py-2 pr-3">{n2(m.calmar)}</td>
      <td className="py-2 pr-3">{m.winRatePct == null ? "—" : `${m.winRatePct}%`} <span className="text-xs text-muted">({m.positions})</span></td>
      <td className="py-2 pr-3 text-up">{fmt.pct(m.avgWinPct, 1)}</td>
      <td className="py-2 pr-3 text-down">{fmt.pct(m.avgLossPct, 1)}</td>
      <td className="py-2 pr-3">{n2(m.turnoverPerYear, 1)}×</td>
      <td className="py-2 pr-3">{n2(m.exposurePct, 0)}%</td>
      <td className="py-2 pr-3">{n2(m.costDragPctPerYear)}%</td>
      {oos !== undefined && <td className={`py-2 pr-3 ${tone(oos?.cagrPct)}`}>{fmt.pct(oos?.cagrPct, 1)}</td>}
    </>
  );
}

function useJob<T>(id: string | null) {
  return useQuery({
    queryKey: ["engine-job", id],
    queryFn: () => api<EngineJob<T>>(`/engine/jobs/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : false),
  });
}

// ------------------------------------------------------------------ strategies

function StrategyList({ token, onBacktest }: { token: string; onBacktest: (jobId: string) => void }) {
  const list = useQuery({ queryKey: ["engine-strategies"], queryFn: () => api<{ items: EngineStrategy[]; note: string }>("/engine/strategies") });
  return (
    <Card title="Strategies">
      <p className="mb-3 text-xs text-muted">{list.data?.note}</p>
      <ErrorLine error={list.error} />
      <div className="flex flex-col gap-3">
        {(list.data?.items ?? []).map((s) => <StrategyItem key={s.id} s={s} token={token} onBacktest={onBacktest} />)}
      </div>
    </Card>
  );
}

function StrategyItem({ s, token, onBacktest }: { s: EngineStrategy; token: string; onBacktest: (jobId: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, ParamValue>>(s.params);
  const [years, setYears] = useState(10);
  const [analyses, setAnalyses] = useState({ split: true, walkForward: false, sensitivity: false });
  useEffect(() => setDraft(s.params), [s.params]);
  const changed = Object.keys(draft).some((k) => draft[k] !== s.params[k]);

  const save = useMutation({
    mutationFn: () => api("/engine/strategies/" + s.id + "/params", { method: "PUT", body: { params: draft }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-strategies"] }),
  });
  const reset = useMutation({
    mutationFn: () => api("/engine/strategies/" + s.id + "/params", { method: "DELETE", adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-strategies"] }),
  });
  const run = useMutation({
    mutationFn: () => api<{ id: string }>("/engine/backtests", { body: { strategies: [s.id], years, params: changed ? { [s.id]: draft } : undefined, analyses }, adminToken: token }),
    onSuccess: (r) => onBacktest(r.id),
  });
  const needs = [s.requires.fundamentals && "fundamentals file", s.requires.results === "required" && "results calendar"].filter(Boolean);

  return (
    <div className="rounded-lg border border-line">
      <button className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{s.number}. {s.name}</span>
            <Pill>{s.kind === "portfolio" ? `portfolio · ${s.rebalance}` : "daily swing"}</Pill>
            {s.edited && <Pill tone="amber">edited</Pill>}
            {needs.length > 0 && <Pill tone="amber">needs {needs.join(" + ")}</Pill>}
          </div>
          <p className="mt-1 text-xs text-muted">{s.summary}</p>
        </div>
        <span className="text-muted">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-4 border-t border-line px-4 py-4 text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(draft).map(([k, v]) => (
              <label key={k} className="flex flex-col gap-1 text-xs text-muted">
                {k}
                {s.choices[k] ? (
                  <select value={String(v)} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-fg">
                    {s.choices[k].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                ) : typeof v === "boolean" ? (
                  <input type="checkbox" checked={v} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} />
                ) : typeof v === "number" ? (
                  <input type="number" step="any" value={v} onChange={(e) => setDraft({ ...draft, [k]: e.target.value === "" ? 0 : Number(e.target.value) })} className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-fg" />
                ) : (
                  <input value={v} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className="rounded-md border border-line bg-bg px-2 py-1.5 text-sm text-fg" />
                )}
                {s.defaults[k] !== v && <span className="text-[11px]">default {String(s.defaults[k])}</span>}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" disabled={!token || !changed || save.isPending} onClick={() => save.mutate()}>Save settings</Button>
            <Button variant="ghost" disabled={!token || !s.edited || reset.isPending} onClick={() => reset.mutate()}>Reset to defaults</Button>
          </div>
          <ErrorLine error={save.error ?? reset.error} />
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-white/5 px-3 py-3">
            <label className="text-xs text-muted">Years
              <select value={years} onChange={(e) => setYears(Number(e.target.value))} className="ml-2 rounded-md border border-line bg-bg px-2 py-1 text-sm text-fg">
                {[2, 3, 5, 10].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
            {([["split", "In/out-of-sample"], ["walkForward", "Walk-forward"], ["sensitivity", "Sensitivity"]] as const).map(([k, label]) => (
              <label key={k} className="flex items-center gap-1 text-xs text-muted">
                <input type="checkbox" checked={analyses[k]} onChange={(e) => setAnalyses({ ...analyses, [k]: e.target.checked })} /> {label}
              </label>
            ))}
            <Button disabled={!token || run.isPending} onClick={() => run.mutate()}>Backtest{changed ? " (with these settings)" : ""}</Button>
          </div>
          {analyses.sensitivity && <p className="text-xs text-muted">Sensitivity variants: {s.scenarios.join(" · ")}</p>}
          <ErrorLine error={run.error} />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ backtest result

function BacktestCard({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const job = useJob<BacktestView>(jobId);
  const j = job.data;
  const r = j?.result;
  return (
    <Card title={r ? `Backtest: ${r.strategies.map((s) => s.name).join(" + ")}` : "Backtest"} right={<button className="text-xs text-muted underline" onClick={onClose}>Close</button>}>
      {!j ? <Empty>Loading…</Empty> : j.status === "running" ? <Empty>Running: {j.progress}…</Empty> : j.status === "failed" ? <ErrorLine error={new Error(j.error ?? "Backtest failed")} /> : r && (
        <div className="flex flex-col gap-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">{r.run.from} to {r.run.to} · {r.run.metrics.years} years · after all charges and slippage</span>
            <div className="flex gap-3 text-xs">
              <a className="underline" href={apiUrl(`/engine/jobs/${jobId}/equity.csv`)}>Equity CSV</a>
              <a className="underline" href={apiUrl(`/engine/jobs/${jobId}/trades.csv`)}>Trades CSV</a>
            </div>
          </div>
          {r.warnings.map((w) => <p key={w} className="text-xs text-amber">{w}</p>)}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["CAGR", fmt.pct(r.run.metrics.cagrPct, 1), tone(r.run.metrics.cagrPct)],
              ["Max drawdown", `${n2(r.run.metrics.maxDrawdownPct, 1)}%`, "text-down"],
              ["Sharpe / Sortino", `${n2(r.run.metrics.sharpe)} / ${n2(r.run.metrics.sortino)}`, ""],
              ["Calmar", n2(r.run.metrics.calmar), ""],
              ["Win rate", r.run.metrics.winRatePct == null ? "—" : `${r.run.metrics.winRatePct}% of ${r.run.metrics.positions}`, ""],
              ["Avg win / loss", `${fmt.pct(r.run.metrics.avgWinPct, 1)} / ${fmt.pct(r.run.metrics.avgLossPct, 1)}`, ""],
              ["Turnover / exposure", `${n2(r.run.metrics.turnoverPerYear, 1)}× / ${n2(r.run.metrics.exposurePct, 0)}%`, ""],
              ["Cost drag", `${n2(r.run.metrics.costDragPctPerYear)}% a year`, ""],
            ].map(([label, value, cls]) => (
              <div key={label} className="rounded-lg bg-white/5 px-3 py-2">
                <div className="text-xs text-muted">{label}</div>
                <div className={`font-semibold ${cls}`}>{value}</div>
              </div>
            ))}
          </div>
          <div>
            <p className="mb-1 text-xs text-muted">Equity (₹{fmt.inr(r.run.metrics.startEquity, 0)} → ₹{fmt.inr(r.run.metrics.endEquity, 0)})</p>
            <LineChart series={[{ name: "Equity", color: "#3b6cf5", values: r.run.equity.map((p) => p.equity) }]} height={180} />
          </div>
          {r.split && (
            <SmallTable title={`In-sample vs out-of-sample (split at ${r.split.splitDate})`} rows={[["In-sample", r.split.inSample], ["Out-of-sample", r.split.outOfSample]]} />
          )}
          {r.walkForward && (
            <div>
              <p className="mb-1 font-medium">Walk-forward</p>
              <p className="mb-2 text-xs text-muted">{r.walkForward.note}</p>
              {r.walkForward.combined && <SmallTable title="Joined test periods" rows={[["All test years", r.walkForward.combined]]} />}
              <div className="overflow-x-auto">
                <table className="mt-2 w-full text-xs">
                  <thead className="text-left text-muted"><tr><th className="pb-1 pr-3">Trained on</th><th className="pb-1 pr-3">Tested on</th><th className="pb-1 pr-3">Settings picked</th><th className="pb-1 pr-3">Test CAGR</th><th className="pb-1 pr-3">Test max DD</th></tr></thead>
                  <tbody>{r.walkForward.folds.map((f) => (
                    <tr key={f.testFrom} className="border-t border-line"><td className="py-1 pr-3">{f.trainFrom} → {f.trainTo}</td><td className="py-1 pr-3">{f.testFrom} → {f.testTo}</td><td className="py-1 pr-3">{f.chosen}</td><td className={`py-1 pr-3 ${tone(f.test.cagrPct)}`}>{fmt.pct(f.test.cagrPct, 1)}</td><td className="py-1 pr-3">{n2(f.test.maxDrawdownPct, 1)}%</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
          {r.sensitivity && <SmallTable title="Parameter sensitivity (one change at a time, full period)" rows={r.sensitivity.map((x) => [x.name, x.metrics])} />}
          {r.run.open.length > 0 && (
            <div>
              <p className="mb-1 font-medium">Still open at the end ({r.run.open.length})</p>
              <p className="text-xs text-muted">{r.run.open.slice(0, 30).map((o) => `${o.symbol} ${fmt.signed(o.unrealized, 0)}`).join(" · ")}</p>
            </div>
          )}
          <div>
            <p className="mb-1 font-medium">Trades (last {Math.min(50, r.run.trades.length)} of {r.run.tradeCount}; the CSV has all)</p>
            {r.run.trades.length === 0 ? <Empty>No closed trades in this period.</Empty> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-left text-muted"><tr>{["Stock", "Entry", "Exit", "Days", "Net P&L", "R", "Exit reason"].map((h) => <th key={h} className="pb-1 pr-3">{h}</th>)}</tr></thead>
                  <tbody>{r.run.trades.slice(-50).reverse().map((t, k) => (
                    <tr key={`${t.positionId}-${k}`} className="border-t border-line">
                      <td className="py-1 pr-3 font-medium">{t.symbol}{t.tag ? <span className="text-muted"> · {t.tag}</span> : null}</td>
                      <td className="py-1 pr-3">{t.entryDate} @ {fmt.inr(t.entryPrice)}</td>
                      <td className="py-1 pr-3">{t.exitDate} @ {fmt.inr(t.exitPrice)}</td>
                      <td className="py-1 pr-3">{t.daysHeld}</td>
                      <td className={`py-1 pr-3 ${tone(t.netPnl)}`}>{fmt.signed(t.netPnl, 0)}</td>
                      <td className="py-1 pr-3">{t.rMultiple ?? "—"}</td>
                      <td className="py-1 pr-3 text-muted">{t.exitReason}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function SmallTable({ title, rows }: { title: string; rows: [string, EngineMetrics][] }) {
  return (
    <div>
      <p className="mb-1 font-medium">{title}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-muted"><tr>{["", "CAGR", "Max DD", "Sharpe", "Sortino", "Calmar", "Win rate", "Avg win", "Avg loss", "Turnover", "Exposure", "Cost drag"].map((h) => <th key={h} className="whitespace-nowrap pb-1 pr-3 font-medium">{h}</th>)}</tr></thead>
          <tbody>{rows.map(([name, m]) => <tr key={name} className="border-t border-line"><td className="py-1 pr-3 font-medium">{name}</td><MetricCells m={m} /></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
