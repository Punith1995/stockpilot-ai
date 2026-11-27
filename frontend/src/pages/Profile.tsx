import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, fmt } from "../components/ui";
import { NotAvailable, useAdminToken } from "../components/AdminNote";
import { loadProfile, saveProfile, type Profile as ProfileData } from "../lib/profile";
import type { AlertRuleView, BacktestResult } from "../types";

interface RegistryItem { enabled: boolean }
interface AuditEntry { at: string; action: string; target?: string; outcome: "OK" | "FAILED" }

const EXPERIENCE = ["Beginner (under 1 year)", "Intermediate (2–5 years)", "Advanced (5+ years)"];
const STYLES = ["Swing trading", "Intraday", "Positional", "Long-term investing"];

export function Profile() {
  const [profile, setProfile] = useState<ProfileData>(() => loadProfile());
  const [saved, setSaved] = useState(false);

  const registry = useQuery({ queryKey: ["registry"], queryFn: () => api<{ items: RegistryItem[] }>("/strategy-registry") });
  const alerts = useQuery({ queryKey: ["alerts"], queryFn: () => api<{ items: AlertRuleView[] }>("/alerts") });
  const backtests = useQuery({ queryKey: ["backtests"], queryFn: () => api<{ items: BacktestResult[] }>("/backtests") });
  const watchlists = useQuery({ queryKey: ["watchlists"], queryFn: () => api<{ items: { name: string }[] }>("/watchlists") });
  const token = useAdminToken();
  const audit = useQuery({
    queryKey: ["audit", Boolean(token)],
    queryFn: () => api<{ items: AuditEntry[] }>("/audit", { adminToken: token }),
    enabled: Boolean(token),
    retry: false,
  });

  const now = new Date();
  const monthBacktests = (backtests.data?.items ?? []).filter((b) => {
    const d = new Date(b.createdAt);
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;
  const update = (k: keyof ProfileData, v: string) => { setProfile({ ...profile, [k]: v }); setSaved(false); };
  const onSave = () => { saveProfile(profile); setSaved(true); };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-accent/30 text-xl font-bold text-[#7aa2ff]">{(profile.name || "?").charAt(0).toUpperCase()}</div>
          <div>
            <div className="text-lg font-bold">{profile.name || "Your name"}</div>
            <div className="text-xs text-muted">Stored in this browser only</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {saved && <span className="text-xs text-up">Saved on this device</span>}
          <Button onClick={onSave}>Save profile</Button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-5">
          <Card title="Personal information">
            <form className="grid grid-cols-1 gap-4 text-sm md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Full name</span>
                <input value={profile.name} onChange={(e) => update("name", e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Display name</span>
                <input value={profile.displayName} onChange={(e) => update("displayName", e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Phone</span>
                <input value={profile.phone} onChange={(e) => update("phone", e.target.value)} placeholder="Optional" className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Email</span>
                <input disabled value="" placeholder="Accounts are not set up yet" className="rounded-md border border-line bg-field px-3 py-2 opacity-60" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Trading experience</span>
                <select value={profile.experience} onChange={(e) => update("experience", e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                  {EXPERIENCE.map((x) => <option key={x}>{x}</option>)}
                </select></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted">Preferred style</span>
                <select value={profile.style} onChange={(e) => update("style", e.target.value)} className="rounded-md border border-line bg-field px-3 py-2 outline-none focus:border-accent">
                  {STYLES.map((x) => <option key={x}>{x}</option>)}
                </select></label>
            </form>
          </Card>

          <Card title="Security">
            <div className="flex flex-col gap-4 text-sm">
              <div className="flex items-center justify-between"><div><div className="font-medium">Password</div><div className="text-xs text-muted">No sign-in accounts yet</div></div><NotAvailable /></div>
              <div className="flex items-center justify-between border-t border-line pt-4"><div><div className="font-medium">Two-factor authentication</div><div className="text-xs text-muted">Kite login is handled by Zerodha</div></div><NotAvailable /></div>
              <div className="flex items-center justify-between border-t border-line pt-4"><div><div className="font-medium">Active sessions</div><div className="text-xs text-muted">One browser tab per admin token</div></div><NotAvailable /></div>
            </div>
          </Card>
        </div>

        <div className="flex flex-col gap-5">
          <Card title="Usage">
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Active strategies</dt><dd className="font-semibold">{registry.data ? registry.data.items.filter((s) => s.enabled).length : "—"} / {registry.data?.items.length ?? "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Alert rules</dt><dd className="font-semibold">{alerts.data ? `${alerts.data.items.length} / 50` : "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Backtests this month</dt><dd className="font-semibold">{backtests.data ? monthBacktests : "—"}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Watchlists</dt><dd className="font-semibold">{watchlists.data ? `${watchlists.data.items.length} / 20` : "—"}</dd></div>
            </dl>
          </Card>

          <Card title="Recent activity">
            {!token ? <p className="text-sm text-muted">Add the admin token in Settings to see admin activity.</p> : audit.isError ? <p className="text-sm text-muted">Activity unavailable.</p> : !audit.data || audit.data.items.length === 0 ? <Empty>No activity recorded yet.</Empty> : (
              <ul className="divide-y divide-line text-sm">
                {audit.data.items.slice(-8).reverse().map((a, i) => (
                  <li key={`${a.at}-${i}`} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0"><div className="truncate">{a.action}{a.target ? ` · ${a.target}` : ""}</div></div>
                    <div className="shrink-0 text-xs text-muted">{fmt.time(Date.parse(a.at))}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
