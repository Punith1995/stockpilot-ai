/**
 * Reference data you supply as CSV files in backend/data (or upload from the Strategies page):
 *  - index_constituents_history.csv  index,symbol,from,to         dated index membership (avoids survivorship bias)
 *  - fundamentals.csv                symbol,published,fiscal_year,roe,debt_to_equity,operating_cash_flow,eps_ttm
 *  - results_calendar.csv            symbol,date                   results announcement days
 * Kite does not provide fundamentals or results dates, so these come from you.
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

export interface MembershipRow { index: UniverseId; symbol: string; from: number; to: number | null }

export function parseConstituentsHistory(text: string): { rows: MembershipRow[]; errors: string[] } {
  const rows: MembershipRow[] = [];
  const errors: string[] = [];
  csvObjects(text).forEach((o, k) => {
    const index = o.index?.toLowerCase().replace(/\s+/g, "") as UniverseId;
    const symbol = o.symbol?.toUpperCase();
    try {
      if (!["nifty50", "nifty200", "nifty500"].includes(index)) throw new Error(`index must be nifty50, nifty200 or nifty500`);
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
export function buildUniverse(current: Partial<Record<UniverseId, string[]>>, dated: MembershipRow[] = []): Universe {
  const byIndex = new Map<UniverseId, MembershipRow[]>();
  for (const r of dated) byIndex.set(r.index, [...(byIndex.get(r.index) ?? []), r]);
  const currentSets = new Map<UniverseId, Set<string>>(Object.entries(current).map(([k, v]) => [k as UniverseId, new Set(v)]));
  const empty = new Set<string>();
  return {
    members(id, day) {
      const rows = byIndex.get(id);
      if (!rows) return currentSets.get(id) ?? empty;
      const s = new Set<string>();
      for (const r of rows) if (r.from <= day && (r.to == null || day <= r.to)) s.add(r.symbol);
      return s;
    },
    isPointInTime(id) {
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
