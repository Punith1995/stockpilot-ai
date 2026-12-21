import { describe, expect, it } from "vitest";
import { buildLiveAlerts, liveAlert, livePrice } from "../src/engine/live.js";

const lv = { entry: 100, stop: 95, target1: 110, target2: 115 };

describe("liveAlert", () => {
  it("flags a buy at the buy level, within the band above it", () => {
    expect(liveAlert(100, lv, "BUY")).toBe("AT_BUY");
    expect(liveAlert(100.9, lv, "BUY")).toBe("AT_BUY");
  });

  it("does not chase a price that has run above the buy band", () => {
    expect(liveAlert(102, lv, "BUY")).toBe("ABOVE_BUY");
  });

  it("checks the stop before the targets and says skip for a buy below the stop", () => {
    expect(liveAlert(95, lv, "BUY")).toBe("STOP_HIT");
    expect(liveAlert(94, lv, "BUY")).toBe("STOP_HIT");
  });

  it("reports target 1 and target 2 for buys already past them", () => {
    expect(liveAlert(110, lv, "BUY")).toBe("TARGET_1");
    expect(liveAlert(115, lv, "BUY")).toBe("TARGET_2");
  });

  it("gives an open position its stop and targets but no buy flag", () => {
    expect(liveAlert(99, lv, "POSITION")).toBeNull();
    expect(liveAlert(96, lv, "POSITION")).toBeNull();
    expect(liveAlert(95, lv, "POSITION")).toBe("STOP_HIT");
    expect(liveAlert(111, lv, "POSITION")).toBe("TARGET_1");
  });

  it("leaves a missing target out of the check", () => {
    expect(liveAlert(500, { entry: 100, stop: 95, target1: null, target2: null }, "BUY")).toBe("ABOVE_BUY");
  });
});

describe("livePrice", () => {
  it("rounds the price and gives the change from the previous close", () => {
    expect(livePrice({ last: 102.456, prevClose: 100 })).toEqual({ last: 102.46, prevClose: 100, changePct: 2.46 });
  });
});

describe("buildLiveAlerts", () => {
  const quotes = { AAA: { last: 100, prevClose: 98 }, BBB: { last: 50, prevClose: 52 } };

  it("checks fresh buy alerts with levels and open positions, and skips stocks with no quote", () => {
    const rows = buildLiveAlerts(
      [
        { key: "s1", symbol: "AAA", type: "BUY", fresh: true, levels: { entry: 100, stop: 95, target1: 110, target2: null } },
        { key: "s2", symbol: "BBB", type: "BUY", fresh: false, levels: { entry: 50, stop: 45, target1: 60, target2: null } },
        { key: "s3", symbol: "ZZZ", type: "BUY", fresh: true, levels: { entry: 1, stop: 0.5, target1: 2, target2: null } },
        { key: "s4", symbol: "AAA", type: "EXIT", fresh: true, levels: null },
      ],
      [{ strategyId: "ema-original", symbol: "BBB", stop: 55, target1: null, target2: null }],
      quotes,
    );
    expect(Object.keys(rows).sort()).toEqual(["pos:ema-original|BBB", "s1"]);
    expect(rows.s1).toMatchObject({ kind: "BUY", last: 100, changePct: 2.04, alert: "AT_BUY" });
    expect(rows["pos:ema-original|BBB"]).toMatchObject({ kind: "POSITION", alert: "STOP_HIT" });
  });
});

import { withTodayCandle } from "../src/engine/live.js";
import { barsFromCandles, dayToMs } from "../src/engine/data/bars.js";

describe("withTodayCandle", () => {
  const day0 = 20000;
  const hist = barsFromCandles("AAA", [
    { time: dayToMs(day0 - 1), open: 90, high: 92, low: 89, close: 91, volume: 1 },
    { time: dayToMs(day0), open: 95, high: 99, low: 94, close: 98, volume: 1 },
  ]);
  const q = { last: 101, open: 97, high: 102, low: 96, prevClose: 98, volume: 500 };

  it("adds a candle for today after the last closed day", () => {
    const b = withTodayCandle(hist, "AAA", day0 + 1, q)!;
    expect(b.length).toBe(3);
    expect(b.c[2]).toBe(101);
    expect(b.v[2]).toBe(500);
  });

  it("replaces today's candle when it is already there, without adding a day", () => {
    const b = withTodayCandle(hist, "AAA", day0, q)!;
    expect(b.length).toBe(2);
    expect(b.c[1]).toBe(101);
    expect(b.h[1]).toBe(102);
    expect(b.l[1]).toBe(96);
  });

  it("does nothing before today has a trade", () => {
    expect(withTodayCandle(hist, "AAA", day0 + 1, { ...q, open: 0 })).toBeNull();
  });

  it("starts a stock with no history from today's candle", () => {
    expect(withTodayCandle(undefined, "NEW", day0, q)!.length).toBe(1);
  });
});
