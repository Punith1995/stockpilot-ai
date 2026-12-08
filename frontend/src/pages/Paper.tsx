import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiUrl } from "../lib/api";
import { Button, Card, Empty, LineChart, Pill, fmt, tone } from "../components/ui";
import { AdminNote, ErrorLine, useAdminToken } from "../components/AdminNote";
import type { PaperBookView, PaperView } from "../types";

/** The server keeps paper trading in memory (free plan), so this browser keeps a copy and restores it after a restart. */
const BACKUP_KEY = "stockpilot.paperBackup";
const readBackup = (): { lastRunAt: string | null } | null => {
  try { const t = window.localStorage.getItem(BACKUP_KEY); return t ? JSON.parse(t) : null; } catch { return null; }
};
const writeBackup = (state: unknown) => { try { window.localStorage.setItem(BACKUP_KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ } };
const clearBackup = () => { try { window.localStorage.removeItem(BACKUP_KEY); } catch { /* ignore */ } };

export function Paper() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const paper = useQuery({
    queryKey: ["engine-paper"],
    queryFn: () => api<PaperView>("/engine/paper"),
    refetchInterval: (q) => (q.state.data?.job?.status === "running" ? 3000 : false),
  });
  const run = useMutation({
    mutationFn: () => api("/engine/paper/run", { method: "POST", adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-paper"] }),
  });
  const [confirmReset, setConfirmReset] = useState(false);
  const reset = useMutation({
    mutationFn: () => api("/engine/paper/reset", { method: "POST", adminToken: token }),
    onSuccess: () => { clearBackup(); setConfirmReset(false); qc.invalidateQueries({ queryKey: ["engine-paper"] }); },
  });
  const restore = useMutation({
    mutationFn: (state: unknown) => api("/engine/paper/import", { body: state, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-paper"] }),
  });

  // Back up after every run; restore automatically when the server has lost its state.
  const restoredOnce = useRef(false);
  const d = paper.data;
  useEffect(() => {
    if (!d) return;
    const backup = readBackup();
    if (!d.lastRunAt && backup?.lastRunAt && token && !restoredOnce.current) {
      restoredOnce.current = true;
      restore.mutate(backup);
      return;
    }
    if (d.lastRunAt && d.lastRunAt !== backup?.lastRunAt) {
      void api<unknown>("/engine/paper/export").then(writeBackup).catch(() => undefined);
    }
  }, [d?.lastRunAt, token]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRestoreFile = async (file: File | undefined) => {
    if (!file) return;
    try { restore.mutate(JSON.parse(await file.text())); } catch { restore.reset(); }
  };
  const job = d?.job;
  const running = job?.status === "running";

  return (
    <div className="flex flex-col gap-5">
      <AdminNote />
      <Card title="Paper trading" right={<Pill tone="up">Paper only</Pill>}>
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">
            Press <b>Run today</b> after 15:45 IST on a day you have logged in to Kite. Each run fills the orders from the last close at the next open,
            checks stops and targets, and makes new signals at today's close. Missed days are caught up. No real orders are ever placed.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={!token || running || run.isPending} onClick={() => run.mutate()}>{running ? "Running…" : "Run today"}</Button>
            <a className="inline-flex items-center rounded-lg border border-line px-4 py-2 text-sm hover:bg-white/5" href={apiUrl("/engine/paper/export")}>Download backup</a>
            <label className={`inline-flex cursor-pointer items-center rounded-lg border border-line px-4 py-2 text-sm hover:bg-white/5 ${token ? "" : "pointer-events-none opacity-50"}`}>
              Restore from file
              <input type="file" accept=".json,application/json" className="hidden" onChange={(e) => onRestoreFile(e.target.files?.[0])} />
            </label>
            {!confirmReset
              ? <Button variant="danger" disabled={!token} onClick={() => setConfirmReset(true)}>Reset</Button>
              : <><Button variant="danger" onClick={() => reset.mutate()}>Confirm reset (deletes all paper trades)</Button><Button variant="ghost" onClick={() => setConfirmReset(false)}>Cancel</Button></>}
          </div>
          <p className="text-xs text-muted">
            {d?.lastRunAt ? `Last run ${new Date(d.lastRunAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST` : "Not run yet."}
            {d?.latestDataDate ? ` · Latest price data: ${d.latestDataDate}` : ""}
            {job ? ` · ${job.status === "running" ? job.progress : `last run ${job.status}`}` : ""}
          </p>
          {job?.status === "failed" && <p className="text-sm text-down">{job.error}</p>}
          {job?.result?.reports.flatMap((r) => r.skippedStrategies.map((s) => `${r.bookId}: ${s.id} not run (${s.why})`)).map((t) => <p key={t} className="text-xs text-amber">{t}</p>)}
          {restore.isSuccess && <p className="text-xs text-up">Paper state restored.</p>}
          <ErrorLine error={run.error ?? reset.error ?? restore.error ?? paper.error} />
        </div>
      </Card>
      {(d?.books ?? []).map((b) => <BookCard key={b.id} b={b} token={token} killMultiple={d?.killSwitchMultiple ?? 1.5} />)}
    </div>
  );
}

function BookCard({ b, token, killMultiple }: { b: PaperBookView; token: string; killMultiple: number }) {
  const qc = useQueryClient();
  const [showJournal, setShowJournal] = useState(false);
  const resume = useMutation({
    mutationFn: (strategy: string) => api(`/engine/paper/books/${b.id}/resume/${strategy}`, { method: "POST", adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engine-paper"] }),
  });
  const pnlPct = (b.pnl / b.capital) * 100;
  return (
    <Card title={b.name} right={<span className={`text-sm font-semibold ${tone(b.pnl)}`}>{fmt.signed(b.pnl, 0)} ({fmt.pct(pnlPct, 1)})</span>}>
      <div className="flex flex-col gap-4 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
          <span>{b.strategyNames.join(" + ")}</span>
          <span>Capital ₹{fmt.inr(b.capital, 0)}</span>
          <span>Equity ₹{fmt.inr(b.equity, 0)}</span>
          <span>Cash ₹{fmt.inr(b.cash, 0)}</span>
          <span>{b.started ? `Up to ${b.lastDate}` : "Starts on the next run"}</span>
        </div>
        {b.strategies.map((id) => {
          const dd = b.drawdowns[id]?.ddPct;
          const ref = b.killSwitchRef[id];
          const paused = b.paused.includes(id);
          return (
            <div key={id} className="flex flex-wrap items-center gap-2 text-xs">
              <Pill tone={paused ? "down" : "muted"}>{id}{paused ? " · paused" : ""}</Pill>
              <span className="text-muted">drawdown {dd == null ? "—" : `${dd}%`} · kill switch at {ref == null ? "— (run a backtest of this strategy to set it)" : `${(ref * killMultiple).toFixed(1)}% (${killMultiple}× its backtest's ${ref}%)`}</span>
              {paused && <Button variant="ghost" disabled={!token} onClick={() => resume.mutate(id)}>Resume</Button>}
            </div>
          );
        })}
        {b.equityCurve.length > 1 && <LineChart series={[{ name: "Equity", color: "#22c58b", values: b.equityCurve.map((p) => p.equity) }]} height={120} />}
        <div>
          <p className="mb-1 font-medium">Open positions ({b.positions.length})</p>
          {b.positions.length === 0 ? <Empty>No open positions.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-left text-muted"><tr>{["Stock", "Qty", "Entry", "Stop", "Target", "Last close", "P&L", "Since"].map((h) => <th key={h} className="pb-1 pr-3">{h}</th>)}</tr></thead>
                <tbody>{b.positions.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td className="py-1 pr-3 font-medium">{p.symbol}{p.tag ? <span className="text-muted"> · {p.tag}</span> : null}</td>
                    <td className="py-1 pr-3">{p.qty}</td>
                    <td className="py-1 pr-3">{fmt.inr(p.entryPrice)}</td>
                    <td className="py-1 pr-3 text-down">{p.stop == null ? "—" : fmt.inr(p.stop)}</td>
                    <td className="py-1 pr-3 text-up">{p.target && !p.target.done ? fmt.inr(p.target.price) : p.target?.done ? "taken" : "—"}</td>
                    <td className="py-1 pr-3">{fmt.inr(p.lastClose)}</td>
                    <td className={`py-1 pr-3 ${tone(p.unrealized)}`}>{fmt.signed(p.unrealized, 0)}</td>
                    <td className="py-1 pr-3 text-muted">{p.entryDate}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
        {b.pending.length > 0 && (
          <div>
            <p className="mb-1 font-medium">Orders for the next open ({b.pending.length})</p>
            <ul className="flex flex-col gap-1 text-xs">
              {b.pending.map((o, k) => (
                <li key={k}><span className={o.action === "BUY" ? "text-up" : "text-down"}>{o.action}</span> <b>{o.symbol}</b>{o.targetWeight != null ? ` to ${(o.targetWeight * 100).toFixed(1)}%` : ""} · {o.reason} <span className="text-muted">(signal {o.signalDate})</span></li>
              ))}
            </ul>
          </div>
        )}
        {b.trades.length > 0 && (
          <div>
            <p className="mb-1 font-medium">Closed trades (latest {Math.min(20, b.trades.length)})</p>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <tbody>{b.trades.slice(0, 20).map((t, k) => (
                  <tr key={k} className="border-t border-line">
                    <td className="py-1 pr-3 font-medium">{t.symbol}</td>
                    <td className="py-1 pr-3">{t.entryDate} → {t.exitDate}</td>
                    <td className={`py-1 pr-3 ${tone(t.netPnl)}`}>{fmt.signed(t.netPnl, 0)}</td>
                    <td className="py-1 pr-3 text-muted">{t.exitReason}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        )}
        <div>
          <button className="text-xs underline" onClick={() => setShowJournal((v) => !v)}>{showJournal ? "Hide" : "Show"} journal ({b.journal.length})</button>
          {showJournal && (
            <ul className="mt-2 flex max-h-80 flex-col gap-1 overflow-y-auto text-xs">
              {b.journal.map((j, k) => <li key={k}><span className="text-muted">{j.date}</span> · <b>{j.kind}</b>{j.symbol ? ` ${j.symbol}` : ""}: {j.text}</li>)}
            </ul>
          )}
        </div>
        <ErrorLine error={resume.error} />
      </div>
    </Card>
  );
}
