import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { HOLDING, ORDER, rankOf, SHORT, STATUS_TEXT, StrategyDot, useLeaderboard, useScan, useStrategies } from "../lib/strategies";
import { AdminNote } from "../components/AdminNote";
import { ScanControl } from "../components/ScanControl";
import { useHourlyAlerts, type HourlyAlert } from "../components/HourlyAlerts";
import { Chip, Empty, PageTitle, Panel, fmt, tone } from "../components/ui";
import { liveText, useLive } from "../lib/live";
import type { BrokerStatus, LiveAlertRow, LiveBoard, Regime, ScanResult, SettingsResponse, Signal } from "../types";

export function Dashboard() {
  const scan = useScan();
  const res = scan.data?.result ?? null;
  const broker = useQuery({ queryKey: ["broker-status"], queryFn: () => api<BrokerStatus>("/broker/status") });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<SettingsResponse>("/engine/settings") });
  const board = useLeaderboard().data?.board ?? null;
  const live = useLive();
  const liveBoard = live.data ?? null;
  const fresh = res?.signals.filter((s) => s.fresh) ?? [];
  const count = (t: string) => fresh.filter((s) => s.type === t).length;
  const buys = fresh.filter((s) => s.type === "BUY").sort((a, b) => a.barsAgo - b.barsAgo || ORDER.indexOf(a.strategyId) - ORDER.indexOf(b.strategyId));
  const sells = fresh.filter((s) => s.type === "EXIT").sort((a, b) => a.barsAgo - b.barsAgo);
  const sellAlerts = fresh.filter((s) => s.type === "WATCH" && s.reason.startsWith("SELL alert"));
  const hourly = useHourlyAlerts(res?.finishedAt ?? null);

  return (
    <div>
      <PageTitle title="Dashboard">
        {res ? <>Scanned {fmt.when(res.finishedAt)} IST, with {res.liveAsOf ? <>today's live candles from {fmt.when(res.liveAsOf)} IST</> : <>signals from the close of {fmt.date(res.lastDate)}</>}. Buy at the next open with the stop and targets shown; place trades in your broker app.</> : "Log in to Kite, then scan to see alerts from the three strategies."}
      </PageTitle>
      <AdminNote />

      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_1fr_auto]">
        <MarketCard regime={res?.regime ?? null} />
        <div className="rounded-panel border border-line bg-panel px-4 py-3">
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <span className={`h-2.5 w-2.5 rounded-full ${broker.data?.connected ? "bg-up" : "bg-down"}`} aria-hidden="true" />
            {broker.data?.connected ? "Kite connected" : broker.data?.configured ? "Kite not connected" : "Kite not set up"}
          </p>
          <p className="mt-0.5 text-xs text-muted">{broker.data?.connected && broker.data.tokenExpiresAt ? `Valid until ${fmt.when(broker.data.tokenExpiresAt)} IST.` : <Link to="/settings" className="text-gold underline">Log in on the Settings page</Link>}</p>
        </div>
        <div className="rounded-panel border border-line bg-panel px-4 py-3"><ScanControl /></div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Buy alerts" value={res ? count("BUY") : "—"} to="/signals?type=BUY" className="text-up" />
        <Stat label="Sell alerts" value={res ? count("EXIT") : "—"} to="/signals?type=EXIT" className="text-down" />
        <Stat label="Watchlist" value={res ? count("WATCH") : "—"} to="/signals?type=WATCH" className="text-gold" />
        <Stat label="Open alert trades" value={res ? res.positions.length : "—"} />
        <Stat label="Portfolio places used" value={res ? `${res.exposure.openPositions} of ${res.exposure.maxOpenPositions}` : "—"} />
        <Stat label="Risk per trade" value={settings.data ? `${settings.data.settings.risk.riskPerTradePct}%` : "—"} />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted">
        <span>{liveBoard ? (liveBoard.marketOpen ? "Market open: live prices update every minute." : "Market closed: prices are the last traded price.") : live.error ? `Live prices unavailable: ${(live.error as Error).message}` : "Live prices load when the page opens."}</span>
        <button type="button" onClick={() => void live.refetch()} disabled={live.isFetching} className="rounded-md border border-line px-3 py-1.5 text-gold hover:border-gold disabled:opacity-50">{live.isFetching ? "Updating…" : "Refresh prices"}</button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <BuyAlertsByStrategy buys={buys} res={res} hourly={hourly.data?.alerts ?? null} hourlyLoading={hourly.isFetching} watch={count("WATCH")} live={liveBoard} />
        <SellAlertsByStrategy alerts={sellAlerts} res={res} hourly={hourly.data?.alerts ?? null} />
        <AlertList kind="EXIT" list={sells} res={res} watch={0} live={liveBoard} />
      </div>

      <div className="mt-4"><AlertTrades res={res} live={liveBoard} /></div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <StrategyOverview res={res} />
        <InvestNow res={res} />
        <TopRanked res={res} />
      </div>
      <div className="mt-4"><Positions res={res} /></div>
      {res && res.warnings.length > 0 && <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-dim">{res.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      {!board && <p className="mt-4 text-xs text-muted">The strategies are not ranked yet. <Link to="/backtest" className="text-gold underline">Rank them on real history</Link> to see which has held up best out of sample.</p>}
    </div>
  );
}

const when = (s: Signal) => (s.barsAgo === 0 ? "Today" : s.barsAgo === 1 ? "Yesterday" : fmt.date(s.date));

const DAILY_BUY_STRATEGIES = ["mfm-original", "mfm-improved", "swing-improved", "ema-daily-9-21"];
const STRATEGY_TITLE: Record<string, string> = { "mfm-original": "1. Multi-factor momentum (original)", "mfm-improved": "2. Multi-factor momentum (improved)", "swing-improved": "3. EMA 20/50 crossover (daily)", "ema-daily-9-21": "4. EMA 9/21 crossover (daily)" };

/** Sell alerts (bearish crosses) from the last scan, one section per strategy, plus the 1-hour cross. Alerts only. */
function SellAlertsByStrategy({ alerts, res, hourly }: { alerts: Signal[]; res: ScanResult | null; hourly: HourlyAlert[] | null }) {
  if (!res) return null;
  const hourlySells = (hourly ?? []).filter((a) => a.alert === "SELL");
  return (
    <Panel title="Sell alerts (EMA crosses)" aside={<Link to="/signals?type=WATCH" className="text-gold underline">Details</Link>}>
      <div className="space-y-4">
        {DAILY_BUY_STRATEGIES.map((id) => {
          const list = alerts.filter((s) => s.strategyId === id);
          return (
            <section key={id}>
              <h3 className="mb-1 text-xs font-semibold uppercase text-muted">{STRATEGY_TITLE[id]}</h3>
              {!list.length ? <p className="text-xs text-muted">No sell alert from the last scan.</p> : (
                <ul className="divide-y divide-line">
                  {list.map((s) => (
                    <li key={s.key} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="font-semibold">{s.symbol}</span>
                      <span className="text-right text-xs text-down">{s.reason.replace(/^SELL alert: /, "")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase text-muted">5. EMA 9/21 crossover (1-hour, alert only)</h3>
          {!hourly ? <p className="text-xs text-muted">Scan to check the 1-hour cross.</p>
            : !hourlySells.length ? <p className="text-xs text-muted">No 1-hour sell cross on the latest or previous candle.</p>
            : (
              <ul className="divide-y divide-line">
                {hourlySells.map((a) => (
                  <li key={a.symbol} className="flex items-center justify-between py-2 text-sm">
                    <span className="font-semibold">{a.symbol}</span>
                    <span className="text-xs text-down">SELL alert, {a.ago === 0 ? "latest candle" : "previous candle"}</span>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </Panel>
  );
}

/** Buy alerts from the last scan, one section per strategy, so each strategy's result is visible on its own. */
function BuyAlertsByStrategy({ buys, res, hourly, hourlyLoading, watch, live }: { buys: Signal[]; res: ScanResult | null; hourly: HourlyAlert[] | null; hourlyLoading: boolean; watch: number; live: LiveBoard | null }) {
  return (
    <Panel title="Buy alerts" aside={res && <Link to="/signals?type=BUY" className="text-gold underline">Details</Link>}>
      {!res ? <Empty>No scan yet.</Empty> : (
        <div className="space-y-4">
          {DAILY_BUY_STRATEGIES.map((id) => {
            const list = buys.filter((s) => s.strategyId === id);
            return (
              <section key={id}>
                <h3 className="mb-1 text-xs font-semibold uppercase text-muted">{STRATEGY_TITLE[id]}</h3>
                {!list.length ? <p className="text-xs text-muted">No buy alert from the last scan.</p> : (
                  <ul className="-mx-4 divide-y divide-line sm:-mx-5">
                    {list.map((s) => (
                      <li key={s.key} className="px-4 py-2.5 sm:px-5">
                        <div className="flex items-baseline justify-between gap-3">
                          <Link to={`/charts?symbol=${s.symbol}&strategy=${s.strategyId}`} className="min-w-0 hover:text-gold"><span className="font-semibold">{s.symbol}</span></Link>
                          <span className="shrink-0 text-[11px] text-dim">{when(s)}</span>
                        </div>
                        <dl className="tnum mt-1 grid grid-cols-4 gap-2 text-xs">
                          <div><dt className="text-dim">Buy near</dt><dd>₹{fmt.inr(s.levels?.entry)}</dd></div>
                          <div><dt className="text-dim">Stop</dt><dd className="text-down">₹{fmt.inr(s.levels?.stop)}</dd></div>
                          <div><dt className="text-dim">Target</dt><dd className="text-up">{s.levels?.target1 != null ? `₹${fmt.inr(s.levels.target1)}` : "Trailing"}</dd></div>
                          <div><dt className="text-dim">Qty</dt><dd className="font-semibold">{s.sizing ? s.sizing.qty.toLocaleString("en-IN") : "—"}</dd></div>
                        </dl>
                        {live?.alerts[s.key] && <LiveLine row={live.alerts[s.key]} marketOpen={live.marketOpen} />}
                        {s.note && <p className="mt-1 text-[11px] text-gold">{s.note}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
          <section>
            <h3 className="mb-1 text-xs font-semibold uppercase text-muted">5. EMA 9/21 crossover (1-hour, alert only)</h3>
            {hourlyLoading && !hourly ? <p className="text-xs text-muted">Checking the 1-hour cross…</p>
              : !hourly ? <p className="text-xs text-muted">Scan to check the 1-hour cross.</p>
              : !hourly.filter((a) => a.alert === "BUY").length ? <p className="text-xs text-muted">No 1-hour buy cross on the latest or previous candle.</p>
              : (
                <ul className="divide-y divide-line">
                  {hourly.filter((a) => a.alert === "BUY").map((a) => (
                    <li key={a.symbol} className="flex items-center justify-between py-2 text-sm">
                      <span className="font-semibold">{a.symbol}</span>
                      <span className="text-xs text-gold">BUY alert · {a.ago === 0 ? "latest candle" : "previous candle"}</span>
                    </li>
                  ))}
                </ul>
              )}
          </section>
          {watch > 0 && <p className="text-xs text-muted"><Link to="/signals?type=WATCH" className="text-gold underline">{watch} watch alerts</Link> from the last scan.</p>}
        </div>
      )}
    </Panel>
  );
}

/** Every fresh buy or sell alert, one line each, newest first. */
function AlertList({ kind, list, res, watch, live }: { kind: "BUY" | "EXIT"; list: Signal[]; res: ScanResult | null; watch: number; live: LiveBoard | null }) {
  const buy = kind === "BUY";
  return (
    <Panel title={buy ? "Buy alerts" : "Sell alerts"} aside={res && <Link to={`/signals?type=${kind}`} className="text-gold underline">Details</Link>}>
      {!res ? <Empty>No scan yet.</Empty> : !list.length ? (
        <Empty>{buy ? <>No new buy alerts from the last scan. {watch > 0 && <Link to="/signals?type=WATCH" className="text-gold underline">{watch} stocks are close and on the watchlist.</Link>}</> : "Nothing to sell: no stop, target or exit rule was hit."}</Empty>
      ) : (
        <ul className="-mx-4 divide-y divide-line sm:-mx-5">
          {list.map((s) => (
            <li key={s.key} className="px-4 py-2.5 sm:px-5">
              <div className="flex items-baseline justify-between gap-3">
                <Link to={`/charts?symbol=${s.symbol}&strategy=${s.strategyId}`} className="min-w-0 hover:text-gold">
                  <span className="font-semibold">{s.symbol}</span>
                  <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted"><StrategyDot id={s.strategyId} />{SHORT[s.strategyId] ?? s.strategyName}{s.tag && s.strategyId !== "swing-improved" ? `, ${s.tag}` : ""}</span>
                </Link>
                <span className="shrink-0 text-[11px] text-dim">{when(s)}</span>
              </div>
              {buy ? (
                <dl className="tnum mt-1 grid grid-cols-4 gap-2 text-xs">
                  <div><dt className="text-dim">Buy near</dt><dd>₹{fmt.inr(s.levels?.entry)}</dd></div>
                  <div><dt className="text-dim">Stop</dt><dd className="text-down">₹{fmt.inr(s.levels?.stop)}</dd></div>
                  <div><dt className="text-dim">Target</dt><dd className="text-up">{s.levels?.target1 != null ? `₹${fmt.inr(s.levels.target1)}` : "Trailing"}</dd></div>
                  <div><dt className="text-dim">Qty</dt><dd className="font-semibold">{s.sizing ? s.sizing.qty.toLocaleString("en-IN") : "—"}</dd></div>
                </dl>
              ) : (
                <div className="mt-1 text-xs">
                  <p><span className="font-semibold text-down">Sell{s.remainingQty ? ` ${s.remainingQty.toLocaleString("en-IN")}` : ""} at the next open</span><span className="tnum text-muted">, last close ₹{fmt.inr(s.close)}</span></p>
                  <p className="text-muted">{s.reason.charAt(0).toUpperCase() + s.reason.slice(1)}.</p>
                </div>
              )}
              {buy && live?.alerts[s.key] && <LiveLine row={live.alerts[s.key]} marketOpen={live.marketOpen} />}
              {buy && s.note && <p className="mt-1 text-[11px] text-gold">{s.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const TEXT = { up: "text-up", down: "text-down", gold: "text-gold" } as const;

/** The live price of a buy alert or open trade, and what it means against the scan's levels. */
function LiveLine({ row, marketOpen }: { row: LiveAlertRow; marketOpen: boolean }) {
  const t = row.alert ? liveText(row.alert, row.kind) : null;
  return (
    <p className="mt-1.5 text-xs">
      <span className="tnum font-semibold">₹{fmt.inr(row.last)}</span>{" "}
      <span className={`tnum ${tone(row.changePct)}`}>{fmt.pct(row.changePct)}</span>{" "}
      <span className="text-dim">{marketOpen ? "live" : "last price"}</span>
      {t && <span className={`ml-2 font-semibold ${TEXT[t.tone]}`}>{t.text}</span>}
    </p>
  );
}

/** Trades the alerts opened and that are still running, with today's stop and live price. */
function AlertTrades({ res, live }: { res: ScanResult | null; live: LiveBoard | null }) {
  const rows = [...(res?.positions ?? [])].sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  return (
    <Panel title="Open trades from alerts" aside={res && `${rows.length} open`}>
      <p className="mb-3 text-xs text-muted">Every buy alert of the last year that has not been sold yet, as if you took each one. The stop shown is today's: it moves up to break-even after target 1 and then trails. Sell when a sell alert appears.</p>
      {!res ? <Empty>No scan yet.</Empty> : !rows.length ? <Empty>No open trades.</Empty> : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="narrow tnum w-full min-w-[680px] text-sm">
            <thead className="text-left text-xs text-muted"><tr>{["Stock", "Strategy", "Bought", "Entry", "Close", "Live", "Gain", "Stop now", "Target"].map((h) => <th key={h} className="px-3 pb-2 font-medium first:pl-4 sm:first:pl-5">{h}</th>)}</tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={`${p.strategyId}-${p.symbol}`} className="border-t border-line">
                <td className="py-2 pl-4 pr-3 font-semibold sm:pl-5"><Link to={`/charts?symbol=${p.symbol}&strategy=${p.strategyId}`} className="hover:text-gold">{p.symbol}</Link></td>
                <td className="whitespace-nowrap px-3 py-2"><span className="inline-flex items-center gap-1.5 text-muted"><StrategyDot id={p.strategyId} />{SHORT[p.strategyId] ?? p.strategyName}</span></td>
                <td className="whitespace-nowrap px-3 py-2 text-muted">{fmt.date(p.entryDate)}, {p.daysHeld}d</td>
                <td className="px-3 py-2">{fmt.inr(p.entry)}</td>
                <td className="px-3 py-2">{fmt.inr(p.close)}</td>
                <td className="px-3 py-2">
                  {live?.prices[p.symbol] ? <span className="font-semibold">{fmt.inr(live.prices[p.symbol].last)}</span> : <span className="text-muted">—</span>}
                  {live?.alerts[`pos:${p.strategyId}|${p.symbol}`]?.alert && <span className={`mt-0.5 block text-[11px] font-semibold ${TEXT[liveText(live.alerts[`pos:${p.strategyId}|${p.symbol}`].alert!, "POSITION").tone]}`}>{liveText(live.alerts[`pos:${p.strategyId}|${p.symbol}`].alert!, "POSITION").text}</span>}
                </td>
                <td className={`px-3 py-2 font-semibold ${tone(p.pnlPct)}`}>{fmt.pct(p.pnlPct, 1)}</td>
                <td className="px-3 py-2 text-down">{fmt.inr(p.stop)}</td>
                <td className="px-3 py-2 text-up">{p.target1 != null ? fmt.inr(p.target1) : <span className="text-muted">Trailing</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/** Fresh buy alerts ranked by score: as many as the places allow, with the capital split equally between them. */
function InvestNow({ res }: { res: ScanResult | null }) {
  const [capital, setCapital] = useState(() => Number(localStorage.getItem("invest-capital")) || 100000);
  const save = (v: number) => { setCapital(v); localStorage.setItem("invest-capital", String(v)); };
  const places = Math.max(1, res?.exposure.maxOpenPositions ?? 5);
  const ranked = (res?.signals ?? []).filter((s) => s.fresh && s.type === "BUY" && s.close > 0).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
  const picks = ranked.slice(0, places);
  const each = picks.length ? capital / picks.length : 0;
  const shares = picks.map((s) => Math.floor(each / s.close));
  const spent = picks.reduce((sum, s, k) => sum + shares[k] * s.close, 0);
  return (
    <Panel title="Invest now" aside={<span className="text-xs text-muted">Rule-based, not advice</span>}>
      <label className="flex flex-wrap items-center gap-2 text-sm">Capital ₹
        <input type="number" min={0} step={1000} value={capital} onChange={(e) => save(Math.max(0, Number(e.target.value) || 0))} className="tnum w-36 rounded-md border border-line bg-transparent px-2 py-1" aria-label="Capital in rupees" />
      </label>
      {!res ? <Empty>Run a scan to see the buy alerts.</Empty> : !picks.length ? <Empty>No fresh buy alerts from the last scan, so nothing to invest in right now.</Empty> : (
        <>
          <p className="mt-2 text-xs text-muted">The top {picks.length} fresh buy alerts by score ({places} places allowed), with the capital split equally. Shares are whole, at the last scan's close. A score or a backtest does not guarantee a result.</p>
          <ul className="mt-2 divide-y divide-line text-sm">
            {picks.map((s, k) => (
              <li key={s.key} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                <span><span className="font-semibold">{s.symbol}</span> <span className="text-xs text-muted">{SHORT[s.strategyId] ?? s.strategyId}</span></span>
                <span className="tnum">{shares[k].toLocaleString("en-IN")} sh at ₹{fmt.inr(s.close, 2)} = ₹{fmt.inr(shares[k] * s.close, 0)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-dim">₹{fmt.inr(capital - spent, 0)} left over after whole shares.</p>
        </>
      )}
    </Panel>
  );
}

function Stat({ label, value, to, className = "" }: { label: string; value: React.ReactNode; to?: string; className?: string }) {
  const body = <><div className="text-xs text-muted">{label}</div><div className={`tnum wide mt-0.5 text-2xl font-bold ${className}`}>{value}</div></>;
  return to ? <Link to={to} className="rounded-panel border border-line bg-panel px-4 py-3 hover:border-gold/40">{body}</Link> : <div className="rounded-panel border border-line bg-panel px-4 py-3">{body}</div>;
}

export function MarketCard({ regime: r }: { regime: Regime | null }) {
  if (!r) return <div className="rounded-panel border border-line bg-panel px-4 py-3 text-sm text-muted">Market status appears after the first scan.</div>;
  const up = r.aboveMa;
  const sizing = !r.filterEnabled ? "The market filter is off: normal sizing." : up ? "Uptrend: new positions at full size." : r.multiplier === 0 ? "Weak market: no new positions until NIFTY 50 is back above its average." : `Weak market: new positions at ${Math.round(r.multiplier * 100)}% size. Holdings are not sold because of this.`;
  return (
    <div className="rounded-panel border border-line bg-panel px-4 py-3">
      <p className="text-[15px]">
        NIFTY 50 <span className="tnum font-semibold">{fmt.inr(r.close)}</span> <span className={`tnum ${tone(r.changePct)}`}>{fmt.pct(r.changePct)}</span>{" "}
        is <span className={up ? "font-semibold text-up" : "font-semibold text-down"}>{up ? "above" : "below"} its {r.maPeriod}-day SMA</span>
        {r.ma != null && <span className="tnum text-muted"> ({fmt.inr(r.ma)})</span>}.
      </p>
      <p className="mt-0.5 text-xs text-muted">{sizing}</p>
    </div>
  );
}

function StrategyOverview({ res }: { res: ScanResult | null }) {
  const strategies = useStrategies();
  const board = useLeaderboard().data?.board ?? null;
  const items = [...(strategies.data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  return (
    <Panel title="Strategies" aside={<Link to="/backtest" className="text-gold underline">Backtest</Link>}>
      <ul className="-mx-4 divide-y divide-line sm:-mx-5">
        {items.map((s) => {
          const sig = res?.signals.filter((x) => x.fresh && x.strategyId === s.id) ?? [];
          const ex = res?.exposure.byStrategy.find((x) => x.strategyId === s.id);
          const r = rankOf(board, s.id);
          const oos = r?.outOfSample;
          return (
            <li key={s.id} className="px-4 py-3 sm:px-5">
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2 font-semibold"><StrategyDot id={s.id} size={9} /><span className="truncate">{s.number}. {s.name}</span></span>
                {s.enabled ? <Chip tone="line">{s.capitalPct}% of capital</Chip> : <Chip tone="muted">Off</Chip>}
              </div>
              <div className="mt-1 text-xs text-muted">Holds {HOLDING[s.id]}.{ex ? ` Portfolio: ${ex.positions} of ${ex.places} places, ${fmt.n(ex.pct, 0)}% invested.` : ""}</div>
              {s.enabled && res && (
                <div className="tnum mt-1.5 flex flex-wrap gap-3 text-xs">
                  <span className="text-up">{sig.filter((x) => x.type === "BUY").length} buy</span>
                  <span className="text-down">{sig.filter((x) => x.type === "EXIT").length} exit</span>
                  <span className="text-gold">{sig.filter((x) => x.type === "WATCH").length} watch</span>
                </div>
              )}
              {r && (
                <div className="tnum mt-1.5 text-xs text-muted">
                  {r.rank ? <>Rank {r.rank}{r.status === "top" ? " (top)" : ""}: out-of-sample Sharpe {fmt.n(oos?.sharpe)}, yearly {fmt.pct(oos?.cagrPct, 1)}, worst fall {fmt.pct(oos ? -oos.maxDrawdownPct : null, 1)}</> : `${STATUS_TEXT[r.status]}. ${r.why}`}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function Positions({ res }: { res: ScanResult | null }) {
  const ex = res?.exposure;
  return (
    <Panel title="Portfolio within your limits" aside={ex && `₹${fmt.inr(ex.equity, 0)} value, ₹${fmt.inr(ex.cash, 0)} cash`}>
      <p className="mb-3 text-xs text-muted">What you would hold with your capital and limits ({ex?.maxOpenPositions ?? "—"} places, shared between the strategies by capital). Alerts above are never hidden by these limits; a buy alert only gets a note when its places are full.</p>
      {!res ? <Empty>No scan yet.</Empty> : !res.portfolioPositions.length ? <Empty>No open positions.</Empty> : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="narrow tnum w-full min-w-[620px] text-sm">
            <thead className="text-left text-xs text-muted"><tr>{["Stock", "Strategy", "Qty", "Entry", "Close", "Gain", "Stop", "Value"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
            <tbody>{[...res.portfolioPositions].sort((a, b) => b.value - a.value).map((p) => (
              <tr key={`${p.strategyId}-${p.symbol}`} className="border-t border-line">
                <td className="px-4 py-2 font-semibold sm:px-5"><Link to={`/charts?symbol=${p.symbol}&strategy=${p.strategyId}`} className="hover:text-gold">{p.symbol}</Link></td>
                <td className="whitespace-nowrap px-4 py-2 sm:px-5"><span className="inline-flex items-center gap-1.5 text-muted"><StrategyDot id={p.strategyId} />{p.strategyName}</span></td>
                <td className="px-4 py-2 sm:px-5">{p.qty.toLocaleString("en-IN")}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(p.entry)}</td>
                <td className="px-4 py-2 sm:px-5">{fmt.inr(p.close)}</td>
                <td className={`px-4 py-2 font-semibold sm:px-5 ${tone(p.pnlPct)}`}>{fmt.pct(p.pnlPct, 1)}</td>
                <td className="px-4 py-2 text-down sm:px-5">{fmt.inr(p.stop)}</td>
                <td className="px-4 py-2 sm:px-5">₹{fmt.inr(p.value, 0)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {ex && ex.bySector.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-xs text-muted">Sector exposure (limit applies per sector)</div>
          <ul className="space-y-1.5">
            {ex.bySector.slice(0, 6).map((x) => (
              <li key={x.sector} className="grid grid-cols-[minmax(0,10rem)_1fr_3.5rem] items-center gap-3 text-xs">
                <span className="truncate text-muted">{x.sector}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-ink"><span className="block h-full bg-gold/70" style={{ width: `${Math.min(100, x.pct * 4)}%` }} /></span>
                <span className="tnum text-right">{fmt.n(x.pct, 1)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function TopRanked({ res }: { res: ScanResult | null }) {
  return (
    <Panel title="Top-ranked stocks" aside={res && `Momentum score, ${res.rankingTotal} eligible`}>
      {!res ? <Empty>No scan yet.</Empty> : !res.ranking.length ? <Empty>No stock passes the momentum filters today.</Empty> : (
        <ol className="space-y-1.5">
          {res.ranking.slice(0, 10).map((r) => (
            <li key={r.symbol} className="grid grid-cols-[1.75rem_1fr_auto] items-baseline gap-2 border-b border-line/60 pb-1.5 text-sm">
              <span className="tnum text-dim">{r.rank}</span>
              <span className="min-w-0"><Link to={`/stocks?symbol=${r.symbol}`} className="font-semibold hover:text-gold">{r.symbol}</Link><span className="block truncate text-xs text-dim">{r.sector}</span></span>
              <span className="tnum text-xs"><span className="font-semibold">{fmt.n(r.score, 0)}</span> <span className={tone(r.rsNifty)}>{fmt.pct(r.rsNifty != null ? r.rsNifty * 100 : null, 0)} vs NIFTY</span></span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
