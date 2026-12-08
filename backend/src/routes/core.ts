/**
 * Core routes: server status, Kite login and session backup, NSE stock lists, index quotes.
 * Kite is used read-only: there is no order route anywhere in this app.
 */
import { Router } from "express";
import { z } from "zod";
import type { Env } from "../config/env.js";
import type { KiteService } from "../broker/kite.js";
import type { KiteData } from "../data/kite-data.js";
import type { IndexLists } from "../signals/index-lists.js";
import { istParts } from "../domain/candles.js";
import { recentErrors } from "../utils/recent-errors.js";
import { requireAdmin } from "./middleware.js";

export interface CoreDeps { env: Env; kite: KiteService; kiteData: KiteData; lists: IndexLists }

const startedAt = new Date().toISOString();

export function marketOpen(now = Date.now()): boolean {
  const p = istParts(now);
  return p.weekday >= 1 && p.weekday <= 5 && p.minutes >= 555 && p.minutes < 930;
}

export function createCoreRouter({ env, kite, kiteData, lists }: CoreDeps): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);

  r.get("/status", (_req, res) => {
    res.json({
      app: "StockPilot", mode: "ALERTS_AND_BACKTESTS", orders: "NONE",
      marketOpen: marketOpen(), kite: kite.status(), serverStartedAt: startedAt, serverTime: new Date().toISOString(),
      note: "Alerts and backtests only. Place trades yourself in your broker app.",
    });
  });

  r.get("/errors/recent", (_req, res) => res.json({ items: recentErrors() }));

  // ------------------------------------------------------------------ Kite login

  r.get("/broker/status", (_req, res) => res.json(kite.status()));
  r.get("/broker/login-url", (_req, res, next) => { try { res.json({ url: kite.loginUrl() }); } catch (e) { next(e); } });

  r.post("/broker/session", admin, async (req, res, next) => {
    try {
      const body = z.object({ requestToken: z.string().min(8).max(200) }).parse(req.body);
      await kite.exchange(body.requestToken);
      res.status(201).json(kite.status());
    } catch (e) { next(e); }
  });

  r.delete("/broker/session", admin, (_req, res) => { kite.logout(); res.json(kite.status()); });

  /** Encrypted copy of today's session for the browser to keep (see broker/kite.ts). */
  r.get("/broker/session-backup", admin, (_req, res) => res.json(kite.backup()));

  r.post("/broker/session-restore", admin, (req, res, next) => {
    try {
      const body = z.object({ blob: z.string().min(20).max(4000) }).parse(req.body);
      res.json({ restored: kite.restore(body.blob), status: kite.status() });
    } catch (e) { next(e); }
  });

  /**
   * Kite redirects here after you log in on Zerodha's own page (password and OTP entered there).
   * The request_token is exchanged for an access token on the server; no token appears in the URL or logs.
   */
  r.get("/broker/callback", async (req, res) => {
    const front = (path: string) => res.redirect(302, `${env.FRONTEND_URL.replace(/\/$/, "")}${path}`);
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const requestToken = typeof req.query.request_token === "string" ? req.query.request_token : "";
    if (status !== "success" || !/^[A-Za-z0-9]{8,64}$/.test(requestToken)) return front("/settings?kite=failed");
    try {
      await kite.exchange(requestToken);
      return front("/signals?kite=connected");
    } catch {
      return front("/settings?kite=failed");
    }
  });

  r.get("/broker/diagnose", admin, async (_req, res, next) => {
    try {
      if (!kiteData.connected) return res.json({ connected: false, checks: [], note: "Log in to Kite first." });
      res.json({ connected: true, checks: await kiteData.diagnose() });
    } catch (e) { next(e); }
  });

  // ------------------------------------------------------------------ lists and quotes

  r.get("/index-lists/status", (_req, res) => res.json(lists.status()));
  r.post("/index-lists/refresh", admin, async (_req, res, next) => {
    try { await lists.refresh(); res.json(lists.status()); } catch (e) { next(e); }
  });

  r.get("/market/indices", async (_req, res) => {
    if (!kiteData.connected) return res.json({ connected: false, items: [], marketOpen: marketOpen() });
    try { res.json({ connected: true, items: await kiteData.indexQuotes(), marketOpen: marketOpen() }); }
    catch (e) { res.json({ connected: kiteData.connected, items: [], marketOpen: marketOpen(), error: (e as Error).message }); }
  });

  return r;
}
