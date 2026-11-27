import { Router } from "express";
import { z } from "zod";
import type { Env } from "../config/env.js";
import type { MarketData } from "../data/market.js";
import type { IndexLists, Group } from "../signals/index-lists.js";
import { Scanner } from "../signals/scanner.js";
import { candlesFor, loadedCandles, TIMEFRAMES, type Timeframe } from "../signals/timeframes.js";
import { computeFrame, eventsFor, lastClosedIndex, MIN_BARS, snapshotAt, tabStatus, technicalScore } from "../signals/evaluate.js";
import { requireAdmin } from "./middleware.js";

export interface SignalDeps { env: Env; market: MarketData; lists: IndexLists; scanner: Scanner }

const symbolParam = z.string().regex(/^[A-Z0-9&-]{1,20}$/);
const tfParam = z.enum(TIMEFRAMES);
const groupParam = z.enum(["large", "mid", "small"]);

export function createSignalsRouter({ env, market, lists, scanner }: SignalDeps): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);
  const weeklyCandles = async (sym: string) => {
    await loadedCandles(market, sym, "1D"); // makes sure the stock is loaded
    return candlesFor(market, sym, "1W");
  };

  r.get("/index-lists/status", (_req, res) => res.json(lists.status()));

  r.post("/index-lists/refresh", admin, async (_req, res, next) => {
    try {
      await lists.refresh();
      res.json(lists.status());
    } catch (e) { next(e); }
  });

  r.post("/scans", admin, (req, res, next) => {
    try {
      const body = z.object({
        group: z.enum(["large", "mid", "small", "all"]).default("all"),
        timeframe: tfParam.default("1D"),
      }).parse(req.body ?? {});
      const groups: Group[] = body.group === "all" ? ["large", "mid", "small"] : [body.group];
      res.status(202).json(scanner.start(groups, body.timeframe));
    } catch (e) { next(e); }
  });

  r.post("/scans/cancel", admin, (_req, res) => res.json({ cancelled: scanner.cancel(), state: scanner.state }));

  r.get("/scans/status", (_req, res) => res.json({ state: scanner.state }));

  r.get("/scans/results", (req, res, next) => {
    try {
      const q = z.object({ timeframe: tfParam.default("1D"), group: groupParam.optional() }).parse(req.query);
      const { rows, lastRunAt } = scanner.results(q.timeframe, q.group);
      res.json({ timeframe: q.timeframe, group: q.group ?? "all", lastRunAt, count: rows.length, rows, state: scanner.state });
    } catch (e) { next(e); }
  });

  /** Candles and indicator lines for the chart. Last 300 bars. */
  r.get("/chart-data/:symbol", async (req, res, next) => {
    try {
      const sym = symbolParam.parse(req.params.symbol);
      const tf: Timeframe = z.enum(TIMEFRAMES).parse(req.query.timeframe ?? "1D") as Timeframe;
      const candles = await loadedCandles(market, sym, tf);
      const f = computeFrame(candles);
      const from = Math.max(0, candles.length - 300);
      const slice = candles.slice(from);
      res.json({
        symbol: sym, timeframe: tf, group: lists.groupOf(sym),
        lastClosedIndex: lastClosedIndex(candles) - from,
        candles: slice.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })),
        ema9: f.ema9.slice(from), ema21: f.ema21.slice(from),
        macd: f.macdLine.slice(from), macdSignal: f.macdSignal.slice(from), macdHist: f.macdHist.slice(from),
        rsi14: f.rsi14.slice(from), rsiSma14: f.rsiSma14.slice(from),
      });
    } catch (e) { next(e); }
  });

  /** Ranking from the latest scan for a timeframe: sorted by daily score, then weekly. */
  r.get("/rankings/technicals", (req, res, next) => {
    try {
      const q = z.object({ timeframe: tfParam.default("1D"), group: groupParam.optional() }).parse(req.query);
      const { rows, lastRunAt } = scanner.results(q.timeframe, q.group);
      const ranked = rows
        .filter((r) => r.daily && r.weekly)
        .map((r) => ({
          symbol: r.symbol, group: r.group, close: r.close, changePct: r.changePct,
          dailyScore: r.daily!.score, dailyLabel: r.daily!.label,
          weeklyScore: r.weekly!.score, weeklyLabel: r.weekly!.label,
          alerts: Object.entries(r.tabs).filter(([, v]) => v.fired).map(([k]) => k),
        }))
        .sort((a, b) => b.dailyScore - a.dailyScore || b.weeklyScore - a.weeklyScore);
      res.json({ timeframe: q.timeframe, lastRunAt, count: ranked.length, rows: ranked, note: lastRunAt ? "Scores come from the latest scan." : "Run a scan first." });
    } catch (e) { next(e); }
  });

  /** Technical analysis for one stock on daily and weekly bars. Fundamentals are not available from Kite. */
  r.get("/technicals/:symbol", async (req, res, next) => {
    try {
      const sym = symbolParam.parse(req.params.symbol);
      const build = async (tf: Timeframe) => {
        const candles = tf === "1W" ? await weeklyCandles(sym) : await loadedCandles(market, sym, tf);
        const i = lastClosedIndex(candles);
        if (i < MIN_BARS - 1) return { timeframe: tf, error: `Not enough history (${candles.length} bars)` };
        const f = computeFrame(candles);
        const ev = eventsFor(f);
        return {
          timeframe: tf,
          latest: snapshotAt(candles, f, i),
          score: technicalScore(f, i),
          tabs: tabStatus(candles, ev),
        };
      };
      const daily = await build("1D");
      const weekly = await build("1W");
      const dailyScore = "score" in daily ? daily.score : null;
      const weeklyScore = "score" in weekly ? weekly.score : null;
      res.json({
        symbol: sym,
        group: lists.groupOf(sym),
        daily, weekly,
        verdict: {
          swing: dailyScore ? `${dailyScore.label} (${dailyScore.score}/${dailyScore.max} on daily)` : "Not enough data",
          longTerm: weeklyScore ? `${weeklyScore.label} (${weeklyScore.score}/${weeklyScore.max} on weekly)` : "Not enough data",
        },
        fundamentals: {
          available: false,
          note: "Fundamentals (earnings, debt, return on equity, valuation) are not available: Kite does not provide them and no fundamentals source is connected. This page shows technicals only.",
        },
      });
    } catch (e) { next(e); }
  });

  return r;
}
