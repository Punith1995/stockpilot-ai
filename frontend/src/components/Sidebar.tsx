import { NavLink } from "react-router-dom";
import { Icon } from "./Icon";

const NAV = [
  { to: "/alerts", label: "Alerts", icon: "bell" },
  { to: "/charts", label: "Charts", icon: "chart" },
  { to: "/analysis", label: "Analysis", icon: "search" },
  { to: "/strategies", label: "Strategies", icon: "target" },
  { to: "/paper", label: "Paper", icon: "history" },
  { to: "/settings", label: "Settings", icon: "gear" },
  { to: "/about", label: "About", icon: "info" },
] as const;

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col items-center gap-1 px-6 pb-6 pt-7">
        <div className="flex items-end gap-1" aria-hidden="true">
          <span className="h-5 w-2 rounded-sm bg-accent" /><span className="h-8 w-2 rounded-sm bg-accent" /><span className="h-6 w-2 rounded-sm bg-up" />
        </div>
        <div className="mt-2 text-xl font-bold">AlgoTrade</div>
        <div className="text-xs text-muted">Strategy Alerts</div>
      </div>
      <nav aria-label="Main" className="flex flex-col gap-1 px-3">
        {NAV.map((item) => (
          <NavLink key={item.to} to={item.to} onClick={onNavigate}
            className={({ isActive }) => `flex items-center gap-3 rounded-lg px-4 py-2.5 text-sm transition-colors ${isActive ? "bg-accent text-white" : "text-muted hover:bg-white/5 hover:text-fg"}`}>
            <Icon name={item.icon} />
            {item.label}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto px-5 pb-5 text-xs text-muted">Version 1.0.0</div>
    </div>
  );
}
