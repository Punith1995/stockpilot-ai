import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Pill, fmt, tone } from "../components/ui";
import { AdminNote, ErrorLine, errorText, useAdminToken } from "../components/AdminNote";
import type { QuotesResponse, ScanRow } from "../types";

interface ListsResp { items: { name: string; symbols: string[] }[] }
interface OverviewResp { items: ScanRow[] }
interface InstrumentsResp { items: { symbol: string; name: string }[] }

const NAME_RE = /^[a-z0-9-]{1,30}$/;

export function Watchlist() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [active, setActive] = useState<string | null>(null);
  const [addSymbol, setAddSymbol] = useState("");
  const [newName, setNewName] = useState("");

  const lists = useQuery({ queryKey: ["watchlists"], queryFn: () => api<ListsResp>("/watchlists") });
  const current = lists.data?.items.find((l) => l.name === (active ?? lists.data?.items[0]?.name));
  const overview = useQuery({
    queryKey: ["watchlist-overview", current?.name],
    queryFn: () => api<OverviewResp>(`/watchlists/${current!.name}/overview?interval=5`),
    enabled: Boolean(current),
    refetchInterval: 60_000,
  });
  const quotes = useQuery({ queryKey: ["quotes"], queryFn: () => api<QuotesResponse>("/market/quotes"), refetchInterval: 30_000 });
  const instruments = useQuery({ queryKey: ["instruments"], queryFn: () => api<InstrumentsResp>("/instruments"), staleTime: 10 * 60_000 });

  const save = useMutation({
    mutationFn: ({ name, symbols }: { name: string; symbols: string[] }) => api(`/watchlists/${name}`, { method: "PUT", body: { symbols }, adminToken: token }),
    onSuccess: (_d, v) => { setActive(v.name); qc.invalidateQueries({ queryKey: ["watchlists"] }); qc.invalidateQueries({ queryKey: ["watchlist-overview"] }); },
  });

  const quoteBy = new Map([...(quotes.data?.stocks ?? []), ...(quotes.data?.indices ?? [])].map((q) => [q.symbol, q]));
  const rows = overview.data?.items ?? [];
  const breadth = quotes.data?.breadth;
  const topGain = quotes.data?.topGainers[0];
  const topLoss = quotes.data?.topLosers[0];
  const openSignals = rows.filter((r) => r.signal === "BUY").length;

  const addTo = () => {
    const s = addSymbol.trim().toUpperCase();
    if (!current || !s || current.symbols.includes(s)) return;
    save.mutate({ name: current.name, symbols: [...current.symbols, s] });
    setAddSymbol("");
  };
  const removeFrom = (sym: string) => current && save.mutate({ name: current.name, symbols: current.symbols.filter((x) => x !== sym) });
  const createList = () => {
    if (!NAME_RE.test(newName)) return;
    save.mutate({ name: newName, symbols: [] });
    setNewName("");
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Track symbols, see their latest strategy signal and set alerts.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input list="watch-symbols" value={addSymbol} onChange={(e) => setAddSymbol(e.target.value)} placeholder="Symbol" aria-label="Symbol to add"
            className="w-36 rounded-lg border border-line bg-field px-3 py-2 text-sm outline-none focus:border-accent" />
          <datalist id="watch-symbols">{(instruments.data?.items ?? []).slice(0, 2000).map((i) => <option key={i.symbol} value={i.symbol}>{i.name}</option>)}</datalist>
          <Button disabled={!token || !current || save.isPending} onClick={addTo}>+ Add</Button>
        </div>
      </div>
      <AdminNote />

      <div className="flex flex-wrap items-center gap-2" role="tablist">
        {(lists.data?.items ?? []).map((l) => (
          <button key={l.name} role="tab" aria-selected={current?.name === l.name} onClick={() => setActive(l.name)}
            className={`rounded-lg border px-3 py-1.5 text-sm ${current?.name === l.name ? "border-accent bg-accent/15 text-[#7aa2ff]" : "border-line text-muted"}`}>{l.name} · {l.symbols.length}</button>
        ))}
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); createList(); }}>
          <input value={newName} onChange={(e) => setNewName(e.target.value.toLowerCase())} placeholder="new-list" aria-label="New list name"
            className="w-32 rounded-lg border border-line bg-field px-3 py-1.5 text-sm outline-none focus:border-accent" />
          <Button type="submit" variant="ghost" disabled={!token || !NAME_RE.test(newName)}>+ New list</Button>
        </form>
      </div>
      <ErrorLine error={lists.error} />
      {save.isError && <p className="text-xs text-down">{errorText(save.error)}</p>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Card className="p-4"><div className="text-xs text-muted">Advancers / decliners</div><div className="mt-1 text-xl font-bold">{breadth ? `${breadth.advancing} / ${breadth.declining}` : "—"}</div></Card>
        <Card className="p-4"><div className="text-xs text-muted">Top gainer</div><div className="mt-1 text-xl font-bold text-up">{topGain ? `${topGain.symbol} ${fmt.pct(topGain.changePct)}` : "—"}</div></Card>
        <Card className="p-4"><div className="text-xs text-muted">Top loser</div><div className="mt-1 text-xl font-bold text-down">{topLoss ? `${topLoss.symbol} ${fmt.pct(topLoss.changePct)}` : "—"}</div></Card>
        <Card className="p-4"><div className="text-xs text-muted">Open BUY signals</div><div className="mt-1 text-xl font-bold">{overview.data ? openSignals : "—"}</div></Card>
      </div>

      <Card title={current ? `${current.name} · ${current.symbols.length}` : "Watchlist"}>
        {!current ? <Empty>No watchlist yet. Create one above.</Empty> : current.symbols.length === 0 ? <Empty>This list is empty. Add a symbol above.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted"><tr>
                <th className="pb-2 font-medium">Symbol</th><th className="pb-2 text-right font-medium">LTP</th><th className="pb-2 text-right font-medium">Change</th><th className="pb-2 font-medium">Latest signal (5m)</th><th className="pb-2 text-right font-medium">Actions</th>
              </tr></thead>
              <tbody>
                {current.symbols.map((sym) => {
                  const q = quoteBy.get(sym);
                  const row = rows.find((r) => r.symbol === sym);
                  return (
                    <tr key={sym} className="border-t border-line">
                      <td className="py-2.5"><Link to={`/charts?symbol=${sym}`} className="font-semibold hover:text-[#7aa2ff]">{sym}</Link></td>
                      <td className="py-2.5 text-right">{q ? fmt.inr(q.last) : "—"}</td>
                      <td className={`py-2.5 text-right ${tone(q?.changePct)}`}>{q ? `${fmt.signed(q.change)} (${fmt.pct(q.changePct)})` : "—"}</td>
                      <td className="py-2.5">{row?.signal === "BUY" ? <Pill tone="up">BUY</Pill> : row ? <span className="text-muted">No active signal</span> : <span className="text-muted">—</span>}</td>
                      <td className="py-2.5 text-right">
                        <div className="flex justify-end gap-2">
                          <Link to={`/alerts?symbol=${sym}`} className="rounded-md border border-line px-2.5 py-1 text-xs text-muted hover:bg-white/5">Set alert</Link>
                          <button type="button" disabled={!token} onClick={() => removeFrom(sym)} className="rounded-md border border-line px-2.5 py-1 text-xs text-muted hover:text-down disabled:opacity-40">Remove</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {overview.isError && <p className="mt-3 text-xs text-muted">Signals unavailable: {(overview.error as Error).message}</p>}
      </Card>
    </div>
  );
}
