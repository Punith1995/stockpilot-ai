import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { StrategyDot } from "../lib/strategies";
import { ErrorLine } from "./AdminNote";
import { Icon } from "./Icon";
import { candleDate, PriceChart, type Line, type TradeMark } from "./PriceChart";
import { OVERLAYS, type Overlay } from "./overlays";
import { Empty, Select, fmt, tone } from "./ui";
import type { BacktestChart, BacktestTradePosition, BacktestView } from "../types";

/** The two averages each EMA strategy trades on, drawn like the 1-hour chart. */
const PAIRS: Record<string, [Overlay, Overlay]> = { "swing-improved": ["ema20", "ema50"], "ema-daily-9-21": ["ema9", "ema21"] };

/** Short words for why a sell happened, for the arrow labels. */
export function exitWord(reason: string): string {
  const r = reason.toLowerCase();
  if (r === "stop" || r.startsWith("stop")) return "stop";
  if (r.includes("trailing")) return "trailing stop";
  if (r === "target") return "target 1";
  if (r.includes("second target")) return "target 2";
  if (r.startsWith("time exit")) return "time";
  if (r.startsWith("rebalance")) return "rebalance";
  if (r.includes("crossed below")) return "EMA cross down";
  return "exit rule";
}

/** "2 Mar 2026": backtests span years, so the year is always shown. */
const dateText = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const px = (n: number) => fmt.inr(n);

/**
 * The chart of one stock a backtest traded: the EMA pair of its strategy, a BUY arrow on each trade's entry and
 * one SELL arrow on each trade's final exit, for the last year. The chosen trade is shown below the chart.
 */
export function TradeChart({ id, r, pick, onPick }: { id: string; r: BacktestView; pick: { symbol: string; positionId?: string } | null; onPick: (p: { symbol: string; positionId?: string }) => void }) {
  const traded = useMemo(() => {
    if (r.run.traded?.length) return r.run.traded;
    const m = new Map<string, { symbol: string; trades: number; netPnl: number; open: boolean }>();
    for (const t of r.run.trades) { const x = m.get(t.symbol) ?? { symbol: t.symbol, trades: 0, netPnl: 0, open: false }; x.trades += 1; x.netPnl += t.netPnl; m.set(t.symbol, x); }
    return [...m.values()].sort((a, b) => b.trades - a.trades);
  }, [r]);
  const symbol = pick?.symbol ?? null;
  const q = useQuery({ queryKey: ["bt-chart", id, symbol], queryFn: () => api<BacktestChart>(`/engine/jobs/${id}/chart/${encodeURIComponent(symbol!)}`), enabled: !!symbol, retry: false, staleTime: Infinity });
  const d = q.data;
  const positions = d?.positions ?? [];
  const [sel, setSel] = useState(0);
  useEffect(() => {
    if (!d) return;
    const k = pick?.positionId ? d.positions.findIndex((p) => p.positionId === pick.positionId) : -1;
    setSel(k >= 0 ? k : d.positions.length - 1);
  }, [d, pick?.positionId]);
  const cur: BacktestTradePosition | undefined = positions[sel];


  const pair: [Overlay, Overlay] = PAIRS[cur?.strategyId ?? positions[0]?.strategyId ?? ""] ?? PAIRS["swing-improved"];
  // the test period, from its first day (the warm-up before it is left out)
  const [hidden, setHidden] = useState<string[]>([]);
  const view = useMemo(() => {
    if (!d || !d.candles.length) return null;
    const from = r.run.from.slice(0, 10);
    const k = Math.max(0, d.candles.findIndex((c) => candleDate(c.time) >= from));
    const candles = d.candles.slice(k);
    return {
      candles,
      dates: candles.map((c) => candleDate(c.time)),
      a: (d[pair[0] as keyof BacktestChart] as (number | null)[]).slice(k),
      b: (d[pair[1] as keyof BacktestChart] as (number | null)[]).slice(k),
    };
  }, [d, pair, r.run.from]);
  const lines: Line[] = useMemo(() => (view ? pair.flatMap((k, n) => hidden.includes(k) ? [] : [{ name: OVERLAYS[k].label, color: OVERLAYS[k].color, width: OVERLAYS[k].width, values: n === 0 ? view.a : view.b }]) : []), [view, pair, hidden]);
  // candle index of a date in the window, or -1 when the date is outside it
  const at = useMemo(() => (iso: string) => {
    const dates = view?.dates ?? [];
    if (!dates.length || iso < dates[0] || iso > dates[dates.length - 1]) return -1;
    let lo = 0, hi = dates.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (dates[m] < iso) lo = m + 1; else hi = m; }
    return lo;
  }, [view]);
  // one BUY per trade, and one SELL per trade: its final exit (stop, target, EMA cross down, or time)
  const marks: TradeMark[] = useMemo(() => {
    if (!view) return [];
    const out: TradeMark[] = [];
    positions.forEach((p, k) => {
      const on = k === sel;
      const bi = at(p.entryDate);
      if (bi >= 0) out.push({ time: view.candles[bi].time, side: "buy", text: on ? `Buy ${px(p.entryPrice)}` : "B", strong: on });
      const last = p.exits[p.exits.length - 1];
      const si = last ? at(last.date) : -1;
      if (last && si >= 0) out.push({ time: view.candles[si].time, side: "sell", text: on ? `Sell ${px(last.price)} (${exitWord(last.reason)})` : "S", strong: on });
    });
    return out;
  }, [view, positions, sel, at]);

  const height = typeof window !== "undefined" && window.innerWidth < 640 ? 360 : 460;
  if (!traded.length) return null;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">Trade chart</h3>
        <span className="text-xs text-muted">Drag to move, pinch or use the buttons to zoom</span>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select label="Stock" value={symbol ?? ""} onChange={(v) => onPick({ symbol: v })} className="min-w-0 max-w-full">
          {!symbol && <option value="">Choose a stock</option>}
          {traded.map((t) => <option key={t.symbol} value={t.symbol}>{t.symbol}: {t.trades} trade{t.trades === 1 ? "" : "s"}, {t.netPnl >= 0 ? "+" : "−"}₹{fmt.inr(Math.abs(t.netPnl), 0)}{t.open ? ", one open" : ""}</option>)}
        </Select>
        {d?.name && <span className="text-xs text-muted">{d.name}</span>}
      </div>

      {!symbol ? <Empty>Choose a stock, or tap a stock in the trades below.</Empty> : q.isLoading ? <p className="py-20 text-center text-sm text-muted">Loading {symbol}…</p> : q.error ? <ErrorLine error={q.error} /> : d && (
        <>
          <div className="mb-2 flex flex-wrap gap-1.5 text-xs">
            {pair.map((k) => (
              <button key={k} type="button" aria-pressed={!hidden.includes(k)} onClick={() => setHidden(hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k])}
                className={`inline-flex items-center gap-1.5 rounded-chip border px-2 py-1 ${hidden.includes(k) ? "border-line/60 text-dim" : "border-line bg-raised text-fg"}`}>
                <span className="h-0.5 w-3 rounded" style={{ background: OVERLAYS[k].color }} aria-hidden="true" />{OVERLAYS[k].label}
              </button>
            ))}
          </div>
          <PriceChart candles={view?.candles ?? []} lines={lines} tradeMarks={marks} height={height} />

          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted" aria-label="Chart key">
            <li className="inline-flex items-center gap-1"><span className="text-up" aria-hidden="true">▲</span>Buy (B)</li>
            <li className="inline-flex items-center gap-1"><span className="text-down" aria-hidden="true">▼</span>Sell (S)</li>
          </ul>
          {d.note && <p className="mt-2 text-xs text-gold">{d.note}</p>}

          {cur && (
            <section className="mt-3 rounded-lg border border-line p-3" aria-label="Chosen trade">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold"><StrategyDot id={cur.strategyId} />Trade {sel + 1} of {positions.length}{cur.tag ? `: ${cur.tag}` : ""}{cur.open && <span className="text-xs font-normal text-gold">still open at the end</span>}</p>
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => setSel(sel - 1)} disabled={sel <= 0} className="inline-flex h-9 items-center gap-1 rounded-lg border border-line px-2.5 text-xs text-muted enabled:hover:text-fg disabled:opacity-40"><Icon name="left" size={14} />Previous</button>
                  <button type="button" onClick={() => setSel(sel + 1)} disabled={sel >= positions.length - 1} className="inline-flex h-9 items-center gap-1 rounded-lg border border-line px-2.5 text-xs text-muted enabled:hover:text-fg disabled:opacity-40">Next<Icon name="right" size={14} /></button>
                </div>
              </div>
              <dl className="tnum mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-dim">Bought</dt><dd><span className="text-up">₹{px(cur.entryPrice)}</span> on {dateText(cur.entryDate)}</dd></div>
                <div><dt className="text-xs text-dim">Stop, targets</dt><dd><span className="text-down">{cur.initialStop != null ? `₹${px(cur.initialStop)}` : "none"}</span>{cur.target1 != null && <span className="text-up">, ₹{px(cur.target1)}{cur.target2 != null ? `, ₹${px(cur.target2)}` : ""}</span>}</dd></div>
                <div><dt className="text-xs text-dim">Result after costs</dt><dd className={`font-semibold ${tone(cur.netPnl)}`}>{fmt.signed(cur.netPnl, 0)} ({fmt.pct(cur.returnPct, 1)})</dd></div>
                <div><dt className="text-xs text-dim">Held</dt><dd>{cur.open ? "still open" : `${cur.daysHeld} trading days`}</dd></div>
              </dl>
              <div className="mt-2 text-sm">
                <div className="text-xs text-dim">Sold</div>
                {!cur.exits.length ? <p className="text-muted">Not sold by the end of the test.</p> : (
                  <ul className="tnum space-y-0.5">{cur.exits.map((x, k) => <li key={k}><span className="text-down">₹{px(x.price)}</span> on {dateText(x.date)}, {x.qty} shares, {exitWord(x.reason)}{exitWord(x.reason) === "exit rule" ? `: ${x.reason}` : ""} <span className={tone(x.netPnl)}>({fmt.signed(x.netPnl, 0)})</span></li>)}</ul>
                )}
              </div>
            </section>
          )}

          {positions.length > 1 && (
            <div className="-mx-4 mt-3 overflow-x-auto sm:-mx-5">
              <table className="narrow tnum w-full min-w-[520px] text-sm">
                <caption className="px-4 pb-1 text-left text-xs text-muted sm:px-5">All {positions.length} trades in {d.symbol}: tap one to show it</caption>
                <thead className="text-left text-xs text-muted"><tr>{["Bought", "Buy", "Sold", "Sell", "Result"].map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
                <tbody>{positions.map((p, k) => {
                  const lastX = p.exits[p.exits.length - 1];
                  return (
                    <tr key={p.positionId} className={`cursor-pointer border-t border-line ${k === sel ? "bg-gold/[0.06]" : "hover:bg-raised/50"}`} onClick={() => setSel(k)} aria-selected={k === sel}>
                      <td className="py-2 pl-4 pr-3 sm:pl-5"><button type="button" onClick={(e) => { e.stopPropagation(); setSel(k); }} className="text-left underline decoration-line underline-offset-2">{dateText(p.entryDate)}</button></td>
                      <td className="px-3 py-2 text-up">{px(p.entryPrice)}</td>
                      <td className="px-3 py-2 text-muted">{lastX ? dateText(lastX.date) : "open"}</td>
                      <td className="px-3 py-2 text-down">{lastX ? px(lastX.price) : "—"}</td>
                      <td className={`px-3 py-2 font-semibold ${tone(p.netPnl)}`}>{fmt.pct(p.returnPct, 1)}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
