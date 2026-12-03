import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Card, Empty, Pill, fmt, tone } from "../components/ui";
import { ErrorLine } from "../components/AdminNote";
import type { AnalysisView, Group, LongPick, RankRow, Snapshot, TechScore, TabKey, TabStatus } from "../types";

const ALERT_NAMES: Record<TabKey, string> = { tab1: "EMA 9/21 buy", tab2: "MACD buy", tab3: "RSI SMA buy", tab4: "STRONG buy", tab5: "BUY ALL", sell1: "EMA 9/21 sell", sell2: "MACD sell", sell3: "RSI SMA sell", sell4: "STRONG sell", sell5: "SELL ALL" };
const GROUPS: { value: "all" | Group; label: string }[] = [{ value: "all", label: "All" }, { value: "large", label: "Large cap" }, { value: "mid", label: "Mid cap" }, { value: "small", label: "Small cap" }];

function Panel({ title, snap, score, tabs, error }: { title: string; snap?: Snapshot; score?: TechScore | null; tabs?: Record<TabKey, TabStatus>; error?: string }) {
  if (error) return <Card title={title}><p className="text-sm text-muted">{error}</p></Card>;
  if (!snap) return <Card title={title}><Empty>No data.</Empty></Card>;
  const row = (label: string, v: number | null, digits = 2) => (
    <div className="flex justify-between text-sm"><dt className="text-muted">{label}</dt><dd className="font-semibold">{v == null ? "—" : v.toFixed(digits)}</dd></div>
  );
  return (
    <Card title={title} right={score && <Pill tone={score.label === "Strong" ? "up" : score.label === "Weak" ? "down" : "amber"}>{score.label} {score.score}/{score.max}</Pill>}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <span className="text-2xl font-bold">{fmt.inr(snap.close)}</span>
        <span className={`text-sm ${tone(snap.changePct)}`}>{fmt.pct(snap.changePct)}</span>
        <Pill tone={snap.uptrend ? "up" : "muted"}>{snap.uptrend ? "Uptrend" : "No uptrend"}</Pill>
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {row("EMA 9", snap.ema9)}{row("EMA 21", snap.ema21)}
        {row("MACD", snap.macd, 3)}{row("MACD signal", snap.signal, 3)}
        {row("RSI 14", snap.rsi14, 1)}{row("RSI SMA 14", snap.rsiSma14, 1)}
      </dl>
      {tabs && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4 text-xs">
          {(Object.keys(ALERT_NAMES) as TabKey[]).map((k) => (
            <span key={k} className={`rounded-md px-2 py-1 ${tabs[k].fired ? "bg-up/15 text-up" : "bg-white/5 text-muted"}`}>
              {ALERT_NAMES[k]}: {tabs[k].fired ? `fired ${fmt.time(tabs[k].at!)}` : "no signal"}
            </span>
          ))}
        </div>
      )}
      {score && (
        <ul className="mt-4 space-y-1 border-t border-line pt-4 text-sm">
          {score.checks.map((c) => <li key={c.label} className="flex items-center gap-2"><span className={c.pass ? "text-up" : "text-down"}>{c.pass ? "✓" : "✗"}</span>{c.label}</li>)}
        </ul>
      )}
    </Card>
  );
}

export function Analysis() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState("");
  const [symbol, setSymbol] = useState("");
  const [group, setGroup] = useState<"all" | Group>("all");

  const analysis = useQuery({
    queryKey: ["analysis", symbol],
    queryFn: () => api<AnalysisView>(`/technicals/${symbol}`),
    enabled: Boolean(symbol),
    retry: false,
  });
  const ranking = useQuery({
    queryKey: ["ranking", group],
    queryFn: () => api<{ lastRunAt: string | null; rows: RankRow[]; note: string }>(`/rankings/technicals?timeframe=1D${group === "all" ? "" : `&group=${group}`}`),
  });

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const s = draft.trim().toUpperCase();
    if (s) setSymbol(s);
  };

  const a = analysis.data;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted">Technical analysis on daily and weekly candles. Swing trades use the daily view; longer holds use the weekly view.</p>
      <form onSubmit={go} className="flex flex-wrap gap-2">
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Stock, e.g. TCS" aria-label="Stock to analyse"
          className="w-56 rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
        <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-[#4b7cff]">Analyse</button>
      </form>

      {analysis.isError && <ErrorLine error={analysis.error} />}

      {a && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Swing view (daily)"><p className="text-lg font-semibold">{a.verdict.swing}</p></Card>
            <Card title="Long-term view (weekly)"><p className="text-lg font-semibold">{a.verdict.longTerm}</p></Card>
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <Panel title={`${a.symbol} · Daily`} snap={a.daily.latest} score={a.daily.score} tabs={a.daily.tabs} error={a.daily.error} />
            <Panel title={`${a.symbol} · Weekly`} snap={a.weekly.latest} score={a.weekly.score} tabs={a.weekly.tabs} error={a.weekly.error} />
          </div>
          <FundamentalsCard f={a.fundamentals} />
          <button onClick={() => navigate(`/charts?symbol=${a.symbol}&tf=1D`)} className="justify-self-start rounded-md border border-line px-3 py-1.5 text-xs text-muted hover:bg-white/5">Open chart</button>
        </>
      )}

      <LongTermPicks />

      <Card title="Ranking (daily score)">
        <div className="mb-4 flex flex-wrap gap-1">
          {GROUPS.map((g) => (
            <button key={g.value} onClick={() => setGroup(g.value)} aria-pressed={group === g.value}
              className={`rounded-md px-2.5 py-1 text-xs ${group === g.value ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{g.label}</button>
          ))}
        </div>
        {ranking.isError ? <ErrorLine error={ranking.error} /> : !ranking.data?.lastRunAt ? (
          <Empty>No daily scan yet. Run a 1D scan on the Alerts page first.</Empty>
        ) : ranking.data.rows.length === 0 ? <Empty>Nothing to rank.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted"><tr>
                <th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Cap</th><th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">Change</th><th className="pb-2 font-medium">Daily</th><th className="pb-2 font-medium">Weekly</th><th className="pb-2 font-medium">Alerts now</th>
              </tr></thead>
              <tbody>
                {ranking.data.rows.slice(0, 200).map((r) => (
                  <tr key={r.symbol} className="cursor-pointer border-t border-line hover:bg-white/5" onClick={() => { setDraft(r.symbol); setSymbol(r.symbol); }}>
                    <td className="py-2.5 font-semibold">{r.symbol}</td>
                    <td className="py-2.5 capitalize text-muted">{r.group}</td>
                    <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                    <td className={`py-2.5 text-right ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</td>
                    <td className="py-2.5">{r.dailyLabel} {r.dailyScore}/6</td>
                    <td className="py-2.5">{r.weeklyLabel} {r.weeklyScore}/6</td>
                    <td className="py-2.5 text-xs text-muted">{r.alerts.length ? r.alerts.map((k) => ALERT_NAMES[k as TabKey]).join(", ") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ranking.data && <p className="mt-3 text-xs text-muted">Showing up to 200 stocks. Click a row to analyse it.</p>}
      </Card>
    </div>
  );
}

function FundamentalsCard({ f }: { f: AnalysisView["fundamentals"] }) {
  if (!f.available || !f.score) {
    return (
      <Card title="Fundamentals">
        <p className="text-sm text-muted">{f.note ?? "Fundamentals unavailable."}</p>
      </Card>
    );
  }
  const rows: [string, string][] = [
    ["Market cap", f.marketCapCr != null ? `₹${Math.round(f.marketCapCr).toLocaleString("en-IN")} cr` : "n/a"],
    ["P/E (trailing / forward)", `${f.trailingPE ?? "n/a"} / ${f.forwardPE ?? "n/a"}`],
    ["Price to book", f.priceToBook != null ? String(f.priceToBook) : "n/a"],
    ["Return on equity", f.roePct != null ? `${f.roePct}%` : "n/a"],
    ["Debt to equity", f.debtToEquity != null ? String(f.debtToEquity) : "n/a"],
    ["Profit margin", f.profitMarginPct != null ? `${f.profitMarginPct}%` : "n/a"],
    ["Revenue growth", f.revenueGrowthPct != null ? `${f.revenueGrowthPct}%` : "n/a"],
    ["Earnings growth", f.earningsGrowthPct != null ? `${f.earningsGrowthPct}%` : "n/a"],
    ["Dividend yield", f.dividendYieldPct != null ? `${f.dividendYieldPct}%` : "n/a"],
  ];
  return (
    <Card title="Fundamentals (long-term)" right={<span className="text-xs text-muted">{f.score.label} · {f.score.score}/{f.score.max}</span>}>
      <ul className="mb-4 space-y-1.5 text-sm">
        {f.score.checks.map((c) => (
          <li key={c.label} className="flex items-center justify-between gap-3">
            <span className="text-muted">{c.label}</span>
            <span className={c.pass === true ? "text-up" : c.pass === false ? "text-down" : "text-muted"}>
              {c.value} {c.pass === true ? "✓" : c.pass === false ? "✗" : "–"}
            </span>
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        {rows.map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-muted">Source: {f.source}, fetched {f.fetchedAt ? new Date(f.fetchedAt).toLocaleString("en-IN") : "recently"}. Unofficial data: can be wrong or unavailable. Not a recommendation.</p>
    </Card>
  );
}

/** Long-term picks: last-year performance and weekly trend from the latest scan, optionally with Yahoo fundamentals for the top 30. */
function LongTermPicks() {
  const [group, setGroup] = useState<"all" | Group>("all");
  const [withFund, setWithFund] = useState(false);
  const picks = useQuery({
    queryKey: ["long-term", group, withFund],
    queryFn: () => api<{ lastRunAt: string | null; count: number; rows: LongPick[]; note: string }>(
      `/screener/long-term?fundamentals=${withFund ? 1 : 0}${group === "all" ? "" : `&group=${group}`}`),
    staleTime: 5 * 60_000,
  });
  const btn = (on: boolean) => `rounded-md border px-3 py-1.5 text-xs ${on ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted hover:bg-white/5"}`;
  return (
    <Card title="Long-term picks (last year and trend)" right={
      <div className="flex flex-wrap gap-2">
        {(["all", "large", "mid", "small"] as const).map((g) => (
          <button key={g} onClick={() => setGroup(g)} className={btn(group === g)}>{g === "all" ? "All" : `${g[0].toUpperCase()}${g.slice(1)} cap`}</button>
        ))}
        <button onClick={() => setWithFund((v) => !v)} className={btn(withFund)}>{withFund ? "Fundamentals on" : "Add fundamentals (top 30)"}</button>
      </div>
    }>
      <p className="mb-3 text-sm text-muted">
        {picks.isLoading ? "Loading..." : picks.data?.note ?? ""} Checks (out of 5): weekly uptrend, weekly MACD above signal, weekly RSI 50 to 75, positive 1-year return, and no fall of 25% or more within the year. Fundamentals add up to 6 checks: ROE, debt to equity, margins, growth and P/E. This shows past performance and trend only; it does not predict future returns.
      </p>
      {picks.isError ? <ErrorLine error={picks.error} /> : (picks.data?.rows.length ?? 0) === 0 ? (
        <Empty>{picks.isLoading ? "" : "No picks yet. Run a scan on the Alerts page first."}</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-medium">Stock</th><th className="pb-2 font-medium">Cap</th>
                <th className="pb-2 text-right font-medium">Close</th><th className="pb-2 text-right font-medium">1-year return</th>
                <th className="pb-2 text-right font-medium">Worst fall (1y)</th><th className="pb-2 font-medium">Weekly trend</th>
                <th className="pb-2 text-right font-medium">Tech /5</th><th className="pb-2 font-medium">Fundamentals</th><th className="pb-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {picks.data!.rows.map((r) => (
                <tr key={r.symbol} className="border-t border-line">
                  <td className="py-2.5 font-semibold">{r.symbol}</td>
                  <td className="py-2.5 capitalize text-muted">{r.group}</td>
                  <td className="py-2.5 text-right">{fmt.inr(r.close)}</td>
                  <td className={`py-2.5 text-right ${tone(r.ret52w)}`}>{fmt.pct(r.ret52w, 1)}</td>
                  <td className="py-2.5 text-right text-down">{fmt.pct(r.maxDrawdown52w, 1)}</td>
                  <td className="py-2.5">{r.weeklyUptrend && r.weeklyMacdUp ? <span className="text-up">Up, MACD up</span> : r.weeklyUptrend ? <span className="text-muted">Up</span> : <span className="text-muted">Not up</span>}</td>
                  <td className="py-2.5 text-right">{r.techScore}</td>
                  <td className="py-2.5">{r.fund ? `${r.fund.label} ${r.fund.score}/${r.fund.max}` : r.fundError ? <span className="text-xs text-muted" title={r.fundError}>unavailable</span> : <span className="text-muted">—</span>}</td>
                  <td className="py-2.5 text-right font-semibold">{r.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
