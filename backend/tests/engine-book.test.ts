import { describe, expect, it } from "vitest";
import { Book, newBookState, portfolioWeights, splitSlots } from "../src/engine/book.js";
import { fillCosts } from "../src/engine/costs.js";
import { bars, dataset, scripted, testConfig } from "./engine-helpers.js";
import type { Signal } from "../src/engine/types.js";

/** 10 days of bars: open, high, low, close, volume. */
const ROWS: [number, number, number, number, number][] = [
  [100, 101, 99, 100, 1000], // d0
  [100, 102, 99, 101, 1000], // d1  signal day
  [102, 104, 101, 103, 1000], // d2  fill at open 102
  [103, 106, 102, 105, 1000], // d3
  [105, 112, 104, 110, 1000], // d4
  [110, 111, 108, 109, 1000], // d5
  [109, 110, 101, 102, 1000], // d6
  [94, 95, 90, 92, 1000], // d7  gaps below the 95 stop
  [92, 93, 91, 92, 1000], // d8
  [92, 93, 91, 92, 1000], // d9
];

const buyAt = (d: number, extra: Partial<Signal> = {}): Record<number, Signal[]> => ({ [d]: [{ symbol: "AAA", action: "BUY", reason: "test", stop: { level: 95 }, ...extra }] });

function runBook(script: Record<number, Signal[]>, cfgOver: Record<string, unknown> = {}, rows = ROWS) {
  const data = dataset([bars("AAA", rows)]);
  const book = new Book(testConfig(cfgOver), data, [{ def: scripted("s", script), params: {} }], newBookState("t", 1_000_000), { journalLimit: 500, recordSignals: true });
  book.run(1, data.days.length - 1);
  return book;
}

describe("book timing and fills", () => {
  it("fills a close-of-day signal at the next day's open, never the same day", () => {
    const book = runBook(buyAt(1));
    const t = book.state.trades[0] ?? null;
    const pos = book.state.positions[0] ?? null;
    const entry = (t ?? pos)!.entryPrice;
    expect(entry).toBe(102); // d2 open, slippage 0 in the test config
  });

  it("applies slippage against us", () => {
    const book = runBook(buyAt(1), { costs: { slippageBps: 100 } });
    const entry = (book.state.trades[0] ?? book.state.positions[0]).entryPrice;
    expect(entry).toBeCloseTo(102 * 1.01, 2);
  });

  it("sizes by risk: 1% of ₹10,00,000 ÷ (102 − 95)", () => {
    const book = runBook(buyAt(1));
    const qty = (book.state.trades[0] ?? book.state.positions[0]).qty;
    expect(qty).toBe(Math.min(Math.floor(10_000 / 7), Math.floor(200_000 / 102)));
  });

  it("a gap through the stop fills at the open, not the stop", () => {
    const book = runBook(buyAt(1));
    const t = book.state.trades.find((x) => x.exitReason === "stop")!;
    expect(t.exitDay).toBe(book.state.equity[6].day); // d7
    expect(t.exitPrice).toBe(94); // opened below the 95 stop
  });

  it("sells half at the 2R target, then moves the stop to breakeven", () => {
    const book = runBook(buyAt(1, { target: { r: 1, fraction: 0.5, breakeven: true } })); // risk 7, target 109
    const tgt = book.state.trades.find((x) => x.exitReason === "target")!;
    expect(tgt.exitPrice).toBe(109); // d4 high 112 reached 109 intraday
    const rest = book.state.trades.find((x) => x.exitReason === "breakeven stop")!;
    expect(rest.exitPrice).toBe(102); // stopped at entry on d6 (low 101)
    expect(tgt.qty).toBe(Math.floor((tgt.qty + rest.qty) / 2));
  });

  it("skips the entry when the open is above the limit", () => {
    const book = runBook(buyAt(1, { maxEntryPrice: 101.5 }));
    expect(book.state.trades.length + book.state.positions.length).toBe(0);
    expect(book.state.journal.some((j) => j.kind === "SKIP" && /above the limit/.test(j.text))).toBe(true);
  });

  it("charges costs on both sides and the net P&L adds up", () => {
    const book = runBook({ ...buyAt(1), 3: [{ symbol: "AAA", action: "SELL", reason: "exit" }] });
    const t = book.state.trades[0];
    expect(t.entryPrice).toBe(102);
    expect(t.exitPrice).toBe(105); // d4 open
    const expected = fillCosts(testConfig().costs, "BUY", 102 * t.qty).total + fillCosts(testConfig().costs, "SELL", 105 * t.qty).total;
    expect(t.costs).toBeCloseTo(expected, 1);
    expect(t.netPnl).toBeCloseTo(t.grossPnl - t.costs, 2);
    expect(book.state.cash).toBeCloseTo(1_000_000 + t.netPnl, 1);
  });

  it("exits after the maximum holding days", () => {
    const book = runBook(buyAt(1, { maxHoldDays: 2, stop: { level: 50 } }));
    const t = book.state.trades[0];
    expect(t.exitReason).toMatch(/time exit/);
    expect(t.daysHeld).toBe(3); // signal after 2 days, filled at the next open
  });

  it("limits open positions per book", () => {
    const data = dataset([bars("AAA", ROWS), bars("BBB", ROWS), bars("CCC", ROWS)]);
    const sig = (s: string): Signal => ({ symbol: s, action: "BUY", reason: "x", stop: { level: 50 } });
    const book = new Book(testConfig({ risk: { maxOpenPositions: 2, regimeFilter: { enabled: false } } }), data, [{ def: scripted("s", { 1: [sig("AAA"), sig("BBB"), sig("CCC")] }), params: {} }], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(1, 3);
    expect(book.state.positions.length).toBe(2);
  });

  it("two strategies in one book share the position limit and never hold the same stock twice", () => {
    const data = dataset([bars("AAA", ROWS), bars("BBB", ROWS)]);
    const sig = (s: string): Signal => ({ symbol: s, action: "BUY", reason: "x", stop: { level: 50 } });
    const book = new Book(testConfig({ risk: { maxOpenPositions: 1, regimeFilter: { enabled: false } } }), data, [
      { def: scripted("a", { 1: [sig("AAA")] }), params: {} },
      { def: scripted("b", { 1: [sig("AAA"), sig("BBB")] }), params: {} },
    ], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(1, 3);
    expect(book.state.positions.map((p) => `${p.strategyId}:${p.symbol}`)).toEqual(["a:AAA"]);
  });
});

describe("portfolio rebalancing", () => {
  it("buys target weights at the next open and sells what drops out", () => {
    const data = dataset([bars("AAA", ROWS), bars("BBB", ROWS)]);
    const w = (s: string, x: number): Signal => ({ symbol: s, action: "BUY", reason: "rank", targetWeight: x });
    const def = scripted("m", { 1: [w("AAA", 0.5), w("BBB", 0.5)], 4: [w("AAA", 0.5)] }, "portfolio");
    const book = new Book(testConfig({ risk: { maxPositionPct: 100, regimeFilter: { enabled: false } } }), data, [{ def, params: {} }], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(1, 3);
    expect(book.state.positions.map((p) => p.symbol).sort()).toEqual(["AAA", "BBB"]);
    const aaa = book.state.positions.find((p) => p.symbol === "AAA")!;
    expect(aaa.qty * 102).toBeLessThanOrEqual(500_000);
    expect(aaa.qty * 102).toBeGreaterThan(490_000);
    book.run(4, 6);
    expect(book.state.positions.map((p) => p.symbol)).toEqual(["AAA"]);
    expect(book.state.trades.find((t) => t.symbol === "BBB")!.exitDay).toBe(book.state.equity[4].day); // d5 open
  });

  it("cuts target weights in half when NIFTY 50 is below its 200-day average", () => {
    const n = 230;
    const rows = Array.from({ length: n }, () => [100, 101, 99, 100, 1000] as [number, number, number, number, number]);
    const falling = bars("NIFTY 50", Array.from({ length: n }, (_, i) => { const c = 20_000 - i * 10; return [c, c + 5, c - 5, c, 0] as [number, number, number, number, number]; }));
    const data = dataset([bars("AAA", rows)], { index: falling });
    const def = scripted("m", { 220: [{ symbol: "AAA", action: "BUY", reason: "r", targetWeight: 1 }] }, "portfolio", { usesRegimeFilter: () => true });
    const book = new Book(testConfig({ risk: { maxPositionPct: 100, regimeFilter: { enabled: true } } }), data, [{ def, params: {} }], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(219, 222);
    const pos = book.state.positions[0];
    expect(pos.qty * 100).toBeLessThanOrEqual(500_000);
    expect(pos.qty * 100).toBeGreaterThan(480_000);
  });

  it("equal weight among picks, capped at 20% a stock, limited to free position slots, held names first", () => {
    const cfg = testConfig({ risk: { maxPositionPct: 20, maxOpenPositions: 3 } });
    const sig = (s: string): Signal => ({ symbol: s, action: "BUY", reason: "r", targetWeight: 0.25 });
    const sigs = ["HELD", "B", "C", "D"].map(sig);
    const w = portfolioWeights(cfg, sigs, { share: 1, slots: 3, held: new Set(["HELD"]), takenByOthers: new Set(["C"]), regime: 0.5 });
    expect([...w.keys()]).toEqual(["HELD", "B", "D"]); // C is held by another strategy
    expect(w.get("HELD")).toBeCloseTo(0.2); // 1/3 capped at 20%
    expect(w.get("B")).toBeCloseTo(0.1); // a new name in a weak market: × 0.5
    const half = portfolioWeights(cfg, sigs.slice(0, 2), { share: 0.5, slots: 3, held: new Set(), takenByOthers: new Set(), regime: 1 });
    expect(half.get("HELD")).toBeCloseTo(0.2); // 0.5 / 2 = 25%, capped at 20%
    expect(portfolioWeights(cfg, sigs, { share: 1, slots: 0, held: new Set(), takenByOthers: new Set(), regime: 1 }).size).toBe(0);
  });

  it("splits the open-position limit between strategies by capital share", () => {
    const data = dataset([bars("AAA", ROWS), bars("BBB", ROWS), bars("CCC", ROWS)]);
    const port = scripted("m", { 1: [{ symbol: "AAA", action: "BUY", reason: "r", targetWeight: 0.3 }, { symbol: "BBB", action: "BUY", reason: "r", targetWeight: 0.3 }] }, "portfolio");
    const swing = scripted("s", { 2: [{ symbol: "CCC", action: "BUY", reason: "r", stop: { level: 95 } }] });
    const book = new Book(testConfig({ risk: { maxOpenPositions: 2, regimeFilter: { enabled: false } } }), data, [{ def: port, params: {}, capitalShare: 0.5 }, { def: swing, params: {}, capitalShare: 0.5 }], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(1, 4);
    // 2 places split 50/50: the portfolio holds its best name, the swing strategy still gets its trade
    expect(book.state.positions.map((p) => p.symbol).sort()).toEqual(["AAA", "CCC"]);
    expect(book.slotsFor("m")).toBe(1);
    expect(splitSlots(10, [{ id: "a", share: 0.5 }, { id: "b", share: 0.25 }, { id: "c", share: 0.25 }])).toEqual(new Map([["a", 5], ["b", 3], ["c", 2]]));
    expect(splitSlots(10, [{ id: "a", share: 1 }])).toEqual(new Map([["a", 10]]));
    // the portfolio used its half of the capital, capped at 20% a stock
    for (const p of book.state.positions) expect(p.qty * p.entryPrice).toBeLessThanOrEqual(200_000 * 1.01);
  });

  it("sizes a swing trade on its strategy's capital share", () => {
    const data = dataset([bars("AAA", ROWS)]);
    const swing = scripted("s", { 1: [{ symbol: "AAA", action: "BUY", reason: "r", stop: { level: 95 } }] });
    const book = new Book(testConfig(), data, [{ def: swing, params: {}, capitalShare: 0.25 }], newBookState("t", 1_000_000), { journalLimit: 100 });
    book.run(1, 3);
    // 1% of ₹2,50,000 = ₹2,500 at risk; (102 − 95) = 7 a share → 357 shares
    expect(book.state.positions[0].qty).toBe(357);
  });
});
