/**
 * Engine routes: strategies and settings, price history, the daily scan (signals), backtests, the
 * ranking, charts, stock reports and CSV exports. Changes need the admin token; reads do not.
 * No route places, changes or cancels an order.
 */
import express, { Router } from "express";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { requireAdmin } from "./middleware.js";
import type { BacktestResult, Engine } from "../engine/service.js";
import { STRATEGIES } from "../engine/strategies/index.js";
import { equityCsv, tradesCsv } from "../engine/backtest/run.js";
import { DATA_FILES } from "../engine/data/reference.js";
import { dayToIso } from "../engine/data/bars.js";
import type { StrategyId } from "../engine/config.js";
import type { ScanSignal } from "../engine/scan.js";
import { AppError } from "../utils/errors.js";
import { marketOpen } from "./core.js";
import type { KiteData } from "../data/kite-data.js";
import { closedCandles, hourlyEmaCross, hourlyEmaSeries, type HourlyCross } from "../engine/hourly.js";
import { backtestHourlyCross } from "../engine/hourly-backtest.js";
import { buildLiveAlerts, livePrice, type LivePrice, type LiveAlertRow } from "../engine/live.js";

const idParam = z.string().regex(/^[a-z0-9-]{1,40}$/);
const symbolParam = z.string().regex(/^[A-Z0-9&-]{1,20}$/);
const jobParam = z.string().regex(/^(backtest|compare)-\d{1,6}$/);
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paramValues = z.record(z.union([z.number(), z.string().max(200), z.boolean()]));
const groupList = z.array(z.enum(["large", "mid", "small"])).min(1).max(3);

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function createEngineRouter({ env, engine, kiteData }: { env: Env; engine: Engine; kiteData: KiteData }): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);
  const csvText = express.text({ type: ["text/*", "application/csv", "application/octet-stream"], limit: "8mb" });
  const bigCsv = express.text({ type: ["text/*", "application/csv", "application/octet-stream"], limit: "64mb" });
  const nameOf = (id: string) => STRATEGIES.find((s) => s.id === id)?.name ?? id;
  const numberOf = (id: string) => STRATEGIES.findIndex((s) => s.id === id) + 1;
  const tag = (symbol: string) => ({ name: engine.lists.nameOf(symbol), group: engine.lists.groupOf(symbol), sector: engine.lists.sectorOf(symbol) });

  const describe = (id: string) => {
    const def = engine.strategy(id);
    const rank = engine.compare?.rows.find((x) => x.id === id);
    const ctl = engine.cfg.strategyControl[id as StrategyId];
    return {
      id: def.id, number: numberOf(id), name: def.name, summary: def.summary, kind: def.kind, rebalance: def.rebalance,
      params: engine.params(id), defaults: def.defaults, choices: def.choices ?? {}, edited: engine.edited(id),
      scenarios: def.scenarios.map((s) => s.name), enabled: ctl?.enabled ?? true, capitalPct: ctl?.capitalPct ?? 100,
      rank: rank ? { rank: rank.rank, status: rank.status, score: rank.score, why: rank.why } : null,
    };
  };

  // ------------------------------------------------------------------ strategies and settings

  r.get("/engine/strategies", (_req, res) => {
    res.json({ items: STRATEGIES.map((s) => describe(s.id)), note: "Settings come from each strategy's defaults, then backend/config/engine.json, then your edits here (kept until the server restarts; export them from Settings)." });
  });

  r.put("/engine/strategies/:id/params", admin, (req, res, next) => {
    try {
      const id = idParam.parse(req.params.id);
      engine.setParams(id, paramValues.parse(req.body?.params ?? {}));
      res.json(describe(id));
    } catch (e) { next(e); }
  });

  r.delete("/engine/strategies/:id/params", admin, (req, res, next) => {
    try { const id = idParam.parse(req.params.id); engine.resetParams(id); res.json(describe(id)); } catch (e) { next(e); }
  });

  r.get("/engine/config", (_req, res) => {
    const { costs, risk, backtest, data, capital, scan, ranking, universes, strategyControl } = engine.cfg;
    res.json({ capital, costs, risk, backtest, data, scan, ranking, universes, strategyControl, note: "engine.json with the changes made on the Settings page." });
  });

  r.get("/engine/settings", (_req, res) => res.json({ settings: engine.settings(), edited: engine.settingsEdited() }));

  r.put("/engine/settings", admin, (req, res, next) => {
    try { engine.applySettings(req.body ?? {}); res.json({ settings: engine.settings(), edited: engine.settingsEdited() }); } catch (e) { next(e); }
  });

  r.delete("/engine/settings", admin, (_req, res) => { engine.resetSettings(); res.json({ settings: engine.settings(), edited: false }); });

  r.get("/engine/settings/export", (_req, res) => {
    res.type("application/json").attachment(`stockpilot-settings-${new Date().toISOString().slice(0, 10)}.json`).send(JSON.stringify(engine.exportConfig(), null, 2));
  });

  r.post("/engine/settings/import", admin, (req, res, next) => {
    try { engine.importConfig(req.body); res.json({ settings: engine.settings(), edited: engine.settingsEdited() }); } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ data

  r.get("/engine/data", (_req, res) => res.json(engine.dataStatus()));

  r.post("/engine/data/load", admin, (req, res, next) => {
    try {
      const body = z.object({ years: z.number().min(1).max(25).optional() }).parse(req.body ?? {});
      res.status(202).json(engine.loadHistory(body.years));
    } catch (e) { next(e); }
  });

  r.post("/engine/data/stop", admin, (_req, res) => { engine.history.stop(); res.json({ ok: true }); });

  /** Upload one of your CSV files. Kept until restart; put it in backend/data to keep it. */
  r.post("/engine/data/files/:kind", admin, csvText, (req, res, next) => {
    try {
      const kind = z.enum(["constituents", "fundamentals"]).parse(req.params.kind);
      if (typeof req.body !== "string" || !req.body.trim()) throw new AppError(400, "EMPTY_FILE", "Send the CSV file as the request body (text/csv)");
      res.json({ ...engine.setReference(kind, req.body, "upload"), file: DATA_FILES[kind] });
    } catch (e) { next(e); }
  });

  /** Download the loaded daily prices as CSV: every stock and the index, or only ?symbols=A,B,C. */
  r.get("/engine/data/prices.csv", (req, res, next) => {
    try {
      const only = typeof req.query.symbols === "string" ? req.query.symbols.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) : [];
      const chunks = engine.priceExport(only);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="stockpilot-prices-${new Date().toISOString().slice(0, 10)}.csv"`);
      for (const c of chunks) res.write(c);
      res.end();
    } catch (e) { next(e); }
  });

  /** Upload a price CSV (same format as the download) to add to the loaded history. Up to 64 MB. */
  r.post("/engine/data/prices", admin, bigCsv, (req, res, next) => {
    try {
      if (typeof req.body !== "string" || !req.body.trim()) throw new AppError(400, "EMPTY_FILE", "Send the CSV file as the request body (text/csv)");
      res.json(engine.importPrices(req.body));
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ scan and signals

  r.post("/engine/scan", admin, (_req, res, next) => {
    try { res.status(202).json(engine.startScan((syms) => kiteData.liveSnapshot(syms))); } catch (e) { next(e); }
  });

  /** Older signals go without their full checklist, to keep the response small (the CSV has everything). */
  const publicSignal = (x: ScanSignal) => ({ ...x, checks: x.fresh ? x.checks : [], ...tag(x.symbol), date: dayToIso(x.day), strategyName: nameOf(x.strategyId), strategyNumber: numberOf(x.strategyId) });

  r.get("/engine/scan", (_req, res) => {
    const s = engine.scan;
    res.json({
      job: engine.scanJob,
      result: s && {
        finishedAt: s.finishedAt, groups: s.groups, lastDate: dayToIso(s.lastDay), lookback: s.lookback, regime: s.regime,
        strategies: s.strategies.map((x) => ({ ...x, name: nameOf(x.id), number: numberOf(x.id) })),
        signals: s.signals.map(publicSignal),
        positions: s.positions.map((x) => ({ ...x, ...tag(x.symbol), entryDate: dayToIso(x.entryDay), strategyName: nameOf(x.strategyId) })),
        portfolioPositions: s.portfolioPositions.map((x) => ({ ...x, ...tag(x.symbol), entryDate: dayToIso(x.entryDay), strategyName: nameOf(x.strategyId) })),
        exposure: s.exposure,
        ranking: s.ranking.slice(0, 100).map((x) => ({ ...x, ...tag(x.symbol) })), rankingTotal: s.rankingTotal,
        stocks: s.stocks.map((x) => ({ ...x, ...tag(x.symbol) })),
        skipped: s.skipped.map((x) => ({ ...x, strategyName: nameOf(x.strategyId) })),
        warnings: s.warnings,
      },
      note: "Alerts only: place trades yourself in your broker app. A BUY means: buy at the next open, with the stop and targets shown. Quantities are suggestions from your capital and risk settings.",
    });
  });

  /** Every signal of the last scan (the replay window), as CSV. */
  /**
   * Live prices for every stock in the last scan, and the buy alerts and open alert trades checked against their
   * levels from the scan. Manual: the page asks for it, and it asks again only while the market is open.
   */
  r.get("/engine/live", async (req, res, next) => {
    const open = marketOpen();
    const scan = engine.scan;
    const base = { asOf: new Date().toISOString(), scannedAt: scan?.finishedAt ?? null, marketOpen: open };
    try {
      // Any NSE symbols can be asked for (a stock being charted need not be in the scan). The scan's stocks are always included.
      const asked = typeof req.query.symbols === "string" ? req.query.symbols.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) : [];
      if (asked.some((x) => !symbolParam.safeParse(x).success)) throw new AppError(400, "BAD_SYMBOL", "Use NSE symbols, such as TENNIND");
      if (asked.length > 1000) throw new AppError(400, "TOO_MANY", "Ask for at most 1000 symbols at once");
      const scanSymbols = scan ? [...scan.stocks.map((x) => x.symbol), ...scan.signals.map((x) => x.symbol), ...scan.positions.map((x) => x.symbol)] : [];
      const symbols = [...new Set([...scanSymbols, ...asked])];
      if (!symbols.length) return res.json({ ...base, note: "Run a scan first, or type a stock.", prices: {} as Record<string, LivePrice>, alerts: {} as Record<string, LiveAlertRow> });
      const quotes = await kiteData.liveQuotes(symbols);
      const prices = Object.fromEntries(Object.entries(quotes).map(([sym, q]) => [sym, livePrice(q)]));
      const alerts = scan ? buildLiveAlerts(scan.signals, scan.positions, quotes) : {};
      res.json({ ...base, note: open ? null : "The market is closed, so these are the last traded prices.", prices, alerts });
    } catch (e) { next(e); }
  });

  /**
   * Live 1-hour EMA 9/21 cross for the last scan's stocks (or the symbols asked for, at most 100 at a time).
   * Alerts only: nothing is bought or sold. Checked one stock at a time to stay under Kite's request limit.
   */
  r.get("/engine/hourly-alerts", async (req, res, next) => {
    try {
      const asked = typeof req.query.symbols === "string" ? req.query.symbols.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean) : [];
      if (asked.some((x) => !symbolParam.safeParse(x).success)) throw new AppError(400, "BAD_SYMBOL", "Use NSE symbols, such as TENNIND");
      const scan = engine.scan;
      const symbols = [...new Set(asked.length ? asked : (scan ? scan.stocks.map((x) => x.symbol) : []))].slice(0, 100);
      if (!symbols.length) return res.json({ asOf: new Date().toISOString(), note: "Run a scan first, or ask for symbols.", alerts: [], checked: 0, failed: [] });
      const alerts: (HourlyCross & { symbol: string })[] = [];
      const failed: string[] = [];
      for (const symbol of symbols) {
        try {
          const cross = hourlyEmaCross(await kiteData.fetchHourly(symbol));
          if (cross.alert) alerts.push({ symbol, ...cross });
        } catch { failed.push(symbol); }
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      res.json({ asOf: new Date().toISOString(), timeframe: "1 hour", rule: "EMA 9 crosses EMA 21 on the latest hourly candle or the one before", checked: symbols.length, alerts, failed });
    } catch (e) { next(e); }
  });

  /**
   * The 1-hour chart: closed hourly candles, EMA 9 and EMA 21, and the BUY/SELL crosses, for one stock.
   * Fetched from Kite for this request only; nothing is stored.
   */
  r.get("/engine/hourly-chart/:symbol", async (req, res, next) => {
    try {
      const symbol = symbolParam.parse(req.params.symbol);
      const days = z.coerce.number().int().min(10).max(3650).optional().parse(req.query.days) ?? 60;
      const series = hourlyEmaSeries(await kiteData.fetchHourly(symbol, days));
      res.json({ symbol, timeframe: "1H", days, rule: "EMA 9 crosses EMA 21 on closed hourly candles", ...series });
    } catch (e) { next(e); }
  });

  /**
   * Backtest of the 1-hour EMA 9/21 cross for one stock: long only, fetched from Kite for this request, not stored.
   */
  r.get("/engine/hourly-backtest", async (req, res, next) => {
    try {
      const symbol = typeof req.query.symbol === "string" ? req.query.symbol.trim().toUpperCase() : "";
      if (!symbolParam.safeParse(symbol).success) throw new AppError(400, "BAD_SYMBOL", "Ask for one NSE symbol, such as TCS");
      const years = Math.min(10, Math.max(1, Number(req.query.years ?? 3) || 3));
      const candles = await kiteData.fetchHourly(symbol, Math.round(years * 365));
      res.json({ symbol, years, ...backtestHourlyCross(closedCandles(candles)) });
    } catch (e) { next(e); }
  });

  /** Today's watchlist, with each stock's row from the last scan when there is one. */
  r.get("/engine/watchlist", (_req, res) => {
    const symbols = engine.watchlist.list();
    const scan = engine.scan;
    const rows = scan ? scan.stocks.filter((s) => symbols.includes(s.symbol)) : [];
    res.json({ symbols, rows, scannedAt: scan?.finishedAt ?? null });
  });

  r.post("/engine/watchlist", (req, res, next) => {
    try {
      const sym = typeof req.body?.symbol === "string" ? req.body.symbol.trim().toUpperCase() : "";
      if (!symbolParam.safeParse(sym).success) throw new AppError(400, "BAD_SYMBOL", "Use an NSE symbol, such as TENNIND");
      engine.watchlist.add(sym);
      res.json({ symbols: engine.watchlist.list() });
    } catch (e) { next(e); }
  });

  r.delete("/engine/watchlist/:symbol", (req, res, next) => {
    try {
      const sym = String(req.params.symbol).toUpperCase();
      if (!symbolParam.safeParse(sym).success) throw new AppError(400, "BAD_SYMBOL", "Use an NSE symbol, such as TENNIND");
      engine.watchlist.remove(sym);
      res.json({ symbols: engine.watchlist.list() });
    } catch (e) { next(e); }
  });

  r.get("/engine/signals.csv", (_req, res, next) => {
    try {
      const s = engine.scan;
      if (!s) throw new AppError(409, "NO_SCAN", "Run a scan first");
      const head = ["date", "fresh", "type", "strategy", "symbol", "company", "close", "entry", "stop", "target_1", "target_2", "reward_risk", "qty", "capital", "max_loss", "score", "reason", "failed_conditions"];
      const rows = s.signals.map((x) => [dayToIso(x.day), x.fresh, x.type, nameOf(x.strategyId), x.symbol, engine.lists.nameOf(x.symbol), x.close, x.levels?.entry, x.levels?.stop, x.levels?.target1, x.levels?.target2, x.levels?.rewardRisk, x.sizing?.qty, x.sizing?.capital, x.sizing?.maxLoss, x.score, x.reason, x.failed.map((c) => c.label).join("; ")].map(csvCell).join(","));
      res.type("text/csv").attachment(`signals-${dayToIso(s.lastDay)}.csv`).send([head.join(","), ...rows].join("\n") + "\n");
    } catch (e) { next(e); }
  });

  r.get("/engine/leaderboard", (_req, res) => {
    res.json({ result: engine.compare, ranking: engine.cfg.ranking, note: "Ranked by out-of-sample Sharpe ratio after costs. Past results do not promise future returns." });
  });

  // ------------------------------------------------------------------ charts and stock reports

  /** Search by symbol or company name (NSE lists, plus every NSE stock from Kite when logged in). */
  r.get("/engine/symbols", async (req, res, next) => {
    try {
      const q = z.string().max(40).parse(req.query.q ?? "");
      res.json({ items: await engine.searchSymbols(q) });
    } catch (e) { next(e); }
  });

  r.get("/engine/chart/:symbol", async (req, res, next) => {
    try {
      const tf = z.enum(["1D", "1W"]).parse(req.query.tf ?? "1D");
      res.json(await engine.chart(symbolParam.parse(req.params.symbol), tf));
    } catch (e) { next(e); }
  });

  r.get("/engine/stock/:symbol", async (req, res, next) => {
    try {
      const out = await engine.stock(symbolParam.parse(req.params.symbol));
      res.json({
        ...out,
        strategies: out.strategies.map((x) => ({ ...x, strategyName: nameOf(x.strategyId), number: numberOf(x.strategyId) })),
        signals: out.signals.map(publicSignal),
        positions: out.positions.map((x) => ({ ...x, entryDate: dayToIso(x.entryDay), strategyName: nameOf(x.strategyId) })),
      });
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ backtests

  r.post("/engine/backtests", admin, (req, res, next) => {
    try {
      const body = z.object({
        strategies: z.array(idParam).min(1).max(3),
        years: z.number().min(1).max(25).optional(),
        from: dateParam.optional(), to: dateParam.optional(),
        capital: z.number().min(10_000).max(1e10).optional(),
        universes: groupList.optional(),
        symbols: z.array(symbolParam).min(1).max(30).optional(),
        params: z.record(paramValues).optional(),
        analyses: z.object({ split: z.boolean().optional(), walkForward: z.boolean().optional(), sensitivity: z.boolean().optional() }).optional(),
      }).parse(req.body ?? {});
      const job = engine.startBacktest(body);
      res.status(202).json({ id: job.id, status: job.status });
    } catch (e) { next(e); }
  });

  r.post("/engine/compare", admin, (req, res, next) => {
    try {
      const body = z.object({ years: z.number().min(2).max(25).optional() }).parse(req.body ?? {});
      const job = engine.startCompare(body.years);
      res.status(202).json({ id: job.id, status: job.status });
    } catch (e) { next(e); }
  });

  r.get("/engine/jobs", (_req, res) => res.json({ items: engine.jobList() }));

  /** A job and its result. Equity is thinned to about 1,500 points and trades to the last 500 (the CSVs have everything). */
  r.get("/engine/jobs/:id", (req, res, next) => {
    try {
      const job = engine.job(jobParam.parse(req.params.id));
      if (job.kind !== "backtest" || !job.result) return res.json(job);
      const result = job.result as BacktestResult;
      const eq = result.run.equity;
      const step = Math.max(1, Math.ceil(eq.length / 1500));
      let peak = -Infinity;
      res.json({
        ...job,
        result: {
          ...result,
          run: {
            ...result.run,
            from: dayToIso(result.run.fromDay), to: dayToIso(result.run.toDay),
            equity: eq.map((p) => { peak = Math.max(peak, p.equity); return { date: dayToIso(p.day), equity: p.equity, drawdownPct: Math.round(((peak - p.equity) / peak) * 1000) / 10 }; })
              .filter((_, k) => k % step === 0 || k === eq.length - 1),
            trades: result.run.trades.slice(-500).map((t) => ({ ...t, entryDate: dayToIso(t.entryDay), exitDate: dayToIso(t.exitDay), strategyName: nameOf(t.strategyId) })),
            tradeCount: result.run.trades.length,
            open: result.run.open.map((o) => ({ ...o, entryDate: dayToIso(o.entryDay) })),
            traded: tradedStocks(result),
            journal: result.run.journal.slice(-100).map((j) => ({ ...j, date: dayToIso(j.day) })),
          },
          split: result.split && { ...result.split, splitDate: dayToIso(result.split.splitDay) },
        },
      });
    } catch (e) { next(e); }
  });

  /** One traded stock of a backtest: candles around its trades, and every buy and sell. */
  r.get("/engine/jobs/:id/chart/:symbol", (req, res, next) => {
    try { res.json(engine.backtestChart(jobParam.parse(req.params.id), symbolParam.parse(req.params.symbol))); } catch (e) { next(e); }
  });

  const csvJob = (req: express.Request): BacktestResult => {
    const job = engine.job(jobParam.parse(req.params.id));
    if (job.kind !== "backtest" || !job.result) throw new AppError(409, "NOT_READY", "This backtest has no result yet");
    return job.result as BacktestResult;
  };
  r.get("/engine/jobs/:id/equity.csv", (req, res, next) => {
    try { res.type("text/csv").attachment(`${req.params.id}-equity.csv`).send(equityCsv(csvJob(req).run.equity)); } catch (e) { next(e); }
  });
  r.get("/engine/jobs/:id/trades.csv", (req, res, next) => {
    try { res.type("text/csv").attachment(`${req.params.id}-trades.csv`).send(tradesCsv(csvJob(req).run.trades)); } catch (e) { next(e); }
  });
  r.get("/engine/jobs/:id/returns.csv", (req, res, next) => {
    try {
      const run = csvJob(req).run;
      const lines = ["period,return_pct,nifty50_pct", ...[...run.yearly, ...run.monthly].map((p) => [p.period, p.returnPct, p.benchmarkPct].map(csvCell).join(","))];
      res.type("text/csv").attachment(`${req.params.id}-returns.csv`).send(lines.join("\n") + "\n");
    } catch (e) { next(e); }
  });

  return r;
}

/** Every stock a backtest traded: positions taken, profit after costs, and whether one is still open at the end. Most traded first. */
export function tradedStocks(result: BacktestResult) {
  const m = new Map<string, { symbol: string; positions: Set<string>; netPnl: number; open: boolean }>();
  const row = (symbol: string) => { let x = m.get(symbol); if (!x) m.set(symbol, (x = { symbol, positions: new Set(), netPnl: 0, open: false })); return x; };
  for (const t of result.run.trades) { const x = row(t.symbol); x.positions.add(t.positionId); x.netPnl += t.netPnl; }
  for (const o of result.run.open) { const x = row(o.symbol); x.positions.add(o.positionId); x.open = true; }
  return [...m.values()].map((x) => ({ symbol: x.symbol, trades: x.positions.size, netPnl: Math.round(x.netPnl), open: x.open }))
    .sort((a, b) => b.trades - a.trades || a.symbol.localeCompare(b.symbol));
}
