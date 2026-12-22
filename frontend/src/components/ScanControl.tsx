import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { ORDER, SHORT, useScan } from "../lib/strategies";
import { ErrorLine, useAdminToken } from "./AdminNote";
import { HourlyAlerts } from "./HourlyAlerts";
import { Button, Progress, fmt } from "./ui";

function parseProgress(p: string): [number, number] {
  const m = p.match(/(\d+) \/ (\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [p.includes("strateg") ? 9 : 1, 10];
}

const RUNNING = "stockpilot.scan.running";
const read = (): { startedAt: string } | null => { try { return JSON.parse(sessionStorage.getItem(RUNNING) ?? "null"); } catch { return null; } };
const write = (v: { startedAt: string } | null) => { try { if (v) sessionStorage.setItem(RUNNING, JSON.stringify(v)); else sessionStorage.removeItem(RUNNING); } catch { /* private mode */ } };

/**
 * Notices a scan that vanished: this browser saw it running, and now the server knows nothing of it. That
 * means the server restarted in between (on the free Render plan it restarts when it stops answering or
 * goes to sleep), and the scan has to be run again.
 */
export function useLostScan(job: { status: string; startedAt: string } | null, loaded: boolean): boolean {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!loaded) return;
    const seen = read();
    if (job?.status === "running") { write({ startedAt: job.startedAt }); setLost(false); return; }
    if (seen && (!job || job.startedAt !== seen.startedAt)) setLost(true);
    else if (job) setLost(false);
    write(null);
  }, [job?.status, job?.startedAt, loaded]);
  return lost;
}

/** Fresh buy and short alerts per strategy from the last scan, so a strategy with none says so. */
function AlertCounts({ signals }: { signals: { strategyId: string; type: string; fresh: boolean; reason: string }[] }) {
  const fresh = signals.filter((s) => s.fresh);
  return (
    <div className="mt-2 space-y-0.5 text-xs">
      {ORDER.map((id, k) => {
        const buys = fresh.filter((s) => s.strategyId === id && s.type === "BUY").length;
        const shorts = fresh.filter((s) => s.strategyId === id && s.type === "WATCH" && s.reason.startsWith("SHORT alert")).length;
        return (
          <p key={id} className={buys || shorts ? "text-fg" : "text-muted"}>
            {k + 1}. {SHORT[id] ?? id}: {buys} buy, {shorts} short alert{shorts === 1 ? "" : "s"}{!buys && !shorts ? " (no cross or entry today)" : ""}
          </p>
        );
      })}
      <p className="text-muted">4. EMA 9/21 crossover, 1-hour: shown below.</p>
    </div>
  );
}

/** The scan button with its progress and last-run line. */
export function ScanControl({ compact = false }: { compact?: boolean }) {
  const token = useAdminToken();
  const qc = useQueryClient();
  const scan = useScan();
  const start = useMutation({ mutationFn: () => api("/engine/scan", { body: {}, adminToken: token }), onSuccess: () => qc.invalidateQueries({ queryKey: ["scan"] }) });
  const job = scan.data?.job ?? null;
  const res = scan.data?.result ?? null;
  const running = job?.status === "running";
  const lost = useLostScan(job, scan.isSuccess);
  const [v, max] = job ? parseProgress(job.progress) : [0, 1];
  return (
    <div className={compact ? "" : "min-w-[14rem]"}>
      <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : "Scan now"}</Button>
      {running && job && <div className="mt-2"><div className="mb-1 text-xs text-muted">{job.progress}…</div><Progress value={v} max={max} /></div>}
      {!running && job && <p className="mt-1.5 text-xs text-muted">Last scan {fmt.when(job.finishedAt)} IST{res ? `, ${res.stocks.length} stocks to the close of ${fmt.date(res.lastDate)}` : ""}.</p>}
      {!job && <p className="mt-1.5 text-xs text-muted">{token ? "No scan since the server started." : "Add your admin token in Settings to scan."}</p>}
      {scan.data?.savedFrom && !running && <p className="mt-1 text-xs text-gold">Showing this browser's copy of the scan to the close of {res ? fmt.date(res.lastDate) : "—"}: the server restarted since. Scan again for today's alerts.</p>}
      {lost && !running && <p role="status" className="mt-1 text-xs text-gold">The server restarted during the last scan, so it was lost (the free Render plan restarts it when it is busy too long or asleep). Press Scan now to run it again.</p>}
      {!running && res && <AlertCounts signals={res.signals} />}
      {!running && job?.status === "done" && <HourlyAlerts scanKey={job.finishedAt} />}
      {job?.error && <p className={`mt-1 text-xs ${job.status === "failed" ? "text-down" : "text-gold"}`}>{job.error}</p>}
      <ErrorLine error={start.error} />
    </div>
  );
}
