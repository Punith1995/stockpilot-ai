import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { Engine } from "../src/engine/service.js";
import { IndexLists } from "../src/signals/index-lists.js";
import { barsToCandles, dayToMs } from "../src/engine/data/bars.js";
import { emptyPaperState } from "../src/engine/paper/executor.js";
import { parseEngineConfig } from "../src/engine/config.js";
import type { Candle } from "../src/domain/candles.js";
import { barsFromCloses } from "./engine-helpers.js";

const TOKEN = "test-admin-token-123456";
const env = loadEnv({ NODE_ENV: "test", ADMIN_TOKEN: TOKEN, ENCRYPTION_KEY: "k".repeat(32) });
const H = { "X-Admin-Token": TOKEN };

/** A fake Kite: `days` of daily candles ending on `endDay`, for every symbol. */
function fakeSource(endDay: () => number, days = 500) {
  const series = (sym: string, drift: number): Candle[] => {
    const closes = Array.from({ length: days }, (_, i) => 100 * (1 + drift) ** i * (1 + 0.03 * Math.sin(i / 4 + sym.length)));
    const vols = closes.map((_, i) => (i % 17 === 0 ? 4000 : 1000));
    const b = barsFromCloses(sym, closes, vols, 0.8, endDay() - days + 1);
    return barsToCandles(b);
  };
  let calls = 0;
  return {
    get calls() { return calls; },
    connected: true,
    async fetchDaily(sym: string, n: number) { calls++; return series(sym, 0.001 + (sym.charCodeAt(0) % 5) * 0.0004).filter((c) => c.time >= dayToMs(endDay() - n)); },
    async fetchIndexDaily(_name: string, n: number) { calls++; return series("NIFTY", 0.0008).filter((c) => c.time >= dayToMs(endDay() - n)); },
  };
}

/** Every NSE list (scan groups, NIFTY 50, NIFTY 200) gets the same symbols, padded to the minimum list size. */
async function listsWith(symbols: string[]): Promise<IndexLists> {
  const all = [...symbols, ...Array.from({ length: 50 }, (_, k) => `PAD${k}`)];
  const csv = ["Company Name,Industry,Symbol", ...all.map((s, k) => `Co ${s},Ind${k % 3},${s}`)].join("\n");
  const lists = new IndexLists();
  await lists.refresh((async () => new Response(csv, { status: 200 })) as unknown as typeof fetch);
  return lists;
}

/** Today as an IST day number: the history store compares against the real clock. */
const TODAY = Math.floor((Date.now() + 19_800_000) / 86_400_000);

const waitJob = async (engine: Engine, id: string) => {
  for (let k = 0; k < 400; k++) {
    const j = engine.job(id);
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("job did not finish");
};

describe("paper executor", () => {
  it("catches up missed days, fills yesterday's signals at the next open, and round-trips a backup", async () => {
    const start = TODAY - 40;
    let end = start;
    const src = fakeSource(() => end);
    const lists = await listsWith(["AAA", "BBB", "CCC", "DDD"]);
    const cfg = parseEngineConfig({ costs: { slippageBps: 5 }, paper: { books: [{ id: "swing", name: "Swing", strategies: ["rsi2-pullback", "ema-trend-cross"], capital: 500000 }] }, strategies: { "ema-trend-cross": { adxMin: 0 }, "rsi2-pullback": { entryRsi: 40 } } });
    const engine = new Engine(lists, src, cfg, false);

    let job = engine.startPaperRun();
    while (job.status === "running") await new Promise((r) => setTimeout(r, 25));
    expect(job.error).toBeNull();
    const first = engine.paper.state.books.swing;
    expect(first.lastDay).toBe(end);
    expect(first.trades.length).toBe(0); // a new book only makes signals on its first day

    end += 30; // a month later
    job = engine.startPaperRun();
    while (job.status === "running") await new Promise((r) => setTimeout(r, 25));
    expect(job.result!.reports[0].daysProcessed).toBe(30);
    const book = engine.paper.state.books.swing;
    expect(book.lastDay).toBe(end);
    expect(book.journal.some((j) => j.kind === "FILL")).toBe(true);
    for (const p of book.positions) expect(p.entryDay).toBeGreaterThan(start); // filled after the first run's signal day

    const backup = JSON.parse(JSON.stringify(engine.paper.export()));
    engine.paper.reset();
    expect(engine.paper.state.books.swing).toBeUndefined();
    engine.paper.import(backup);
    expect(engine.paper.state.books.swing.lastDay).toBe(end);
    expect(() => engine.paper.import({ version: 1, books: { x: { cash: "lots" } } })).toThrow(/not a StockPilot/);
    expect(() => engine.paper.import(emptyPaperState())).not.toThrow();
  });
});

describe("engine API", () => {
  const { app, engine } = createApp(env);

  it("lists the eight strategies with their parameters", async () => {
    const res = await request(app).get("/api/v1/engine/strategies");
    expect(res.status).toBe(200);
    expect(res.body.items.map((s: { number: number }) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.body.items.find((s: { id: string }) => s.id === "ema-trend-cross").params.adxMin).toBe(20);
  });

  it("needs the admin token to change parameters and rejects bad values", async () => {
    expect((await request(app).put("/api/v1/engine/strategies/ema-trend-cross/params").send({ params: { adxMin: 25 } })).status).toBe(401);
    const ok = await request(app).put("/api/v1/engine/strategies/ema-trend-cross/params").set(H).send({ params: { adxMin: 25 } });
    expect(ok.status).toBe(200);
    expect(ok.body.params.adxMin).toBe(25);
    expect(ok.body.edited).toBe(true);
    const bad = await request(app).put("/api/v1/engine/strategies/ema-trend-cross/params").set(H).send({ params: { entry: "Z" } });
    expect(bad.status).toBe(400);
    const reset = await request(app).delete("/api/v1/engine/strategies/ema-trend-cross/params").set(H);
    expect(reset.body.params.adxMin).toBe(20);
  });

  it("explains that history must be loaded before a backtest", async () => {
    const res = await request(app).post("/api/v1/engine/backtests").set(H).send({ strategies: ["momentum-30"] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NO_HISTORY");
  });

  it("reports data status and accepts an uploaded results calendar", async () => {
    const st = await request(app).get("/api/v1/engine/data");
    expect(st.body.reference.map((r: { kind: string }) => r.kind)).toEqual(["constituents", "fundamentals", "results"]);
    const up = await request(app).post("/api/v1/engine/data/files/results").set(H).set("Content-Type", "text/csv").send("symbol,date\nAAA,2025-01-20\n");
    expect(up.status).toBe(200);
    expect(up.body.rows).toBe(1);
    expect(engine.results).not.toBeNull();
  });

  it("restores a paper backup larger than the normal request limit", async () => {
    const big = { ...emptyPaperState(), lastRunAt: "x".repeat(100_000) };
    const res = await request(app).post("/api/v1/engine/paper/import").set(H).send(big);
    expect(res.status).toBe(200);
    expect((await request(app).get("/api/v1/engine/paper")).body.mode).toBe("PAPER");
  });
});

describe("backtest jobs", () => {
  it("runs a backtest with walk-forward and sensitivity, and exports CSVs", async () => {
    const end = TODAY - 5;
    const lists = await listsWith(["AAA", "BBB", "CCC", "DDD", "EEE"]);
    const engine = new Engine(lists, fakeSource(() => end, 1500), parseEngineConfig({ backtest: { walkForward: { trainYears: 1, testYears: 0.5 } } }), false);
    const load = engine.loadHistory(5);
    while (load.status === "running") await new Promise((r) => setTimeout(r, 25));
    expect(load.status).toBe("done");
    const job = engine.startBacktest({ strategies: ["rsi2-pullback"], years: 3, params: { "rsi2-pullback": { entryRsi: 30 } }, analyses: { walkForward: true, sensitivity: true } });
    const done = await waitJob(engine, job.id);
    expect(done.error).toBeNull();
    const res = done.result as { run: { metrics: { days: number } }; sensitivity: unknown[]; walkForward: { folds: unknown[] }; warnings: string[] };
    expect(res.run.metrics.days).toBeGreaterThan(500);
    expect(res.sensitivity.length).toBe(5);
    expect(res.walkForward.folds.length).toBeGreaterThan(0);
    expect(res.warnings.join(" ")).toMatch(/survivorship/);
    expect(engine.paper.state.backtestDd["rsi2-pullback"]).toBeDefined();

    const cmp = engine.startCompare(3);
    const c = await waitJob(engine, cmp.id);
    const rows = (c.result as { rows: { id: string; blocked: string | null }[] }).rows;
    expect(rows.length).toBe(8);
    expect(rows.find((r) => r.id === "quality-value")!.blocked).toMatch(/fundamentals/);
    expect(rows.find((r) => r.id === "post-earnings-drift")!.blocked).toMatch(/results/);
  });
});
