import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, fmt, tone } from "../components/ui";
import { ErrorLine, useAdminToken } from "../components/AdminNote";
import type { Group, ListsStatus, ScanRow, ScanRun, SignalLogEntry, StrategyKey, StrategySignal, TabKey } from "../types";

interface ResultsResp { timeframe: string; group: string; lastRunAt: string | null; count: number; rows: ScanRow[]; state: ScanRun | null }

/** Alert tabs on recent crosses (within the last 2 daily candles). The standalone RSI tabs are not shown; BUY ALL and SELL ALL still use RSI. */
const ALERT_TABS: { key: TabKey; title: string; help: string }[] = [
  { key: "tab1", title: "EMA 9/21 TREND CROSS", help: "Strategy 7 (NIFTY 200 stocks). BUY when the 9 EMA crosses above the 21 EMA with the close above both, on volume at least 1.5× the 20-day average. Only when NIFTY 50 and the stock are above their 200 EMA, the 50 EMA is rising over 10 days, ADX(14) is above 20, and results are not due within 3 trading days. Plan: buy at the next open, but skip it if the open is more than 1 ATR above today's close. Stop at the 10-day swing low, no more than 2 ATR below entry. Sell half at +2R and move the stop to breakeven; sell the rest on the 9/21 cross down." },
  { key: "tab2", title: "MACD TREND PULLBACK", help: "Strategy 8 (NIFTY 200 stocks). BUY when MACD crosses back above its signal line with both above zero, after at least 3 days below it, on volume at least 1.2× the 20-day average. Only when NIFTY 50 and the stock are above their 200 EMA, the 50 EMA is rising, MACD is above zero, and results are not due within 3 trading days. Crosses below zero are never traded. Plan: buy at the next open, skipping it if the open is more than 1 ATR above today's close. Stop at the pullback low, no more than 2 ATR below entry. Sell half at +2R and move the stop to breakeven; sell the rest on a close below the 21 EMA." },
  { key: "tab4", title: "STRONG: EMA + MACD", help: "Simple crosses (not strategies 7 and 8): an EMA 9/21 cross and a MACD cross from below zero both happen within 3 candles, in an uptrend." },
  { key: "tab5", title: "BUY ALL: EMA + MACD + RSI + STRONG", help: "EMA, MACD, RSI and STRONG buy alerts have all fired within the last 3 candles. Shows on the candle where the last of them completes, in an uptrend." },
  { key: "sell1", title: "EXIT: EMA TREND", help: "Exits for strategy 7 trades: the 9 EMA crossed below the 21 EMA, or the stop was hit. Shown only for stocks the strategy would be holding." },
  { key: "sell2", title: "EXIT: MACD PULLBACK", help: "Exits for strategy 8 trades: a close below the 21 EMA, or the stop was hit. Shown only for stocks the strategy would be holding." },
  { key: "sell4", title: "SELL STRONG: EMA + MACD", help: "EMA 9/21 cross-down and MACD cross-down from above zero both happen within 3 candles, in a downtrend." },
  { key: "sell5", title: "SELL ALL: EMA + MACD + RSI + STRONG", help: "EMA, MACD, RSI and STRONG sell alerts have all fired within the last 3 candles. Shows on the candle where the last of them completes, in a downtrend." },
];

type StrategyTabKey = "strat1" | "strat2";
const STRATEGY_TABS: { key: StrategyTabKey; strategy: StrategyKey; title: string; help: string }[] = [
  {
    key: "strat1", strategy: "rsiAdxSupertrend", title: "RSI + ADX + SUPERTREND",
    help: "Swing and long-term. BUY on the confirmed daily candle: close above the 200 SMA, Supertrend bullish, ADX above 25 with +DI above -DI, RSI crosses above 50 and stays below 70, and volume above 1.2 times its 20-day average. SELL when Supertrend turns bearish, or RSI falls below 50 while -DI is above +DI. Stop = entry minus 1.5 ATR. Targets at 2R and 3R. Trailing stop = Supertrend line.",
  },
  {
    key: "strat2", strategy: "donchian", title: "DONCHIAN BREAKOUT",
    help: "Swing and long-term. BUY on the confirmed daily candle that closes above the previous 20-day high, with close above the 200 SMA, ADX above 20 with +DI above -DI, and volume above 1.5 times its 20-day average. SELL when the close falls below the previous 20-day low while Supertrend is bearish. Stop = entry minus 2 ATR. Targets at 2R and 3R. Trailing stop = highest high since entry minus 2 ATR.",
  },
];
const STRATEGY_OF: Record<StrategyTabKey, StrategyKey> = { strat1: "rsiAdxSupertrend", strat2: "donchian" };
type AlertTab = TabKey | StrategyTabKey;
const isStrategyTab = (t: AlertTab): t is StrategyTabKey => t === "strat1" || t === "strat2";

const GROUPS: { value: "all" | Group; label: string }[] = [
  { value: "all", label: "All" }, { value: "large", label: "Large cap" }, { value: "mid", label: "Mid cap" }, { value: "small", label: "Small cap" },
];
const SHOWN: StrategySignal[] = ["BUY", "SELL", "HOLD"];
const SIGNAL_RANK: Record<StrategySignal, number> = { BUY: 0, SELL: 1, HOLD: 2, WAIT: 3 };
const STATE_FILTERS: ("all" | StrategySignal)[] = ["all", "BUY", "SELL", "HOLD"];

const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata", hour12: false });
const n2 = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(2));
const inr = (v: number | null | undefined) => (v == null ? "—" : fmt.inr(v));

const btn = (on: boolean) => `rounded-md px-3 py-1.5 text-xs ${on ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`;

export function Alerts() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [tab, setTab] = useState<AlertTab>("tab4");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [stateFilter, setStateFilter] = useState<"all" | StrategySignal>("all");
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
    queryKey: ["scan-results", group],
    queryFn: () => api<ResultsResp>(`/scans/results?timeframe=1D${group === "all" ? "" : `&group=${group}`}`),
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

  // The signal log changes when a scan finishes, so reload it with the results.
  useEffect(() => {
    if (results.dataUpdatedAt) qc.invalidateQueries({ queryKey: ["signal-log"] });
  }, [results.dataUpdatedAt, qc]);

  // New alerts since the last refresh (for this group) trigger a browser notification.
  useEffect(() => {
    seen.current = null; // switching group resets the baseline
  }, [group]);
  useEffect(() => {
    const rows = results.data?.rows;
    if (!rows) return;
    const keys = new Set<string>();
    const fresh: { symbol: string; title: string; close: number; key: string }[] = [];
    for (const r of rows) {
      const candidates: { key: string; fired: boolean; title: string }[] = [
        ...ALERT_TABS.map((t) => ({ key: `${r.symbol}|${t.key}|${r.tabs[t.key].at}`, fired: r.tabs[t.key].fired, title: t.title })),
        ...STRATEGY_TABS.map((s) => {
          const st = r.strategies?.[s.strategy];
          const sig = st && st.fresh && (st.signal === "BUY" || st.signal === "SELL") ? st.signal : null;
          return { key: `${r.symbol}|${s.key}|${sig}|${st?.at}`, fired: sig !== null, title: `${s.title.split(":")[0]} ${sig}` };
        }),
      ];
      for (const c of candidates) {
        if (!c.fired) continue;
        keys.add(c.key);
        if (seen.current && !seen.current.has(c.key)) fresh.push({ symbol: r.symbol, title: c.title, close: r.close, key: c.key });
      }
    }
    seen.current = keys;
    if (permission === "granted") {
      for (const f of fresh.slice(0, 5)) {
        new Notification(`${f.symbol} · ${f.title}`, { body: `Daily · ₹${f.close.toFixed(2)}`, tag: f.key });
      }
    }
  }, [results.data, permission]);

  const enableNotifications = async () => {
    if (typeof Notification === "undefined") return;
    setPermission(await Notification.requestPermission());
  };

  const run = scan.data?.state;
  const all = results.data?.rows ?? [];
  const strategyKey = isStrategyTab(tab) ? STRATEGY_OF[tab] : null;
  const alertRows = strategyKey ? [] : all.filter((r) => r.tabs[tab as TabKey].fired);
  const hasReasons = tab === "tab1" || tab === "tab2" || tab === "sell1" || tab === "sell2";
  const strategyRows = strategyKey
    ? all
        .filter((r) => r.strategies && SHOWN.includes(r.strategies[strategyKey].signal) && (stateFilter === "all" || r.strategies[strategyKey].signal === stateFilter))
        .sort((a, b) => {
          const sa = a.strategies![strategyKey], sb = b.strategies![strategyKey];
          return SIGNAL_RANK[sa.signal] - SIGNAL_RANK[sb.signal] || (sa.barsAgo ?? 99) - (sb.barsAgo ?? 99);
        })
    : [];
  const countFor = (k: AlertTab) =>
    isStrategyTab(k)
      ? all.filter((r) => r.strategies && SHOWN.includes(r.strategies[STRATEGY_OF[k]].signal)).length
      : all.filter((r) => r.tabs[k].fired).length;
  const activeAlert = ALERT_TABS.find((t) => t.key === tab);
  const activeStrategy = STRATEGY_TABS.find((t) => t.key === tab);
  const active = activeAlert ?? activeStrategy!;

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
            <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : "Scan daily"}</Button>
            {running && <Button variant="ghost" disabled={!token} onClick={() => cancel.mutate()}>Stop</Button>}
            {permission === "granted" ? <Pill tone="up">Browser alerts on</Pill> : permission === "unsupported" ? null : (
              <Button variant="ghost" onClick={enableNotifications}>Turn on browser alerts</Button>
            )}
          </div>
          <div className="text-xs text-muted">
            {run ? (
              run.status === "running"
                ? `${run.trigger === "auto" ? "Automatic" : "Manual"} scan running: ${run.done} / ${run.total} stocks (${run.failed} skipped)`
                : `Last scan (${run.trigger}): ${run.status}, ${run.done} / ${run.total} stocks${run.failed ? `, ${run.failed} skipped` : ""}${run.error ? ` · ${run.error}` : ""}`
            ) : "No scan yet."}
            {results.data && <> · Results updated {clock(results.dataUpdatedAt)} IST</>}
          </div>
          {(run?.notes ?? []).length > 0 && <ul className="text-xs text-amber">{run!.notes!.map((n) => <li key={n}>{n}</li>)}</ul>}
          <p className="text-xs text-muted">Scans run only when you press Scan. Automatic scans are off. Alerts only: this app never places orders.</p>
          {!token && <p className="text-xs text-amber">Add the admin token in Settings to run a scan.</p>}
          <ErrorLine error={start.error ?? cancel.error} />
          {lists.data?.groups.some((g) => g.error) && (
            <ul className="text-xs text-amber">{lists.data.groups.filter((g) => g.error).map((g) => <li key={g.group}>{g.error}</li>)}</ul>
          )}
        </div>
      </Card>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Alert tabs">
          {ALERT_TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm ${tab === t.key ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted hover:bg-white/5"} ${t.key === "tab4" || t.key === "sell4" ? "font-semibold" : ""}`}>
              {t.title}
              <span className="rounded-md bg-white/10 px-1.5 text-xs">{countFor(t.key)}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Strategy tabs">
          {STRATEGY_TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold ${tab === t.key ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted hover:bg-white/5"}`}>
              {t.title}
              <span className="rounded-md bg-white/10 px-1.5 text-xs font-normal">{countFor(t.key)}</span>
            </button>
          ))}
        </div>
      </div>

      <Card title={<span className="flex items-center gap-2">{active.title} {(active.title.includes("STRONG")) && <Pill tone="amber">Strong</Pill>}</span>} right={<span className="text-xs text-muted">Daily · {results.data ? `${results.data.count} stocks` : ""}</span>}>
        <p className="mb-4 text-sm text-muted">
          {active.help}{activeAlert ? " Recent only: each alert fired within the last 2 daily candles. Every alert needs an uptrend (sell: downtrend)." : ""}
        </p>
        {results.isError ? <ErrorLine error={results.error} /> : !results.data?.lastRunAt ? (
          <Empty>No scan results yet. {token ? "Press Scan daily." : "Add the admin token in Settings, then scan."}</Empty>
        ) : activeStrategy ? (
          <StrategyTable tab={activeStrategy} rows={strategyRows} filter={stateFilter} onFilter={setStateFilter} />
        ) : alertRows.length === 0 ? (
          <Empty>No {active.title} alerts in the last 2 daily candles.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr><th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Cap</th><th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">Change</th><th className="pb-2 font-medium">Signal (IST)</th>{hasReasons && <th className="pb-2 font-medium">Why</th>}<th className="pb-2 font-medium">Daily score</th><th className="pb-2 text-right font-medium"></th></tr>
              </thead>
              <tbody>
                {alertRows.map((r) => (
                  <tr key={r.symbol} className="border-t border-line">
                    <td className="py-2.5 font-semibold">{r.symbol}</td>
                    <td className="py-2.5 capitalize text-muted">{r.group} cap</td>
                    <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                    <td className={`py-2.5 text-right ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</td>
                    <td className="py-2.5 text-muted">{r.tabs[tab as TabKey].at ? <>{fmt.time(r.tabs[tab as TabKey].at!)} <span className="text-xs">· {r.tabs[tab as TabKey].barsAgo === 0 ? "this candle" : `${r.tabs[tab as TabKey].barsAgo} candle ago`}</span></> : "—"}</td>
                    {hasReasons && <td className="max-w-xs py-2.5 text-xs text-muted">{r.tabReasons?.[tab as TabKey] ?? "—"}</td>}
                    <td className="py-2.5">{r.daily ? <span className={r.daily.label === "Strong" ? "text-up" : r.daily.label === "Weak" ? "text-down" : "text-muted"}>{r.daily.label} {r.daily.score}/{r.daily.max}</span> : "—"}</td>
                    <td className="py-2.5 text-right"><Link to={`/charts?symbol=${r.symbol}`} className="rounded-md border border-line px-2.5 py-1 text-xs text-muted hover:bg-white/5">Chart</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {activeStrategy && <SignalLog strategy={STRATEGY_OF[activeStrategy.key]} />}
    </div>
  );
}

function StrategyTable({ tab, rows, filter, onFilter }: {
  tab: { key: StrategyTabKey; strategy: StrategyKey; title: string };
  rows: ScanRow[]; filter: "all" | StrategySignal; onFilter: (f: "all" | StrategySignal) => void;
}) {
  const extra = tab.key === "strat1"
    ? ["RSI 14", "ADX 14", "+DI", "-DI", "Supertrend"]
    : ["Upper band", "Middle", "Lower band", "ADX 14", "ATR 14", "Volume ÷ avg", "200 SMA"];
  const extraCells = (v: Record<string, number | null>) => tab.key === "strat1"
    ? [n2(v.rsi14), n2(v.adx14), n2(v.plusDI), n2(v.minusDI), n2(v.supertrend)]
    : [n2(v.upper), n2(v.middle), n2(v.lower), n2(v.adx14), n2(v.atr14), v.volumeRatio == null ? "—" : `${v.volumeRatio.toFixed(2)}×`, n2(v.sma200)];

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-1">
        <span className="mr-2 self-center text-xs text-muted">Show</span>
        {STATE_FILTERS.map((f) => (
          <button key={f} onClick={() => onFilter(f)} aria-pressed={filter === f} className={btn(filter === f)}>{f === "all" ? "All signals" : f}</button>
        ))}
      </div>
      {rows.length === 0 ? (
        <Empty>No BUY, SELL or HOLD signals for this strategy{filter === "all" ? "" : ` (${filter})`} right now.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Signal</th><th className="pb-2 text-right font-medium">Close</th>
                <th className="pb-2 text-right font-medium">Entry</th><th className="pb-2 text-right font-medium">Stop</th>
                <th className="pb-2 text-right font-medium">Target 1 (2R)</th><th className="pb-2 text-right font-medium">Target 2 (3R)</th>
                <th className="pb-2 text-right font-medium">Trailing stop</th><th className="pb-2 font-medium">Trend</th>
                {extra.map((h) => <th key={h} className="pb-2 text-right font-medium">{h}</th>)}
                <th className="pb-2 font-medium">Signal (IST)</th><th className="pb-2 font-medium">Past BUYs (20-day)</th><th className="pb-2 text-right font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = r.strategies![tab.strategy];
                const sigClass = s.signal === "BUY" ? "text-up" : s.signal === "SELL" ? "text-down" : "text-muted";
                return (
                  <tr key={r.symbol} className="border-t border-line">
                    <td className="py-2.5 font-semibold">{r.symbol}<div className="text-xs font-normal capitalize text-muted">{r.group} cap</div></td>
                    <td className={`py-2.5 font-semibold ${sigClass}`}>{s.signal}{s.fresh ? <span className="ml-1 text-xs font-normal text-muted">new</span> : null}</td>
                    <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                    <td className="py-2.5 text-right">{inr(s.levels?.entry)}</td>
                    <td className="py-2.5 text-right text-down">{inr(s.levels?.stop)}</td>
                    <td className="py-2.5 text-right text-up">{inr(s.levels?.target1)}</td>
                    <td className="py-2.5 text-right text-up">{inr(s.levels?.target2)}</td>
                    <td className="py-2.5 text-right">{inr(s.levels?.trailingStop)}</td>
                    <td className={`py-2.5 ${s.trend === "Bullish" ? "text-up" : "text-down"}`}>{s.trend}</td>
                    {extraCells(s.values).map((c, k) => <td key={k} className="py-2.5 text-right">{c}</td>)}
                    <td className="py-2.5 text-muted">{s.at ? <>{fmt.time(s.at)} <span className="text-xs">· {s.barsAgo === 0 ? "this candle" : `${s.barsAgo} candle ago`}</span></> : "—"}</td>
                    <td className="py-2.5 text-xs text-muted">{s.history.signals} · avg {s.history.avgForward20Pct == null ? "—" : fmt.pct(s.history.avgForward20Pct, 1)} · win {s.history.winRatePct == null ? "—" : `${s.history.winRatePct}%`}</td>
                    <td className="py-2.5 text-right"><Link to={`/charts?symbol=${r.symbol}`} className="rounded-md border border-line px-2.5 py-1 text-xs text-muted hover:bg-white/5">Chart</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Past BUYs: how many BUY signals this stock gave in its last year of daily history, and the average return 20 candles after each one (before costs). This is a rough check, not a backtest.</p>
    </>
  );
}

/** Historical record of fresh BUY and SELL alerts for one strategy, kept since the server last started. */
function SignalLog({ strategy }: { strategy: StrategyKey }) {
  const log = useQuery({
    queryKey: ["signal-log", strategy],
    queryFn: () => api<{ count: number; entries: SignalLogEntry[]; note: string }>(`/signals/log?strategy=${strategy}`),
  });
  return (
    <Card title="Signal history" right={<span className="text-xs text-muted">{log.data ? `${log.data.count} recorded` : ""}</span>}>
      <p className="mb-3 text-sm text-muted">{log.data?.note ?? "Loading…"}</p>
      {log.isError ? <ErrorLine error={log.error} /> : (log.data?.entries.length ?? 0) === 0 ? (
        <Empty>No BUY or SELL alerts recorded yet. Run a scan to record them.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-medium">Signal (IST)</th><th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Signal</th>
                <th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">Stop</th>
                <th className="pb-2 text-right font-medium">Target 1</th><th className="pb-2 text-right font-medium">Target 2</th>
              </tr>
            </thead>
            <tbody>
              {log.data!.entries.map((e) => (
                <tr key={e.key} className="border-t border-line">
                  <td className="py-2 text-muted">{fmt.time(e.time)}</td>
                  <td className="py-2 font-semibold">{e.symbol}</td>
                  <td className={`py-2 font-semibold ${e.signal === "BUY" ? "text-up" : "text-down"}`}>{e.signal}</td>
                  <td className="py-2 text-right">{fmt.inr(e.close)}</td>
                  <td className="py-2 text-right">{inr(e.levels?.stop)}</td>
                  <td className="py-2 text-right">{inr(e.levels?.target1)}</td>
                  <td className="py-2 text-right">{inr(e.levels?.target2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
