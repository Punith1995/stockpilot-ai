import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { rememberSettings } from "../lib/settings-sync";
import { useAdminToken, ErrorLine } from "./AdminNote";
import { Button } from "./ui";
import type { ParamValue, Strategy } from "../types";

const WORDS: Record<string, string> = {
  portfolioSize: "Stocks held", retainRank: "Keep while ranked within", rebalanceBandPct: "Rebalance band %", skipDays: "Recent days left out", shortDays: "Short momentum days",
  longDays: "Long momentum days", volDays: "Volatility days", rsDays: "Relative strength days", trendRule: "Trend rule", ma200RisingDays: "200-day SMA rising over (days)",
  minTradedValueCr: "Min traded value (₹ cr a day)", w6: "Weight: 6-month momentum", w12: "Weight: 12-month momentum", wRs: "Weight: relative strength", wVolAdj: "Weight: volatility-adjusted",
  wTrend: "Weight: trend strength", wQuality: "Weight: fundamentals", useFundamentals: "Use fundamentals (point-in-time file)", minFundScore: "Min fundamental score (of 7)",
  exitBelowSma50: "Exit on a close below the 50-day SMA", exitOnNegativeMomentum: "Exit when momentum turns negative", trailingStopPct: "Trailing stop % (0 = off)",
  nearHighPct: "Within % of the 52-week high", rsMin: "RS percentile at least", breakoutDays: "Breakout days", volMult: "Volume × average", volAvgDays: "Volume average days",
  useAdx: "Confirm: ADX(14) above", adxMin: "ADX minimum", useRsi: "Confirm: RSI(14) range", rsiMin: "RSI minimum", rsiMax: "RSI maximum", useMacd: "Confirm: MACD histogram positive",
  useSectorRs: "Confirm: stronger than its sector", stopAtr: "Stop (× ATR)", maxStopPct: "Max stop distance %", stopPolicy: "When the stop is too wide", exitMa: "Exit below SMA (days)",
  exitOnTrendBreak: "Exit when the trend breaks", trailAtr: "Trailing stop (× ATR, 0 = off)", maxHoldDays: "Max holding days (0 = none)", watchWithinPct: "Watch within % of the breakout",
  entryMethod: "Entry method", weeklyEma: "Weekly EMA", ema50RisingDays: "50 EMA rising over (days)", pullbackEma: "Pullback to", tolMode: "Pullback tolerance in", tolAtr: "Tolerance (× ATR)",
  tolPct: "Tolerance %", pullbackBars: "Touch within (candles)", swingLowBars: "Swing low lookback (candles)", maxRiskPct: "Max risk %", target1R: "Target 1 (R)", target2R: "Target 2 (R)", partialFraction: "Sold at target 1 (fraction)",
};
const CHOICE_WORDS: Record<string, string> = {
  sma50AboveSma200: "50-day SMA above 200-day", priceAboveBoth: "Price above both SMAs", reject: "Reject the trade", cap: "Cap the stop",
  both: "Crossover and pullback", crossover: "Crossover only", pullback: "Pullback only", ema20: "20 EMA", ema21: "21 EMA", atr: "ATR", pct: "Percent",
};
export const label = (k: string) => WORDS[k] ?? k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

function Input({ name, value, def, choices, onChange }: { name: string; value: ParamValue; def: ParamValue; choices?: string[]; onChange: (v: ParamValue) => void }) {
  const cls = "mt-1 block w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-fg";
  const hint = value !== def ? <span className="text-gold"> (default {typeof def === "string" ? CHOICE_WORDS[def] ?? def : String(def)})</span> : null;
  if (typeof def === "boolean") return <label className="flex items-center gap-2 self-end py-2 text-sm"><input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} className="accent-[#F2B84B]" />{label(name)}{hint}</label>;
  return (
    <label className="text-xs text-muted">{label(name)}{hint}
      {choices?.length ? (
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} className={cls}>{choices.map((c) => <option key={c} value={c}>{CHOICE_WORDS[c] ?? c}</option>)}</select>
      ) : typeof def === "number" ? (
        <input type="number" inputMode="decimal" step="any" value={String(value)} onChange={(e) => onChange(e.target.value === "" ? def : Number(e.target.value))} className={`tnum ${cls}`} />
      ) : (
        <input value={String(value)} onChange={(e) => onChange(e.target.value)} className={cls} />
      )}
    </label>
  );
}

/** Edits one strategy's parameters. Saved on the server until it restarts, and kept in this browser. */
export function ParamEditor({ s, onChanged }: { s: Strategy; onChanged?: (dirty: boolean) => void }) {
  const token = useAdminToken();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, ParamValue>>(s.params);
  useEffect(() => setDraft(s.params), [s.params]);
  const changed = JSON.stringify(draft) !== JSON.stringify(s.params);
  useEffect(() => onChanged?.(changed), [changed, onChanged]);
  const done = () => { void qc.invalidateQueries({ queryKey: ["strategies"] }); void rememberSettings(); };
  const save = useMutation({ mutationFn: () => api<Strategy>(`/engine/strategies/${s.id}/params`, { method: "PUT", body: { params: draft }, adminToken: token }), onSuccess: done });
  const reset = useMutation({ mutationFn: () => api<Strategy>(`/engine/strategies/${s.id}/params`, { method: "DELETE", adminToken: token }), onSuccess: done });
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.keys(s.defaults).map((k) => <Input key={k} name={k} value={draft[k] ?? s.defaults[k]} def={s.defaults[k]} choices={s.choices[k]} onChange={(v) => setDraft({ ...draft, [k]: v })} />)}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="quiet" disabled={!token || !changed || save.isPending} onClick={() => save.mutate()}>Save settings</Button>
        <Button variant="quiet" disabled={!token || !s.edited || reset.isPending} onClick={() => reset.mutate()}>Back to defaults</Button>
        {changed && <span className="text-xs text-gold">Not saved yet.</span>}
      </div>
      <ErrorLine error={save.error ?? reset.error} />
    </div>
  );
}
