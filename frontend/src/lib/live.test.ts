import { describe, expect, it } from "vitest";
import { liveText } from "./live";

describe("liveText", () => {
  it("tells a buy alert whether it can be bought now", () => {
    expect(liveText("AT_BUY", "BUY")).toEqual({ text: "At the buy level: can buy", tone: "up" });
    expect(liveText("ABOVE_BUY", "BUY").text).toContain("don't chase");
    expect(liveText("STOP_HIT", "BUY").tone).toBe("down");
  });

  it("tells an open trade to sell at the stop or a target", () => {
    expect(liveText("STOP_HIT", "POSITION").text).toBe("Stop hit: sell at the next open");
    expect(liveText("TARGET_1", "POSITION").text).toContain("Target 1");
  });
});
