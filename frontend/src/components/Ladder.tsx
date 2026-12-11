import { fmt } from "./ui";

/**
 * The price ladder on every BUY alert: stop, entry and targets on one line, with the latest close marked.
 * The red segment is what you risk, the green what the targets aim for.
 */
export function Ladder({ stop, entry, target1, target2, close, referenceTargets = false }: { stop: number | null; entry: number; target1: number | null; target2: number | null; close: number; referenceTargets?: boolean }) {
  const pts = [stop, entry, target1, target2, close].filter((v): v is number => v != null && Number.isFinite(v));
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const x = (v: number) => 4 + ((v - lo) / span) * 92;
  const risk = stop != null ? ((entry - stop) / entry) * 100 : null;
  const rw = (t: number | null) => (t != null ? ((t - entry) / entry) * 100 : null);
  const tName = (n: 1 | 2) => (referenceTargets ? `${n === 1 ? "2R" : "3R"} level` : target2 != null ? `Target ${n}` : "Target");
  const ticks: { v: number; label: string; cls: string; kind: "stop" | "entry" | "target" }[] = [
    ...(stop != null ? [{ v: stop, label: "Stop", cls: "text-down", kind: "stop" as const }] : []),
    { v: entry, label: "Entry", cls: "text-fg", kind: "entry" },
    ...(target1 != null ? [{ v: target1, label: tName(1), cls: "text-up", kind: "target" as const }] : []),
    ...(target2 != null ? [{ v: target2, label: tName(2), cls: "text-up", kind: "target" as const }] : []),
  ];
  const far = target2 ?? target1;
  return (
    <div className="mt-3">
      <div className="relative h-6" aria-hidden="true">
        <div className="absolute inset-x-0 top-3 h-px bg-line" />
        {stop != null && <div className="absolute top-[11px] h-[3px] rounded-full bg-down/70" style={{ left: `${x(stop)}%`, width: `${x(entry) - x(stop)}%` }} />}
        {far != null && <div className={`absolute top-[11px] h-[3px] rounded-full ${referenceTargets ? "bg-up/35" : "bg-up/70"}`} style={{ left: `${x(entry)}%`, width: `${x(far) - x(entry)}%` }} />}
        {ticks.map((t) => <div key={t.label} className="absolute top-1.5 h-3 w-px bg-fg/70" style={{ left: `${x(t.v)}%` }} />)}
        <div className="absolute top-0 h-6 w-[2px] rounded bg-gold" style={{ left: `${x(close)}%` }} title={`Close ${fmt.inr(close)}`} />
      </div>
      <dl className="tnum mt-1.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
        {ticks.map((t) => (
          <div key={t.label}>
            <dt className="text-muted">{t.label}</dt>
            <dd className="whitespace-nowrap">
              <span className={`text-sm font-semibold ${t.cls}`}>{fmt.inr(t.v)}</span>
              {t.kind === "stop" && risk != null && <span className="ml-1 text-muted">{fmt.pct(-risk, 1)}</span>}
              {t.kind === "target" && <span className="ml-1 text-muted">{fmt.pct(rw(t.v), 1)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {referenceTargets && <p className="mt-1 text-[11px] text-dim">This strategy exits on its rules, not at targets: the 2R and 3R levels are for reference.</p>}
    </div>
  );
}
