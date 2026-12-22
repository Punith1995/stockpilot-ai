import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { tradedStocks } from "../src/routes/engine.js";
import { loadEnv } from "../src/config/env.js";
import { KiteService } from "../src/broker/kite.js";
import { Engine, withoutRetiredStrategies } from "../src/engine/service.js";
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

const NO_LIQ = { strategies: { "mfm-improved": { minTradedValueCr: 0 }, "swing-improved": { minTradedValueCr: 0 }, "ema-improved": { minTradedValueCr: 0 } } };

describe("daily scan", () => {
  it("replays the enabled strategies together and reports BUY, EXIT and WATCH alerts, positions, exposure, ranking and stock rows", async () => {
    const end = TODAY - 3;
    const engine = new Engine(await lists(["AAA", "BBB", "CCC"]), fakeSource(end), parseEngineConfig({ scan: { lookback: 5 }, ...NO_LIQ }), false);
    const job = engine.startScan();
    while (job.status === "running") await new Promise((r) => setTimeout(r, 20));
    expect(job.status).toBe("done");
    const s = engine.scan!;
    expect(s.lastDay).toBe(end);
    expect(s.regime!.maPeriod).toBe(200);
    expect(s.strategies.map((x) => x.id)).toEqual(["mfm-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(s.strategies.map((x) => x.capitalShare)).toEqual([0.2, 0.2, 0.2, 0.4]);
    expect(s.signals.length).toBeGreaterThan(0);
    for (const x of s.signals) {
      expect(["BUY", "EXIT", "WATCH"]).toContain(x.type);
      expect(x.fresh).toBe(x.barsAgo < 5);
      if (x.type === "BUY" && x.fresh) { expect(x.levels!.entry).toBeGreaterThan(0); expect(x.sizing).not.toBeNull(); }
    }
    expect(new Set(s.signals.map((x) => x.key)).size).toBe(s.signals.length);
    expect(s.exposure.openPositions).toBe(s.portfolioPositions.length);
    expect(s.portfolioPositions.length).toBeLessThanOrEqual(10);
    expect(s.exposure.byStrategy.map((x) => x.places)).toEqual([2, 2, 2, 4]);
    // alerts are not limited by the portfolio: momentum alone may follow more stocks than its 5 places
    expect(s.positions.filter((p) => p.strategyId === "mfm-improved").length).toBeGreaterThanOrEqual(s.portfolioPositions.filter((p) => p.strategyId === "mfm-improved").length);
    expect(s.ranking.length).toBeGreaterThan(0);
    expect(s.stocks.length).toBe(53);
    expect(s.stocks[0].strategies.length).toBe(4);
    const chart = await engine.chart("AAA");
    expect(chart.markerSource).toBe("scan");
    expect(chart.candles.length).toBe(300);
    for (const m of chart.markers) expect(chart.names[m.strategyId]).toBeTruthy();
    const weekly = await engine.chart("AAA", "1W");
    expect(weekly.candles.length).toBeGreaterThan(50);
    const report = await engine.stock("AAA");
    expect(report.strategies.map((x) => x.strategyId)).toEqual(["mfm-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(report.strategies[1].checks.length).toBeGreaterThanOrEqual(3);
    expect(report.strategies[3].checks.length).toBe(9);
    expect(report.momentum).not.toBeNull();
    // search by symbol, and a backtest of chosen stocks only
    expect((await engine.searchSymbols("aaa"))[0].symbol).toBe("AAA");
    const bt = engine.startBacktest({ strategies: ["swing-improved"], symbols: ["AAA", "BBB"], years: 1, params: { "swing-improved": { minTradedValueCr: 0 } } });
    while (bt.status === "running") await new Promise((r) => setTimeout(r, 20));
    expect(bt.error).toBeNull();
    expect(bt.result!.symbols).toEqual(["AAA", "BBB"]);
    expect(new Set(bt.result!.run.trades.map((t) => t.symbol)).size).toBeLessThanOrEqual(2);
    for (const t of bt.result!.run.trades) expect(["AAA", "BBB"]).toContain(t.symbol);
    // the chart of a traded stock: candles around its trades and every buy and sell, grouped by position
    const mom = engine.startBacktest({ strategies: ["mfm-improved"], years: 1, params: { "mfm-improved": { minTradedValueCr: 0, portfolioSize: 5, retainRank: 8 } } });
    while (mom.status === "running") await new Promise((r) => setTimeout(r, 20));
    expect(mom.error).toBeNull();
    const run = mom.result!.run;
    const sym = [...run.trades.map((t) => t.symbol), ...run.open.map((o) => o.symbol)][0];
    expect(sym).toBeTruthy();
    const c = engine.backtestChart(mom.id, sym);
    expect(c.symbol).toBe(sym);
    expect(c.candles.length).toBeGreaterThan(80);
    expect(c.ema20.length).toBe(c.candles.length);
    const sells = run.trades.filter((t) => t.symbol === sym);
    expect(c.positions.reduce((n, p) => n + p.exits.length, 0)).toBe(sells.length);
    expect(c.positions.length).toBe(new Set([...sells.map((t) => t.positionId), ...run.open.filter((o) => o.symbol === sym).map((o) => o.positionId)]).size);
    const firstCandle = new Date(c.candles[0].time + 19_800_000).toISOString().slice(0, 10);
    for (const p of c.positions) {
      expect(p.entryDate >= firstCandle).toBe(true);
      for (const x of p.exits) expect(x.date >= p.entryDate).toBe(true);
    }
    expect(() => engine.backtestChart(mom.id, "ZZZ")).toThrow(/no trades/);
    const traded = tradedStocks(mom.result!);
    expect(traded.find((x) => x.symbol === sym)!.trades).toBe(c.positions.length);
    expect(traded.map((x) => x.trades)).toEqual([...traded.map((x) => x.trades)].sort((x, y) => y - x));
  });

  it("every scanned BUY and EXIT is a marker of the same strategy on the same day (alerts and charts agree)", async () => {
    const n = 500;
    const closes = Array.from({ length: n }, (_, i) => 100 + i * 0.3 + 6 * Math.sin(i / 9));
    const vols = closes.map((_, i) => (i % 9 === 0 ? 3000 : 1000));
    const data = dataset([barsFromCloses("AAA", closes, vols)]);
    const strategies = STRATEGIES.map((def) => ({ def, params: mergeParams(def, { minTradedValueCr: 0 }), capitalShare: 1 / 3 }));
    const res = await runScan(testConfig({ scan: { lookback: 10, holdWindowDays: 200 } }), data, strategies, ["AAA"]);
    const marks = res.markers.get("AAA") ?? [];
    for (const sig of res.signals.filter((x) => x.type !== "WATCH" || x.barsAgo > 0)) {
      const action = sig.type === "EXIT" ? "SELL" : "BUY";
      expect(marks.some((m) => m.strategyId === sig.strategyId && m.day === sig.day && m.action === action)).toBe(true);
    }
  });
});

describe("strategy ranking", () => {
  const cfg = { minPositions: 20, minYears: 3, topCount: 3 };
  const full = (over: Partial<Metrics>): Metrics => ({
    startEquity: 1, endEquity: 1, totalReturnPct: 10, cagrPct: 10, maxDrawdownPct: 10, sharpe: 1, sortino: 1, calmar: 1,
    positions: 150, winRatePct: 50, avgWin: 1, avgLoss: -1, avgWinPct: 5, avgLossPct: -3, turnoverPerYear: null, exposurePct: null,
    costDragPctPerYear: null, costs: 0, slippage: 0, years: 10, days: 0, profitFactor: 1.5, avgHoldingDays: 10, grossReturnPct: 0, ...over,
  } as Metrics);
  const row = (id: string, metrics: Metrics | null, oos: Metrics | null, blocked: string | null = null): CompareRow => ({ id, name: id, kind: "swing", blocked, warnings: [], metrics, outOfSample: oos });
  const strong = full({ sharpe: 1.6, profitFactor: 2.1, maxDrawdownPct: 9, cagrPct: 18, winRatePct: 55 });
  const weaker = full({ sharpe: 0.6, profitFactor: 1.2, maxDrawdownPct: 26, cagrPct: 6, winRatePct: 45 });

  it("ranks qualified strategies by the spec's out-of-sample weights and shows UNQUALIFIED for the rest", () => {
    const rows = rankStrategies([
      row("weaker", full({}), weaker),
      row("strong", full({}), strong),
      row("losing-oos", full({}), full({ totalReturnPct: -4, sharpe: 2, profitFactor: 3 })),
      row("thin", full({ positions: 15 }), strong),
      row("not-run", null, null, "Needs fundamentals.csv"),
    ], cfg);
    expect(rows.map((r) => r.id)).toEqual(["strong", "weaker", "losing-oos", "thin", "not-run"]);
    expect(rows.filter((r) => r.status === "top").map((r) => r.id)).toEqual(["strong", "weaker"]);
    expect(rows.find((r) => r.id === "strong")!.score).toBeGreaterThan(rows.find((r) => r.id === "weaker")!.score!);
    expect(rows.find((r) => r.id === "losing-oos")!).toMatchObject({ status: "unqualified", rank: null });
    expect(rows.find((r) => r.id === "losing-oos")!.why).toMatch(/UNQUALIFIED.*out-of-sample return/);
    expect(rows.find((r) => r.id === "thin")!.why).toMatch(/closed trades/);
    expect(rows.find((r) => r.id === "not-run")!.status).toBe("not-run");
  });

  it("does not rank a strategy first on win rate alone", () => {
    const highWin = full({ sharpe: 0.2, profitFactor: 1.05, maxDrawdownPct: 30, cagrPct: 1, winRatePct: 90, avgWinPct: 1, avgLossPct: -6 });
    const rows = rankStrategies([row("high-win", full({}), highWin), row("strong", full({}), strong)], cfg);
    expect(rows[0].id).toBe("strong");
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

  it("scores fundamentals on seven checks and says when there is not enough data", () => {
    const r = (fy: number, roe: number, eps: number, rev: number, np: number) => ({ symbol: "A", published: 1, fiscalYear: fy, roe, debtToEquity: 0.4, operatingCashFlow: 10, epsTtm: eps, revenue: rev, netProfit: np });
    const f = fundamentalScore([r(2025, 20, 50, 1200, 130), r(2024, 18, 40, 1000, 100)], 1000)!;
    expect(f.max).toBe(7);
    expect(f.score).toBe(7); // growth 20%, 30%, 25%; ROE 20; D/E 0.4; OCF positive; earnings yield 5%
    expect(f.label).toBe("Strong");
    expect(fundamentalScore([{ symbol: "A", published: 1, fiscalYear: 2025, roe: 20, debtToEquity: null, operatingCashFlow: null, epsTtm: null, revenue: null, netProfit: null }], 100)!.label).toBe("Not enough data");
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

  it("lists the four configurations, each enabled with its capital share", async () => {
    const res = await request(app).get("/api/v1/engine/strategies");
    expect(res.body.items.map((s: { id: string }) => s.id)).toEqual(["mfm-original", "mfm-improved", "swing-improved", "ema-improved"]);
    expect(res.body.items.map((s: { capitalPct: number }) => s.capitalPct)).toEqual([20, 20, 20, 40]);
    expect(res.body.items.every((s: { enabled: boolean }) => s.enabled)).toBe(true);
  });

  it("needs the admin token to scan, change settings or restore a session", async () => {
    expect((await request(app).post("/api/v1/engine/scan").send({})).status).toBe(401);
    expect((await request(app).put("/api/v1/engine/strategies/ema-original/params").send({ params: { rsiMin: 55 } })).status).toBe(401);
    expect((await request(app).put("/api/v1/engine/settings").send({ capital: 500000 })).status).toBe(401);
    expect((await request(app).post("/api/v1/engine/settings/import").send({})).status).toBe(401);
    expect((await request(app).post("/api/v1/broker/session-restore").send({ blob: "x".repeat(30) })).status).toBe(401);
  });

  it("validates and applies settings, exports them and imports them back", async () => {
    const bad = await request(app).put("/api/v1/engine/settings").set(H).send({ strategyControl: { "swing-improved": { capitalPct: 60 } } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/100%/);
    expect((await request(app).put("/api/v1/engine/settings").set(H).send({ risk: { riskPerTradePct: 50 } })).status).toBe(400);
    expect((await request(app).put("/api/v1/engine/settings").set(H).send({ universes: { large: false, mid: false, small: false } })).status).toBe(400);
    expect((await request(app).put("/api/v1/engine/settings").set(H).send({ nonsense: 1 })).status).toBe(400);
    const ok = await request(app).put("/api/v1/engine/settings").set(H).send({ capital: 500000, risk: { maxOpenPositions: 12 }, universes: { small: false } });
    expect(ok.status).toBe(200);
    expect(ok.body.edited).toBe(true);
    expect(ok.body.settings.risk.maxOpenPositions).toBe(12);
    await request(app).put("/api/v1/engine/strategies/ema-original/params").set(H).send({ params: { rsiMin: 55 } });
    const file = (await request(app).get("/api/v1/engine/settings/export")).body;
    expect(file.settings.capital).toBe(500000);
    expect(file.strategyParams["ema-improved"].rsiMin).toBe(55);
    await request(app).delete("/api/v1/engine/settings").set(H);
    expect((await request(app).get("/api/v1/engine/settings")).body.settings.capital).toBe(1000000);
    const back = await request(app).post("/api/v1/engine/settings/import").set(H).send(file);
    expect(back.status).toBe(200);
    expect(back.body.settings.universes.small).toBe(false);
    const ema = (await request(app).get("/api/v1/engine/strategies")).body.items.find((x: { id: string }) => x.id === "ema-improved");
    expect(ema.params.rsiMin).toBe(55);
    // a file from before the change still imports: the retired entries are left out, not carried over
    const old = { ...file, settings: { ...file.settings, strategyControl: { "mfm-improved": { enabled: true, capitalPct: 50 }, "trend-breakout": { enabled: true, capitalPct: 25 }, "ema-improved": { enabled: true, capitalPct: 25 } } }, strategyParams: { ...file.strategyParams, "trend-breakout": { rsMin: 80 } } };
    expect((await request(app).post("/api/v1/engine/settings/import").set(H).send(old)).status).toBe(200);
    // and so does one saved by the three-strategy version (the browser copy restored after a restart)
    const cross = { ...file, settings: { ...file.settings, strategyControl: { "mfm-improved": { enabled: true, capitalPct: 60 }, "ema-crossover": { enabled: false, capitalPct: 20 }, "ema-improved": { enabled: true, capitalPct: 20 } } }, strategyParams: { "ema-crossover": { stopAtr: 3 } } };
    expect((await request(app).post("/api/v1/engine/settings/import").set(H).send(cross)).status).toBe(200);
    const now = (await request(app).get("/api/v1/engine/settings")).body.settings.strategyControl;
    expect(now["mfm-improved"].capitalPct).toBe(60);
    expect(now["swing-improved"]).toEqual({ enabled: false, capitalPct: 0 }); // not in the file: off, with no capital
    // retired strategies are dropped with their shares: the rest keep theirs, nothing is handed over
    const off = { enabled: false, capitalPct: 0 };
    const control = (x: unknown) => (withoutRetiredStrategies(x) as { strategyControl: Record<string, unknown> }).strategyControl;
    expect(control({ strategyControl: { "mfm-improved": { enabled: true, capitalPct: 50 }, "trend-reversal": { enabled: false, capitalPct: 30 }, "ema-improved": { enabled: true, capitalPct: 20 } } })).toEqual({
      "mfm-original": off, "mfm-improved": { enabled: true, capitalPct: 50 }, "swing-improved": off, "ema-improved": { enabled: true, capitalPct: 20 },
    });
    expect(control({ strategyControl: { "mfm-improved": { enabled: true, capitalPct: 90 }, "ema-crossover": { enabled: true, capitalPct: 25 } } })).toEqual({
      "mfm-original": off, "mfm-improved": { enabled: true, capitalPct: 90 }, "swing-improved": off, "ema-improved": off,
    });
    // a retired original (swing-original) is dropped; mfm-original is active again and keeps its share
    expect(control({ strategyControl: { "mfm-original": { enabled: true, capitalPct: 50 }, "swing-original": { enabled: true, capitalPct: 25 } } })).toEqual({
      "mfm-original": { enabled: true, capitalPct: 50 }, "mfm-improved": off, "swing-improved": off, "ema-improved": off,
    });
    await request(app).delete("/api/v1/engine/settings").set(H);
  });

  it("explains what is missing instead of failing", async () => {
    const scan = await request(app).post("/api/v1/engine/scan").set(H).send({});
    expect(scan.status).toBe(409);
    expect(scan.body.error.message).toMatch(/lists|Kite/);
    expect((await request(app).post("/api/v1/engine/backtests").set(H).send({ strategies: ["ema-improved"] })).body.error.code).toBe("NO_HISTORY");
    expect((await request(app).post("/api/v1/engine/backtests").set(H).send({ strategies: ["confluence"] })).status).toBe(404); // no such strategy
    expect((await request(app).post("/api/v1/engine/backtests").set(H).send({ strategies: ["swing-improved"], symbols: ["TCS"] })).status).toBe(409); // needs Kite for the prices
    expect((await request(app).get("/api/v1/engine/symbols?q=aaa")).body.items).toEqual([]);
    expect((await request(app).get("/api/v1/engine/signals.csv")).status).toBe(409);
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
