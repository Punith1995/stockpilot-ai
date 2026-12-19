import { describe, expect, it } from "vitest";
import { parsePriceCsv, priceCsvBlocks, PRICE_CSV_HEADER } from "../src/engine/data/price-csv.js";
import { barsFromCandles, dayToMs, isoToDay } from "../src/engine/data/bars.js";
import type { Bars } from "../src/engine/types.js";

const candle = (iso: string, c: number) => ({ time: dayToMs(isoToDay(iso)), open: c, high: c + 1, low: c - 1, close: c, volume: 1000 });
const exportText = (stocks: Map<string, Bars>, index: Bars | null, only?: string[]) =>
  [...priceCsvBlocks(stocks, index, "NIFTY 50", only ? new Set(only) : undefined)].join("");

describe("price CSV", () => {
  const stocks = new Map([["AAA", barsFromCandles("AAA", [candle("2026-01-05", 100), candle("2026-01-06", 102)])]]);
  const index = barsFromCandles("NIFTY 50", [candle("2026-01-05", 24000)]);

  it("writes the header, one block per stock, and the index last", () => {
    const text = exportText(stocks, index);
    const lines = text.trim().split("\n");
    expect(lines[0]).toBe(PRICE_CSV_HEADER);
    expect(lines[1].startsWith("AAA,2026-01-05,100,")).toBe(true);
    expect(lines[lines.length - 1].startsWith("NIFTY 50,2026-01-05,24000,")).toBe(true);
  });

  it("reads back what it wrote, including the index", () => {
    const r = parsePriceCsv(exportText(stocks, index), "NIFTY 50");
    expect(r.rows).toBe(3);
    expect(r.skipped).toBe(0);
    expect(r.errors).toEqual([]);
    expect(Array.from(r.stocks.get("AAA")!.c)).toEqual([100, 102]);
    expect(r.index?.length).toBe(1);
  });

  it("can take only some symbols", () => {
    const text = exportText(stocks, index, ["AAA"]);
    expect(text).not.toContain("NIFTY 50");
    expect(text.trim().split("\n")).toHaveLength(3);
  });

  it("skips bad rows and reports their line numbers", () => {
    const text = `${PRICE_CSV_HEADER}\nAAA,2026-02-30,1,1,1,1,1\nAAA,2026-01-05,0,1,1,1,1\nBBB,2026-01-05,10,11,9,10,\n`;
    const r = parsePriceCsv(text, "NIFTY 50");
    expect(r.rows).toBe(1);
    expect(r.skipped).toBe(2);
    expect(r.errors[0]).toContain("Line 2");
    expect(r.errors[1]).toContain("Line 3");
    expect(r.stocks.get("BBB")!.v[0]).toBe(0);
  });

  it("keeps the later row when a day appears twice", () => {
    const text = `${PRICE_CSV_HEADER}\nAAA,2026-01-05,1,2,1,1.5,10\nAAA,2026-01-05,5,6,4,5.5,20\n`;
    const r = parsePriceCsv(text, "NIFTY 50");
    expect(r.stocks.get("AAA")!.c[0]).toBe(5.5);
  });

  it("reports missing columns instead of guessing", () => {
    const r = parsePriceCsv("symbol,date,open,high,low\nAAA,2026-01-05,1,2,1\n", "NIFTY 50");
    expect(r.rows).toBe(0);
    expect(r.errors[0]).toContain("close");
  });

  it("accepts a byte-order mark and Windows line endings", () => {
    const r = parsePriceCsv(`\uFEFF${PRICE_CSV_HEADER}\r\nAAA,2026-01-05,1,2,1,1.5,10\r\n`, "NIFTY 50");
    expect(r.rows).toBe(1);
    expect(r.errors).toEqual([]);
  });
});
