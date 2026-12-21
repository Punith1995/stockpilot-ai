import { useEffect } from "react";
import { NavLink, Outlet, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { syncKiteSession } from "../lib/kite-session";
import { syncSettings } from "../lib/settings-sync";
import { useAdminToken } from "./AdminNote";
import { Icon } from "./Icon";
import { fmt, tone } from "./ui";
import type { BrokerStatus, IndexQuote, SettingsResponse } from "../types";

const NAV = [
  { to: "/dashboard", label: "Home", icon: "home" },
  { to: "/signals", label: "Signals", icon: "signal" },
  { to: "/charts", label: "Charts", icon: "chart" },
  { to: "/backtest", label: "Backtest", icon: "flask" },
  { to: "/stocks", label: "Stocks", icon: "stock" },
  { to: "/watchlist", label: "Watchlist", icon: "bell" },
  { to: "/settings", label: "Settings", icon: "gear" },
] as const;

function useKite() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const status = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status"), refetchInterval: 120_000 });
  // Keep the session backup fresh, and restore it when the server has restarted.
  useEffect(() => {
    if (!status.data) return;
    void syncKiteSession(status.data, token).then((restored) => { if (restored) void qc.invalidateQueries({ queryKey: ["broker-status"] }); });
  }, [status.data, token, qc, params]);
  return status;
}

/** Puts your saved settings back after the free server restarts. */
function useSettingsSync() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: () => api<SettingsResponse>("/engine/settings") });
  useEffect(() => {
    if (!q.data) return;
    void syncSettings(q.data, token).then((restored) => { if (restored) void qc.invalidateQueries(); });
  }, [q.data, token, qc]);
}

function Tape({ connected }: { connected: boolean }) {
  const q = useQuery({ queryKey: ["indices"], queryFn: () => api<{ items: IndexQuote[]; marketOpen: boolean }>("/market/indices"), refetchInterval: (s) => (s.state.data?.marketOpen ? 60_000 : false), enabled: connected });
  const items = q.data?.items ?? [];
  if (!connected || !items.length) return null;
  return (
    <div className="flex gap-5 overflow-x-auto text-xs">
      {items.map((i) => (
        <span key={i.name} className="tnum whitespace-nowrap">
          <span className="text-muted">{i.name}</span> <span className="font-semibold">{fmt.inr(i.last)}</span> <span className={tone(i.change)}>{fmt.pct(i.changePct)}</span>
        </span>
      ))}
    </div>
  );
}

function KiteDot({ s }: { s: BrokerStatus | undefined }) {
  const on = Boolean(s?.connected);
  return (
    <NavLink to="/settings" className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted hover:text-fg">
      <span className={`h-2 w-2 rounded-full ${on ? "bg-up" : "bg-down"}`} aria-hidden="true" />
      {on ? "Kite connected" : "Kite: log in"}
    </NavLink>
  );
}

/** After the Kite login page sends you back. */
function JustConnected() {
  const [params, setParams] = useSearchParams();
  if (params.get("kite") !== "connected") return null;
  return (
    <div role="status" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-up/40 bg-up/10 px-4 py-2.5 text-sm text-up">
      <span>Kite is connected for today. Run a scan to get the latest signals.</span>
      <button type="button" aria-label="Dismiss" onClick={() => { params.delete("kite"); setParams(params, { replace: true }); }}><Icon name="x" size={16} /></button>
    </div>
  );
}

export function Shell() {
  const kite = useKite();
  useSettingsSync();
  const connected = Boolean(kite.data?.connected);
  return (
    <div className="min-h-full bg-ink">
      {/* desktop rail */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-line bg-ink px-3 py-6 lg:flex">
        <div className="px-3 pb-8">
          <div className="wide text-xl font-extrabold tracking-tight">StockPilot</div>
          <div className="text-xs text-muted">Alerts and backtests for NSE</div>
        </div>
        <nav aria-label="Main" className="flex flex-col gap-0.5">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${isActive ? "bg-panel font-semibold text-fg" : "text-muted hover:text-fg"}`}>
              {({ isActive }) => <><Icon name={n.icon} className={isActive ? "text-gold" : ""} />{n.label}</>}
            </NavLink>
          ))}
        </nav>
        <p className="mt-auto px-3 text-[11px] leading-snug text-dim">No orders are placed from this app. Trade in your broker app.</p>
      </aside>

      <div className="flex min-h-screen min-w-0 flex-col lg:pl-56">
        <header className="sticky top-0 z-20 border-b border-line bg-ink/95 backdrop-blur">
          <div className="flex items-center gap-4 px-4 py-2.5 sm:px-6">
            <span className="wide text-lg font-extrabold tracking-tight lg:hidden">StockPilot</span>
            <div className="hidden min-w-0 flex-1 sm:block"><Tape connected={connected} /></div>
            <div className="ml-auto"><KiteDot s={kite.data} /></div>
          </div>
          <div className="border-t border-line px-4 py-1.5 sm:hidden"><Tape connected={connected} /></div>
        </header>
        <main className="mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 pb-28 pt-5 sm:px-6 lg:pb-12">
          <JustConnected />
          <Outlet />
        </main>
      </div>

      {/* phone tab bar */}
      <nav aria-label="Main" className="safe-bottom fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-line bg-ink lg:hidden">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => `flex flex-col items-center gap-0.5 py-2 text-[10.5px] ${isActive ? "text-gold" : "text-muted"}`}>
            <Icon name={n.icon} size={21} />
            {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
