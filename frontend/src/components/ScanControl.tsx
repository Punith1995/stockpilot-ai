import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useScan } from "../lib/strategies";
import { ErrorLine, useAdminToken } from "./AdminNote";
import { Button, Progress, fmt } from "./ui";

function parseProgress(p: string): [number, number] {
  const m = p.match(/(\d+) \/ (\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [p.includes("strateg") ? 9 : 1, 10];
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
  const [v, max] = job ? parseProgress(job.progress) : [0, 1];
  return (
    <div className={compact ? "" : "min-w-[14rem]"}>
      <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : "Scan now"}</Button>
      {running && job && <div className="mt-2"><div className="mb-1 text-xs text-muted">{job.progress}…</div><Progress value={v} max={max} /></div>}
      {!running && job && <p className="mt-1.5 text-xs text-muted">Last scan {fmt.when(job.finishedAt)} IST{res ? `, ${res.stocks.length} stocks to the close of ${fmt.date(res.lastDate)}` : ""}.</p>}
      {!job && <p className="mt-1.5 text-xs text-muted">{token ? "No scan since the server started." : "Add your admin token in Settings to scan."}</p>}
      {job?.error && <p className={`mt-1 text-xs ${job.status === "failed" ? "text-down" : "text-gold"}`}>{job.error}</p>}
      <ErrorLine error={start.error} />
    </div>
  );
}
