import { describe, expect, it } from "vitest";
import { IndexLists } from "../src/signals/index-lists.js";
import { Scanner } from "../src/signals/scanner.js";
import { ScanScheduler, istClock } from "../src/signals/scheduler.js";
import type { MarketData } from "../src/data/market.js";

const csv = (p: string) => ["Company Name,Symbol", ...Array.from({ length: 60 }, (_, i) => `Co ${i},${p}${i}`)].join("\n");
const fakeFetch = (async (url: string) => new Response(url.includes("nifty100") ? csv("L") : url.includes("midcap") ? csv("M") : csv("S"), { status: 200 })) as unknown as typeof fetch;

function market(live = true): MarketData {
  return { get live() { return live; }, async loadSymbols() {}, hasLoaded() { return true; }, dailyBars() { return []; }, bars() { return []; } } as unknown as MarketData;
}

// 2026-11-30 is a Monday. 04:30 UTC is 10:00 IST.
const MON_10AM_IST = Date.parse("2026-11-30T04:30:00Z");
const MON_4PM_IST = Date.parse("2026-11-30T10:30:00Z");
const SUN_10AM_IST = Date.parse("2026-11-29T04:30:00Z");

describe("market clock", () => {
  it("reports IST weekday and minutes", () => {
    expect(istClock(MON_10AM_IST)).toMatchObject({ day: 1, minutes: 600 });
  });
});

describe("automatic scans", () => {
  it("starts an intraday scan on a weekday during market hours", async () => {
    const lists = new IndexLists(); await lists.refresh(fakeFetch);
    const sch = new ScanScheduler(new Scanner(market(), lists), market());
    expect(sch.tick(MON_10AM_IST)).toBe("started");
  });

  it("does not start again within the 5 minute interval", async () => {
    const lists = new IndexLists(); await lists.refresh(fakeFetch);
    const m = market();
    const sch = new ScanScheduler(new Scanner(m, lists), m, 5 * 60_000);
    sch.tick(MON_10AM_IST);
    // wait for the first run to finish, then check the interval still holds
    await new Promise((r) => setTimeout(r, 50));
    expect(sch.tick(MON_10AM_IST + 60_000)).toBe("skipped");
  });

  it("does nothing on a weekend", async () => {
    const lists = new IndexLists(); await lists.refresh(fakeFetch);
    const m = market();
    expect(new ScanScheduler(new Scanner(m, lists), m).tick(SUN_10AM_IST)).toBe("skipped");
  });

  it("does nothing when Kite is not connected", async () => {
    const lists = new IndexLists(); await lists.refresh(fakeFetch);
    const m = market(false);
    expect(new ScanScheduler(new Scanner(m, lists), m).tick(MON_10AM_IST)).toBe("skipped");
  });

  it("runs one scan after the close each day", async () => {
    const lists = new IndexLists(); await lists.refresh(fakeFetch);
    const m = market();
    const sch = new ScanScheduler(new Scanner(m, lists), m, 60 * 60_000 * 24);
    expect(sch.tick(MON_4PM_IST)).toBe("started");
    await new Promise((r) => setTimeout(r, 50));
    expect(sch.tick(MON_4PM_IST + 60_000)).toBe("skipped");
  });
});
