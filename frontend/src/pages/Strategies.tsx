import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, Toggle } from "../components/ui";
import { AdminNote, ErrorLine, NotAvailable, errorText, useAdminToken } from "../components/AdminNote";
import type { SimpleStrategyInfo } from "../types";

interface RegistryItem { id: string; name: string; enabled: boolean; builtIn: boolean; editable: boolean; params?: { targetR?: number; maxHoldBars?: number; stopAtr?: number } | null }
interface Registry { items: RegistryItem[]; note: string }
type Filter = "all" | "active" | "paused";

export function Strategies() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ targetR: "", maxHoldBars: "", stopAtr: "" });

  const registry = useQuery({ queryKey: ["registry"], queryFn: () => api<Registry>("/strategy-registry") });
  const simple = useQuery({ queryKey: ["simple-strategies"], queryFn: () => api<{ items: SimpleStrategyInfo[] }>("/strategies/simple") });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api(`/strategy-registry/${id}`, { method: "PUT", body: { enabled }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["registry"] }),
  });
  const saveParams = useMutation({
    mutationFn: (id: string) => {
      const body: Record<string, number> = { targetR: Number(draft.targetR), maxHoldBars: Number(draft.maxHoldBars) };
      if (draft.stopAtr !== "") body.stopAtr = Number(draft.stopAtr);
      return api(`/strategy-params/${id}`, { method: "PUT", body, adminToken: token });
    },
    onSuccess: () => { setEditing(null); qc.invalidateQueries({ queryKey: ["registry"] }); },
  });

  const items = registry.data?.items ?? [];
  const shown = items.filter((s) => filter === "all" || (filter === "active" ? s.enabled : !s.enabled));
  const simpleById = new Map((simple.data?.items ?? []).map((s) => [s.id, s]));
  const count = (f: Filter) => items.filter((s) => (f === "all" ? true : f === "active" ? s.enabled : !s.enabled)).length;

  const startEdit = (s: RegistryItem) => {
    setEditing(s.id);
    setDraft({
      targetR: String(s.params?.targetR ?? ""),
      maxHoldBars: String(s.params?.maxHoldBars ?? ""),
      stopAtr: s.params?.stopAtr === undefined ? "" : String(s.params.stopAtr),
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Build rule-based strategies and get alerts when conditions match.</p>
        <div className="flex gap-2">
          <NotAvailable>Import</NotAvailable>
          <NotAvailable>+ New strategy</NotAvailable>
        </div>
      </div>
      <AdminNote />
      <div className="flex flex-wrap gap-2" role="tablist">
        {(["all", "active", "paused"] as Filter[]).map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}
            className={`rounded-lg border px-3 py-1.5 text-sm capitalize ${filter === f ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted"}`}>
            {f} ({count(f)})
          </button>
        ))}
        <NotAvailable>Draft</NotAvailable>
      </div>
      <ErrorLine error={registry.error} />
      <ErrorLine error={toggle.error ? toggle.error : null} />

      {registry.isLoading ? <Empty>Loading strategies…</Empty> : shown.length === 0 ? <Empty>No strategies in this group.</Empty> : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((s) => {
            const info = simpleById.get(s.id);
            return (
              <Card key={s.id} title={<span className="flex items-center gap-2">{s.name}</span>} right={<Pill tone={s.enabled ? "up" : "muted"}>{s.enabled ? "Active" : "Paused"}</Pill>}>
                <p className="min-h-[40px] text-sm text-muted">{info?.summary ?? (s.builtIn ? "Built-in rule set: EMA crossover, RSI, volume and an ATR-based risk plan." : "")}</p>
                {info && <p className="mt-2 text-xs text-muted">Best for: {info.bestFor}</p>}
                <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted">
                  <span className="rounded-md bg-white/5 px-2 py-1">{info?.product ?? "DELIVERY"}</span>
                  {s.params?.targetR !== undefined && <span className="rounded-md bg-white/5 px-2 py-1">Target {s.params.targetR}R</span>}
                  {s.params?.maxHoldBars !== undefined && <span className="rounded-md bg-white/5 px-2 py-1">Max hold {s.params.maxHoldBars} bars</span>}
                </div>

                {editing === s.id && (
                  <form className="mt-4 grid grid-cols-2 gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); saveParams.mutate(s.id); }}>
                    <label className="flex flex-col gap-1"><span className="text-xs text-muted">Target (R)</span>
                      <input type="number" step="0.1" value={draft.targetR} onChange={(e) => setDraft({ ...draft, targetR: e.target.value })} className="rounded-md border border-line bg-field px-2 py-1.5" /></label>
                    <label className="flex flex-col gap-1"><span className="text-xs text-muted">Max hold (bars)</span>
                      <input type="number" value={draft.maxHoldBars} onChange={(e) => setDraft({ ...draft, maxHoldBars: e.target.value })} className="rounded-md border border-line bg-field px-2 py-1.5" /></label>
                    {s.params?.stopAtr !== undefined && (
                      <label className="flex flex-col gap-1"><span className="text-xs text-muted">Stop (× ATR)</span>
                        <input type="number" step="0.1" value={draft.stopAtr} onChange={(e) => setDraft({ ...draft, stopAtr: e.target.value })} className="rounded-md border border-line bg-field px-2 py-1.5" /></label>
                    )}
                    <div className="col-span-2 flex gap-2">
                      <Button type="submit" disabled={!token || saveParams.isPending}>Save</Button>
                      <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                    </div>
                    {saveParams.error && <p className="col-span-2 text-xs text-down">{errorText(saveParams.error)}</p>}
                  </form>
                )}

                <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
                  <div className="flex items-center gap-3">
                    <Toggle label={`Enable ${s.name}`} checked={s.enabled} onChange={(v) => toggle.mutate({ id: s.id, enabled: v })} />
                    <span className="text-xs text-muted">{s.enabled ? "On" : "Off"}</span>
                  </div>
                  <div className="flex gap-2">
                    {s.editable ? (
                      <Button variant="ghost" disabled={!token} onClick={() => startEdit(s)}>Edit</Button>
                    ) : (
                      <NotAvailable>Edit in builder</NotAvailable>
                    )}
                    <Button variant="ghost" disabled={!s.enabled} title={s.enabled ? undefined : "Enable this strategy to backtest it"} onClick={() => navigate(`/backtesting?strategy=${s.id}`)}>Backtest</Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {registry.data && <p className="text-xs text-muted">{registry.data.note}</p>}
    </div>
  );
}
