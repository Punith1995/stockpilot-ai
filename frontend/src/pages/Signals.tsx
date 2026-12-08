import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { rankOf, rankSortKey, useLeaderboard, STATUS_TEXT } from "../lib/strategies";
import { AdminNote, ErrorLine, useAdminToken } from "../components/AdminNote";
import { Button, Chip, Empty, PageTitle, Panel, Progress, Seg, Select, fmt, tone } from "../components/ui";
import { Ladder } from "../components/Ladder";
import type { Group, Holding, Leaderboard, PortfolioPicks, ScanResponse, Signal, Strategy } from "../types";

type View = "buy" | "sell" | "holding" | "picks";
const GROUPS: { value: "all" | Group; label: string }[] = [
  { value: "all", label: "All stocks" }, { value: "large", label: "Large cap" }, { value: "mid", label: "Mid cap" }, { value: "small", label: "Small cap" },
];
const ago = (n: number) => (n === 0 ? "today's close" : n === 1 ? "yesterday's close" : `${n} closes ago`);

export function Signals() {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [view, setView] = useState<View>("buy");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [strategy, setStrategy] = useState("top-first");

  const scan = useQuery({
    queryKey: ["scan"],
    queryFn: () => api<ScanResponse>("/engine/scan"),
    refetchInterval: (q) => (q.state.data?.job?.status === "running" ? 2500 : false),
  });
  const strategies = useQuery({ queryKey: ["strategies"], queryFn: () => api<{ items: Strategy[] }>("/engine/strategies") });
  const lb = useLeaderboard();
  const board = lb.data?.board ?? null;
  const start = useMutation({
    mutationFn: () => api("/engine/scan", { body: { group: "all" }, adminToken: token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scan"] }),
  });

  const job = scan.data?.job ?? null;
  const res = scan.data?.result ?? null;
  const running = job?.status === "running";
  useNotifyNewSignals(res?.finishedAt ?? null, res?.signals ?? [], board);

  const inGroup = (g: Group | null) => group === "all" || g === group;
  const inStrategy = (id: string) => strategy === "top-first" || (strategy === "top-only" ? rankOf(board, id)?.status === "top" : strategy === id);
  const sortSignals = (a: Signal, b: Signal) =>
    rankSortKey(rankOf(board, a.strategyId)) - rankSortKey(rankOf(board, b.strategyId)) || a.barsAgo - b.barsAgo || a.symbol.localeCompare(b.symbol);
  const buys = useMemo(() => (res?.signals ?? []).filter((s) => s.action === "BUY" && inGroup(s.group) && inStrategy(s.strategyId)).sort(sortSignals), [res, group, strategy, board]); // eslint-disable-line react-hooks/exhaustive-deps
  const sells = useMemo(() => (res?.signals ?? []).filter((s) => s.action === "SELL" && inGroup(s.group) && inStrategy(s.strategyId)).sort(sortSignals), [res, group, strategy, board]); // eslint-disable-line react-hooks/exhaustive-deps
  const holds = useMemo(() => (res?.holdings ?? []).filter((h) => inGroup(h.group) && inStrategy(h.strategyId)), [res, group, strategy, board]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <PageTitle title="Signals">
        {res ? <>From the close on {fmt.date(res.lastDate)}. A buy means: buy at the next open, with the stop and targets shown. Place trades yourself in your broker app.</>
          : "Run a scan after the market closes to see today's buy and sell signals from every strategy."}
      </PageTitle>
      <AdminNote />

      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_auto]">
        <RegimeLine res={res} />
        <div className="flex flex-wrap items-center gap-3 lg:justify-end">
          <Button disabled={!token || running || start.isPending} onClick={() => start.mutate()}>{running ? "Scanning…" : "Scan now"}</Button>
          <NotifyToggle />
        </div>
      </div>
      {running && job && (
        <div className="mb-4">
          <div className="mb-1 text-xs text-muted">{job.progress}…</div>
          <Progress value={parseProgress(job.progress)[0]} max={parseProgress(job.progress)[1]} />
        </div>
      )}
      <div className="mb-4 space-y-1 text-xs">
        {job && !running && <p className="text-muted">Last scan {fmt.when(job.finishedAt)} IST{job.status === "failed" ? "" : `, ${res?.stocks.length ?? 0} stocks`}.</p>}
        {job?.error && <p className={job.status === "failed" ? "text-down" : "text-gold"}>{job.error}</p>}
        <ErrorLine error={start.error ?? scan.error} />
        {!board && <p className="text-muted">Strategies are not ranked yet. <Link to="/backtest" className="text-gold underline">Rank them on real history</Link> so the best ones come first.</p>}
        {lb.data?.cached && <p className="text-muted">Ranking from {fmt.date(board?.to)} (saved in this browser).</p>}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Seg<View> label="Signal type" value={view} onChange={setView} options={[
          { value: "buy", label: <>Buy <span className="tnum text-muted">{buys.length}</span></> },
          { value: "sell", label: <>Sell <span className="tnum text-muted">{sells.length}</span></> },
          { value: "holding", label: <>Holding <span className="tnum text-muted">{holds.length}</span></> },
          { value: "picks", label: "Monthly picks" },
        ]} />
        {view !== "picks" && (
          <>
            <Select label="Strategy" value={strategy} onChange={setStrategy}>
              <option value="top-first">All strategies, best first</option>
              <option value="top-only" disabled={!board}>Top-ranked only</option>
              {(strategies.data?.items ?? []).filter((s) => s.kind === "swing").sort((a, b) => rankSortKey(rankOf(board, a.id)) - rankSortKey(rankOf(board, b.id))).map((s) => (
                <option key={s.id} value={s.id}>{s.name}{rankOf(board, s.id)?.rank ? ` (rank ${rankOf(board, s.id)!.rank})` : ""}</option>
              ))}
            </Select>
            <Select label="Stocks" value={group} onChange={(v) => setGroup(v as "all" | Group)}>
              {GROUPS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
            </Select>
          </>
        )}
      </div>

      {!res ? (
        <Panel><Empty>{token ? "No scan yet. Log in to Kite in Settings, then press Scan now. The first scan of the day takes about 3 minutes." : "Add your admin token in Settings, log in to Kite, then run a scan."}</Empty></Panel>
      ) : view === "buy" ? (
        <SignalList items={buys} board={board} empty="No new buy signals in the last closes for this filter." />
      ) : view === "sell" ? (
        <SignalList items={sells} board={board} empty="No sell signals for this filter." />
      ) : view === "holding" ? (
        <Holdings items={holds} />
      ) : (
        <Picks items={res.portfolios} skipped={res.skipped} />
      )}
      {res && res.skipped.length > 0 && view !== "picks" && (
        <p className="mt-4 text-xs text-muted">Not checked: {res.skipped.map((s) => `${s.strategyName} (${s.why})`).join("; ")}</p>
      )}
    </div>
  );
}

function parseProgress(p: string): [number, number] {
  const m = p.match(/(\d+) \/ (\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [p.includes("strategy") ? 9 : 1, 10];
}

function RegimeLine({ res }: { res: ScanResponse["result"] }) {
  const r = res?.regime;
  if (!r) return <div />;
  const up = r.aboveSma200;
  return (
    <div className="rounded-panel border border-line bg-panel px-4 py-3">
      <p className="text-[15px]">
        NIFTY 50 <span className="tnum font-semibold">{fmt.inr(r.close)}</span> <span className={`tnum ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</span>{" "}
        is <span className={up ? "font-semibold text-up" : "font-semibold text-down"}>{up ? "above" : "below"} its 200-day average</span>
        {r.sma200 != null && <span className="tnum text-muted"> ({fmt.inr(r.sma200)})</span>}.
      </p>
      <p className="mt-0.5 text-xs text-muted">{up ? "Uptrend: the strategies trade at full size." : "Weak market: backtests halve position sizes, and the EMA and MACD strategies take no new buys."}</p>
    </div>
  );
}

function RankBadge({ board, id }: { board: Leaderboard | null; id: string }) {
  const r = rankOf(board, id);
  if (!r) return null;
  if (r.status === "top") return <Chip tone="gold" title={r.why}>Rank {r.rank}</Chip>;
  if (r.rank) return <Chip tone="line" title={r.why}>Rank {r.rank}{r.status === "weak" ? ", weak" : ""}</Chip>;
  return <Chip tone="line" title={r.why}>{STATUS_TEXT[r.status]}</Chip>;
}

function SignalList({ items, board, empty }: { items: Signal[]; board: Leaderboard | null; empty: string }) {
  const [limit, setLimit] = useState(40);
  if (!items.length) return <Panel><Empty>{empty}</Empty></Panel>;
  const buys = items[0].action === "BUY";
  return (
    <div>
      {buys && <p className="mb-3 text-xs text-muted">Entry is the signal day's close; you buy at the next open, so check the stop and targets against your fill. Red is what you risk, green what the targets aim for, gold is today's close.</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {items.slice(0, limit).map((s, k) => <SignalSlip key={`${s.strategyId}-${s.symbol}-${s.date}-${k}`} s={s} board={board} />)}
      </div>
      {items.length > limit && <Button variant="quiet" className="mt-3" onClick={() => setLimit(limit + 40)}>Show {Math.min(40, items.length - limit)} more of {items.length - limit}</Button>}
    </div>
  );
}

/** One alert, laid out like an order slip: the stock, the action, why, and the price ladder. */
function SignalSlip({ s, board }: { s: Signal; board: Leaderboard | null }) {
  const buy = s.action === "BUY";
  return (
    <article className={`flex flex-col rounded-panel border bg-panel px-4 py-3.5 sm:px-5 ${buy ? "border-line" : "border-down/30"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <Link to={`/stocks?symbol=${s.symbol}`} className="wide text-lg font-bold tracking-tight hover:text-gold">{s.symbol}</Link>
            <span className="tnum text-sm">{fmt.inr(s.close)} <span className={tone(s.changePct)}>{fmt.pct(s.changePct)}</span></span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="font-semibold text-fg">{s.strategyName}</span>
            <RankBadge board={board} id={s.strategyId} />
            {s.tag && <span>{s.tag}</span>}
            {s.sector && <span>{s.sector}</span>}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Chip tone={buy ? "buy" : "sell"}>{buy ? "Buy" : "Sell"}</Chip>
          <span className="text-[11px] text-muted">{ago(s.barsAgo)}</span>
        </div>
      </div>
      <p className="mt-2 text-sm text-muted">{s.reason}.</p>
      {buy && s.levels && <Ladder stop={s.levels.stop} entry={s.levels.entry} target1={s.levels.target1} target2={s.levels.target2} close={s.close} />}
      {s.note && <p className="mt-2 text-xs text-gold">{s.note}</p>}
      <div className="mt-auto flex gap-4 pt-3 text-xs">
        <Link to={`/charts?symbol=${s.symbol}`} className="text-muted underline hover:text-fg">Chart</Link>
        <Link to={`/stocks?symbol=${s.symbol}`} className="text-muted underline hover:text-fg">Stock report</Link>
      </div>
    </article>
  );
}

function Holdings({ items }: { items: Holding[] }) {
  if (!items.length) return <Panel><Empty>No open trades for this filter. These are trades each strategy would still be holding if you had taken its signals.</Empty></Panel>;
  const sorted = [...items].sort((a, b) => b.pnlPct - a.pnlPct);
  return (
    <Panel title="Trades the strategies would still hold" aside="Update your stop to the one shown">
      <div className="-mx-4 overflow-x-auto sm:-mx-5">
        <table className="narrow tnum w-full min-w-[640px] text-sm">
          <thead className="text-left text-xs text-muted">
            <tr>{["Stock", "Strategy", "Since", "Entry", "Close", "Gain", "Stop", "Target"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr>
          </thead>
          <tbody>
            {sorted.map((h) => (
              <tr key={`${h.strategyId}-${h.symbol}`} className="border-t border-line">
                <td className="px-4 py-2 font-semibold sm:px-5"><Link to={`/charts?symbol=${h.symbol}`} className="hover:text-gold">{h.symbol}</Link></td>
                <td className="px-4 py-2 text-muted sm:px-5">{h.strategyName}</td>
                <td className="px-4 py-2 text-muted sm:px-5">{fmt.date(h.entryDate)}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(h.entry)}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(h.close)}</td>
                <td className={`px-4 py-2 font-semibold sm:px-5 ${tone(h.pnlPct)}`}>{fmt.pct(h.pnlPct, 1)}</td>
                <td className="px-4 py-2 text-down sm:px-5">{fmt.inr(h.stop)}</td>
                <td className="px-4 py-2 text-up sm:px-5">{fmt.inr(h.target1 ?? h.target2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function Picks({ items, skipped }: { items: PortfolioPicks[]; skipped: { strategyName: string; why: string }[] }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">These strategies hold a list at equal weights and change it on a schedule (monthly or quarterly), rather than giving daily signals. This is what each would hold now.</p>
      {items.map((p) => (
        <Panel key={p.strategyId} title={p.name} aside={`${p.picks.length} stocks, rebalanced ${p.rebalance}`}>
          {p.regimeMultiplier < 1 && <p className="mb-3 text-xs text-gold">NIFTY 50 is below its 200-day average: the strategy would invest only {Math.round(p.regimeMultiplier * 100)}% of the amount.</p>}
          {!p.picks.length ? <Empty>Holds cash now: nothing beats the cash rate.</Empty> : (
            <ol className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
              {p.picks.map((x, k) => (
                <li key={x.symbol} className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-1.5">
                  <span><span className="tnum mr-2 text-dim">{k + 1}</span><Link to={`/stocks?symbol=${x.symbol}`} className="font-semibold hover:text-gold">{x.symbol}</Link></span>
                  <span className="tnum truncate text-xs text-muted" title={x.reason}>{x.weight}%</span>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      ))}
      {skipped.filter((s) => s.why).map((s) => <p key={s.strategyName} className="text-xs text-muted">{s.strategyName}: {s.why}</p>)}
    </div>
  );
}

// ------------------------------------------------------------------ browser notifications

function NotifyToggle() {
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  if (perm === "unsupported") return null;
  if (perm === "granted") return <span className="text-xs text-muted">Browser alerts on</span>;
  return <Button variant="quiet" onClick={async () => setPerm(await Notification.requestPermission())}>Turn on browser alerts</Button>;
}

/** One summary notification when a finished scan brings buy signals from top-ranked strategies. */
function useNotifyNewSignals(finishedAt: string | null, signals: Signal[], board: Leaderboard | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!finishedAt || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (last.current === null) { last.current = finishedAt; return; } // not on first load
    if (last.current === finishedAt) return;
    last.current = finishedAt;
    const fresh = signals.filter((s) => s.action === "BUY" && s.barsAgo === 0);
    if (!fresh.length) return;
    const top = fresh.filter((s) => rankOf(board, s.strategyId)?.status === "top");
    const names = [...new Set((top.length ? top : fresh).map((s) => s.symbol))].slice(0, 6).join(", ");
    new Notification(`${fresh.length} new buy signals`, { body: top.length ? `Top-ranked: ${names}` : names, tag: `scan-${finishedAt}` });
  }, [finishedAt, signals, board]);
}
