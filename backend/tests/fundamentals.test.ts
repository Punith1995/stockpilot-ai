import { describe, expect, it } from "vitest";
import { parseQuoteSummary } from "../src/fundamentals/yahoo.js";
import { scoreFundamentals } from "../src/fundamentals/score.js";

const fixture = {
  quoteSummary: {
    result: [{
      price: { marketCap: { raw: 1_850_000_000_000 } },
      summaryDetail: { trailingPE: { raw: 24.5 }, forwardPE: { raw: 22.1 }, dividendYield: { raw: 0.0075 } },
      defaultKeyStatistics: { priceToBook: { raw: 3.2 }, forwardPE: { raw: 22.0 } },
      financialData: {
        returnOnEquity: { raw: 0.182 },
        debtToEquity: { raw: 45.3 },
        profitMargins: { raw: 0.121 },
        revenueGrowth: { raw: 0.118 },
        earningsGrowth: { raw: 0.094 },
        freeCashflow: { raw: 450_000_000_000 },
        recommendationKey: "buy",
      },
    }],
    error: null,
  },
};

describe("parseQuoteSummary", () => {
  it("converts Yahoo units to readable numbers", () => {
    const f = parseQuoteSummary(fixture, "RELIANCE", "2026-01-01T00:00:00Z");
    expect(f.marketCapCr).toBe(185_000);
    expect(f.roePct).toBe(18.2);
    expect(f.debtToEquity).toBe(0.45);
    expect(f.profitMarginPct).toBe(12.1);
    expect(f.dividendYieldPct).toBe(0.75);
    expect(f.freeCashFlowCr).toBe(45_000);
    expect(f.recommendation).toBe("buy");
  });

  it("returns nulls for missing fields instead of guessing", () => {
    const f = parseQuoteSummary({ quoteSummary: { result: [{ price: { marketCap: { raw: 5e10 } } }] } }, "X");
    expect(f.roePct).toBeNull();
    expect(f.debtToEquity).toBeNull();
  });

  it("throws when Yahoo returns no usable data", () => {
    expect(() => parseQuoteSummary({ quoteSummary: { result: null } }, "X")).toThrow();
  });
});

describe("scoreFundamentals", () => {
  it("scores a strong long-term profile as Strong", () => {
    const s = scoreFundamentals(parseQuoteSummary(fixture, "RELIANCE"));
    expect(s.label).toBe("Strong");
    expect(s.score).toBe(5); // earnings growth 9.4% misses the 10% bar
    expect(s.known).toBe(6);
  });

  it("says not enough data when most checks are missing", () => {
    const f = parseQuoteSummary({ quoteSummary: { result: [{ price: { marketCap: { raw: 5e10 } } }] } }, "X");
    expect(scoreFundamentals(f).label).toBe("Not enough data");
  });
});
