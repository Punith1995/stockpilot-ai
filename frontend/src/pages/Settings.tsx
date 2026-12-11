import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiText, apiUrl } from "../lib/api";
import { forgetKiteSession } from "../lib/kite-session";
import { forgetSettings, rememberSettings } from "../lib/settings-sync";
import { ORDER, StrategyDot, useStrategies } from "../lib/strategies";
import { useAdmin } from "../lib/store";
import { ErrorLine, errorText, useAdminToken } from "../components/AdminNote";
import { ParamEditor } from "../components/ParamEditor";
import { Button, Chip, PageTitle, Panel, fmt } from "../components/ui";
import { Icon } from "../components/Icon";
import type { AppStatus, BrokerStatus, DataStatus, Group, ListsStatus, ReferenceStatus, Settings as S, SettingsResponse } from "../types";

interface Diagnose { connected: boolean; checks: { name: string; ok: boolean; detail: string; ms: number }[]; note?: string }

export function Settings() {
  return (
    <div>
      <PageTitle title="Settings">Connect Kite each day, set your capital and risk limits, choose the stock lists and strategies, and add your own data files.</PageTitle>
      <div className="flex flex-col gap-4">
        <Kite />
        <Token />
        <RiskAndCapital />
        <Strategies />
        <Lists />
        <Costs />
        <DataFiles />
        <ConfigFile />
        <About />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ settings form plumbing

function useSettings() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: () => api<SettingsResponse>("/engine/settings") });
  const save = useMutation({
    mutationFn: (patch: unknown) => api<SettingsResponse>("/engine/settings", { method: "PUT", body: patch, adminToken: token }),
    onSuccess: (d) => { qc.setQueryData(["settings"], d); void qc.invalidateQueries({ queryKey: ["strategies"] }); void rememberSettings(); },
  });
  return { token, settings: q.data?.settings ?? null, edited: q.data?.edited ?? false, save, error: q.error };
}

function Num({ label, value, onChange, step = "any", suffix, min, max }: { label: string; value: number; onChange: (v: number) => void; step?: string; suffix?: string; min?: number; max?: number }) {
  return (
    <label className="text-xs text-muted">{label}
      <span className="mt-1 flex items-center rounded-lg border border-line bg-ink focus-within:border-gold">
        <input type="number" inputMode="decimal" step={step} min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
          className="tnum min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-fg outline-none" />
        {suffix && <span aria-hidden="true" className="pr-3 text-xs text-dim">{suffix}</span>}
      </span>
    </label>
  );
}

function SaveBar({ changed, onSave, onUndo, pending, error, token }: { changed: boolean; onSave: () => void; onUndo: () => void; pending: boolean; error: unknown; token: string }) {
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!token || !changed || pending} onClick={onSave}>Save</Button>
        {changed && <Button variant="quiet" onClick={onUndo}>Undo changes</Button>}
        {!token && <span className="text-xs text-muted">Add your admin token to change settings.</span>}
      </div>
      <ErrorLine error={error} />
    </div>
  );
}

// ------------------------------------------------------------------ sections

function Token() {
  const token = useAdminToken();
  const setToken = useAdmin((s) => s.setAdminToken);
  const [draft, setDraft] = useState("");
  return (
    <Panel title="Admin token" aside={token ? "Saved in this browser" : "Not set"}>
      <p className="mb-3 max-w-2xl text-sm text-muted">The token set as ADMIN_TOKEN on the server. It lets this browser scan, backtest, change settings and connect Kite. Reading signals works without it.</p>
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
  const expired = !on && b?.tokenSetAt != null;
  return (
    <Panel title="Kite connection" aside={b?.apiKeyMasked && `API key ${b.apiKeyMasked}`}>
      {failed && !on && <p role="alert" className="mb-3 rounded-lg border border-down/40 bg-down/10 px-3 py-2 text-sm text-down">The Kite login did not finish. Try again; if it keeps failing, check that the redirect URL in your Kite app is this server's /api/v1/broker/callback.</p>}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <span className={`h-2.5 w-2.5 rounded-full ${on ? "bg-up" : "bg-down"}`} aria-hidden="true" />
            {broker.isError ? "Status unavailable" : !b ? "Checking…" : on ? "Connected" : expired ? "Session expired" : b.configured ? "Not connected" : "API key not set on the server"}
          </p>
          <p className="mt-1 text-xs text-muted">{on && b?.tokenExpiresAt ? `Valid until ${fmt.when(b.tokenExpiresAt)} IST. Zerodha ends every session around 6 am, so log in once each trading day.` : expired ? "Zerodha ended the session (it expires each morning around 6 am). Log in again." : "You log in on Zerodha's own page; your password never reaches this app."}</p>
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

function RiskAndCapital() {
  const { token, settings, save } = useSettings();
  const [d, setD] = useState<S | null>(null);
  useEffect(() => { if (settings) setD(settings); }, [settings]);
  if (!d || !settings) return null;
  const r = d.risk, rf = r.regimeFilter;
  const setRisk = (k: keyof S["risk"], v: unknown) => setD({ ...d, risk: { ...r, [k]: v } });
  const changed = d.capital !== settings.capital || JSON.stringify(d.risk) !== JSON.stringify(settings.risk) || d.backtest.riskFreePct !== settings.backtest.riskFreePct;
  const mode = !rf.enabled ? "off" : rf.exposureMultiplier === 0 ? "block" : "half";
  return (
    <Panel title="Capital and risk" aside="Used for alert quantities and backtests">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Num label="Capital" value={d.capital} onChange={(v) => setD({ ...d, capital: v })} step="10000" suffix="₹" />
        <Num label="Risk per trade" value={r.riskPerTradePct} onChange={(v) => setRisk("riskPerTradePct", v)} step="0.1" suffix="% of capital" />
        <Num label="Most in one stock" value={r.maxPositionPct} onChange={(v) => setRisk("maxPositionPct", v)} suffix="%" />
        <Num label="Most in one sector" value={r.maxSectorPct} onChange={(v) => setRisk("maxSectorPct", v)} suffix="%" />
        <Num label="Open positions at most" value={r.maxOpenPositions} onChange={(v) => setRisk("maxOpenPositions", v)} step="1" suffix="all strategies" />
        <label className="text-xs text-muted">Market filter (NIFTY 50 below its average)
          <select value={mode} onChange={(e) => setRisk("regimeFilter", { ...rf, enabled: e.target.value !== "off", exposureMultiplier: e.target.value === "block" ? 0 : e.target.value === "half" ? 0.5 : rf.exposureMultiplier })} className="mt-1 block w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-fg">
            <option value="half">Halve new position sizes</option><option value="block">No new positions</option><option value="off">Off</option>
          </select>
        </label>
        <Num label="Market filter average" value={rf.maPeriod} onChange={(v) => setRisk("regimeFilter", { ...rf, maPeriod: v })} step="1" suffix="day SMA" />
        <Num label="Risk-free rate (Sharpe)" value={d.backtest.riskFreePct} onChange={(v) => setD({ ...d, backtest: { riskFreePct: v } })} step="0.1" suffix="% a year" />
      </div>
      <p className="mt-3 max-w-3xl text-xs text-muted">
        Quantity = capital × risk per trade ÷ (entry − stop), then capped by the per-stock limit, the sector limit and cash. The momentum strategy uses equal weights instead, within the same caps. The open-position limit counts every strategy, momentum holdings included; with the default 10, momentum holds its 10 best-ranked stocks even though it ranks 25. The market filter never sells existing holdings.
      </p>
      <SaveBar token={token} changed={changed} pending={save.isPending} error={save.error} onUndo={() => setD(settings)}
        onSave={() => save.mutate({ capital: d.capital, risk: d.risk, backtest: d.backtest })} />
    </Panel>
  );
}

function Strategies() {
  const { token, settings, save } = useSettings();
  const strategies = useStrategies();
  const [ctl, setCtl] = useState<S["strategyControl"] | null>(null);
  useEffect(() => { if (settings) setCtl(settings.strategyControl); }, [settings]);
  const items = useMemo(() => [...(strategies.data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)), [strategies.data]);
  if (!ctl || !settings) return null;
  const total = ORDER.filter((id) => ctl[id]?.enabled).reduce((a, id) => a + (ctl[id]?.capitalPct ?? 0), 0);
  const changed = JSON.stringify(ctl) !== JSON.stringify(settings.strategyControl);
  return (
    <Panel title="Strategies" aside={`Capital split: ${total}% of 100%`}>
      <ul className="-mx-4 divide-y divide-line sm:-mx-5">
        {items.map((s) => {
          const c = ctl[s.id] ?? { enabled: true, capitalPct: 0 };
          return (
            <li key={s.id} className="px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-[15px] font-semibold">
                  <input type="checkbox" className="h-4 w-4 accent-[#F2B84B]" checked={c.enabled} onChange={(e) => setCtl({ ...ctl, [s.id]: { ...c, enabled: e.target.checked } })} />
                  <StrategyDot id={s.id} />{s.number}. {s.name}
                </label>
                <span className="w-40"><Num label="Share of capital" value={c.capitalPct} onChange={(v) => setCtl({ ...ctl, [s.id]: { ...c, capitalPct: v } })} suffix="%" /></span>
              </div>
              <p className="mt-1 max-w-3xl text-xs text-muted">{s.summary}</p>
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-gold">Parameters{s.edited ? " (edited)" : ""}</summary>
                <div className="pt-3"><ParamEditor s={s} /></div>
              </details>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-muted">The split is used when the strategies run together: the scan and the combined backtest. A strategy tested alone uses all the capital. Turned-off strategies are left out of scans.</p>
      {total > 100 && <p className="mt-1 text-xs text-down">The strategies that are on add up to more than 100%.</p>}
      <SaveBar token={token} changed={changed} pending={save.isPending} error={save.error} onUndo={() => setCtl(settings.strategyControl)} onSave={() => save.mutate({ strategyControl: ctl })} />
    </Panel>
  );
}

function Lists() {
  const { token, settings, save } = useSettings();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["lists"], queryFn: () => api<ListsStatus>("/index-lists/status") });
  const refresh = useMutation({ mutationFn: () => api<ListsStatus>("/index-lists/refresh", { body: {}, adminToken: token }), onSuccess: (d) => qc.setQueryData(["lists"], d) });
  const [u, setU] = useState<Record<Group, boolean> | null>(null);
  useEffect(() => { if (settings) setU(settings.universes); }, [settings]);
  if (!u || !settings) return null;
  const changed = JSON.stringify(u) !== JSON.stringify(settings.universes);
  return (
    <Panel title="Stock lists" aside={q.data?.loadedAt ? `Downloaded ${fmt.when(q.data.loadedAt)}` : undefined}>
      <ul className="grid gap-2 sm:grid-cols-3">
        {(q.data?.groups ?? []).map((g) => (
          <li key={g.group}>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
              <span className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#F2B84B]" checked={u[g.group]} onChange={(e) => setU({ ...u, [g.group]: e.target.checked })} />{g.name}</span>
              <span className={`tnum text-xs ${g.error ? "text-down" : "text-muted"}`}>{g.error ?? `${g.count} stocks`}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="quiet" disabled={!token || refresh.isPending} onClick={() => refresh.mutate()}>{refresh.isPending ? "Downloading…" : "Download the lists again"}</Button>
        {q.data?.note && <span className="text-xs text-dim">{q.data.note}</span>}
      </div>
      <SaveBar token={token} changed={changed} pending={save.isPending} error={save.error ?? refresh.error} onUndo={() => setU(settings.universes)} onSave={() => save.mutate({ universes: u })} />
    </Panel>
  );
}

const COSTS: { k: keyof S["costs"]; label: string; suffix: string; step: string }[] = [
  { k: "brokeragePct", label: "Brokerage", suffix: "%", step: "0.01" }, { k: "brokerageMaxPerOrder", label: "Brokerage cap per order", suffix: "₹ (0 = none)", step: "1" },
  { k: "sttPct", label: "STT, buy and sell", suffix: "%", step: "0.001" }, { k: "exchangePct", label: "Exchange charge", suffix: "%", step: "0.00001" },
  { k: "sebiPerCrore", label: "SEBI fee", suffix: "₹ per crore", step: "1" }, { k: "ipftPerCrore", label: "IPFT", suffix: "₹ per crore", step: "0.01" },
  { k: "stampBuyPct", label: "Stamp duty, buy", suffix: "%", step: "0.001" }, { k: "gstPct", label: "GST on brokerage and fees", suffix: "%", step: "1" },
  { k: "dpPerSell", label: "DP charge per sell", suffix: "₹", step: "0.01" }, { k: "slippageBps", label: "Slippage per side", suffix: "basis points", step: "1" },
];

function Costs() {
  const { token, settings, save } = useSettings();
  const [c, setC] = useState<S["costs"] | null>(null);
  useEffect(() => { if (settings) setC(settings.costs); }, [settings]);
  if (!c || !settings) return null;
  const changed = JSON.stringify(c) !== JSON.stringify(settings.costs);
  return (
    <Panel title="Transaction costs" aside="Zerodha equity delivery, December 2026">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {COSTS.map((x) => <Num key={x.k} label={x.label} value={c[x.k]} onChange={(v) => setC({ ...c, [x.k]: v })} step={x.step} suffix={x.suffix} />)}
      </div>
      <p className="mt-3 max-w-3xl text-xs text-muted">GST applies to brokerage, exchange and SEBI charges only, not to STT or stamp duty. The DP charge is taken once per stock sold. Slippage of 10 basis points (0.1%) is applied to every buy and sell. Check the rates on zerodha.com before relying on results.</p>
      <SaveBar token={token} changed={changed} pending={save.isPending} error={save.error} onUndo={() => setC(settings.costs)} onSave={() => save.mutate({ costs: c })} />
    </Panel>
  );
}

const FILES: { kind: ReferenceStatus["kind"]; name: string; file: string; columns: string; use: string }[] = [
  { kind: "fundamentals", name: "Fundamentals", file: "fundamentals.csv", columns: "symbol, published, fiscal_year, roe, debt_to_equity, operating_cash_flow, eps_ttm, revenue, net_profit", use: "Stock pages, and the optional fundamental filter of the momentum strategy. Only figures already published on each date are used, so a file without published dates is never used for signals or backtests." },
  { kind: "constituents", name: "Dated index members", file: "index_constituents_history.csv", columns: "index (nifty100, niftymidcap150, niftysmallcap250), symbol, from, to", use: "Backtests then use each index as it was on each date, which removes survivorship bias." },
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
  const d = q.data;
  const byKind = new Map((d?.reference ?? []).map((r) => [r.kind, r]));
  return (
    <Panel title="Data" aside={d?.symbols ? `${d.symbols} stocks in memory, ${d.firstDate} to ${d.lastDate}` : "No prices in memory"}>
      <p className="mb-3 text-xs text-muted">{d?.note}</p>
      <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f && kind) upload.mutate({ kind, file: f }); e.target.value = ""; }} />
      <ul className="-mx-4 divide-y divide-line border-t border-line sm:-mx-5">
        {FILES.map((f) => {
          const s = byKind.get(f.kind);
          return (
            <li key={f.kind} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5">
              <div className="min-w-0">
                <p className="font-semibold">{f.name} <span className="font-normal text-muted">({f.file})</span></p>
                <p className="text-xs text-muted">{f.use}</p>
                <p className="mt-0.5 text-xs text-dim">Columns: {f.columns}</p>
                {s && s.rows > 0 ? <p className="mt-1 text-xs text-up">{s.rows} rows, {s.source === "upload" ? "uploaded (kept until the server restarts)" : "from backend/data"}. {s.note}</p> : s && <p className="mt-1 text-xs text-dim">{s.note}</p>}
                {s?.errors.length ? <p className="mt-1 text-xs text-gold">{s.errors.slice(0, 3).join("; ")}</p> : null}
              </div>
              <Button variant="quiet" className="shrink-0 self-start" disabled={!token || upload.isPending} onClick={() => { setKind(f.kind); input.current?.click(); }}><Icon name="upload" size={16} />Upload CSV</Button>
            </li>
          );
        })}
      </ul>
      <ErrorLine error={upload.error} />
      {d && d.suspectGapCount > 0 && (
        <details className="mt-4 rounded-lg border border-line px-3 py-2">
          <summary className="cursor-pointer text-sm">{d.suspectGapCount} one-day price moves over 25% to check</summary>
          <p className="mt-2 text-xs text-muted">Kite's daily prices are usually adjusted for splits and bonuses, but not always. A one-day jump this large is often an unadjusted split, which would give false signals and backtest trades.</p>
          <ul className="narrow tnum mt-2 grid gap-x-6 text-sm sm:grid-cols-3">
            {d.suspectGaps.slice(0, 30).map((g) => <li key={`${g.symbol}${g.date}`} className="flex justify-between border-b border-line/60 py-1"><span>{g.symbol}</span><span className="text-muted">{g.date}</span><span className={g.movePct > 0 ? "text-up" : "text-down"}>{fmt.pct(g.movePct, 0)}</span></li>)}
          </ul>
        </details>
      )}
    </Panel>
  );
}

function ConfigFile() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const { edited } = useSettings();
  const input = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const imp = useMutation({
    mutationFn: async (file: File) => api<SettingsResponse>("/engine/settings/import", { body: JSON.parse(await file.text()), adminToken: token }),
    onSuccess: () => { setMsg("Settings imported."); void qc.invalidateQueries(); void rememberSettings(); },
  });
  const reset = useMutation({
    mutationFn: () => api<SettingsResponse>("/engine/settings", { method: "DELETE", adminToken: token }),
    onSuccess: () => { forgetSettings(); setMsg("Back to the defaults from engine.json."); void qc.invalidateQueries(); },
  });
  return (
    <Panel title="Your settings file" aside={edited ? "Changed from the defaults" : "Defaults"}>
      <p className="mb-3 max-w-3xl text-sm text-muted">The free server forgets changes when it restarts. This browser keeps a copy and puts it back automatically; you can also download the file to keep it or to use it on another device.</p>
      <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) imp.mutate(f); e.target.value = ""; }} />
      <div className="flex flex-wrap gap-2">
        <a href={apiUrl("/engine/settings/export")} className="inline-flex items-center gap-2 rounded-lg border border-line px-4 py-2 text-sm hover:bg-raised"><Icon name="download" size={16} />Export settings</a>
        <Button variant="quiet" disabled={!token || imp.isPending} onClick={() => input.current?.click()}><Icon name="upload" size={16} />Import settings</Button>
        <Button variant="danger" disabled={!token || !edited || reset.isPending} onClick={() => reset.mutate()}>Reset to defaults</Button>
      </div>
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
      <ErrorLine error={imp.error ?? reset.error} />
    </Panel>
  );
}

function About() {
  return (
    <Panel title="How this app works">
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
        <li>Alerts and backtests only. The app never places, changes or cancels an order; you trade in your broker app.</li>
        <li>Signals use completed daily candles (weekly candles only once the week is complete). A buy means buying at the next open.</li>
        <li>Alerts, chart markers, stock pages and backtests all run the same strategy code.</li>
        <li>The free Render server sleeps after 15 minutes and forgets prices and results when it restarts. Your Kite login and settings are put back from this browser when possible.</li>
        <li>Past results do not promise future returns. This is research, not investment advice.</li>
      </ul>
    </Panel>
  );
}
