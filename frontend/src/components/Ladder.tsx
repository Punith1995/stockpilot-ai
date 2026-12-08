import { fmt } from "./ui";

/**
 * The price ladder on every BUY alert: stop, entry and targets on one line, with today's close marked.
 * The red segment is what you risk, the green what the targets aim for.
 */
export function Ladder({ stop, entry, target1, target2, close }: { stop: number | null; entry: number; target1: number | null; target2: number | null; close: number }) {
  const pts = [stop, entry, target1, target2, close].filter((v): v is number => v != null && Number.isFinite(v));
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const x = (v: number) => 4 + ((v - lo) / span) * 92; // keep 4% padding each side
  const risk = stop != null ? ((entry - stop) / entry) * 100 : null;
  const rw = (t: number | null) => (t != null ? ((t - entry) / entry) * 100 : null);
  const ticks: { v: number; label: string; cls: string }[] = [
    ...(stop != null ? [{ v: stop, label: "Stop", cls: "text-down" }] : []),
    { v: entry, label: "Entry", cls: "text-fg" },
    ...(target1 != null ? [{ v: target1, label: target2 != null ? "Target 1" : "Target", cls: "text-up" }] : []),
    ...(target2 != null ? [{ v: target2, label: "Target 2", cls: "text-up" }] : []),
  ];
  return (
    <div className="mt-3">
      <div className="relative h-6" aria-hidden="true">
        <div className="absolute inset-x-0 top-3 h-px bg-line" />
        {stop != null && <div className="absolute top-[11px] h-[3px] rounded-full bg-down/70" style={{ left: `${x(stop)}%`, width: `${x(entry) - x(stop)}%` }} />}
        {(target2 ?? target1) != null && <div className="absolute top-[11px] h-[3px] rounded-full bg-up/70" style={{ left: `${x(entry)}%`, width: `${x((target2 ?? target1)!) - x(entry)}%` }} />}
        {ticks.map((t) => <div key={t.label} className="absolute top-1.5 h-3 w-px bg-fg/70" style={{ left: `${x(t.v)}%` }} />)}
        <div className="absolute top-0 h-6 w-[2px] rounded bg-gold" style={{ left: `${x(close)}%` }} title={`Close ${fmt.inr(close)}`} />
      </div>
      <dl className="tnum mt-1.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
        {ticks.map((t) => (
          <div key={t.label}>
            <dt className="text-muted">{t.label}</dt>
            <dd className="whitespace-nowrap">
              <span className={`text-sm font-semibold ${t.cls}`}>{fmt.inr(t.v)}</span>
              {t.label === "Stop" && risk != null && <span className="ml-1 text-muted">{fmt.pct(-risk, 1)}</span>}
              {t.label.startsWith("Target") && <span className="ml-1 text-muted">{fmt.pct(rw(t.v), 1)}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
