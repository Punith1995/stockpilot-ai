import cors from "cors";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import type { Env } from "./config/env.js";
import { createRouter } from "./routes/index.js";
import { KiteService } from "./broker/kite.js";
import { PaperEngine } from "./paper/engine.js";
import { errorHandler } from "./utils/errors.js";
import { EMA_MOMENTUM_PRO } from "./strategy/ema-momentum-pro.js";
import { DEFAULT_RISK_LIMITS } from "./risk/risk-manager.js";
import { AuditLog } from "./audit/log.js";
import { AlertStore } from "./alerts/store.js";
import { createExtraRouter } from "./routes/extra.js";
import { KiteHistorical } from "./data/kite-historical.js";
import { MarketData } from "./data/market.js";
import { IndexLists } from "./signals/index-lists.js";
import { Scanner } from "./signals/scanner.js";
import { ScanScheduler } from "./signals/scheduler.js";
import { createSignalsRouter } from "./routes/signals.js";
import { Engine } from "./engine/service.js";
import { createEngineRouter } from "./routes/engine.js";

export function createApp(env: Env) {
  const app = express();
  const paper = new PaperEngine({ ...DEFAULT_RISK_LIMITS, capital: EMA_MOMENTUM_PRO.capital }, EMA_MOMENTUM_PRO);
  const kite = new KiteService(env);
  const audit = new AuditLog();
  const alerts = new AlertStore();
  const kiteData = new KiteHistorical();
  const market = new MarketData(env, kite, kiteData);
  market.startBackground();
  const lists = new IndexLists();
  if (process.env.NODE_ENV !== "test") lists.start(); // no network download during tests
  const engine = new Engine(lists, market);
  const scanner = new Scanner(market, lists, engine);
  const scheduler = new ScanScheduler(scanner, market);
  // Automatic scans are off by default: scan manually from the Alerts page. Set AUTO_SCAN=true to turn them on.
if (process.env.NODE_ENV !== "test" && process.env.AUTO_SCAN === "true") scheduler.start();
  const bars = (sym: string, days = 30) => market.bars(sym, days);
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render sits behind a proxy
  app.use(helmet());
  app.use(cors({ origin: env.corsOrigins, credentials: false }));
  // Small JSON bodies everywhere, except the paper-trading backup restore, which has its own larger limit.
  const smallJson = express.json({ limit: "64kb" });
  app.use((req, res, next) => (req.path === "/api/v1/engine/paper/import" ? next() : smallJson(req, res, next)));
  app.use("/api", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
  app.get("/health", (_req, res) => res.json({ ok: true, uptimeSec: Math.round(process.uptime()) }));
  // Before any API call reads candles: refresh the five core stocks, and load any other NSE stock the request names.
  // No-op when no Kite session is active.
  app.use("/api/v1", async (req, _res, next) => {
    try {
      await market.ensure();
      const named = new Set<string>();
      for (const seg of req.path.split("/")) if (/^[A-Z][A-Z0-9&-]{0,19}$/.test(seg)) named.add(seg);
      const b = req.body as { symbol?: unknown; symbols?: unknown } | undefined;
      if (typeof b?.symbol === "string") named.add(b.symbol);
      if (Array.isArray(b?.symbols)) for (const s of b.symbols) if (typeof s === "string") named.add(s);
      const q = req.query.symbol;
      if (typeof q === "string") named.add(q);
      await market.loadSymbols([...named]);
      next();
    } catch (e) { next(e); }
  });
  app.use("/api/v1", createRouter({ env, paper, kite, audit, kiteData, market }));
  app.use("/api/v1", createExtraRouter({ env, audit, alerts, bars, market, kite, kiteData }));
  app.use("/api/v1", createSignalsRouter({ env, market, lists, scanner, engine }));
  app.use("/api/v1", createEngineRouter({ env, engine }));
  app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "No such endpoint" } }));
  app.use(errorHandler);
  return { app, paper, kite, audit, market, lists, scanner, scheduler, engine };
}
