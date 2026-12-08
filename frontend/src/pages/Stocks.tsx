import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { ErrorLine } from "../components/AdminNote";
import { Chip, Empty, Figure, PageTitle, Panel, Seg, Select, fmt, tone } from "../components/ui";
import { Icon } from "../components/Icon";
import { SymbolSearch } from "../components/SymbolSearch";
import type { Group, ScanResponse, StockReport, StockRow } from "../types";

export function Stocks() {
  const [params, setParams] = useSearchParams();
  const symbol = params.get("symbol")?.toUpperCase() ?? null;
  return (
    <div>
      <PageTitle title="Stocks">A report for any NSE stock, and the strongest long-term trends from the last scan.</PageTitle>
      <div className="mb-4"><SymbolSearch current={symbol ?? undefined} onPick={(s) => setParams({ symbol: s })} /></div>
      {symbol && <Report symbol={symbol} />}
      <LongTermList />
    </div>
  );
}

const rsiOk = (r: number | null) => r != null && r >= 50 && r <= 75;

const Check = ({ pass, label }: { pass: boolean | null; label: string }) => (
  <li className="flex items-start gap-2 text-sm">
    <span className={`mt-0.5 shrink-0 ${pass == null ? "text-dim" : pass ? "text-up" : "text-down"}`}>{pass == null ? "–" : <Icon name={pass ? "check" : "x"} size={16} />}</span>
    <span className={pass == null ? "text-dim" : ""}>{label}</span>
  </li>
);

function Report({ symbol }: { symbol: string }) {
  const q = useQuery({ queryKey: ["stock", symbol], queryFn: () => api<StockReport>(`/engine/stock/${encodeURIComponent(symbol)}`), retry: false, staleTime: 5 * 60_000 });
  const r = q.data, t = r?.technical, lt = r?.longTerm, f = r?.fundamentals;
  return (
    <Panel className="mb-4"
      title={<span className="flex flex-wrap items-baseline gap-x-3"><span className="wide text-xl font-bold tracking-tight">{symbol}</span>{t && <span className="tnum text-sm font-normal">{fmt.inr(t.close)} <span className={tone(t.changePct)}>{fmt.pct(t.changePct)}</span></span>}</span>}
      aside={r && <span className="flex flex-wrap gap-2">{r.sector && <span>{r.sector}</span>}<span>Close of {fmt.date(r.date)}</span><Link to={`/charts?symbol=${symbol}`} className="text-gold underline">Chart</Link></span>}>
      {q.isLoading ? <p className="py-10 text-sm text-muted">Loading {symbol}…</p> : <ErrorLine error={q.error} />}
      {r && (
        <div className="flex flex-col gap-6">
          {(r.signals.length > 0 || r.holdings.length > 0 || r.inPicks.length > 0) ? (
            <div className="flex flex-col gap-2">
              {r.signals.map((s, k) => (
                <p key={k} className="flex flex-wrap items-center gap-2 text-sm"><Chip tone={s.action === "BUY" ? "buy" : "sell"}>{s.action === "BUY" ? "Buy" : "Sell"}</Chip><span className="font-semibold">{s.strategyName}</span><span className="text-muted">{fmt.date(s.date)}: {s.reason}</span></p>
              ))}
              {r.holdings.map((h, k) => (
                <p key={`h${k}`} className="text-sm"><Chip tone="line">Holding</Chip> <span className="font-semibold">{h.strategyName}</span> <span className="tnum text-muted">since {fmt.date(h.entryDate)} at {fmt.inr(h.entry)}, <span className={tone(h.pnlPct)}>{fmt.pct(h.pnlPct, 1)}</span>, stop {fmt.inr(h.stop)}</span></p>
              ))}
              {r.inPicks.length > 0 && <p className="text-sm"><Chip tone="gold">In monthly list</Chip> <span className="text-muted">{r.inPicks.join(", ")}</span></p>}
            </div>
          ) : <p className="text-sm text-muted">{r.scannedAt ? "No strategy has a signal or open trade in this stock as of the last scan." : "Run a scan on the Signals page to see what each strategy says about this stock."}</p>}

          <div className="grid gap-6 lg:grid-cols-3">
            <section>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">Daily trend {t && <span className="tnum font-normal text-muted">{t.score} of {t.max}, {t.label.toLowerCase()}</span>}</h3>
              {!t ? <p className="text-sm text-muted">Not enough history.</p> : (
                <>
                  <ul className="space-y-1.5">{t.checks.map((c) => <Check key={c.label} {...c} />)}</ul>
                  <div className="mt-3 grid grid-cols-3 gap-3">
                    <Figure label="RSI 14" value={fmt.n(t.rsi14, 1)} /><Figure label="ADX 14" value={fmt.n(t.adx14, 1)} /><Figure label="Daily range" value={t.atrPct != null ? `${t.atrPct.toFixed(1)}%` : "—"} />
                    <Figure label="52-week high" value={fmt.inr(t.high52)} /><Figure label="52-week low" value={fmt.inr(t.low52)} /><Figure label="From high" value={fmt.pct(t.fromHigh52Pct, 1)} className={tone(t.fromHigh52Pct)} />
                  </div>
                </>
              )}
            </section>
            <section>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">Weekly trend, for long-term holding {lt && <span className="tnum font-normal text-muted">{lt.techScore} of {lt.max}</span>}</h3>
              {!lt ? <p className="text-sm text-muted">Needs about a year of weekly candles.</p> : (
                <ul className="space-y-1.5">
                  <Check pass={lt.weeklyUptrend} label="Weekly EMA 9 above EMA 21, with the close above both" />
                  <Check pass={lt.weeklyMacdUp} label="Weekly MACD above its signal line" />
                  <Check pass={rsiOk(lt.weeklyRsi)} label={`Weekly RSI between 50 and 75 (now ${fmt.n(lt.weeklyRsi, 0)})`} />
                  <Check pass={lt.techScore - [lt.weeklyUptrend, lt.weeklyMacdUp, rsiOk(lt.weeklyRsi), lt.weeklySupertrendUp].filter(Boolean).length > 0} label={`Weekly ADX over 20 with buyers leading (now ${fmt.n(lt.weeklyAdx, 0)})`} />
                  <Check pass={lt.weeklySupertrendUp} label="Weekly Supertrend is up" />
                </ul>
              )}
            </section>
            <section>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">Fundamentals {f && <span className="tnum font-normal text-muted">{f.known >= 4 ? `${f.score} of ${f.max}` : f.label}</span>}</h3>
              {!f ? <p className="text-sm text-muted">No fundamentals for {symbol}. Add your fundamentals file in Settings to score sales growth, profit, debt and valuation.</p> : (
                <>
                  <ul className="space-y-1.5">{f.checks.map((c) => <Check key={c.label} {...c} />)}</ul>
                  {f.asOf != null && <p className="mt-2 text-xs text-dim">From your file, figures known by {new Date(f.asOf * 86_400_000).toISOString().slice(0, 10)}.</p>}
                </>
              )}
            </section>
          </div>
        </div>
      )}
    </Panel>
  );
}

type Sort = "long" | "daily" | "fund";

function LongTermList() {
  const q = useQuery({ queryKey: ["scan"], queryFn: () => api<ScanResponse>("/engine/scan") });
  const [sort, setSort] = useState<Sort>("long");
  const [group, setGroup] = useState<"all" | Group>("all");
  const [n, setN] = useState(30);
  const rows = useMemo(() => {
    const key = (s: StockRow) => sort === "long" ? (s.long?.techScore ?? -1) * 10 + (s.tech?.score ?? 0) : sort === "daily" ? (s.tech?.score ?? -1) * 10 + (s.long?.techScore ?? 0) : (s.fund && s.fund.known >= 4 ? s.fund.score : -1) * 10 + (s.long?.techScore ?? 0);
    return (q.data?.result?.stocks ?? []).filter((s) => group === "all" || s.group === group).sort((a, b) => key(b) - key(a) || a.symbol.localeCompare(b.symbol));
  }, [q.data, sort, group]);
  const res = q.data?.result;
  return (
    <Panel title="Strongest trends" aside={res ? `${res.stocks.length} stocks from the scan of ${fmt.date(res.lastDate)}` : undefined}>
      <p className="mb-3 max-w-3xl text-sm text-muted">For long-term investing, look for stocks that pass all five weekly checks and, once you add your file, good fundamentals. Past returns are not used to rank.</p>
      <div className="mb-3 flex flex-wrap gap-3">
        <Seg<Sort> label="Sort by" value={sort} onChange={setSort} options={[{ value: "long", label: "Weekly trend" }, { value: "daily", label: "Daily trend" }, { value: "fund", label: "Fundamentals" }]} />
        <Select label="Stocks" value={group} onChange={(v) => setGroup(v as "all" | Group)}>
          <option value="all">All stocks</option><option value="large">Large cap</option><option value="mid">Mid cap</option><option value="small">Small cap</option>
        </Select>
      </div>
      {!res ? <Empty>Run a scan on the Signals page to fill this list.</Empty> : (
        <>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="narrow tnum w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs text-muted"><tr>{["Stock", "Close", "Day", "Weekly", "Daily", "Fundamentals", "Sector"].map((h) => <th key={h} className="px-4 pb-2 font-medium sm:px-5">{h}</th>)}</tr></thead>
              <tbody>{rows.slice(0, n).map((s) => (
                <tr key={s.symbol} className="border-t border-line">
                  <td className="px-4 py-2 font-semibold sm:px-5"><Link to={`/stocks?symbol=${s.symbol}`} className="hover:text-gold">{s.symbol}</Link></td>
                  <td className="px-4 py-2 sm:px-5">{fmt.inr(s.close)}</td>
                  <td className={`px-4 py-2 sm:px-5 ${tone(s.changePct)}`}>{fmt.pct(s.changePct, 1)}</td>
                  <td className="px-4 py-2 sm:px-5"><Score v={s.long?.techScore} max={s.long?.max ?? 5} /></td>
                  <td className="px-4 py-2 sm:px-5"><Score v={s.tech?.score} max={s.tech?.max ?? 6} /></td>
                  <td className="px-4 py-2 sm:px-5">{s.fund && s.fund.known >= 4 ? <Score v={s.fund.score} max={s.fund.max} /> : <span className="text-dim">—</span>}</td>
                  <td className="max-w-[10rem] truncate px-4 py-2 text-muted sm:px-5">{s.sector ?? ""}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {rows.length > n && <button type="button" onClick={() => setN(n + 50)} className="mt-3 text-sm text-muted underline hover:text-fg">Show more ({rows.length - n} left)</button>}
        </>
      )}
      <ErrorLine error={q.error} />
    </Panel>
  );
}

/** A score as filled pips: 4 of 5 reads at a glance. */
function Score({ v, max }: { v: number | undefined; max: number }) {
  if (v == null) return <span className="text-dim">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5" aria-label={`${v} of ${max}`}>
      <span className="flex gap-0.5" aria-hidden="true">{Array.from({ length: max }, (_, k) => <span key={k} className={`h-2.5 w-1.5 rounded-sm ${k < v ? (v / max >= 0.8 ? "bg-up" : "bg-gold") : "bg-line"}`} />)}</span>
      <span className="text-xs text-muted">{v}</span>
    </span>
  );
}
