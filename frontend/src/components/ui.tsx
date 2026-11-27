import type { ReactNode } from "react";

export const fmt = {
  inr: (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d })),
  pct: (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`),
  signed: (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : "−"}${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d })}`),
  time: (ms: number) => new Date(ms).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }),
  clock: (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }),
};

export function tone(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n === 0) return "text-muted";
  return n > 0 ? "text-up" : "text-down";
}

export function Card({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-card p-5 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 text-[15px] font-semibold text-fg">{title}</div>
          {right && <div className="max-w-full">{right}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

const PILL: Record<string, string> = {
  up: "bg-up/15 text-up",
  down: "bg-down/15 text-down",
  blue: "bg-accent/20 text-[#7aa2ff]",
  amber: "bg-amber/15 text-amber",
  purple: "bg-purple/20 text-[#b9a6ff]",
  muted: "bg-white/5 text-muted",
};

export function Pill({ tone = "muted", children }: { tone?: keyof typeof PILL; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${PILL[tone]}`}>{children}</span>;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${checked ? "bg-accent" : "bg-line"}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

export function Button({ variant = "primary", className = "", children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" | "subtle" }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
  const v = {
    primary: "bg-accent text-white hover:bg-[#4b7cff]",
    ghost: "border border-line text-fg hover:bg-white/5",
    subtle: "bg-field text-fg hover:bg-white/5 border border-line",
    danger: "border border-down/50 text-down hover:bg-down/10",
  }[variant];
  return <button type="button" className={`${base} ${v} ${className}`} {...rest}>{children}</button>;
}

export function Stat({ icon, label, value, sub, subTone, children }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; subTone?: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line bg-card p-5">
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-field text-[#7aa2ff]">{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted">{label}</div>
        <div className="mt-1 text-2xl font-bold text-fg">{value}</div>
        {sub && <div className={`mt-0.5 text-xs ${subTone ?? "text-muted"}`}>{sub}</div>}
      </div>
      {children && <div className="hidden w-24 sm:block">{children}</div>}
    </div>
  );
}

/** Small line with a soft area fill. */
export function Sparkline({ values, color = "#22c58b", height = 36 }: { values: number[]; color?: string; height?: number }) {
  if (values.length < 2) return <div style={{ height }} className="w-full" />;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${height - ((v - min) / span) * (height - 4) - 2}`);
  const id = `g${color.replace("#", "")}${values.length}`;
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="h-9 w-full" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.3" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${pts.join(" ")} 100,${height}`} fill={`url(#${id})`} />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Ring showing a 0–100 percentage. */
export function Ring({ value, color = "#22c58b", size = 128 }: { value: number; color?: string; size?: number }) {
  const r = 46, c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  return (
    <svg viewBox="0 0 110 110" width={size} height={size} aria-hidden="true">
      <circle cx="55" cy="55" r={r} fill="none" stroke="#1c2740" strokeWidth="10" />
      <circle cx="55" cy="55" r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 55 55)" />
    </svg>
  );
}

/** Equity-style multi-line chart. Each series is scaled to the shared min and max. */
export function LineChart({ series, height = 220 }: { series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const all = series.flatMap((s) => s.values);
  if (all.length < 2) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No data yet.</div>;
  const min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
  const n = Math.max(...series.map((s) => s.values.length));
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} aria-label="Chart">
      {[0.25, 0.5, 0.75].map((g) => <line key={g} x1="0" x2="100" y1={g * height} y2={g * height} stroke="#1c2740" strokeWidth="0.3" vectorEffect="non-scaling-stroke" />)}
      {series.map((s) => {
        const pts = s.values.map((v, i) => `${(i / (n - 1)) * 100},${height - ((v - min) / span) * (height - 10) - 5}`);
        return <polyline key={s.name} points={pts.join(" ")} fill="none" stroke={s.color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-8 text-center text-sm text-muted">{children}</div>;
}
