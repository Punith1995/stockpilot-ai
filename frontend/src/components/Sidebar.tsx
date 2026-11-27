import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Icon } from "./Icon";
import type { NotificationView } from "../types";

const NAV = [
  { to: "/", label: "Dashboard", icon: "home" },
  { to: "/charts", label: "Charts", icon: "chart" },
  { to: "/strategies", label: "Strategies", icon: "target" },
  { to: "/alerts", label: "Alerts", icon: "bell" },
  { to: "/backtesting", label: "Backtesting", icon: "history" },
  { to: "/reports", label: "Reports", icon: "file" },
  { to: "/watchlist", label: "Watchlist", icon: "eye" },
  { to: "/settings", label: "Settings", icon: "gear" },
  { to: "/profile", label: "Profile", icon: "user" },
  { to: "/about", label: "About", icon: "info" },
];

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const notes = useQuery({ queryKey: ["notifications"], queryFn: () => api<{ items: NotificationView[] }>("/notifications"), refetchInterval: 30_000 });
  const unread = notes.data?.items.length ?? 0;
  return (
    <aside className="flex h-full w-60 flex-col bg-side px-4 py-6">
      <div className="px-2 text-center">
        <div className="mx-auto flex h-10 w-12 items-end justify-center gap-1" aria-hidden="true">
          <span className="w-2 rounded-sm bg-accent" style={{ height: "45%" }} />
          <span className="w-2 rounded-sm bg-accent" style={{ height: "70%" }} />
          <span className="w-2 rounded-sm bg-up" style={{ height: "100%" }} />
        </div>
        <div className="mt-2 text-2xl font-bold tracking-tight"><span className="text-fg">Algo</span><span className="text-[#3b82f6]">Trade</span></div>
        <div className="text-xs text-muted">Strategy Alerts</div>
      </div>

      <nav className="mt-8 flex flex-col gap-1" aria-label="Main">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.to === "/"}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${isActive ? "bg-accent text-white" : "text-muted hover:bg-white/5 hover:text-fg"}`
            }
          >
            <Icon name={n.icon} className="h-5 w-5" />
            <span className="flex-1">{n.label}</span>
            {n.label === "Alerts" && unread > 0 && <span className="rounded-full bg-down px-2 py-0.5 text-[11px] font-bold text-white">{unread}</span>}
          </NavLink>
        ))}
      </nav>

      <div className="mt-auto">
        <div className="rounded-xl border border-line bg-card p-4 text-center">
          <div className="mx-auto flex h-7 w-9 items-end justify-center gap-0.5" aria-hidden="true">
            <span className="w-1.5 rounded-sm bg-accent" style={{ height: "45%" }} />
            <span className="w-1.5 rounded-sm bg-accent" style={{ height: "70%" }} />
            <span className="w-1.5 rounded-sm bg-up" style={{ height: "100%" }} />
          </div>
          <div className="mt-2 text-sm font-semibold text-fg">Smarter Analysis</div>
          <div className="text-sm font-semibold text-fg">Better Decisions</div>
          <div className="mt-1 text-xs text-muted">Trade smarter with AlgoTrade</div>
        </div>
        <div className="mt-3 px-1 text-xs text-muted">Version 1.0.0</div>
      </div>
    </aside>
  );
}
