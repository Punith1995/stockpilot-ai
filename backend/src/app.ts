import cors from "cors";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import type { Env } from "./config/env.js";
import { KiteService } from "./broker/kite.js";
import { KiteHistorical } from "./data/kite-historical.js";
import { KiteData } from "./data/kite-data.js";
import { IndexLists } from "./signals/index-lists.js";
import { Engine } from "./engine/service.js";
import { createCoreRouter } from "./routes/core.js";
import { createEngineRouter } from "./routes/engine.js";
import { errorHandler } from "./utils/errors.js";

/** StockPilot: alerts and backtests for NSE stocks. No order can be placed from this app. */
export function createApp(env: Env) {
  const app = express();
  const kite = new KiteService(env);
  const kiteData = new KiteData(env, kite, new KiteHistorical());
  const lists = new IndexLists();
  if (process.env.NODE_ENV !== "test") lists.start(); // no network download during tests
  const engine = new Engine(lists, kiteData);

  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Render sits behind a proxy
  app.use(helmet());
  app.use(cors({ origin: env.corsOrigins, credentials: false }));
  app.use(express.json({ limit: "64kb" }));
  app.use("/api", rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: true, legacyHeaders: false }));
  app.get("/health", (_req, res) => res.json({ ok: true, uptimeSec: Math.round(process.uptime()) }));
  app.use("/api/v1", createCoreRouter({ env, kite, kiteData, lists }));
  app.use("/api/v1", createEngineRouter({ env, engine, kiteData }));
  app.use((_req, res) => res.status(404).json({ error: { code: "NOT_FOUND", message: "No such endpoint" } }));
  app.use(errorHandler);
  return { app, kite, kiteData, lists, engine };
}
