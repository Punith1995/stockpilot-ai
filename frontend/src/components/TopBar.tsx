import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Icon } from "./Icon";
import { fmt, tone } from "./ui";
import { profileName } from "../lib/profile";
import type { AppStatus, NotificationView, QuotesResponse } from "../types";

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status"), refetchInterval: 30_000 });
  const quotes = useQuery({ queryKey: ["quotes"], queryFn: () => api<QuotesResponse>("/market/quotes"), refetchInterval: 30_000 });
  const instruments = useQuery({ queryKey: ["instruments"], queryFn: () => api<{ items: { symbol: string; name: string }[] }>("/instruments"), staleTime: 10 * 60_000 });
  const notes = useQuery({ queryKey: ["notifications"], queryFn: () => api<{ items: NotificationView[] }>("/notifications"), refetchInterval: 30_000 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") { e.preventDefault(); inputRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const matches = useMemo(() => {
    const term = q.trim().toUpperCase();
    if (!term) return [];
    return (instruments.data?.items ?? []).filter((i) => i.symbol.startsWith(term) || i.name.toUpperCase().includes(term)).slice(0, 8);
  }, [q, instruments.data]);

  const idx = (name: string) => quotes.data?.indices.find((i) => i.symbol === name);
  const nifty = idx("NIFTY 50");
  const sensex = idx("SENSEX");
  const unread = notes.data?.items.length ?? 0;
  const name = profileName();

  return (
    <header className="flex flex-col gap-3 px-4 py-4 sm:px-6">
      <div className="flex items-center gap-3">
        <button type="button" onClick={onMenu} className="rounded-lg p-2 text-muted hover:bg-white/5 lg:hidden" aria-label="Open menu">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
        </button>
        <div className="relative w-full max-w-md">
          <div className="flex items-center gap-2 rounded-lg border border-line bg-field px-3 py-2">
            <Icon name="search" className="h-4 w-4 text-muted" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => { setQ(e.target.value); setOpen(true); }}
              onFocus={() => setOpen(true)}
              onBlur={() => setTimeout(() => setOpen(false), 150)}
              placeholder="Search stocks... (e.g. RELIANCE, TCS)"
              aria-label="Search stocks"
              className="w-full bg-transparent text-sm text-fg placeholder:text-muted focus:outline-none"
            />
            <kbd className="rounded border border-line px-1.5 text-[11px] text-muted">/</kbd>
          </div>
          {open && matches.length > 0 && (
            <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-line bg-card shadow-xl">
              {matches.map((m) => (
                <li key={m.symbol}>
                  <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-white/5" onMouseDown={() => { setQ(""); setOpen(false); navigate(`/charts?symbol=${m.symbol}`); }}>
                    <span className="font-semibold">{m.symbol}</span>
                    <span className="truncate pl-3 text-xs text-muted">{m.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="ml-auto hidden items-center gap-6 xl:flex">
          <Ticker label="NIFTY 50" value={nifty?.last} change={nifty?.changePct} />
          <Ticker label="SENSEX" value={sensex?.last} change={sensex?.changePct} />
        </div>
      </div>

      <div className="flex items-center justify-end gap-4">
        <div className="flex items-center gap-2 text-sm text-muted">
          <span className={`h-2 w-2 rounded-full ${status.data?.marketOpen ? "bg-up" : "bg-muted"}`} aria-hidden="true" />
          {status.data?.marketOpen ? "Market open" : "Market closed"}
        </div>
        <button type="button" className="relative rounded-lg p-2 text-muted hover:bg-white/5" aria-label={`Notifications, ${unread} new`} onClick={() => navigate("/alerts")}>
          <Icon name="bell" className="h-5 w-5" />
          {unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-down px-1 text-[10px] font-bold text-white">{unread}</span>}
        </button>
        <button type="button" onClick={() => navigate("/profile")} className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-white/5">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-purple text-sm font-bold text-white">{name.charAt(0).toUpperCase()}</span>
          <span className="text-sm text-fg">{name}</span>
          <Icon name="chevron" className="h-4 w-4 text-muted" />
        </button>
      </div>
    </header>
  );
}

function Ticker({ label, value, change }: { label: string; value?: number; change?: number }) {
  return (
    <div className="flex items-baseline gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <span className="font-semibold text-fg">{fmt.inr(value)}</span>
      <span className={`text-xs ${tone(change)}`}>{fmt.pct(change)}</span>
    </div>
  );
}
