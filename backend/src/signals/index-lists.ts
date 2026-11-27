/**
 * Large, mid and small cap membership from NSE's official index constituent files.
 * Downloaded from niftyindices.com at startup and every 24 hours. Nothing is hard-coded.
 * A stock belongs to the first group it appears in: large, then mid, then small.
 */
import { parseCsv } from "../data/kite-historical.js";

export type Group = "large" | "mid" | "small";

export const INDEX_SOURCES: Record<Group, { name: string; url: string }> = {
  large: { name: "NIFTY 100", url: "https://www.niftyindices.com/IndexConstituent/ind_nifty100list.csv" },
  mid: { name: "NIFTY Midcap 150", url: "https://www.niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv" },
  small: { name: "NIFTY Smallcap 250", url: "https://www.niftyindices.com/IndexConstituent/ind_niftysmallcap250list.csv" },
};

const REFRESH_MS = 24 * 60 * 60_000;
const MIN_MEMBERS = 50; // a shorter file is treated as a bad download

/** Reads the Symbol column of an NSE constituent CSV. */
export function parseConstituents(csv: string): string[] {
  const rows = parseCsv(csv);
  const idx = rows[0]?.findIndex((h) => h.trim().toLowerCase() === "symbol") ?? -1;
  if (idx < 0) throw new Error("file has no Symbol column");
  const symbols = rows.slice(1).map((r) => (r[idx] ?? "").trim().toUpperCase()).filter((s) => /^[A-Z0-9&-]{1,20}$/.test(s));
  if (symbols.length < MIN_MEMBERS) throw new Error(`only ${symbols.length} symbols found`);
  return [...new Set(symbols)];
}

export class IndexLists {
  private members: Record<Group, Set<string>> = { large: new Set(), mid: new Set(), small: new Set() };
  private errors: Partial<Record<Group, string>> = {};
  private loadedAt: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;

  /** Downloads all three lists. A failed list keeps its previous members and records the error. */
  refresh(fetchImpl: typeof fetch = fetch): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.doRefresh(fetchImpl).finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  private async doRefresh(fetchImpl: typeof fetch): Promise<void> {
    for (const g of Object.keys(INDEX_SOURCES) as Group[]) {
      try {
        const res = await fetchImpl(INDEX_SOURCES[g].url, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", Accept: "text/csv,*/*", Referer: "https://www.niftyindices.com/" },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.members[g] = new Set(parseConstituents(await res.text()));
        delete this.errors[g];
      } catch (e) {
        this.errors[g] = `${INDEX_SOURCES[g].name}: ${(e as Error).message}`;
      }
    }
    this.loadedAt = new Date().toISOString();
  }

  /** Starts the 24-hour refresh. The timer does not keep the process alive. */
  start(): void {
    void this.refresh().catch(() => undefined);
    this.timer = setInterval(() => { void this.refresh().catch(() => undefined); }, REFRESH_MS);
    this.timer.unref();
  }

  groupOf(symbol: string): Group | null {
    if (this.members.large.has(symbol)) return "large";
    if (this.members.mid.has(symbol)) return "mid";
    if (this.members.small.has(symbol)) return "small";
    return null;
  }

  /** Symbols in the requested group(s), each tagged with its group. */
  symbolsFor(groups: Group[]): { symbol: string; group: Group }[] {
    const out: { symbol: string; group: Group }[] = [];
    const seen = new Set<string>();
    for (const g of ["large", "mid", "small"] as Group[]) {
      if (!groups.includes(g)) continue;
      for (const s of this.members[g]) {
        if (seen.has(s)) continue;
        seen.add(s);
        out.push({ symbol: s, group: this.groupOf(s) ?? g });
      }
    }
    return out;
  }

  status() {
    return {
      loadedAt: this.loadedAt,
      groups: (Object.keys(INDEX_SOURCES) as Group[]).map((g) => ({
        group: g,
        name: INDEX_SOURCES[g].name,
        count: this.members[g].size,
        error: this.errors[g] ?? null,
      })),
      note: this.loadedAt ? "Downloaded from niftyindices.com (NSE). Refreshes every 24 hours." : "Not downloaded yet.",
    };
  }
}
