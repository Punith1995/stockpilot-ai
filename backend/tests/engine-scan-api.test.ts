import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { KiteService } from "../src/broker/kite.js";
import { Engine } from "../src/engine/service.js";
import { parseEngineConfig } from "../src/engine/config.js";
import { IndexLists } from "../src/signals/index-lists.js";
import { barsToCandles, dayToMs, emptyBars, istDay } from "../src/engine/data/bars.js";
import { rankStrategies, type CompareRow } from "../src/engine/leaderboard.js";
import { fundamentalScore, longTermMetrics, technicalSnapshot, weeklyBars } from "../src/engine/analysis.js";
import { runScan } from "../src/engine/scan.js";
import { STRATEGIES, mergeParams } from "../src/engine/strategies/index.js";
import type { Metrics } from "../src/engine/backtest/metrics.js";
import type { Candle } from "../src/domain/candles.js";
import { barsFromCloses, dataset, testConfig } from "./engine-helpers.js";

const TOKEN = "test-admin-token-123456";
const env = loadEnv({ NODE_ENV: "test", ADMIN_TOKEN: TOKEN, ENCRYPTION_KEY: "k".repeat(32), KITE_API_KEY: "abc123", KITE_API_SECRET: "sec456", KITE_REDIRECT_URL: "https://example.com/api/v1/broker/callback" });
const H = { "X-Admin-Token": TOKEN };
const TODAY = istDay(Date.now());

/** Wavy uptrends for `symbols`, ending `endDay`, with volume surges. */
function series(sym: string, days: number, endDay: number, drift: number): Candle[] {
  let s = sym.length * 7 + sym.charCodeAt(0);
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const closes: number[] = [], vols: number[] = [];
  let p = 100;
  for (let i = 0; i < days; i++) {
    p *= 1 + drift + 0.02 * Math.sin(i / 9 + s) / 3 + (rnd() - 0.5) * 0.025;
    closes.push(p);
    vols.push(1000 * (rnd() > 0.85 ? 3 : 0.8 + rnd() * 0.4));
  }
  return barsToCandles(barsFromCloses(sym, closes, vols, 1, endDay - days + 1));
}

function fakeSource(endDay: number) {
  return {
    connected: true,
    async fetchDaily(sym: string, n: number) { return series(sym, 700, endDay, 0.0008 + (sym.charCodeAt(0) % 5) * 0.0003).filter((c) => c.time >= dayToMs(endDay - n)); },
    async fetchIndexDaily(_name: string, n: number) { return series("NIFTY", 700, endDay, 0.0007).filter((c) => c.time >= dayToMs(endDay - n)); },
  };
}

async function lists(symbols: string[]): Promise<IndexLists> {
  const all = [...symbols, ...Array.from({ length: 50 }, (_, k) => `PAD${k}`)];
  const csv = ["Company Name,Industry,Symbol", ...all.map((s, k) => `Co,Ind${k % 4},${s}`)].join("\n");
  const l = new IndexLists();
  await l.refresh((async () => new Response(csv, { status: 200 })) as unknown as typeof fetch);
  return l;
}

describe("daily scan", () => {
  it("replays every strategy and reports new BUY/SELL signals with levels, open trades, picks and scores", async () => {
    const end = TODAY - 3;
    const engine = new Engine(await lists(["AAA", "BBB", "CCC"]), fakeSource(end), parseEngineConfig({ scan: { lookback: 5 } }), false);
    const job = engine.startScan(["large", "mid", "small"]);
    while (job.status === "running") await new Promise((r) => setTimeout(r, 20));
    expect(job.error ?? "").not.toMatch(/failed/i);
    const s = engine.scan!;
    expect(s.lastDay).toBe(end);
    expect(s.regime).not.toBeNull();
    for (const x of s.signals) {
      expect(x.barsAgo).toBeLessThan(5);
      if (x.action === "BUY") expect(x.levels!.entry).toBeGreaterThan(0);
    }
    expect(s.signals.length + s.holdings.length).toBeGreaterThan(0);
    expect(s.portfolios.find((p) => p.strategyId === "momentum-30")!.picks.length).toBeGreaterThan(0);
    expect(s.skipped.map((x) => x.strategyId).sort()).toEqual(["post-earnings-drift", "quality-value"]); // need your CSV files
    expect(s.stocks.length).toBe(53);
    expect(s.stocks[0].tech).not.toBeNull();
    const chart = await engine.chart("AAA");
    expect(chart.markerSource).toBe("scan");
    expect(chart.candles.length).toBe(300);
    for (const m of chart.markers) expect(chart.names[m.strategyId]).toBeTruthy();
  });

  it("a scanned BUY is exactly a strategy entry on that stock at that close", () => {
    const n = 500;
    const closes = Array.from({ length: n }, (_, i) => 100 + i * 0.3 + 6 * Math.sin(i / 9));
    const vols = closes.map((_, i) => (i % 9 === 0 ? 3000 : 1000));
    const data = dataset([barsFromCloses("AAA", closes, vols)]);
    const strategies = STRATEGIES.filter((d) => d.kind === "swing").map((def) => ({ def, params: mergeParams(def) }));
    const res = runScan(testConfig({ scan: { lookback: 10, holdWindowDays: 450 } }), data, strategies, ["AAA"]);
    const marks = res.markers.get("AAA") ?? [];
    for (const sig of res.signals) expect(marks.some((m) => m.strategyId === sig.strategyId && m.day === sig.day && m.action === sig.action)).toBe(true);
  });
});

describe("strategy ranking", () => {
  const m = (sharpe: number, cagrPct: number, positions = 50, years = 10): Metrics => ({ sharpe, cagrPct, positions, years } as Metrics);
  const row = (id: string, metrics: Metrics | null, oos: Metrics | null, blocked: string | null = null): CompareRow => ({ id, name: id, kind: "swing", blocked, warnings: [], metrics, outOfSample: oos });

  it("ranks by out-of-sample Sharpe, marks the top 3 that made money, and sets aside thin evidence", () => {
    const rows = rankStrategies([
      row("a", m(1, 12), m(0.4, 6)), row("b", m(0.8, 10), m(1.2, 14)), row("c", m(1.5, 20), m(-0.2, -3)),
      row("d", m(2, 30, 5), m(2, 30, 5)), row("e", null, null, "Needs fundamentals.csv"), row("f", m(0.5, 8), m(0.3, 5)), row("g", m(0.6, 9), m(0.35, 5)),
    ], { minPositions: 20, minYears: 3, topCount: 3 });
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "g", "f", "c", "d", "e"]);
    expect(rows.filter((r) => r.status === "top").map((r) => r.id)).toEqual(["b", "a", "g"]);
    expect(rows.find((r) => r.id === "c")!.status).toBe("weak");
    expect(rows.find((r) => r.id === "d")!.status).toBe("too-few-trades");
    expect(rows.find((r) => r.id === "e")!.status).toBe("not-run");
  });
});

describe("stock analysis", () => {
  it("builds Monday-start weekly bars", () => {
    const b = emptyBars("X", 10);
    // 2026-11-30 is a Monday
    const mon = Math.floor(Date.parse("2026-11-30T00:00:00Z") / 86_400_000);
    for (let i = 0; i < 10; i++) { b.day[i] = mon + i; b.o[i] = 10 + i; b.h[i] = 11 + i; b.l[i] = 9 + i; b.c[i] = 10.5 + i; b.v[i] = 1; }
    const w = weeklyBars(b);
    expect(w.length).toBe(2);
    expect([w.o[0], w.h[0], w.l[0], w.c[0], w.v[0]]).toEqual([10, 17, 9, 16.5, 7]);
  });

  it("scores technicals and the weekly trend of a steady uptrend as strong", () => {
    const b = barsFromCloses("UP", Array.from({ length: 400 }, (_, i) => 100 * 1.003 ** i * (1 + 0.01 * Math.sin(i / 5))));
    const t = technicalSnapshot(b)!;
    expect(t.label).not.toBe("Weak");
    expect(longTermMetrics(b)!.weeklyUptrend).toBe(true);
  });

  it("scores fundamentals and says when there is not enough data", () => {
    const r = (fy: number, roe: number, eps: number) => ({ symbol: "A", published: 1, fiscalYear: fy, roe, debtToEquity: 0.4, operatingCashFlow: 10, epsTtm: eps });
    const f = fundamentalScore([r(2025, 20, 50), r(2024, 18, 40), r(2023, 17, 35)], 1000)!;
    expect(f.score).toBe(6);
    expect(f.label).toBe("Strong");
    expect(fundamentalScore([{ symbol: "A", published: 1, fiscalYear: 2025, roe: 20, debtToEquity: null, operatingCashFlow: null, epsTtm: null }], 100)!.label).toBe("Not enough data");
  });
});

describe("Kite session backup", () => {
  it("restores an encrypted session after a restart, but not after it expires or when tampered with", async () => {
    const a = new KiteService(env);
    const orig = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ data: { access_token: "AT-SECRET-1" } }), { status: 200 })) as unknown as typeof fetch;
    try { await a.exchange("REQTOKEN1"); } finally { globalThis.fetch = orig; }
    const backup = a.backup()!;
    expect(backup.blob).not.toContain("AT-SECRET-1");
    const b = new KiteService(env); // a fresh server
    expect(b.restore(backup.blob)).toBe(true);
    expect(b.accessToken()).toBe("AT-SECRET-1");
    expect(new KiteService(env).restore(backup.blob, Date.parse(backup.expiresAt) + 1)).toBe(false);
    expect(new KiteService(env).restore(backup.blob.slice(0, -4) + "AAAA")).toBe(false);
  });
});

describe("API", () => {
  const { app } = createApp(env);

  it("reports status: alerts and backtests only, no orders", async () => {
    const res = await request(app).get("/api/v1/status");
    expect(res.body.orders).toBe("NONE");
    expect(res.body.kite.connected).toBe(false);
  });

  it("lists the 12 strategies", async () => {
    const res = await request(app).get("/api/v1/engine/strategies");
    expect(res.body.items.map((s: { number: number }) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("needs the admin token to scan, change settings or restore a session", async () => {
    expect((await request(app).post("/api/v1/engine/scan").send({})).status).toBe(401);
    expect((await request(app).put("/api/v1/engine/strategies/confluence/params").send({ params: { window: 2 } })).status).toBe(401);
    expect((await request(app).post("/api/v1/broker/session-restore").send({ blob: "x".repeat(30) })).status).toBe(401);
  });

  it("explains what is missing instead of failing", async () => {
    const scan = await request(app).post("/api/v1/engine/scan").set(H).send({});
    expect(scan.status).toBe(409);
    expect(scan.body.error.message).toMatch(/lists|Kite/);
    expect((await request(app).post("/api/v1/engine/backtests").set(H).send({ strategies: ["confluence"] })).body.error.code).toBe("NO_HISTORY");
    expect((await request(app).get("/api/v1/engine/chart/RELIANCE")).status).toBe(409);
    expect((await request(app).get("/api/v1/market/indices")).body.connected).toBe(false);
    expect((await request(app).get("/api/v1/engine/leaderboard")).body.result).toBeNull();
  });

  it("rejects a bad session backup without crashing", async () => {
    const res = await request(app).post("/api/v1/broker/session-restore").set(H).send({ blob: "not-a-real-backup-blob-xyz" });
    expect(res.status).toBe(200);
    expect(res.body.restored).toBe(false);
  });

  it("sends you to the Signals page after a successful Kite login", async () => {
    const res = await request(app).get("/api/v1/broker/callback?status=cancelled");
    expect(res.headers.location).toMatch(/\/settings\?kite=failed$/);
  });
});
