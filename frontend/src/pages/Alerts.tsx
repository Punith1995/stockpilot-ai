import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, Stat, Toggle, fmt } from "../components/ui";
import { Icon } from "../components/Icon";
import { AdminNote, ErrorLine, NotAvailable, useAdminToken } from "../components/AdminNote";
import type { AlertRuleView, NotificationView } from "../types";

interface AlertsResp { items: AlertRuleView[]; note: string }
interface NotesResp { items: NotificationView[] }
type Feed = "all" | "strategy" | "price";
type AlertType = AlertRuleView["type"];

const TYPE_LABEL: Record<AlertType, string> = { PRICE_ABOVE: "Crosses above", PRICE_BELOW: "Crosses below", SIGNAL_BUY: "Strategy BUY" };

/** Start of today in IST, as epoch ms. */
function startOfTodayIst(): number {
  const DAY = 86_400_000, IST = 19_800_000;
  return Math.floor((Date.now() + IST) / DAY) * DAY - IST;
}

export function Alerts() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [feed, setFeed] = useState<Feed>("all");
  const [symbol, setSymbol] = useState((params.get("symbol") ?? "RELIANCE").toUpperCase());
  const [type, setType] = useState<AlertType>("PRICE_ABOVE");
  const [value, setValue] = useState("");

  const alerts = useQuery({ queryKey: ["alerts"], queryFn: () => api<AlertsResp>("/alerts"), refetchInterval: 30_000 });
  const notes = useQuery({ queryKey: ["notifications"], queryFn: () => api<NotesResp>("/notifications"), refetchInterval: 30_000 });

  const rules = alerts.data?.items ?? [];
  const ruleById = new Map(rules.map((r) => [r.id, r]));
  const feedItems = (notes.data?.items ?? [])
    .filter((n) => {
      const t = ruleById.get(n.ruleId)?.type;
      if (feed === "all") return true;
      if (feed === "strategy") return t === "SIGNAL_BUY";
      return t === "PRICE_ABOVE" || t === "PRICE_BELOW";
    })
    .slice()
    .reverse();

  const todayStart = startOfTodayIst();
  const todayCount = (notes.data?.items ?? []).filter((n) => Date.parse(n.at) >= todayStart).length;
  const strategyActive = rules.filter((r) => r.type === "SIGNAL_BUY" && r.enabled).length;
  const priceActive = rules.filter((r) => r.type !== "SIGNAL_BUY" && r.enabled).length;

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["alerts"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); };

  const create = useMutation({
    mutationFn: () => api("/alerts", {
      method: "POST",
      adminToken: token,
      body: type === "SIGNAL_BUY" ? { symbol, type } : { symbol, type, value: Number(value) },
    }),
    onSuccess: () => { setValue(""); invalidate(); },
  });
  const setEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api(`/alerts/${id}`, { method: "PUT", body: { enabled }, adminToken: token }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/alerts/${id}`, { method: "DELETE", adminToken: token }),
    onSuccess: invalidate,
  });
  const check = useMutation({
    mutationFn: () => api("/alerts/check", { method: "POST", adminToken: token }),
    onSuccess: invalidate,
  });

  const canCreate = Boolean(token) && /^[A-Z0-9&-]{1,20}$/.test(symbol) && (type === "SIGNAL_BUY" || Number(value) > 0);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Strategy signals, price levels and system notices in one feed.</p>
        <div className="flex gap-2">
          <NotAvailable>Mark all as read</NotAvailable>
          <Button variant="ghost" disabled={!token || check.isPending} onClick={() => check.mutate()}>Check now</Button>
        </div>
      </div>
      <AdminNote />
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat icon={<Icon name="bell" />} label="Alerts today" value={notes.data ? todayCount : "—"} sub="Since midnight IST" />
        <Stat icon={<Icon name="check" />} label="Unread" value="—" sub={<NotAvailable>Not tracked yet</NotAvailable>} />
        <Stat icon={<Icon name="target" />} label="Strategy alerts" value={alerts.data ? strategyActive : "—"} sub="Active" />
        <Stat icon={<Icon name="chart" />} label="Price alerts" value={alerts.data ? priceActive : "—"} sub="Active" />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card title="Feed" right={
          <div className="flex gap-1">
            {(["all", "strategy", "price"] as Feed[]).map((f) => (
              <button key={f} onClick={() => setFeed(f)} aria-pressed={feed === f}
                className={`rounded-md px-2.5 py-1 text-xs capitalize ${feed === f ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{f === "all" ? "All" : f === "strategy" ? "Strategy signals" : "Price alerts"}</button>
            ))}
          </div>
        }>
          {notes.isError ? <ErrorLine error={notes.error} /> : feedItems.length === 0 ? <Empty>No alerts yet. Create a price alert or turn on a strategy alert.</Empty> : (
            <ul className="divide-y divide-line">
              {feedItems.map((n, i) => {
                const rule = ruleById.get(n.ruleId);
                return (
                  <li key={`${n.at}-${i}`} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Pill tone={rule?.type === "SIGNAL_BUY" ? "up" : "blue"}>{rule ? (rule.type === "SIGNAL_BUY" ? "Strategy" : "Price") : "Alert"}</Pill>
                        <span className="font-semibold">{n.symbol}</span>
                        <span className="text-xs text-muted">{fmt.time(Date.parse(n.at))}</span>
                      </div>
                      <p className="mt-1 text-sm text-muted">{n.message}</p>
                    </div>
                    {n.delivery === "NOT_CONFIGURED" && <span className="shrink-0 text-xs text-muted">In-app only</span>}
                  </li>
                );
              })}
            </ul>
          )}
          {alerts.data && <p className="mt-4 text-xs text-muted">{alerts.data.note}</p>}
        </Card>

        <div className="flex flex-col gap-5">
          <Card title="New price alert">
            <form className="flex flex-col gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); if (canCreate) create.mutate(); }}>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Symbol</span>
                <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Condition</span>
                <select value={type} onChange={(e) => setType(e.target.value as AlertType)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                  <option value="PRICE_ABOVE">Crosses above</option>
                  <option value="PRICE_BELOW">Crosses below</option>
                  <option value="SIGNAL_BUY">Strategy BUY (scanner rule)</option>
                </select></label>
              {type !== "SIGNAL_BUY" && (
                <label className="flex flex-col gap-1"><span className="text-xs text-muted">Price (₹)</span>
                  <input type="number" min="0" step="0.05" value={value} onChange={(e) => setValue(e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              )}
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Notify via</span>
                <span>In-app only</span>
              </div>
              <Button type="submit" disabled={!canCreate || create.isPending}>Create alert</Button>
              {!token && <p className="text-xs text-muted">Add the admin token in Settings to create alerts.</p>}
              <ErrorLine error={create.error} />
            </form>
          </Card>

          <Card title="Active alerts" right={<span className="text-xs text-muted">{rules.length} / 50</span>}>
            {alerts.isError ? <ErrorLine error={alerts.error} /> : rules.length === 0 ? <Empty>No alerts yet.</Empty> : (
              <ul className="divide-y divide-line">
                {rules.map((r) => {
                  const dist = r.currentValue && r.value ? ((r.value - r.currentValue) / r.currentValue) * 100 : null;
                  return (
                    <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="font-semibold">{r.symbol}</div>
                        <div className="text-xs text-muted">
                          {r.type === "SIGNAL_BUY" ? "Strategy BUY" : `${TYPE_LABEL[r.type]} ₹${fmt.inr(r.value)}`}
                          {dist !== null && r.type !== "SIGNAL_BUY" && <> · {Math.abs(dist).toFixed(1)}% away</>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Toggle label={`Enable alert ${r.id}`} checked={r.enabled} onChange={(v) => setEnabled.mutate({ id: r.id, enabled: v })} />
                        <button type="button" aria-label={`Delete alert ${r.id}`} disabled={!token} onClick={() => remove.mutate(r.id)}
                          className="rounded-md p-1.5 text-muted hover:bg-white/5 hover:text-down disabled:opacity-40"><Icon name="x" /></button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
