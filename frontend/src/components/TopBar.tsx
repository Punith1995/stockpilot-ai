import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { Icon } from "./Icon";
import { fmt, tone } from "./ui";
import type { AppStatus, QuotesResponse, QuoteRow } from "../types";

function Index({ row }: { row: QuoteRow }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted">{row.symbol}</span>
      <span className="font-semibold">{fmt.inr(row.last)}</span>
      <span className={`text-xs ${tone(row.changePct)}`}>{fmt.pct(row.changePct)}</span>
    </div>
  );
}

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status"), refetchInterval: 60_000 });
  const quotes = useQuery({ queryKey: ["quotes"], queryFn: () => api<QuotesResponse>("/market/quotes"), refetchInterval: 30_000 });
  const live = quotes.data?.source === "KITE";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const s = q.trim().toUpperCase();
    if (s) navigate(`/charts?symbol=${s}`);
    setQ("");
  };

  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 md:px-6">
      <button type="button" onClick={onMenu} className="rounded-md p-2 text-muted hover:bg-white/5 lg:hidden" aria-label="Open menu"><Icon name="menu" /></button>
      <form onSubmit={submit} className="min-w-[200px] flex-1 md:max-w-md">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Open a stock, e.g. RELIANCE" aria-label="Open a stock"
          className="w-full rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
      </form>
      <div className="ml-auto flex flex-wrap items-center gap-4">
        {live && quotes.data?.indices.map((r) => <Index key={r.symbol} row={r} />)}
        {!live && <span className="text-xs text-muted">Connect Kite in Settings to see index prices</span>}
        <span className={`flex items-center gap-2 text-xs ${status.data?.marketOpen ? "text-up" : "text-muted"}`}>
          <span className={`h-2 w-2 rounded-full ${status.data?.marketOpen ? "bg-up" : "bg-muted"}`} />
          {status.data ? (status.data.marketOpen ? "Market open" : "Market closed") : "—"}
        </span>
      </div>
    </header>
  );
}
