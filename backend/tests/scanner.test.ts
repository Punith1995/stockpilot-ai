import { describe, expect, it } from "vitest";
import { IndexLists } from "../src/signals/index-lists.js";
import { Scanner } from "../src/signals/scanner.js";
import type { MarketData } from "../src/data/market.js";
import type { Candle } from "../src/domain/candles.js";

const DAY = 86_400_000;
/** 400 daily bars: a dip, then a steady rise. Deterministic. */
function dailyFor(seed: number): Candle[] {
  const out: Candle[] = [];
  let p = 100 + seed;
  for (let i = 0; i < 400; i++) {
    const drift = i < 300 ? -0.3 : 0.6;
    const wiggle = Math.sin((i + seed) / 3) * 0.8;
    p = Math.max(5, p + drift + wiggle);
    out.push({ time: Date.parse("2026-01-05T04:30:00Z") + i * DAY, open: p, high: p + 1, low: p - 1, close: p, volume: 1000 + i });
  }
  return out;
}

function csvFor(prefix: string): string {
  const rows = Array.from({ length: 60 }, (_, i) => `Co ${i},Ind,${prefix}${i},EQ,ISIN${i}`);
  return ["Company Name,Industry,Symbol,Series,ISIN Code", ...rows].join("\n");
}

function fakeFetch(): typeof fetch {
  return (async (url: string) => {
    const body = url.includes("nifty100") ? csvFor("LRG") : url.includes("midcap") ? csvFor("MID") : csvFor("SML");
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
}

function stubMarket(live: boolean): MarketData {
  return {
    get live() { return live; },
    async loadSymbols() { /* already cached in the stub */ },
    hasLoaded() { return true; },
    dailyBars(sym: string) { return dailyFor(sym.length + sym.charCodeAt(sym.length - 1)); },
    bars() { return []; },
  } as unknown as MarketData;
}

async function waitDone(s: Scanner) {
  for (let i = 0; i < 200 && s.running; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("index lists", () => {
  it("loads the three groups and tags each stock", async () => {
    const lists = new IndexLists();
    await lists.refresh(fakeFetch());
    const st = lists.status();
    expect(st.groups.map((g) => g.count)).toEqual([60, 60, 60]);
    expect(lists.groupOf("LRG3")).toBe("large");
    expect(lists.groupOf("MID3")).toBe("mid");
    expect(lists.groupOf("NOPE")).toBeNull();
  });

  it("keeps the error when a download fails", async () => {
    const lists = new IndexLists();
    await lists.refresh((async () => new Response("no", { status: 503 })) as unknown as typeof fetch);
    expect(lists.status().groups[0].error).toMatch(/HTTP 503/);
    expect(lists.symbolsFor(["large", "mid", "small"])).toHaveLength(0);
  });
});

describe("scanner", () => {
  it("refuses to scan when Kite is not connected", async () => {
    const lists = new IndexLists();
    await lists.refresh(fakeFetch());
    const s = new Scanner(stubMarket(false), lists);
    expect(() => s.start(["large"])).toThrow(/Connect Kite/);
  });

  it("scores every stock in the chosen group and stores the rows", async () => {
    const lists = new IndexLists();
    await lists.refresh(fakeFetch());
    const s = new Scanner(stubMarket(true), lists);
    const run = s.start(["large"]);
    expect(run.total).toBe(60);
    await waitDone(s);
    expect(s.state?.status).toBe("done");
    expect(s.state?.done).toBe(60);
    const { rows, lastRunAt } = s.results("1D", "large");
    expect(lastRunAt).not.toBeNull();
    expect(rows.length).toBe(60);
    for (const r of rows) {
      expect(r.group).toBe("large");
      expect(r.daily).not.toBeNull();
      expect(r.weekly).not.toBeNull();
      expect(Object.keys(r.tabs).sort()).toEqual(["sell1", "sell2", "sell3", "sell4", "sell5", "tab1", "tab2", "tab3", "tab4", "tab5"]);
    }
  });

  it("a new scan of one group keeps the other groups' rows", async () => {
    const lists = new IndexLists();
    await lists.refresh(fakeFetch());
    const s = new Scanner(stubMarket(true), lists);
    s.start(["large"]);
    await waitDone(s);
    s.start(["mid"]);
    await waitDone(s);
    expect(s.results("1D", "large").rows).toHaveLength(60);
    expect(s.results("1D", "mid").rows).toHaveLength(60);
  });
});
