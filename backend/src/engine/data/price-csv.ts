/**
 * Daily price history as CSV, in the same format both ways: download what is loaded, and upload a file in place of
 * (or on top of) a Kite load. Columns: symbol,date,open,high,low,close,volume. Date is the IST trading day as
 * YYYY-MM-DD. Rows for the index use the index name as the symbol. Newer rows replace older ones on the same day.
 *
 * Written as a stream on the way out and a flat number array on the way in, so a full 10-year universe does not
 * need one object per row in memory.
 */
import type { Candle } from "../../domain/candles.js";
import { DAY_MS } from "../../domain/candles.js";
import { barsFromCandles, dayToIso, dayToMs } from "./bars.js";
import type { Bars } from "../types.js";

export const PRICE_CSV_HEADER = "symbol,date,open,high,low,close,volume";
const NEEDED = ["symbol", "date", "open", "high", "low", "close"] as const;

export interface PriceImport {
  stocks: Map<string, Bars>;
  index: Bars | null;
  /** Good rows read. */
  rows: number;
  /** Rows left out because a field was missing or invalid. */
  skipped: number;
  /** The first problems found (at most 20), with their line numbers. */
  errors: string[];
}

/** The IST trading day for a YYYY-MM-DD date, or null if it is not a real date. */
function dayOf(s: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== s) return null;
  return Math.floor(ms / DAY_MS);
}

export function parsePriceCsv(text: string, indexName: string): PriceImport {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const head = (lines[0] ?? "").split(",").map((h) => h.trim().toLowerCase());
  const at = Object.fromEntries(["symbol", "date", "open", "high", "low", "close", "volume"].map((k) => [k, head.indexOf(k)])) as Record<string, number>;
  const missing = NEEDED.filter((k) => at[k] < 0);
  if (missing.length) {
    return { stocks: new Map(), index: null, rows: 0, skipped: 0, errors: [`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. The first line must be: ${PRICE_CSV_HEADER}`] };
  }

  const groups = new Map<string, number[]>(); // symbol -> day, open, high, low, close, volume, repeated
  const errors: string[] = [];
  let rows = 0, skipped = 0;
  for (let n = 1; n < lines.length; n++) {
    const line = lines[n];
    if (!line.trim()) continue;
    const f = line.split(",");
    const sym = (f[at.symbol] ?? "").trim();
    const day = dayOf((f[at.date] ?? "").trim());
    const o = Number(f[at.open]), h = Number(f[at.high]), l = Number(f[at.low]), c = Number(f[at.close]);
    const volRaw = at.volume >= 0 ? (f[at.volume] ?? "").trim() : "";
    const v = volRaw === "" ? 0 : Number(volRaw);
    if (!sym || day == null || ![o, h, l, c].every((x) => Number.isFinite(x) && x > 0) || !Number.isFinite(v)) {
      skipped++;
      if (errors.length < 20) errors.push(`Line ${n + 1}: needs a symbol, a date as YYYY-MM-DD, and open, high, low and close above 0.`);
      continue;
    }
    let g = groups.get(sym);
    if (!g) { g = []; groups.set(sym, g); }
    g.push(day, o, h, l, c, v);
    rows++;
  }

  const stocks = new Map<string, Bars>();
  let index: Bars | null = null;
  for (const [sym, g] of groups) {
    const candles: Candle[] = [];
    for (let i = 0; i < g.length; i += 6) candles.push({ time: dayToMs(g[i]), open: g[i + 1], high: g[i + 2], low: g[i + 3], close: g[i + 4], volume: g[i + 5] });
    const b = barsFromCandles(sym, candles);
    if (sym === indexName) index = b; else stocks.set(sym, b);
  }
  return { stocks, index, rows, skipped, errors };
}

const block = (sym: string, b: Bars): string => {
  let s = "";
  for (let i = 0; i < b.length; i++) s += `${sym},${dayToIso(b.day[i])},${b.o[i]},${b.h[i]},${b.l[i]},${b.c[i]},${b.v[i]}\n`;
  return s;
};

/**
 * The CSV as chunks, one stock at a time, sorted by symbol, with the index last. Pass `only` to take some symbols.
 * Stream the chunks to the response instead of joining them.
 */
export function* priceCsvBlocks(stocks: Map<string, Bars>, index: Bars | null, indexName: string, only?: Set<string>): Generator<string> {
  yield `${PRICE_CSV_HEADER}\n`;
  for (const sym of [...stocks.keys()].sort()) {
    if (only && !only.has(sym)) continue;
    yield block(sym, stocks.get(sym)!);
  }
  if (index && (!only || only.has(indexName))) yield block(indexName, index);
}
