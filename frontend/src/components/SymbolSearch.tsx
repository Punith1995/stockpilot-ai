import { useState } from "react";
import { Icon } from "./Icon";

/** NSE symbol box. Accepts "reliance", "RELIANCE" or "NSE:RELIANCE". */
export function SymbolSearch({ onPick, current, label = "Stock symbol" }: { onPick: (s: string) => void; current?: string; label?: string }) {
  const [draft, setDraft] = useState("");
  return (
    <form
      className="flex w-full max-w-sm items-center gap-2 rounded-lg border border-line bg-ink px-3 focus-within:border-gold"
      onSubmit={(e) => {
        e.preventDefault();
        const s = draft.trim().toUpperCase().replace(/^NSE:/, "").replace(/[^A-Z0-9&-]/g, "");
        if (s) onPick(s);
        setDraft("");
      }}
    >
      <Icon name="stock" size={18} className="text-muted" />
      <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={label} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        placeholder={current ? `Showing ${current}. Type another symbol` : "NSE symbol, e.g. RELIANCE"}
        className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-dim" />
    </form>
  );
}
