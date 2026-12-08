import { describe, expect, it } from "vitest";
import { chunkRange, parseCsv, parseKiteCandles, parseKiteTime, parseNseEquities, MAX_DAYS_PER_REQUEST } from "../src/data/kite-historical.js";

describe("CSV and instrument parsing", () => {
  it("handles quoted commas and escaped quotes", () => {
    const rows = parseCsv('a,b,c\n1,"Smith, John ""JJ""",3\n');
    expect(rows[1]).toEqual(["1", 'Smith, John "JJ"', "3"]);
  });
  it("keeps only NSE equities", () => {
    const csv = [
      "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange",
      "738561,2885,RELIANCE,RELIANCE INDUSTRIES,0,,0,0.05,1,EQ,NSE,NSE",
      "1,1,NIFTYFUT,NIFTY,0,2026-12-31,0,0.05,50,FUT,NFO-FUT,NFO",
      "2,2,SBIN-BE,SBI,0,,0,0.05,1,EQ,NSE,NSE",
    ].join("\n");
    const list = parseNseEquities(csv);
    expect(list.map((i) => i.symbol)).toEqual(["RELIANCE", "SBIN-BE"]);
    expect(list[0].token).toBe(738561);
  });
  it("rejects a CSV with the wrong header", () => {
    expect(() => parseNseEquities("foo,bar\n1,2")).toThrow(/header/);
  });
});

describe("Kite candle handling", () => {
  it("parses +0530 timestamps as IST", () => {
    expect(parseKiteTime("2026-01-05T09:15:00+0530")).toBe(Date.UTC(2026, 0, 5, 3, 45));
  });
  it("rejects garbage timestamps instead of guessing", () => {
    expect(() => parseKiteTime("yesterday")).toThrow();
  });
  it("skips malformed rows and counts them", () => {
    const r = parseKiteCandles([["2026-01-05T09:15:00+0530", 1, 2, 0.5, 1.5, 100], ["bad"], ["nope", 1, 1, 1, 1, 1]]);
    expect(r.candles).toHaveLength(1);
    expect(r.skipped).toBe(2);
  });
  it("splits long ranges into windows within the interval limit", () => {
    const day = 86_400_000;
    const windows = chunkRange(0, 150 * day, MAX_DAYS_PER_REQUEST["1"]);
    expect(windows).toHaveLength(3);
    for (const w of windows) expect(w.to - w.from).toBeLessThanOrEqual(60 * day);
    expect(windows.at(-1)!.to).toBe(150 * day);
  });
});
