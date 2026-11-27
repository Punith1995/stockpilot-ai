import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, fmt, tone } from "../components/ui";
import { ErrorLine, errorText, useAdminToken } from "../components/AdminNote";
import type { Group, ListsStatus, ScanRow, ScanRun, TabKey } from "../types";

interface ResultsResp { timeframe: string; group: string; lastRunAt: string | null; count: number; rows: ScanRow[]; state: ScanRun | null }

const TABS: { key: TabKey; title: string; help: string }[] = [
  { key: "tab1", title: "EMA 9 / 21", help: "EMA 9 crosses above EMA 21, in an uptrend." },
  { key: "tab2", title: "MACD 12, 26, 9", help: "MACD line crosses above its signal line, in an uptrend." },
  { key: "tab3", title: "RSI 14 up through 32", help: "RSI moves from below 32 to 32 or above, in an uptrend." },
  { key: "tab4", title: "STRONG: EMA + MACD", help: "EMA 9/21 cross and MACD cross both happen within 3 candles, in an uptrend." },
];
const GROUPS: { value: "all" | Group; label: string }[] = [
  { value: "all", label: "All" }, { value: "large", label: "Large cap" }, { value: "mid", label: "Mid cap" }, { value: "small", label: "Small cap" },
];
const TFS = ["5m", "15m", "1h", "4h", "1D", "1W"];

export function Alerts() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>("tab4");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [tf, setTf] = useState("1D");

  const lists = useQuery({ queryKey: ["lists"], queryFn: () => api<ListsStatus>("/index-lists/status"), refetchInterval: 60_000 });
  const scan = useQuery({
    queryKey: ["scan-status"],
    queryFn: () => api<{ state: ScanRun | null }>("/scans/status"),
    refetchInterval: (q) => (q.state.data?.state?.status === "running" ? 3000 : 30_000),
  });
  const results = useQuery({
    queryKey: ["scan-results", tf, group],
    queryFn: () => api<ResultsResp>(`/scans/results?timeframe=${tf}${group === "all" ? "" : `&group=${group}`}`),
    refetchInterval: scan.data?.state?.status === "running" ? 5000 : false,
  });

  const start = useMutation({
    mutationFn: () => api<ScanRun>("/scans", { method: "POST", body: { group: group === "all" ? "all" : group, timeframe: tf }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan-status"] }),
  });
  const cancel = useMutation({
    mutationFn: () => api("/scans/cancel", { method: "POST", adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan-status"] }),
  });

  const run = scan.data?.state;
  const running = run?.status === "running";
  const rows = (results.data?.rows ?? []).filter((r) => r.tabs[tab].fired);
  const active = TABS.find((t) => t.key === tab)!;

  return (
    <div className="flex flex-col gap-5">
      <Card title="Scan" right={<span className="text-xs text-muted">{lists.data ? lists.data.groups.map((g) => `${g.name}: ${g.count}`).join(" · ") : "Loading lists…"}</span>}>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {GROUPS.map((g) => (
              <button key={g.value} onClick={() => setGroup(g.value)} aria-pressed={group === g.value}
                className={`rounded-md px-3 py-1.5 text-xs ${group === g.value ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{g.label}</button>
            ))}
            <span className="mx-2 h-5 w-px bg-line" />
            {TFS.map((t) => (
              <button key={t} onClick={() => setTf(t)} aria-pressed={tf === t}
                className={`rounded-md px-2.5 py-1.5 text-xs ${tf === t ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{t}</button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : `Run ${tf} scan`}</Button>
            {running && <Button variant="ghost" disabled={!token} onClick={() => cancel.mutate()}>Stop</Button>}
            {run && (
              <span className="text-xs text-muted">
                {run.status === "running" ? `Scanning ${run.done} / ${run.total} (${run.failed} skipped)` : `Last scan: ${run.status}, ${run.done} / ${run.total} stocks${run.failed ? `, ${run.failed} skipped` : ""}`}
                {run.error ? ` · ${run.error}` : ""}
              </span>
            )}
            {!token && <span className="text-xs text-amber">Add the admin token in Settings to run a scan.</span>}
          </div>
          <ErrorLine error={start.error ?? cancel.error} />
          {start.isError && <p className="text-xs text-down">{errorText(start.error)}</p>}
          {lists.data?.groups.some((g) => g.error) && (
            <ul className="text-xs text-amber">{lists.data.groups.filter((g) => g.error).map((g) => <li key={g.group}>{g.error}</li>)}</ul>
          )}
        </div>
      </Card>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Alert tabs">
        {TABS.map((t) => {
          const count = (results.data?.rows ?? []).filter((r) => r.tabs[t.key].fired).length;
          return (
            <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm ${tab === t.key ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted hover:bg-white/5"} ${t.key === "tab4" ? "font-semibold" : ""}`}>
              {t.title}
              <span className="rounded-md bg-white/10 px-1.5 text-xs">{count}</span>
            </button>
          );
        })}
      </div>

      <Card title={<span className="flex items-center gap-2">{active.title} {active.key === "tab4" && <Pill tone="amber">Strong</Pill>}</span>} right={<span className="text-xs text-muted">{tf} · {results.data ? `${results.data.count} stocks scanned` : ""}</span>}>
        <p className="mb-4 text-sm text-muted">{active.help} Every alert needs an uptrend: EMA 9 above EMA 21, and price above EMA 21.</p>
        {results.isError ? <ErrorLine error={results.error} /> : !results.data?.lastRunAt ? (
          <Empty>No {tf} scan yet. {token ? "Run a scan above." : "Add the admin token in Settings, then run a scan."}</Empty>
        ) : rows.length === 0 ? (
          <Empty>No {active.title} alerts on the last {tf} scan.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr><th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Cap</th><th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">Change</th><th className="pb-2 font-medium">Signal time (IST)</th><th className="pb-2 font-medium">Daily score</th><th className="pb-2 text-right font-medium"></th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.symbol} className="border-t border-line">
                    <td className="py-2.5 font-semibold">{r.symbol}</td>
                    <td className="py-2.5 text-muted capitalize">{r.group} cap</td>
                    <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                    <td className={`py-2.5 text-right ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</td>
                    <td className="py-2.5 text-muted">{r.tabs[tab].at ? fmt.time(r.tabs[tab].at!) : "—"}</td>
                    <td className="py-2.5">{r.daily ? <span className={r.daily.label === "Strong" ? "text-up" : r.daily.label === "Weak" ? "text-down" : "text-muted"}>{r.daily.label} {r.daily.score}/{r.daily.max}</span> : "—"}</td>
                    <td className="py-2.5 text-right"><Link to={`/charts?symbol=${r.symbol}&tf=${tf}`} className="rounded-md border border-line px-2.5 py-1 text-xs text-muted hover:bg-white/5">Chart</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

