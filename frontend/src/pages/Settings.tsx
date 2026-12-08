import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiText } from "../lib/api";
import { forgetKiteSession } from "../lib/kite-session";
import { useAdmin } from "../lib/store";
import { ErrorLine, errorText, useAdminToken } from "../components/AdminNote";
import { Button, Chip, Figure, PageTitle, Panel, fmt } from "../components/ui";
import type { AppStatus, BrokerStatus, DataStatus, EngineConfig, ListsStatus, ReferenceStatus } from "../types";

interface Diagnose { connected: boolean; checks: { name: string; ok: boolean; detail: string; ms: number }[]; note?: string }

export function Settings() {
  return (
    <div>
      <PageTitle title="Settings">Connect Kite each morning, keep the stock lists fresh, and add your own data files.</PageTitle>
      <div className="flex flex-col gap-4">
        <Kite />
        <Token />
        <Lists />
        <DataFiles />
        <Rules />
        <About />
      </div>
    </div>
  );
}

function Token() {
  const token = useAdminToken();
  const setToken = useAdmin((s) => s.setAdminToken);
  const [draft, setDraft] = useState("");
  return (
    <Panel title="Admin token" aside={token ? "Saved in this browser" : "Not set"}>
      <p className="mb-3 max-w-2xl text-sm text-muted">The token set as ADMIN_TOKEN on the server. It lets this browser run scans and backtests and connect Kite. Reading signals works without it.</p>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setToken(draft.trim()); setDraft(""); }}>
        <input type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Admin token"
          placeholder={token ? "Paste a new token to replace it" : "Paste your admin token"} className="w-full max-w-sm rounded-lg border border-line bg-ink px-3 py-2 text-sm outline-none focus:border-gold" />
        <Button type="submit" disabled={!draft.trim()}>Save token</Button>
        {token && <Button variant="quiet" onClick={() => setToken("")}>Remove</Button>}
      </form>
    </Panel>
  );
}

function Kite() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const failed = params.get("kite") === "failed";
  const broker = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status"), refetchInterval: 60_000 });
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status") });
  const [diag, setDiag] = useState<Diagnose | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const check = useMutation({ mutationFn: () => api<Diagnose>("/broker/diagnose", { adminToken: token }), onSuccess: setDiag });
  const disconnect = useMutation({
    mutationFn: () => api("/broker/session", { method: "DELETE", adminToken: token }),
    onSuccess: () => { forgetKiteSession(); setDiag(null); void qc.invalidateQueries({ queryKey: ["broker-status"] }); },
  });
  const login = async () => {
    try { const r = await api<{ url: string }>("/broker/login-url"); window.location.assign(r.url); } catch (e) { setErr(errorText(e)); }
  };
  const b = broker.data, on = Boolean(b?.connected);
  return (
    <Panel title="Kite connection" aside={b?.apiKeyMasked && `API key ${b.apiKeyMasked}`}>
      {failed && !on && <p role="alert" className="mb-3 rounded-lg border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">Kite login did not finish. Try again; if it keeps failing, check that the redirect URL in your Kite app is this server's /api/v1/broker/callback.</p>}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <span className={`h-2.5 w-2.5 rounded-full ${on ? "bg-up" : "bg-down"}`} aria-hidden="true" />
            {broker.isError ? "Status unavailable" : !b ? "Checking…" : on ? "Connected" : b.configured ? "Not connected" : "API key not set on the server"}
          </p>
          <p className="mt-1 text-xs text-muted">{on && b?.tokenExpiresAt ? `Valid until ${fmt.when(b.tokenExpiresAt)} IST. Zerodha ends every session at 6 am, so log in once each trading day.` : "You log in on Zerodha's own page; your password never reaches this app."}</p>
          {status.data?.kite.note && <p className="mt-1 text-xs text-dim">{status.data.kite.note}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant={on ? "quiet" : "primary"} onClick={login} disabled={!b?.configured}>{on ? "Log in again" : "Log in to Kite"}</Button>
          {on && <Button variant="quiet" disabled={!token || check.isPending} onClick={() => check.mutate()}>{check.isPending ? "Checking…" : "Check connection"}</Button>}
          {on && <Button variant="danger" disabled={!token || disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect</Button>}
        </div>
      </div>
      {diag && (
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
          {!diag.checks.length ? <li className="p-3 text-sm text-muted">{diag.note}</li> : diag.checks.map((c) => (
            <li key={c.name} className="flex items-start justify-between gap-3 p-3 text-sm">
              <div><div className="font-medium">{c.name}</div><div className="text-xs text-muted">{c.detail}</div></div>
              <Chip tone={c.ok ? "buy" : "sell"}>{c.ok ? `${c.ms} ms` : "Failed"}</Chip>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="mt-3 text-sm text-down">{err}</p>}
      <div className="mt-2"><ErrorLine error={broker.error ?? check.error ?? disconnect.error} /></div>
    </Panel>
  );
}

function Lists() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["lists"], queryFn: () => api<ListsStatus>("/index-lists/status") });
  const refresh = useMutation({ mutationFn: () => api<ListsStatus>("/index-lists/refresh", { body: {}, adminToken: token }), onSuccess: (d) => qc.setQueryData(["lists"], d) });
  return (
    <Panel title="NSE stock lists" aside={q.data?.loadedAt ? `Downloaded ${fmt.when(q.data.loadedAt)}` : undefined}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <ul className="grid flex-1 gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          {[...(q.data?.groups ?? []), ...(q.data?.universes ?? []).map((u) => ({ group: u.id, name: u.name, count: u.count, error: u.error }))].map((g) => (
            <li key={g.group} className="flex justify-between gap-3 border-b border-line/60 py-1.5"><span>{g.name}</span><span className={`tnum ${g.error ? "text-down" : "text-muted"}`}>{g.error ?? `${g.count} stocks`}</span></li>
          ))}
        </ul>
        <Button variant="quiet" className="shrink-0" disabled={!token || refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? "Downloading…" : "Download again"}</Button>
      </div>
      {q.data?.note && <p className="mt-3 text-xs text-dim">{q.data.note}</p>}
      <ErrorLine error={q.error ?? refresh.error} />
    </Panel>
  );
}

const FILES: { kind: ReferenceStatus["kind"]; name: string; file: string; columns: string; use: string }[] = [
  { kind: "fundamentals", name: "Fundamentals", file: "fundamentals.csv", columns: "symbol, published, fiscal_year, roe, debt_to_equity, operating_cash_flow, eps_ttm", use: "Scores on the Stocks page and the Quality-Value strategy. Use only figures already published on each date." },
  { kind: "results", name: "Results dates", file: "results_calendar.csv", columns: "symbol, date", use: "The post-earnings drift strategy, and skipping buys just before results." },
  { kind: "constituents", name: "Dated index members", file: "index_constituents_history.csv", columns: "index, symbol, from, to", use: "Backtests use the index as it was on each date, which removes survivorship bias." },
];

function DataFiles() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["data"], queryFn: () => api<DataStatus>("/engine/data") });
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<ReferenceStatus["kind"] | null>(null);
  const upload = useMutation({
    mutationFn: async ({ kind, file }: { kind: string; file: File }) => apiText<ReferenceStatus>(`/engine/data/files/${kind}`, await file.text(), token),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["data"] }),
  });
  const byKind = new Map((q.data?.reference ?? []).map((r) => [r.kind, r]));
  const d = q.data;
  return (
    <Panel title="Your data files" aside="Kite does not supply these">
      <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f && kind) upload.mutate({ kind, file: f }); e.target.value = ""; }} />
      <ul className="-mx-4 divide-y divide-line sm:-mx-5">
        {FILES.map((f) => {
          const s = byKind.get(f.kind);
          return (
            <li key={f.kind} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5">
              <div className="min-w-0">
                <p className="font-semibold">{f.name} <span className="font-normal text-muted">({f.file})</span></p>
                <p className="text-xs text-muted">{f.use}</p>
                <p className="mt-0.5 text-xs text-dim">Columns: {f.columns}</p>
                {s && s.rows > 0 && <p className="mt-1 text-xs text-up">{s.rows} rows, {s.source === "upload" ? "uploaded (kept until the server restarts)" : "from backend/data"}</p>}
                {s?.errors.length ? <p className="mt-1 text-xs text-gold">{s.errors.slice(0, 3).join("; ")}</p> : null}
              </div>
              <Button variant="quiet" className="shrink-0 self-start" disabled={!token || upload.isPending} onClick={() => { setKind(f.kind); input.current?.click(); }}>Upload CSV</Button>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-dim">To keep a file after restarts, add it to backend/data in GitHub; Render redeploys with it.</p>
      <ErrorLine error={upload.error} />
      {d && d.suspectGapCount > 0 && (
        <details className="mt-4 rounded-lg border border-line px-3 py-2">
          <summary className="cursor-pointer text-sm">{d.suspectGapCount} price jumps over 25% to check</summary>
          <p className="mt-2 text-xs text-muted">Kite's daily prices are usually adjusted for splits and bonuses, but not always. A one-day jump this large is often an unadjusted split, which would give false signals and backtest trades.</p>
          <ul className="narrow tnum mt-2 grid gap-x-6 text-sm sm:grid-cols-3">
            {d.suspectGaps.slice(0, 30).map((g) => <li key={`${g.symbol}${g.date}`} className="flex justify-between border-b border-line/60 py-1"><span>{g.symbol}</span><span className="text-muted">{g.date}</span><span className={g.movePct > 0 ? "text-up" : "text-down"}>{fmt.pct(g.movePct, 0)}</span></li>)}
          </ul>
        </details>
      )}
    </Panel>
  );
}

function Rules() {
  const q = useQuery({ queryKey: ["config"], queryFn: () => api<EngineConfig>("/engine/config") });
  const c = q.data;
  if (!c) return null;
  return (
    <Panel title="Costs and risk rules" aside="Change them in backend/config/engine.json">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Figure label="Backtest capital" value={`₹${fmt.inr(c.capital, 0)}`} />
        <Figure label="Risk per trade" value={`${c.risk.riskPerTradePct}% of capital`} />
        <Figure label="Largest position" value={`${c.risk.maxPositionPct}%`} />
        <Figure label="Largest sector" value={`${c.risk.maxSectorPct}%`} />
        <Figure label="Open trades at most" value={c.risk.maxSwingPositions} />
        <Figure label="Weak market" value={c.risk.regimeFilter.enabled ? `Size × ${c.risk.regimeFilter.exposureMultiplier}` : "Off"} />
        <Figure label="STT on buy and sell" value={`${c.costs.sttPct}%`} />
        <Figure label="Slippage" value={`${Number(c.costs.slippageBps) / 100}%`} />
      </div>
      <p className="mt-3 text-xs text-dim">Costs follow Zerodha equity delivery: no brokerage, STT, exchange and SEBI fees, stamp duty on buys, GST, and the DP charge on each sell.</p>
    </Panel>
  );
}

function About() {
  return (
    <Panel title="How this app works">
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>Alerts and backtests only. The app never places, changes or cancels an order; you trade in your broker app.</li>
        <li>Signals use completed daily candles. A buy means buying at the next open, with the stop and targets shown.</li>
        <li>Backtests and signals use the same code, so a signal today is exactly what the backtest would have done.</li>
        <li>The free Render server sleeps after 15 minutes and forgets prices and results when it restarts. Your Kite login is restored from this browser when possible; the first scan after a restart takes about 3 minutes.</li>
        <li>Past results do not promise future returns. This is research, not investment advice.</li>
      </ul>
    </Panel>
  );
}
