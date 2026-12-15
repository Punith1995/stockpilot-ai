import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { Icon } from "./Icon";

interface Hit { symbol: string; name: string | null; group: string | null; sector: string | null; inLists: boolean }
const LIST_NAME: Record<string, string> = { large: "NIFTY 100", mid: "Midcap 150", small: "Smallcap 250" };

/**
 * Stock search by NSE symbol or company name, with suggestions. Covers the NIFTY 100, Midcap 150 and
 * Smallcap 250 lists, and every NSE stock while Kite is connected.
 */
export function SymbolSearch({ onPick, current, label = "Search a stock", placeholder, keepOpen = false }: { onPick: (s: string) => void; current?: string; label?: string; placeholder?: string; keepOpen?: boolean }) {
  const [draft, setDraft] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = draft.trim();
    if (!q) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => {
      api<{ items: Hit[] }>(`/engine/symbols?q=${encodeURIComponent(q)}`).then((r) => { if (live) { setHits(r.items); setActive(0); setOpen(true); } }).catch(() => { if (live) setHits([]); });
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [draft]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const pick = (sym: string) => { onPick(sym); setDraft(""); setHits([]); setOpen(keepOpen); };
  const typed = () => draft.trim().toUpperCase().replace(/^NSE:/, "").replace(/[^A-Z0-9&-]/g, "");

  return (
    <div ref={box} className="relative w-full max-w-sm">
      <form
        className="flex items-center gap-2 rounded-lg border border-line bg-ink px-3 focus-within:border-gold focus-within:ring-1 focus-within:ring-gold"
        onSubmit={(e) => {
          e.preventDefault();
          const exact = hits.find((h) => h.symbol === typed());
          const choice = exact?.symbol ?? hits[active]?.symbol ?? typed();
          if (choice) pick(choice);
        }}
      >
        <Icon name="stock" size={18} className="text-muted" />
        <input value={draft} onChange={(e) => setDraft(e.target.value)} onFocus={() => hits.length && setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === "Escape") setOpen(false);
          }}
          aria-label={label} role="combobox" aria-expanded={open && hits.length > 0} aria-controls={listId} aria-autocomplete="list"
          autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          placeholder={placeholder ?? (current ? `Showing ${current}. Search another stock` : "Symbol or company, e.g. RELIANCE or Tata")}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none placeholder:text-dim focus-visible:outline-none" />
      </form>
      {open && hits.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Suggestions" className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-lg border border-line bg-raised py-1 shadow-lg shadow-black/40">
          {hits.map((h, k) => (
            <li key={h.symbol} role="option" aria-selected={k === active}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h.symbol)} onMouseEnter={() => setActive(k)}
                className={`flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left ${k === active ? "bg-ink/60" : ""}`}>
                <span className="min-w-0">
                  <span className="font-semibold">{h.symbol}</span>
                  {h.name && <span className="block truncate text-xs text-muted">{h.name}</span>}
                </span>
                <span className="shrink-0 text-[11px] text-dim">{h.group ? LIST_NAME[h.group] : "NSE"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
