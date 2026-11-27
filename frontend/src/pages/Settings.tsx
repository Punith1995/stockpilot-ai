import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill } from "../components/ui";
import { ErrorLine, NotAvailable, errorText, useAdminToken } from "../components/AdminNote";
import { useAdmin } from "../lib/store";
import type { AppStatus, BrokerStatus } from "../types";

interface DiagnoseResp { connected: boolean; checks: { name: string; ok: boolean; detail: string; ms: number }[]; note: string }

export function Settings() {
  const token = useAdminToken();
  const setToken = useAdmin((s) => s.setAdminToken);
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const broker = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status"), refetchInterval: 60_000 });
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status"), refetchInterval: 60_000 });
  const diagnose = useQuery({ queryKey: ["diagnose"], queryFn: () => api<DiagnoseResp>("/broker/diagnose"), enabled: false });

  const disconnect = useMutation({
    mutationFn: () => api("/broker/session", { method: "DELETE", adminToken: token }),
    onSuccess: () => { setNotice("Disconnected from Kite."); qc.invalidateQueries({ queryKey: ["broker-status"] }); qc.invalidateQueries({ queryKey: ["status"] }); },
  });

  const reauth = async () => {
    try {
      const r = await api<{ url: string }>("/broker/login-url");
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setNotice(errorText(e));
    }
  };

  const connected = Boolean(broker.data?.connected);

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted">Preferences, notifications, data connection and security.</p>

      <Card title="Admin token" right={<Pill tone={token ? "up" : "muted"}>{token ? "Set for this session" : "Not set"}</Pill>}>
        <p className="mb-3 text-sm text-muted">Changes (alerts, watchlists, strategies, backtests, paper orders, Kite disconnect) need the admin token. It stays in this tab's memory and is cleared on reload.</p>
        <form className="flex flex-wrap items-center gap-3" onSubmit={(e) => { e.preventDefault(); setToken(draft.trim()); setDraft(""); setNotice("Admin token set for this session."); }}>
          <input type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Paste admin token" aria-label="Admin token"
            className="w-full max-w-sm rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
          <Button type="submit" disabled={!draft.trim()}>Save token</Button>
          <Button variant="ghost" disabled={!token} onClick={() => { setToken(""); setNotice("Admin token cleared."); }}>Clear</Button>
        </form>
      </Card>

      <Card title="Broker & Market Data">
        <p className="mb-4 text-sm text-muted">Live prices come from your broker connection. AlgoTrade only reads data; it never places orders.</p>
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-field font-bold text-[#7aa2ff]">K</div>
            <div>
              <div className="font-semibold">Kite Connect</div>
              <div className="text-xs text-muted">
                {broker.isError ? "Status unavailable" : !broker.data ? "Checking…" : connected ? `Connected${broker.data.tokenExpiresAt ? ` · session until ${fmt(broker.data.tokenExpiresAt)}` : ""}` : broker.data.configured ? "Not connected" : "API key not configured on the server"}
              </div>
              {broker.data?.apiKeyMasked && <div className="text-xs text-muted">API key {broker.data.apiKeyMasked}</div>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={reauth} disabled={!broker.data?.configured}>{connected ? "Re-authenticate" : "Connect Kite"}</Button>
            <Button variant="ghost" onClick={() => diagnose.refetch()}>{diagnose.isFetching ? "Checking…" : "Run check"}</Button>
            <Button variant="danger" disabled={!token || !connected || disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect</Button>
          </div>
        </div>
        {status.data && <p className="mt-4 text-xs text-muted">{status.data.kite.note}</p>}
        {diagnose.data && (
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
            {diagnose.data.checks.length === 0 ? <li className="p-3 text-sm text-muted">{diagnose.data.note}</li> : diagnose.data.checks.map((c) => (
              <li key={c.name} className="flex items-start justify-between gap-3 p-3 text-sm">
                <div><span className="font-medium">{c.name}</span><div className="text-xs text-muted">{c.detail}</div></div>
                <Pill tone={c.ok ? "up" : "down"}>{c.ok ? `OK · ${c.ms} ms` : "Failed"}</Pill>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4"><ErrorLine error={broker.error ?? disconnect.error} /></div>
        {notice && <p className="mt-3 text-xs text-muted">{notice}</p>}
      </Card>

      <Card title="Notifications" right={<span className="text-xs text-muted">Alerts show in the app only</span>}>
        <div className="space-y-4 text-sm">
          {[
            { label: "Strategy signals", hint: "BUY / SELL alerts when a strategy matches" },
            { label: "Price alerts", hint: "When a symbol crosses your price level" },
            { label: "Daily summary", hint: "Recap of signals after market close (15:45 IST)" },
          ].map((n) => (
            <div key={n.label} className="flex items-center justify-between gap-4 opacity-60">
              <div><div className="font-medium">{n.label}</div><div className="text-xs text-muted">{n.hint}</div></div>
              <NotAvailable />
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
            <div><div className="font-medium">Telegram</div><div className="text-xs text-muted">Not set up</div></div>
            <NotAvailable>Connect not available</NotAvailable>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div><div className="font-medium">Email</div><div className="text-xs text-muted">Not set up</div></div>
            <NotAvailable>Connect not available</NotAvailable>
          </div>
        </div>
      </Card>

      <Card title="Appearance">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="rounded-md bg-accent/20 px-3 py-1.5 text-[#7aa2ff]">Dark</span>
          <NotAvailable>Light</NotAvailable>
          <NotAvailable>Match system</NotAvailable>
          <NotAvailable>Blue up / orange down</NotAvailable>
          <span className="text-xs text-muted">Green up, red down</span>
        </div>
      </Card>

      <Card title="Defaults">
        <Empty>Default exchange, timeframe and time zone are fixed: NSE, 5 minutes, Asia/Kolkata.</Empty>
      </Card>

      <Card title="Danger zone">
        <div className="flex items-center justify-between gap-4 text-sm">
          <div><div className="font-medium">Delete account</div><div className="text-xs text-muted">Removes strategies, backtests and alert history permanently.</div></div>
          <NotAvailable />
        </div>
      </Card>
    </div>
  );
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
}
