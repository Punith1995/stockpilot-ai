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
      [{ strategyId: "ema-cross", symbol: "BBB", stop: 55, target1: null, target2: null }],
      quotes,
    );
    expect(Object.keys(rows).sort()).toEqual(["pos:ema-cross|BBB", "s1"]);
    expect(rows.s1).toMatchObject({ kind: "BUY", last: 100, changePct: 2.04, alert: "AT_BUY" });
    expect(rows["pos:ema-cross|BBB"]).toMatchObject({ kind: "POSITION", alert: "STOP_HIT" });
  });
});
