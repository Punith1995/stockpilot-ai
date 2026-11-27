import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Pill } from "../components/ui";
import { ErrorLine, errorText, useAdminToken } from "../components/AdminNote";
import { useAdmin } from "../lib/store";
import type { AppStatus, BrokerStatus, ListsStatus } from "../types";

interface DiagnoseResp { connected: boolean; checks: { name: string; ok: boolean; detail: string; ms: number }[]; note: string }

export function Settings() {
  const token = useAdminToken();
  const setToken = useAdmin((s) => s.setAdminToken);
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const broker = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status"), refetchInterval: 60_000 });
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status"), refetchInterval: 60_000 });
  const lists = useQuery({ queryKey: ["lists"], queryFn: () => api<ListsStatus>("/index-lists/status") });
  const diagnose = useQuery({ queryKey: ["diagnose"], queryFn: () => api<DiagnoseResp>("/broker/diagnose"), enabled: false });

  const disconnect = useMutation({
    mutationFn: () => api("/broker/session", { method: "DELETE", adminToken: token }),
    onSuccess: () => { setNotice("Disconnected from Kite."); qc.invalidateQueries({ queryKey: ["broker-status"] }); qc.invalidateQueries({ queryKey: ["status"] }); },
  });
  const refreshLists = useMutation({
    mutationFn: () => api<ListsStatus>("/index-lists/refresh", { method: "POST", adminToken: token }),
    onSuccess: (d) => qc.setQueryData(["lists"], d),
  });

  const reauth = async () => {
    try {
      const r = await api<{ url: string }>("/broker/login-url");
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (e) { setNotice(errorText(e)); }
  };

  const connected = Boolean(broker.data?.connected);

  return (
    <div className="flex flex-col gap-5">
      <Card title="Admin token" right={<Pill tone={token ? "up" : "muted"}>{token ? "Saved in this browser" : "Not set"}</Pill>}>
        <p className="mb-3 text-sm text-muted">Needed to run scans and change the Kite connection. It is saved in this browser, so you only enter it once.</p>
        <form className="flex flex-wrap items-center gap-3" onSubmit={(e) => { e.preventDefault(); setToken(draft.trim()); setDraft(""); setNotice("Admin token saved."); }}>
          <input type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={token ? "Enter a new token to replace it" : "Paste admin token"} aria-label="Admin token"
            className="w-full max-w-sm rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
          <Button type="submit" disabled={!draft.trim()}>Save token</Button>
          <Button variant="ghost" disabled={!token} onClick={() => { setToken(""); setNotice("Admin token removed from this browser."); }}>Remove</Button>
        </form>
      </Card>

      <Card title="Kite Connect">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="font-semibold">{broker.isError ? "Status unavailable" : !broker.data ? "Checking…" : connected ? "Connected: live data on" : broker.data.configured ? "Not connected" : "API key not set on the server"}</div>
            {broker.data?.apiKeyMasked && <div className="text-xs text-muted">API key {broker.data.apiKeyMasked}</div>}
            {status.data && <div className="mt-1 text-xs text-muted">{status.data.kite.note}</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={reauth} disabled={!broker.data?.configured}>{connected ? "Log in to Kite again" : "Connect Kite"}</Button>
            <Button variant="ghost" onClick={() => diagnose.refetch()}>{diagnose.isFetching ? "Checking…" : "Run check"}</Button>
            <Button variant="danger" disabled={!token || !connected || disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect</Button>
          </div>
        </div>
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
        <div className="mt-3"><ErrorLine error={broker.error ?? disconnect.error} /></div>
        {notice && <p className="mt-3 text-xs text-muted">{notice}</p>}
      </Card>

      <Card title="NSE index lists" right={<Button variant="ghost" disabled={!token || refreshLists.isPending} onClick={() => refreshLists.mutate()}>{refreshLists.isPending ? "Downloading…" : "Download again"}</Button>}>
        {!lists.data ? <p className="text-sm text-muted">Loading…</p> : (
          <ul className="divide-y divide-line text-sm">
            {lists.data.groups.map((g) => (
              <li key={g.group} className="flex items-center justify-between py-2.5">
                <span>{g.name}</span>
                <span className={g.error ? "text-down" : "text-muted"}>{g.error ? g.error : `${g.count} stocks`}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">{lists.data?.note}</p>
        <div className="mt-2"><ErrorLine error={refreshLists.error} /></div>
      </Card>
    </div>
  );
}
