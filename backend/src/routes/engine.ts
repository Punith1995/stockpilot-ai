/**
 * Engine routes: strategies, price history, the daily scan (signals), backtests, the ranking,
 * charts and stock reports. Changes need the admin token; reads do not. No route places an order.
 */
import express, { Router } from "express";
import { z } from "zod";
import type { Env } from "../config/env.js";
import { requireAdmin } from "./middleware.js";
import type { BacktestResult, Engine } from "../engine/service.js";
import { STRATEGIES } from "../engine/strategies/index.js";
import { equityCsv, tradesCsv } from "../engine/backtest/run.js";
import { DATA_FILES, type DataFileKind } from "../engine/data/reference.js";
import { dayToIso } from "../engine/data/bars.js";
import type { Group } from "../signals/index-lists.js";
import { AppError } from "../utils/errors.js";

const idParam = z.string().regex(/^[a-z0-9-]{1,40}$/);
const symbolParam = z.string().regex(/^[A-Z0-9&-]{1,20}$/);
const jobParam = z.string().regex(/^(backtest|compare)-\d{1,6}$/);
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paramValues = z.record(z.union([z.number(), z.string().max(200), z.boolean()]));
const groupsParam = z.enum(["all", "large", "mid", "small"]);

export function createEngineRouter({ env, engine }: { env: Env; engine: Engine }): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);
  const csvText = express.text({ type: ["text/*", "application/csv", "application/octet-stream"], limit: "8mb" });
  const nameOf = (id: string) => STRATEGIES.find((s) => s.id === id)?.name ?? id;
  const numberOf = (id: string) => STRATEGIES.findIndex((s) => s.id === id) + 1;

  const describe = (id: string) => {
    const def = engine.strategy(id);
    const rank = engine.compare?.rows.find((x) => x.id === id);
    return {
      id: def.id, number: numberOf(id), name: def.name, summary: def.summary, kind: def.kind, rebalance: def.rebalance,
      params: engine.params(id), defaults: def.defaults, choices: def.choices ?? {}, edited: engine.edited(id),
      scenarios: def.scenarios.map((s) => s.name), requires: def.requires,
      rank: rank ? { rank: rank.rank, status: rank.status, score: rank.score, why: rank.why } : null,
    };
  };

  // ------------------------------------------------------------------ strategies

  r.get("/engine/strategies", (_req, res) => {
    res.json({ items: STRATEGIES.map((s) => describe(s.id)), note: "Settings come from each strategy's defaults, then backend/config/engine.json, then your edits here (edits reset when the server restarts)." });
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
    const { costs, risk, backtest, data, capital, scan, ranking } = engine.cfg;
    res.json({ capital, costs, risk, backtest, data, scan, ranking, note: "Edit backend/config/engine.json to change these, then redeploy." });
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
      const kind = z.enum(["constituents", "fundamentals", "results"]).parse(req.params.kind) as DataFileKind;
      if (typeof req.body !== "string" || !req.body.trim()) throw new AppError(400, "EMPTY_FILE", "Send the CSV file as the request body (text/csv)");
      res.json({ ...engine.setReference(kind, req.body, "upload"), file: DATA_FILES[kind] });
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ scan and signals

  r.post("/engine/scan", admin, (req, res, next) => {
    try {
      const g = groupsParam.parse(req.body?.group ?? "all");
      const groups: Group[] = g === "all" ? ["large", "mid", "small"] : [g];
      res.status(202).json(engine.startScan(groups));
    } catch (e) { next(e); }
  });

  r.get("/engine/scan", (_req, res) => {
    const s = engine.scan;
    const lists = engine.lists;
    const tag = (symbol: string) => ({ group: lists.groupOf(symbol), sector: lists.sectorOf(symbol) });
    res.json({
      job: engine.scanJob,
      result: s && {
        finishedAt: s.finishedAt, groups: s.groups, lastDate: dayToIso(s.lastDay), lookback: s.lookback, regime: s.regime,
        signals: s.signals.map((x) => ({ ...x, ...tag(x.symbol), date: dayToIso(x.day), strategyName: nameOf(x.strategyId), strategyNumber: numberOf(x.strategyId) })),
        holdings: s.holdings.map((x) => ({ ...x, ...tag(x.symbol), entryDate: dayToIso(x.entryDay), strategyName: nameOf(x.strategyId), strategyNumber: numberOf(x.strategyId) })),
        portfolios: s.portfolios.map((p) => ({ ...p, number: numberOf(p.strategyId), picks: p.picks.map((x) => ({ ...x, ...tag(x.symbol) })) })),
        stocks: s.stocks.map((x) => ({ ...x, ...tag(x.symbol) })),
        skipped: s.skipped.map((x) => ({ ...x, strategyName: nameOf(x.strategyId) })),
      },
      note: "Alerts only: place trades yourself in your broker app. A BUY means: buy at the next open, with the stop and targets shown.",
    });
  });

  r.get("/engine/leaderboard", (_req, res) => {
    res.json({ result: engine.compare, ranking: engine.cfg.ranking, note: "Ranked by out-of-sample Sharpe ratio after costs. Past results do not promise future returns." });
  });

  // ------------------------------------------------------------------ charts and stock reports

  r.get("/engine/chart/:symbol", async (req, res, next) => {
    try { res.json(await engine.chart(symbolParam.parse(req.params.symbol))); } catch (e) { next(e); }
  });

  r.get("/engine/stock/:symbol", async (req, res, next) => {
    try {
      const out = await engine.stock(symbolParam.parse(req.params.symbol));
      res.json({
        ...out,
        signals: out.signals.map((x) => ({ ...x, date: dayToIso(x.day), strategyName: nameOf(x.strategyId) })),
        holdings: out.holdings.map((x) => ({ ...x, entryDate: dayToIso(x.entryDay), strategyName: nameOf(x.strategyId) })),
      });
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ backtests

  r.post("/engine/backtests", admin, (req, res, next) => {
    try {
      const body = z.object({
        strategies: z.array(idParam).min(1).max(12),
        years: z.number().min(1).max(25).optional(),
        from: dateParam.optional(), to: dateParam.optional(),
        capital: z.number().min(10_000).max(1e10).optional(),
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
            trades: result.run.trades.slice(-500).map((t) => ({ ...t, entryDate: dayToIso(t.entryDay), exitDate: dayToIso(t.exitDay) })),
            tradeCount: result.run.trades.length,
            open: result.run.open.map((o) => ({ ...o, entryDate: dayToIso(o.entryDay) })),
            journal: result.run.journal.slice(-100).map((j) => ({ ...j, date: dayToIso(j.day) })),
          },
          split: result.split && { ...result.split, splitDate: dayToIso(result.split.splitDay) },
        },
      });
    } catch (e) { next(e); }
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

  return r;
}
