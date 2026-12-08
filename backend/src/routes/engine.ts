/**
 * Strategy engine API. Changes need the admin token; reads do not.
 * Paper trading only: no route here can place, modify or cancel a real order.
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
import { AppError } from "../utils/errors.js";

const idParam = z.string().regex(/^[a-z0-9-]{1,40}$/);
const jobParam = z.string().regex(/^(backtest|compare|paper)-\d{1,6}$/);
const dateParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paramValues = z.record(z.union([z.number(), z.string().max(200), z.boolean()]));

export function createEngineRouter({ env, engine }: { env: Env; engine: Engine }): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);
  const bigJson = express.json({ limit: "8mb" });
  const csvText = express.text({ type: ["text/*", "application/csv", "application/octet-stream"], limit: "8mb" });

  const describe = (id: string) => {
    const def = engine.strategy(id);
    return {
      id: def.id, name: def.name, summary: def.summary, kind: def.kind, rebalance: def.rebalance,
      number: STRATEGIES.indexOf(def) + 1,
      params: engine.params(id), defaults: def.defaults, choices: def.choices ?? {}, edited: engine.edited(id),
      scenarios: def.scenarios.map((s) => s.name), requires: def.requires,
      inPaperBooks: engine.paper.books().filter((b) => b.strategies.includes(id)).map((b) => b.id),
    };
  };

  r.get("/engine/strategies", (_req, res) => {
    res.json({ items: STRATEGIES.map((s) => describe(s.id)), note: "Parameters come from each strategy's defaults, then backend/config/engine.json, then your edits here (edits reset on restart)." });
  });

  r.put("/engine/strategies/:id/params", admin, (req, res, next) => {
    try {
      const id = idParam.parse(req.params.id);
      engine.setParams(id, paramValues.parse(req.body?.params ?? {}));
      res.json(describe(id));
    } catch (e) { next(e); }
  });

  r.delete("/engine/strategies/:id/params", admin, (req, res, next) => {
    try {
      const id = idParam.parse(req.params.id);
      engine.resetParams(id);
      res.json(describe(id));
    } catch (e) { next(e); }
  });

  r.get("/engine/config", (_req, res) => {
    const { costs, risk, backtest, data, capital } = engine.cfg;
    res.json({ capital, costs, risk, backtest, data, books: engine.paper.books(), note: "Edit backend/config/engine.json to change these, then redeploy." });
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

  /** Upload one of your CSV files: constituents, fundamentals or results. Kept until restart; commit it to backend/data to keep it. */
  r.post("/engine/data/files/:kind", admin, csvText, (req, res, next) => {
    try {
      const kind = z.enum(["constituents", "fundamentals", "results"]).parse(req.params.kind) as DataFileKind;
      if (typeof req.body !== "string" || !req.body.trim()) throw new AppError(400, "EMPTY_FILE", "Send the CSV file as the request body (text/csv)");
      res.json({ ...engine.setReference(kind, req.body, "upload"), file: DATA_FILES[kind] });
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ backtests

  r.post("/engine/backtests", admin, (req, res, next) => {
    try {
      const body = z.object({
        strategies: z.array(idParam).min(1).max(8),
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
      const body = z.object({ years: z.number().min(1).max(25).optional() }).parse(req.body ?? {});
      const job = engine.startCompare(body.years);
      res.status(202).json({ id: job.id, status: job.status });
    } catch (e) { next(e); }
  });

  r.get("/engine/jobs", (_req, res) => res.json({ items: engine.jobList() }));

  /** A job with its result. Backtest equity is thinned to at most ~1,500 points and the trade list to the last 500 (the CSVs have everything). */
  r.get("/engine/jobs/:id", (req, res, next) => {
    try {
      const job = engine.job(jobParam.parse(req.params.id));
      if (job.kind !== "backtest" || !job.result) return res.json(job);
      const result = job.result as BacktestResult;
      const eq = result.run.equity;
      const step = Math.max(1, Math.ceil(eq.length / 1500));
      res.json({
        ...job,
        result: {
          ...result,
          run: {
            ...result.run,
            from: dayToIso(result.run.fromDay), to: dayToIso(result.run.toDay),
            equity: eq.filter((_, k) => k % step === 0 || k === eq.length - 1).map((p) => ({ date: dayToIso(p.day), equity: p.equity, invested: p.invested })),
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
    try {
      const out = equityCsv(csvJob(req).run.equity);
      res.type("text/csv").attachment(`${req.params.id}-equity.csv`).send(out);
    } catch (e) { next(e); }
  });
  r.get("/engine/jobs/:id/trades.csv", (req, res, next) => {
    try {
      const out = tradesCsv(csvJob(req).run.trades);
      res.type("text/csv").attachment(`${req.params.id}-trades.csv`).send(out);
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ paper

  r.get("/engine/paper", (_req, res) => {
    const st = engine.paper.state;
    const data = engine.history.index;
    const lastClose = (sym: string) => {
      const b = engine.history.bars().get(sym);
      return b && b.length ? b.c[b.length - 1] : null;
    };
    const books = engine.paper.books().map((spec) => {
      const b = st.books[spec.id];
      const last = b?.equity[b.equity.length - 1] ?? null;
      return {
        ...spec,
        strategyNames: spec.strategies.map((id) => STRATEGIES.find((s) => s.id === id)?.name ?? id),
        started: Boolean(b?.lastDay != null),
        lastDate: b?.lastDay != null ? dayToIso(b.lastDay) : null,
        cash: b?.cash ?? spec.capital,
        equity: last?.equity ?? spec.capital,
        pnl: (last?.equity ?? spec.capital) - spec.capital,
        positions: (b?.positions ?? []).map((p) => {
          const lc = lastClose(p.symbol);
          return { ...p, entryDate: dayToIso(p.entryDay), lastClose: lc, unrealized: lc != null ? Math.round((lc - p.entryPrice) * p.qty) : null };
        }),
        pending: (b?.pending ?? []).map((o) => ({ strategyId: o.strategyId, signalDate: dayToIso(o.signalDay), ...o.signal })),
        trades: (b?.trades ?? []).slice(-100).reverse().map((t) => ({ ...t, entryDate: dayToIso(t.entryDay), exitDate: dayToIso(t.exitDay) })),
        journal: (b?.journal ?? []).slice(-150).reverse().map((j) => ({ ...j, date: dayToIso(j.day) })),
        equityCurve: (b?.equity ?? []).slice(-500).map((p) => ({ date: dayToIso(p.day), equity: p.equity })),
        paused: b?.paused ?? [],
        drawdowns: b?.strategyPnl ?? {},
        killSwitchRef: Object.fromEntries(spec.strategies.map((id) => [id, st.backtestDd[id]?.maxDrawdownPct ?? null])),
      };
    });
    res.json({
      mode: "PAPER", lastRunAt: st.lastRunAt, killSwitchMultiple: engine.cfg.risk.killSwitchMultiple, job: engine.paperJob && { ...engine.paperJob, result: engine.paperJob.result },
      latestDataDate: data?.length ? dayToIso(data.day[data.length - 1]) : null, books,
      note: "Paper trading only: no real orders. State is in memory; the app keeps a backup in this browser.",
    });
  });

  r.post("/engine/paper/run", admin, (_req, res, next) => {
    try { res.status(202).json(engine.startPaperRun()); } catch (e) { next(e); }
  });

  r.post("/engine/paper/reset", admin, (_req, res) => { engine.paper.reset(); res.json({ ok: true }); });

  r.get("/engine/paper/export", (_req, res) => {
    res.attachment(`stockpilot-paper-${new Date().toISOString().slice(0, 10)}.json`).json(engine.paper.export());
  });

  r.post("/engine/paper/import", admin, bigJson, (req, res, next) => {
    try {
      engine.paper.import(req.body);
      res.json({ ok: true, lastRunAt: engine.paper.state.lastRunAt });
    } catch (e) { next(new AppError(400, "BAD_BACKUP", (e as Error).message)); }
  });

  r.post("/engine/paper/books/:book/resume/:strategy", admin, (req, res, next) => {
    try {
      const ok = engine.paper.resume(idParam.parse(req.params.book), idParam.parse(req.params.strategy));
      if (!ok) throw new AppError(404, "NOT_PAUSED", "That strategy is not paused in that book");
      res.json({ ok });
    } catch (e) { next(e); }
  });

  return r;
}
