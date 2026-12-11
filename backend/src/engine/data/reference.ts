/**
 * Reference data you supply as CSV files in backend/data (or upload on the Settings page):
 *  - index_constituents_history.csv  index,symbol,from,to         dated index membership (avoids survivorship bias)
 *    index: nifty100, niftymidcap150 or niftysmallcap250 (also large, mid, small)
 *  - fundamentals.csv                symbol,published,fiscal_year,roe,debt_to_equity,operating_cash_flow,eps_ttm,revenue,net_profit
 *    (revenue and net_profit are optional; they add revenue and profit growth)
 * Kite does not provide fundamentals, so these come from you.
 * Dates are YYYY-MM-DD (IST). Blank `to` means still a member.
 */
import { readFileSync } from "node:fs";
import { parseCsv } from "../../data/kite-historical.js";
import type { FundamentalRow, FundamentalsTable, ResultsCalendar, Universe, UniverseId } from "../types.js";
import { isoToDay } from "./bars.js";

export const DATA_DIR = new URL("../../../data/", import.meta.url);
export const DATA_FILES = {
  constituents: "index_constituents_history.csv",
  fundamentals: "fundamentals.csv",
  results: "results_calendar.csv",
} as const;
export type DataFileKind = keyof typeof DATA_FILES;

const SYMBOL = /^[A-Z0-9&-]{1,20}$/;

/** Reads a CSV into objects keyed by lower-case header. */
export function csvObjects(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text.replace(/^﻿/, ""));
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

export function readDataFile(kind: DataFileKind, dir: URL = DATA_DIR): string | null {
  try {
    return readFileSync(new URL(DATA_FILES[kind], dir), "utf8");
  } catch {
    return null;
  }
}

const num = (s: string | undefined): number | null => {
  if (s == null || s === "") return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------- constituents

const INDEX_ALIASES: Record<string, string> = {
  nifty100: "large", niftymidcap150: "mid", niftysmallcap250: "small", midcap150: "mid", smallcap250: "small",
};

export interface MembershipRow { index: UniverseId; symbol: string; from: number; to: number | null }

export function parseConstituentsHistory(text: string): { rows: MembershipRow[]; errors: string[] } {
  const rows: MembershipRow[] = [];
  const errors: string[] = [];
  csvObjects(text).forEach((o, k) => {
    const raw = o.index?.toLowerCase().replace(/[\s_-]+/g, "") ?? "";
    const index = (INDEX_ALIASES[raw] ?? raw) as UniverseId;
    const symbol = o.symbol?.toUpperCase();
    try {
      if (!["large", "mid", "small", "nifty50", "nifty200", "nifty500"].includes(index)) throw new Error("index must be nifty100, niftymidcap150 or niftysmallcap250");
      if (!SYMBOL.test(symbol ?? "")) throw new Error("bad symbol");
      rows.push({ index, symbol, from: isoToDay(o.from), to: o.to ? isoToDay(o.to) : null });
    } catch (e) {
      if (errors.length < 10) errors.push(`Row ${k + 2}: ${(e as Error).message}`);
    }
  });
  return { rows, errors };
}

/**
 * Universe from dated rows where available, otherwise today's lists for every day.
 * `current` holds today's members per index.
 */
export function buildUniverse(current: Partial<Record<UniverseId, string[]>>, dated: MembershipRow[] = [], selected: UniverseId[] = ["large", "mid", "small"]): Universe {
  const byIndex = new Map<UniverseId, MembershipRow[]>();
  for (const r of dated) byIndex.set(r.index, [...(byIndex.get(r.index) ?? []), r]);
  const currentSets = new Map<UniverseId, Set<string>>(Object.entries(current).map(([k, v]) => [k as UniverseId, new Set(v)]));
  const empty = new Set<string>();
  const cache = new Map<string, Set<string>>(); // dated lookups repeat for every stock and strategy
  const members = (id: UniverseId, day: number): ReadonlySet<string> => {
    if (id === "selected" && !current.selected) {
      const key = `sel:${day}`;
      let s = cache.get(key);
      if (!s) {
        s = new Set<string>();
        for (const g of selected) for (const m of members(g, day)) s.add(m);
        if (cache.size > 20_000) cache.clear();
        cache.set(key, s);
      }
      return s;
    }
    const rows = byIndex.get(id);
    if (!rows) return currentSets.get(id) ?? empty;
    const key = `${id}:${day}`;
    let s = cache.get(key);
    if (!s) {
      s = new Set<string>();
      for (const r of rows) if (r.from <= day && (r.to == null || day <= r.to)) s.add(r.symbol);
      if (cache.size > 20_000) cache.clear();
      cache.set(key, s);
    }
    return s;
  };
  return {
    members,
    isPointInTime(id) {
      if (id === "selected" && !current.selected) return selected.every((g) => byIndex.has(g));
      return id === "etfs" || id === "custom" || byIndex.has(id);
    },
  };
}

// ---------------------------------------------------------------- fundamentals

export function parseFundamentals(text: string): { table: FundamentalsTable; errors: string[] } {
  const rows: FundamentalRow[] = [];
  const errors: string[] = [];
  csvObjects(text).forEach((o, k) => {
    const symbol = o.symbol?.toUpperCase();
    const fy = num(o.fiscal_year);
    if (!SYMBOL.test(symbol ?? "") || fy == null) {
      if (errors.length < 10) errors.push(`Row ${k + 2}: needs symbol and fiscal_year`);
      return;
    }
    let published: number | null = null;
    if (o.published) {
      try { published = isoToDay(o.published); } catch { if (errors.length < 10) errors.push(`Row ${k + 2}: bad published date`); }
    }
    rows.push({
      symbol, published, fiscalYear: fy,
      roe: num(o.roe), debtToEquity: num(o.debt_to_equity), operatingCashFlow: num(o.operating_cash_flow), epsTtm: num(o.eps_ttm),
      revenue: num(o.revenue), netProfit: num(o.net_profit),
    });
  });
  return { table: fundamentalsTable(rows), errors };
}

export function fundamentalsTable(rows: FundamentalRow[]): FundamentalsTable {
  const bySymbol = new Map<string, FundamentalRow[]>();
  for (const r of rows) bySymbol.set(r.symbol, [...(bySymbol.get(r.symbol) ?? []), r]);
  for (const list of bySymbol.values()) list.sort((a, b) => b.fiscalYear - a.fiscalYear);
  const pointInTime = rows.length > 0 && rows.every((r) => r.published != null);
  return {
    rows,
    pointInTime,
    asOf(symbol, day) {
      // Without publish dates every row counts as known, which is only safe for today's decisions.
      return (bySymbol.get(symbol) ?? []).filter((r) => r.published == null || r.published <= day);
    },
  };
}

// ---------------------------------------------------------------- results calendar

export function parseResultsCalendar(text: string): { calendar: ResultsCalendar; errors: string[]; count: number } {
  const map = new Map<string, number[]>();
  const errors: string[] = [];
  let count = 0;
  csvObjects(text).forEach((o, k) => {
    const symbol = o.symbol?.toUpperCase();
    try {
      if (!SYMBOL.test(symbol ?? "")) throw new Error("bad symbol");
      const d = isoToDay(o.date);
      map.set(symbol, [...(map.get(symbol) ?? []), d]);
      count++;
    } catch (e) {
      if (errors.length < 10) errors.push(`Row ${k + 2}: ${(e as Error).message}`);
    }
  });
  for (const list of map.values()) list.sort((a, b) => a - b);
  return { calendar: resultsCalendar(map), errors, count };
}

export function resultsCalendar(map: Map<string, number[]>): ResultsCalendar {
  return {
    dates: (symbol) => map.get(symbol) ?? [],
    between: (symbol, from, to) => (map.get(symbol) ?? []).filter((d) => d >= from && d <= to),
  };
}
