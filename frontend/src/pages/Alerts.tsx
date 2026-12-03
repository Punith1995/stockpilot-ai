import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, fmt, tone } from "../components/ui";
import { ErrorLine, useAdminToken } from "../components/AdminNote";
import type { Group, ListsStatus, ScanRow, ScanRun, TabKey } from "../types";

interface ResultsResp { timeframe: string; group: string; lastRunAt: string | null; count: number; rows: ScanRow[]; state: ScanRun | null }

const TABS: { key: TabKey; title: string; help: string }[] = [
  { key: "tab1", title: "EMA 9 / 21", help: "EMA 9 crosses above EMA 21, in an uptrend." },
  { key: "tab2", title: "MACD 12, 26, 9", help: "MACD line crosses above its signal line, starting from below the zero line, in an uptrend." },
  { key: "tab3", title: "RSI 14 crosses SMA 14", help: "RSI(14) crosses above its SMA(14) while RSI is at or above 50, in an uptrend." },
  { key: "tab4", title: "STRONG: EMA + MACD", help: "EMA 9/21 cross and MACD cross from below -1.0 both happen within 3 candles, in an uptrend." },
  { key: "tab5", title: "BUY TREND: 1H EMA + PULLBACK", help: "On 1h candles, scored on 7 checks: daily close above EMA 200, daily EMA 20 above EMA 50, uptrend, close above EMA 50, MACD above signal with positive histogram, volume above its 20-bar average, and an entry (EMA 9 crosses above EMA 21, or a bullish pullback to EMA 9). Needs the entry and the uptrend, plus at least 4 checks." },
  { key: "sell1", title: "SELL: EMA 9 / 21", help: "EMA 9 crosses below EMA 21, in a downtrend." },
  { key: "sell2", title: "SELL: MACD 12, 26, 9", help: "MACD line crosses below its signal line, starting from above the zero line, in a downtrend." },
  { key: "sell3", title: "SELL: RSI 14 crosses SMA 14", help: "RSI(14) crosses below its SMA(14) while RSI is at or below 50, in a downtrend." },
  { key: "sell4", title: "SELL STRONG: EMA + MACD", help: "EMA 9/21 cross-down and MACD cross-down from above +1.0 both happen within 3 candles, in a downtrend." },
];
const GROUPS: { value: "all" | Group; label: string }[] = [
  { value: "all", label: "All" }, { value: "large", label: "Large cap" }, { value: "mid", label: "Mid cap" }, { value: "small", label: "Small cap" },
];
const TFS = ["1h", "1D"];

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata", hour12: false });

export function Alerts() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>("tab4");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [tf, setTf] = useState("1D");
  const [minScore, setMinScore] = useState(4);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const seen = useRef<Set<string> | null>(null);

  const lists = useQuery({ queryKey: ["lists"], queryFn: () => api<ListsStatus>("/index-lists/status"), refetchInterval: 60_000 });
  const scan = useQuery({
    queryKey: ["scan-status"],
    queryFn: () => api<{ state: ScanRun | null }>("/scans/status"),
    refetchInterval: (q) => (q.state.data?.state?.status === "running" ? 5000 : false),
  });
  const running = scan.data?.state?.status === "running";
  const results = useQuery({
    queryKey: ["scan-results", tf, group],
    queryFn: () => api<ResultsResp>(`/scans/results?timeframe=${tf}${group === "all" ? "" : `&group=${group}`}`),
    refetchInterval: running ? 10_000 : false, // no timed reload: results refresh when you scan (faster while a scan runs)
  });

  const start = useMutation({
    mutationFn: () => api<ScanRun>("/scans", { method: "POST", body: { group }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan-status"] }),
  });
  const cancel = useMutation({
    mutationFn: () => api("/scans/cancel", { method: "POST", adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan-status"] }),
  });

  // New alerts since the last refresh (for this timeframe and group) trigger a browser notification.
  useEffect(() => {
    seen.current = null; // switching timeframe or group resets the baseline
  }, [tf, group]);
  useEffect(() => {
    const rows = results.data?.rows;
    if (!rows) return;
    const keys = new Set<string>();
    const fresh: { row: ScanRow; key: TabKey }[] = [];
    for (const r of rows) for (const t of TABS) {
      if (!r.tabs[t.key].fired) continue;
      const k = `${r.symbol}|${t.key}|${r.tabs[t.key].at}`;
      keys.add(k);
      if (seen.current && !seen.current.has(k)) fresh.push({ row: r, key: t.key });
    }
    seen.current = keys;
    if (permission === "granted") {
      for (const f of fresh.slice(0, 5)) {
        const title = TABS.find((t) => t.key === f.key)!.title;
        new Notification(`${f.row.symbol} · ${title}`, { body: `${tf} · ₹${f.row.close.toFixed(2)}`, tag: `${f.row.symbol}-${f.key}` });
      }
    }
  }, [results.data, permission, tf]);

  const enableNotifications = async () => {
    if (typeof Notification === "undefined") return;
    setPermission(await Notification.requestPermission());
  };

  const run = scan.data?.state;
  const rows = (results.data?.rows ?? []).filter((r) => r.tabs[tab].fired && (tab !== "tab5" || (r.trendScore ?? 0) >= minScore));
  const active = TABS.find((t) => t.key === tab)!;
  const countFor = (k: TabKey) => (results.data?.rows ?? []).filter((r) => r.tabs[k].fired).length;

  return (
    <div className="flex flex-col gap-5">
      <Card title="Live scan">
        <div className="flex flex-col gap-4">
          <p className="text-xs text-muted">{lists.data ? lists.data.groups.map((g) => `${g.name}: ${g.count}`).join(" · ") : "Loading lists…"}</p>
          <div className="flex flex-wrap items-center gap-2">
            {GROUPS.map((g) => (
              <button key={g.value} onClick={() => setGroup(g.value)} aria-pressed={group === g.value}
                className={`rounded-md px-3 py-1.5 text-xs ${group === g.value ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{g.label}</button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : "Scan all timeframes"}</Button>
            {running && <Button variant="ghost" disabled={!token} onClick={() => cancel.mutate()}>Stop</Button>}
            {permission === "granted" ? <Pill tone="up">Browser alerts on</Pill> : permission === "unsupported" ? null : (
              <Button variant="ghost" onClick={enableNotifications}>Turn on browser alerts</Button>
            )}
          </div>
          <div className="text-xs text-muted">
            {run ? (
              run.status === "running"
                ? `${run.trigger === "auto" ? "Automatic" : "Manual"} scan running: ${run.done} / ${run.total} stocks, all timeframes (${run.failed} skipped)`
                : `Last scan (${run.trigger}): ${run.status}, ${run.done} / ${run.total} stocks${run.failed ? `, ${run.failed} skipped` : ""}${run.error ? ` · ${run.error}` : ""}`
            ) : "No scan yet."}
            {results.data && <> · Results updated {clock(results.dataUpdatedAt)} IST</>}
          </div>
          <p className="text-xs text-muted">Scans run only when you press Scan. Automatic scans are off.</p>
          {!token && <p className="text-xs text-amber">Add the admin token in Settings to run a scan.</p>}
          <ErrorLine error={start.error ?? cancel.error} />
          {lists.data?.groups.some((g) => g.error) && (
            <ul className="text-xs text-amber">{lists.data.groups.filter((g) => g.error).map((g) => <li key={g.group}>{g.error}</li>)}</ul>
          )}
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-2 text-xs text-muted">Timeframe</span>
        {TFS.map((t) => (
          <button key={t} onClick={() => setTf(t)} aria-pressed={tf === t}
            className={`rounded-md px-2.5 py-1.5 text-xs ${tf === t ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{t}</button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Alert tabs">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => { setTab(t.key); if (t.key === "tab5") setTf("1h"); }}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm ${tab === t.key ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted hover:bg-white/5"} ${t.key === "tab4" || t.key === "sell4" ? "font-semibold" : ""}`}>
            {t.title}
            <span className="rounded-md bg-white/10 px-1.5 text-xs">{countFor(t.key)}</span>
          </button>
        ))}
      </div>

      <Card title={<span className="flex items-center gap-2">{active.title} {(active.key === "tab4" || active.key === "sell4") && <Pill tone="amber">Strong</Pill>}</span>} right={<span className="text-xs text-muted">{tf} · {results.data ? `${results.data.count} stocks` : ""}</span>}>
        <p className="mb-4 text-sm text-muted">{active.help} Every alert needs an uptrend: EMA 9 above EMA 21, and price above EMA 21. Shows alerts from the last 15 candles.</p>
        {active.key === "tab5" && tf === "1h" && (
          <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-muted">
            <label className="flex items-center gap-2">Minimum checks passed (of 7)
              <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className="rounded-md border border-line bg-bg px-2 py-1 text-sm">
                {[4, 5, 6, 7].map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
            {(results.data?.rows ?? []).some((r) => r.dailyBars < 200) && <span className="text-xs">Stocks with fewer than 200 daily candles cannot pass the daily EMA 200 check.</span>}
          </div>
        )}
      {active.key === "tab5" && tf !== "1h" && <p className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">This alert runs on 1h candles. Choose 1h to see its results.</p>}
        {results.isError ? <ErrorLine error={results.error} /> : !results.data?.lastRunAt ? (
          <Empty>No scan results yet. {token ? "Press Scan all timeframes." : "Add the admin token in Settings, then scan."}</Empty>
        ) : rows.length === 0 ? (
          <Empty>No {active.title} alerts on the {tf} timeframe right now.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr><th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Cap</th><th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">Change</th><th className="pb-2 font-medium">Signal (IST)</th>{tab === "tab5" && <th className="pb-2 font-medium">Checks</th>}<th className="pb-2 font-medium">Daily score</th><th className="pb-2 text-right font-medium"></th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.symbol} className="border-t border-line">
                    <td className="py-2.5 font-semibold">{r.symbol}</td>
                    <td className="py-2.5 capitalize text-muted">{r.group} cap</td>
                    <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                    <td className={`py-2.5 text-right ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</td>
                    <td className="py-2.5 text-muted">{r.tabs[tab].at ? <>{fmt.time(r.tabs[tab].at!)} <span className="text-xs">· {r.tabs[tab].barsAgo === 0 ? "this candle" : `${r.tabs[tab].barsAgo} candles ago`}</span></> : "—"}</td>
                    {tab === "tab5" && <td className="py-2.5 font-semibold">{r.trendScore ?? "—"}/7</td>}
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
