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

/** Extra lists used by the strategy engine (universes). They are not scan groups. NIFTY 500 = the three groups together. */
export type ExtraList = "nifty50" | "nifty200";
export const EXTRA_SOURCES: Record<ExtraList, { name: string; url: string }> = {
  nifty50: { name: "NIFTY 50", url: "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv" },
  nifty200: { name: "NIFTY 200", url: "https://www.niftyindices.com/IndexConstituent/ind_nifty200list.csv" },
};

const REFRESH_MS = 24 * 60 * 60_000;
const MIN_MEMBERS = 50; // a shorter file is treated as a bad download

/** Reads the Symbol (and Industry, when present) columns of an NSE constituent CSV. */
export function parseConstituentRows(csv: string, minMembers = MIN_MEMBERS): { symbol: string; industry: string | null; name: string | null }[] {
  const rows = parseCsv(csv);
  const head = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const idx = head.indexOf("symbol");
  const ind = head.indexOf("industry");
  const nm = head.indexOf("company name");
  if (idx < 0) throw new Error("file has no Symbol column");
  const seen = new Set<string>();
  const out: { symbol: string; industry: string | null; name: string | null }[] = [];
  for (const r of rows.slice(1)) {
    const symbol = (r[idx] ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9&-]{1,20}$/.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push({ symbol, industry: ind >= 0 ? (r[ind] ?? "").trim() || null : null, name: nm >= 0 ? (r[nm] ?? "").trim() || null : null });
  }
  if (out.length < minMembers) throw new Error(`only ${out.length} symbols found`);
  return out;
}

export function parseConstituents(csv: string): string[] {
  return parseConstituentRows(csv).map((r) => r.symbol);
}

export class IndexLists {
  private members: Record<Group, Set<string>> = { large: new Set(), mid: new Set(), small: new Set() };
  private extra: Record<ExtraList, Set<string>> = { nifty50: new Set(), nifty200: new Set() };
  private sectors = new Map<string, string>();
  private names = new Map<string, string>();
  private errors: Partial<Record<Group | ExtraList, string>> = {};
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
        const rows = parseConstituentRows(await res.text());
        this.members[g] = new Set(rows.map((r) => r.symbol));
        for (const r of rows) { if (r.industry) this.sectors.set(r.symbol, r.industry); if (r.name) this.names.set(r.symbol, r.name); }
        delete this.errors[g];
      } catch (e) {
        this.errors[g] = `${INDEX_SOURCES[g].name}: ${(e as Error).message}`;
      }
    }
    for (const x of Object.keys(EXTRA_SOURCES) as ExtraList[]) {
      try {
        const res = await fetchImpl(EXTRA_SOURCES[x].url, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", Accept: "text/csv,*/*", Referer: "https://www.niftyindices.com/" },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = parseConstituentRows(await res.text(), x === "nifty50" ? 40 : MIN_MEMBERS);
        this.extra[x] = new Set(rows.map((r) => r.symbol));
        for (const r of rows) { if (r.industry) this.sectors.set(r.symbol, r.industry); if (r.name) this.names.set(r.symbol, r.name); }
        delete this.errors[x];
      } catch (e) {
        this.errors[x] = `${EXTRA_SOURCES[x].name}: ${(e as Error).message}`;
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

  /** Today's members of an engine universe. NIFTY 500 is the three scan groups together. */
  membersOf(id: "nifty50" | "nifty200" | "nifty500"): string[] {
    if (id === "nifty500") return [...new Set([...this.members.large, ...this.members.mid, ...this.members.small])];
    return [...this.extra[id]];
  }

  /** Industry from the NSE list files, used as the sector for the sector cap. */
  sectorOf(symbol: string): string | null { return this.sectors.get(symbol) ?? null; }
  sectorMap(): Map<string, string> { return new Map(this.sectors); }

  /** Company name from the NSE list files. */
  nameOf(symbol: string): string | null { return this.names.get(symbol) ?? null; }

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
      universes: (Object.keys(EXTRA_SOURCES) as ExtraList[]).map((x) => ({ id: x, name: EXTRA_SOURCES[x].name, count: this.extra[x].size, error: this.errors[x] ?? null })),
      note: this.loadedAt ? "Downloaded from niftyindices.com (NSE). Refreshes every 24 hours." : "Not downloaded yet.",
    };
  }
}
