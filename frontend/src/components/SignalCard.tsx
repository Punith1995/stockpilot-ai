import { useState } from "react";
import { Link } from "react-router-dom";
import { Chip, fmt, tone } from "./ui";
import { Ladder } from "./Ladder";
import { Icon } from "./Icon";
import { StrategyDot } from "../lib/strategies";
import type { Check, Leaderboard, Signal } from "../types";

const ago = (s: Signal) => (s.barsAgo === 0 ? "today's close" : s.barsAgo === 1 ? "yesterday's close" : fmt.date(s.date));
const TYPE = { BUY: { chip: "buy", text: "Buy" }, EXIT: { chip: "sell", text: "Exit" }, WATCH: { chip: "gold", text: "Watch" } } as const;

export function RankChip({ board, id }: { board: Leaderboard | null; id: string }) {
  const r = board?.rows.find((x) => x.id === id);
  if (!r?.rank) return null;
  return <Chip tone={r.status === "top" ? "gold" : "line"} title={r.why}>Rank {r.rank}</Chip>;
}

function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="mt-2 space-y-1">
      {checks.map((c, k) => (
        <li key={k} className="flex items-start gap-2 text-xs">
          <span className={`mt-px shrink-0 ${c.pass ? "text-up" : "text-down"}`}><Icon name={c.pass ? "check" : "x"} size={14} /></span>
          <span className={c.pass ? "text-muted" : "text-fg"}>{c.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** One alert, laid out like an order slip: the stock, the action, the price ladder, the size and why. */
export function SignalCard({ s, board, compact = false }: { s: Signal; board: Leaderboard | null; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const t = TYPE[s.type];
  const lv = s.levels, sz = s.sizing;
  const border = s.type === "EXIT" ? "border-down/30" : s.type === "WATCH" ? "border-gold/25" : "border-line";
  return (
    <article className={`flex flex-col rounded-panel border bg-panel px-4 py-3.5 sm:px-5 ${border}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <Link to={`/stocks?symbol=${s.symbol}`} className="wide text-lg font-bold tracking-tight hover:text-gold">{s.symbol}</Link>
            <span className="tnum text-sm">{fmt.inr(s.close)} <span className={tone(s.changePct)}>{fmt.pct(s.changePct)}</span></span>
          </div>
          {s.name && <div className="truncate text-xs text-dim">{s.name}</div>}
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5 font-semibold text-fg"><StrategyDot id={s.strategyId} />{s.strategyName}</span>
            <RankChip board={board} id={s.strategyId} />
            {s.tag && <span>{s.tag}</span>}
            {s.score != null && <span className="tnum">Score {fmt.n(s.score, 1)}</span>}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Chip tone={t.chip}>{t.text}</Chip>
          <span className="text-[11px] text-muted">{ago(s)}</span>
        </div>
      </div>
      <p className="mt-2 text-sm text-muted">{s.reason.charAt(0).toUpperCase() + s.reason.slice(1)}.</p>

      {s.type !== "EXIT" && lv && lv.stop != null && (
        <Ladder stop={lv.stop} entry={lv.entry} target1={lv.target1} target2={lv.target2} close={s.close} referenceTargets={lv.targetsKind === "reference"} />
      )}
      {sz && sz.qty > 0 && (
        <dl className="tnum mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-lg bg-ink/60 px-3 py-2 text-xs sm:grid-cols-4">
          <div><dt className="text-muted">Quantity</dt><dd className="text-sm font-semibold">{sz.qty.toLocaleString("en-IN")}</dd></div>
          <div><dt className="text-muted">Capital</dt><dd className="text-sm font-semibold">₹{fmt.inr(sz.capital, 0)}</dd></div>
          <div><dt className="text-muted">Max loss</dt><dd className="text-sm font-semibold text-down">{sz.maxLoss != null ? `₹${fmt.inr(sz.maxLoss, 0)}` : "—"}</dd></div>
          <div><dt className="text-muted">Reward to risk</dt><dd className="text-sm font-semibold">{lv?.rewardRisk != null ? `${fmt.n(lv.rewardRisk, 1)} to 1` : "—"}</dd></div>
        </dl>
      )}
      {sz && sz.qty > 0 && <p className="mt-1 text-[11px] text-dim">{sz.method === "equal-weight" ? "Equal-weight share of the momentum portfolio." : `Sized so the stop loses ${sz.riskPctOfCapital != null ? `${fmt.n(sz.riskPctOfCapital, 2)}% of capital` : "your risk per trade"}.`}{sz.limitedBy ? ` Limited by ${sz.limitedBy}.` : ""}</p>}
      {s.type === "EXIT" && s.remainingQty != null && s.remainingQty > 0 && <p className="mt-2 text-xs text-muted">{s.remainingQty.toLocaleString("en-IN")} shares left after this exit.</p>}
      {s.failed.length > 0 && s.type === "WATCH" && (
        <p className="mt-2 text-xs text-gold">Waiting for: {s.failed.map((c) => c.label.replace(/^(Crossover|Pullback): /, "")).slice(0, 3).join("; ")}</p>
      )}
      {s.note && <p className="mt-2 text-xs text-muted">{s.note}</p>}

      {!compact && (
        <div className="mt-auto pt-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {s.checks.length > 0 && (
              <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-muted hover:text-fg">
                <Icon name="chevron" size={14} className={open ? "rotate-180" : ""} />Why ({s.checks.filter((c) => c.pass).length} of {s.checks.length} conditions)
              </button>
            )}
            <Link to={`/charts?symbol=${s.symbol}&strategy=${s.strategyId}`} className="text-muted underline hover:text-fg">Chart</Link>
            <Link to={`/stocks?symbol=${s.symbol}`} className="text-muted underline hover:text-fg">Stock</Link>
          </div>
          {open && <CheckList checks={s.checks} />}
        </div>
      )}
    </article>
  );
}
