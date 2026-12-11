import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiUrl } from "../lib/api";
import { ORDER, useLeaderboard, useScan, useStrategies } from "../lib/strategies";
import { AdminNote, ErrorLine } from "../components/AdminNote";
import { ScanControl } from "../components/ScanControl";
import { SignalCard } from "../components/SignalCard";
import { MarketCard } from "./Dashboard";
import { Button, Empty, PageTitle, Panel, Seg, Select, fmt } from "../components/ui";
import { Icon } from "../components/Icon";
import type { Group, Leaderboard, Signal, SignalType } from "../types";

type TypeFilter = "ALL" | SignalType;
type When = "fresh" | "5" | "22" | "all";
type Sort = "score" | "rs" | "date";

export function Signals() {
  const [params, setParams] = useSearchParams();
  const type = (["ALL", "BUY", "EXIT", "WATCH"].includes(params.get("type") ?? "") ? params.get("type") : "ALL") as TypeFilter;
  const setType = (t: TypeFilter) => { const p = new URLSearchParams(params); if (t === "ALL") p.delete("type"); else p.set("type", t); setParams(p, { replace: true }); };
  const [strategy, setStrategy] = useState("all");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [when, setWhen] = useState<When>("fresh");
  const [sort, setSort] = useState<Sort>("score");
  const [query, setQuery] = useState("");

  const scan = useScan();
  const res = scan.data?.result ?? null;
  const strategies = useStrategies();
  const board = useLeaderboard().data?.board ?? null;
  useNotifyNewSignals(res?.finishedAt ?? null, res?.signals ?? []);

  const rs = useMemo(() => new Map((res?.stocks ?? []).map((s) => [s.symbol, s.rsPercentile ?? -1])), [res]);
  const pool = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (res?.signals ?? []).filter((s) =>
      (strategy === "all" || s.strategyId === strategy) && (group === "all" || s.group === group)
      && (when === "fresh" ? s.fresh : when === "all" ? true : s.barsAgo < Number(when))
      && (!q || s.symbol.includes(q) || (s.name ?? "").toUpperCase().includes(q)));
  }, [res, strategy, group, when, query]);
  const items = useMemo(() => {
    const list = pool.filter((s) => type === "ALL" || s.type === type);
    const typeOrder = { BUY: 0, EXIT: 1, WATCH: 2 };
    return [...list].sort((a, b) =>
      sort === "date" ? b.date.localeCompare(a.date) || typeOrder[a.type] - typeOrder[b.type]
        : sort === "rs" ? (rs.get(b.symbol) ?? -1) - (rs.get(a.symbol) ?? -1)
          : typeOrder[a.type] - typeOrder[b.type] || (b.score ?? -Infinity) - (a.score ?? -Infinity) || b.date.localeCompare(a.date));
  }, [pool, type, sort, rs]);
  const n = (t: SignalType) => pool.filter((s) => s.type === t).length;

  return (
    <div>
      <PageTitle title="Signals">
        {res ? <>Daily signals from completed candles up to the close of {fmt.date(res.lastDate)}. A buy means buying at the next open; quantities follow your capital and risk settings. Nothing is ordered from here.</> : "Run a scan after the market closes to see the buy, exit and watch signals of the three strategies."}
      </PageTitle>
      <AdminNote />
      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_auto]">
        <MarketCard regime={res?.regime ?? null} />
        <div className="flex flex-wrap items-start gap-3"><ScanControl compact /><NotifyToggle /></div>
      </div>
      <ErrorLine error={scan.error} />

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Seg<TypeFilter> label="Signal type" value={type} onChange={setType} options={[
          { value: "ALL", label: <>All <span className="tnum text-muted">{pool.length}</span></> },
          { value: "BUY", label: <>Buy <span className="tnum text-muted">{n("BUY")}</span></> },
          { value: "EXIT", label: <>Exit <span className="tnum text-muted">{n("EXIT")}</span></> },
          { value: "WATCH", label: <>Watch <span className="tnum text-muted">{n("WATCH")}</span></> },
        ]} />
        <label className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-ink px-3 focus-within:border-gold sm:w-64">
          <Icon name="stock" size={16} className="text-muted" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a symbol" aria-label="Search a symbol" className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-dim" />
        </label>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select label="Strategy" value={strategy} onChange={setStrategy}>
          <option value="all">All three strategies</option>
          {[...(strategies.data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)).map((s) => <option key={s.id} value={s.id}>{s.number}. {s.name}</option>)}
        </Select>
        <Select label="Stock list" value={group} onChange={(v) => setGroup(v as "all" | Group)}>
          <option value="all">All lists</option><option value="large">NIFTY 100</option><option value="mid">Midcap 150</option><option value="small">Smallcap 250</option>
        </Select>
        <Select label="Signal date" value={when} onChange={(v) => setWhen(v as When)}>
          <option value="fresh">Fresh: last 2 closes</option><option value="5">Last 5 trading days</option><option value="22">Last month</option><option value="all">Last year (history)</option>
        </Select>
        <Select label="Sort by" value={sort} onChange={(v) => setSort(v as Sort)}>
          <option value="score">Sort: type, then strategy score</option><option value="rs">Sort: relative strength</option><option value="date">Sort: newest first</option>
        </Select>
        {res && <a href={apiUrl("/engine/signals.csv")} className="inline-flex items-center gap-1 px-2 text-xs text-muted underline hover:text-fg"><Icon name="download" size={14} />CSV</a>}
      </div>

      {!res ? <Panel><Empty>No scan yet. Log in to Kite in Settings, then press Scan now. The first scan of the day takes a few minutes.</Empty></Panel>
        : <SignalList items={items} board={board} empty={type === "WATCH" ? "Nothing on the watchlist for these filters." : "No signals for these filters. Try a longer date range."} />}
      {res && res.skipped.length > 0 && <p className="mt-4 text-xs text-muted">Not checked: {res.skipped.map((s) => `${s.strategyName} (${s.why})`).join("; ")}</p>}
      {res && <p className="mt-4 text-xs text-dim">Watch means the setup is there but the entry has not triggered, or a risk rule (a stop too wide, the position limit) stopped it. <Link to="/settings" className="underline">Limits are in Settings.</Link></p>}
    </div>
  );
}

function SignalList({ items, board, empty }: { items: Signal[]; board: Leaderboard | null; empty: string }) {
  const [limit, setLimit] = useState(30);
  if (!items.length) return <Panel><Empty>{empty}</Empty></Panel>;
  return (
    <div>
      <div className="grid gap-3 lg:grid-cols-2">{items.slice(0, limit).map((s) => <SignalCard key={s.key} s={s} board={board} />)}</div>
      {items.length > limit && <Button variant="quiet" className="mt-3" onClick={() => setLimit(limit + 30)}>Show {Math.min(30, items.length - limit)} more of {items.length - limit}</Button>}
    </div>
  );
}

// ------------------------------------------------------------------ browser notifications

function NotifyToggle() {
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  if (perm === "unsupported") return null;
  if (perm === "granted") return <span className="pt-2 text-xs text-muted">Browser alerts on</span>;
  return <Button variant="quiet" onClick={async () => setPerm(await Notification.requestPermission())}>Turn on browser alerts</Button>;
}

/** One summary notification when a finished scan brings fresh buy or exit signals. */
function useNotifyNewSignals(finishedAt: string | null, signals: Signal[]) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!finishedAt || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (last.current === null) { last.current = finishedAt; return; }
    if (last.current === finishedAt) return;
    last.current = finishedAt;
    const buys = signals.filter((s) => s.type === "BUY" && s.barsAgo === 0), exits = signals.filter((s) => s.type === "EXIT" && s.barsAgo === 0);
    if (!buys.length && !exits.length) return;
    new Notification(`${buys.length} buy, ${exits.length} exit signals`, { body: [...buys, ...exits].map((s) => s.symbol).slice(0, 8).join(", "), tag: `scan-${finishedAt}` });
  }, [finishedAt, signals]);
}
