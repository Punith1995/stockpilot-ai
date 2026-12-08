import type { ReactNode } from "react";

const num = (n: number | null | undefined) => n !== null && n !== undefined && Number.isFinite(n);

export const fmt = {
  /** Indian grouping: 12,34,567.50 */
  inr: (n: number | null | undefined, d = 2) => (num(n) ? n!.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—"),
  pct: (n: number | null | undefined, d = 2) => (num(n) ? `${n! >= 0 ? "+" : "−"}${Math.abs(n!).toFixed(d)}%` : "—"),
  signed: (n: number | null | undefined, d = 2) => (num(n) ? `${n! >= 0 ? "+" : "−"}${Math.abs(n!).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d })}` : "—"),
  n: (n: number | null | undefined, d = 2) => (num(n) ? n!.toFixed(d) : "—"),
  /** "4 Dec", in IST */
  date: (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }) : "—"),
  /** "16:05", IST wall clock */
  clock: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "—"),
  when: (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }) : "—"),
};

export function tone(n: number | null | undefined): string {
  if (!num(n) || n === 0) return "text-muted";
  return n! > 0 ? "text-up" : "text-down";
}

/** A titled section. The title row can carry a short aside on the right. */
export function Panel({ title, aside, children, className = "", id }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={`rounded-panel border border-line bg-panel ${className}`}>
      {(title || aside) && (
        <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3 sm:px-5">
          {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
          {aside && <div className="text-xs text-muted">{aside}</div>}
        </header>
      )}
      <div className="px-4 py-4 sm:px-5">{children}</div>
    </section>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-5 mt-1">
      <h1 className="wide text-[26px] font-extrabold leading-tight tracking-tight sm:text-[30px]">{title}</h1>
      {children && <div className="mt-1 max-w-3xl text-sm text-muted">{children}</div>}
    </div>
  );
}

const CHIP = {
  buy: "bg-up/15 text-up",
  sell: "bg-down/15 text-down",
  gold: "bg-gold/15 text-gold",
  muted: "bg-white/5 text-muted",
  line: "border border-line text-muted",
} as const;

export function Chip({ tone: t = "muted", children, title }: { tone?: keyof typeof CHIP; children: ReactNode; title?: string }) {
  return <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-chip px-2 py-0.5 text-xs font-semibold ${CHIP[t]}`}>{children}</span>;
}

export function Button({ variant = "primary", className = "", children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" | "danger" }) {
  const v = {
    primary: "bg-gold text-ink hover:bg-[#f5c56a] font-semibold",
    quiet: "border border-line text-fg hover:bg-raised",
    danger: "border border-down/50 text-down hover:bg-down/10",
  }[variant];
  return <button type="button" className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${v} ${className}`} {...rest}>{children}</button>;
}

/** Segmented control for switching views. */
export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-ink p-0.5">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}
          className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors ${value === o.value ? "bg-raised font-semibold text-fg" : "text-muted hover:text-fg"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Select({ value, onChange, children, label, className = "" }: { value: string; onChange: (v: string) => void; children: ReactNode; label: string; className?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`rounded-lg border border-line bg-ink px-3 py-2 text-sm ${className}`}>
      {children}
    </select>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 py-6 text-sm text-muted">
      <div className="max-w-xl">{children}</div>
      {action}
    </div>
  );
}

/** A labelled figure in a grid of key numbers. */
export function Figure({ label, value, className = "" }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className={`tnum mt-0.5 truncate text-[15px] font-semibold ${className}`}>{value}</div>
    </div>
  );
}

export function Progress({ value, max }: { value: number; max: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-ink" role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <div className="h-full bg-gold transition-all" style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

/** Equity-style line chart (SVG). Lines share one scale. */
export function LineChart({ series, height = 200 }: { series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const all = series.flatMap((s) => s.values);
  if (all.length < 2) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No data yet.</div>;
  const min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
  const n = Math.max(...series.map((s) => s.values.length));
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label={series.map((s) => s.name).join(", ")}>
      {[0.25, 0.5, 0.75].map((g) => <line key={g} x1="0" x2="100" y1={g * height} y2={g * height} stroke="#22334F" strokeWidth="0.3" vectorEffect="non-scaling-stroke" />)}
      {series.map((s) => (
        <polyline key={s.name} fill="none" stroke={s.color} strokeWidth="1.8" vectorEffect="non-scaling-stroke"
          points={s.values.map((v, i) => `${(i / (n - 1)) * 100},${height - ((v - min) / span) * (height - 10) - 5}`).join(" ")} />
      ))}
    </svg>
  );
}
