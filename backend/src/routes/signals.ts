import { Router } from "express";
import { z } from "zod";
import type { Env } from "../config/env.js";
import type { MarketData } from "../data/market.js";
import type { IndexLists, Group } from "../signals/index-lists.js";
import { Scanner } from "../signals/scanner.js";
import { runDonchian, runRsiAdxSupertrend } from "../signals/strategy-pack.js";
import { candlesFor, loadedCandles, SCAN_TIMEFRAMES, type Timeframe } from "../signals/timeframes.js";
import { computeFrame, eventsFor, lastClosedIndex, MIN_BARS, snapshotAt, TAB_KEYS, TAB_LABELS, tabStatus, technicalScore } from "../signals/evaluate.js";
import { requireAdmin } from "./middleware.js";
import { YahooFundamentals, type Fundamentals } from "../fundamentals/yahoo.js";
import { scoreFundamentals, type FundScore } from "../fundamentals/score.js";
import type { Engine } from "../engine/service.js";

export interface LongPick {
  symbol: string; group: Group; close: number;
  weeklyUptrend: boolean; weeklySupertrendUp: boolean; weeklyMacdUp: boolean; weeklyRsi: number | null; weeklyAdx: number | null; techScore: number;
  total: number;
  fund: { score: number; max: number; known: number; label: string } | null;
  fundError: string | null;
}

export interface SignalDeps { env: Env; market: MarketData; lists: IndexLists; scanner: Scanner; engine?: Engine | null }

const symbolParam = z.string().regex(/^[A-Z0-9&-]{1,20}$/);
const tfParam = z.enum(SCAN_TIMEFRAMES);
const groupParam = z.enum(["large", "mid", "small"]);

export function createSignalsRouter({ env, market, lists, scanner, engine = null }: SignalDeps): Router {
  const r = Router();
  const admin = requireAdmin(env.ADMIN_TOKEN);
  const fundamentals = new YahooFundamentals();
  const fundamentalsFor = async (sym: string): Promise<{ data: Fundamentals; score: FundScore } | { error: string }> => {
    try {
      const data = await fundamentals.get(sym);
      return { data, score: scoreFundamentals(data) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Fundamentals unavailable" };
    }
  };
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
      const body = z.object({ group: z.enum(["large", "mid", "small", "all"]).default("all") }).parse(req.body ?? {});
      const groups: Group[] = body.group === "all" ? ["large", "mid", "small"] : [body.group];
      res.status(202).json(scanner.start(groups, "manual"));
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
      const tf: Timeframe = z.enum(SCAN_TIMEFRAMES).parse(req.query.timeframe ?? "1D") as Timeframe;
      const candles = await loadedCandles(market, sym, tf);
      const f = computeFrame(candles);
      const from = Math.max(0, candles.length - 300);
      const slice = candles.slice(from);
      // Buy and sell markers for every alert tab and both strategies, on completed candles only.
      // The EMA and MACD tabs come from engine strategies 7 and 8, which need NIFTY 50 candles.
      let overrides = {};
      let tabNote: string | null = null;
      if (engine) {
        let indexCandles: Awaited<ReturnType<MarketData["indexDaily"]>> = [];
        try { indexCandles = await market.indexDaily(engine.cfg.data.indexName, 600); } catch { /* reported below */ }
        const ao = engine.alertOverrides(sym, candles, indexCandles);
        overrides = ao.overrides;
        tabNote = ao.warning;
      }
      const ev = eventsFor(f, overrides);
      const last = lastClosedIndex(candles);
      const s1 = runRsiAdxSupertrend(candles), s2 = runDonchian(candles);
      const markers: { index: number; time: number; label: string; side: "buy" | "sell" }[] = [];
      for (let j = from; j <= last; j++) {
        for (const k of TAB_KEYS) {
          if (!ev[k][j] || k === "tab3" || k === "sell3") continue; // the RSI tabs are not shown
          markers.push({ index: j - from, time: candles[j].time, label: TAB_LABELS[k], side: k.startsWith("sell") ? "sell" : "buy" });
        }
        if (s1.buy[j]) markers.push({ index: j - from, time: candles[j].time, label: "SUPERTREND BUY", side: "buy" });
        if (s1.sell[j]) markers.push({ index: j - from, time: candles[j].time, label: "SUPERTREND SELL", side: "sell" });
        if (s2.buy[j]) markers.push({ index: j - from, time: candles[j].time, label: "DONCHIAN BUY", side: "buy" });
        if (s2.sell[j]) markers.push({ index: j - from, time: candles[j].time, label: "DONCHIAN SELL", side: "sell" });
      }
      const sliceOf = (a: (number | null)[]) => a.slice(from);
      const bands = {
        donchianUpper: sliceOf(s2.lines.donchianUpper), donchianMiddle: sliceOf(s2.lines.donchianMiddle), donchianLower: sliceOf(s2.lines.donchianLower),
        supertrend: sliceOf(s1.lines.supertrend),
      };
      res.json({
        markers, tabNote,
        symbol: sym, timeframe: tf, group: lists.groupOf(sym),
        lastClosedIndex: lastClosedIndex(candles) - from,
        candles: slice.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })),
        ema9: f.ema9.slice(from), ema21: f.ema21.slice(from),
        macd: f.macdLine.slice(from), macdSignal: f.macdSignal.slice(from), macdHist: f.macdHist.slice(from),
        rsi14: f.rsi14.slice(from), rsiSma14: f.rsiSma14.slice(from),
        bands,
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
  /**
   * Long-term picks from the latest scan: strongest weekly trend first. Past one-year returns are not used.
   * fundamentals=1 also reads Yahoo fundamentals for the top 30 (slow, and Yahoo may rate-limit).
   */
  r.get("/screener/long-term", async (req, res, next) => {
    try {
      const q = z.object({ group: groupParam.optional(), fundamentals: z.enum(["0", "1"]).default("0") }).parse(req.query);
      const { rows, lastRunAt } = scanner.results("1D", q.group);
      const withFund = q.fundamentals === "1";
      const top = rows
        .filter((r) => r.long)
        .sort((a, b) => b.long!.techScore - a.long!.techScore || (b.long!.weeklyAdx ?? 0) - (a.long!.weeklyAdx ?? 0))
        .slice(0, withFund ? 30 : 50);
      const out: LongPick[] = [];
      for (const r of top) {
        const pick: LongPick = {
          symbol: r.symbol, group: r.group, close: r.close, ...r.long!,
          total: r.long!.techScore, fund: null, fundError: null,
        };
        if (withFund) {
          const f = await fundamentalsFor(r.symbol);
          if ("error" in f) pick.fundError = f.error;
          else {
            pick.fund = { score: f.score.score, max: f.score.max, known: f.score.known, label: f.score.label };
            pick.total = r.long!.techScore + f.score.score;
          }
        }
        out.push(pick);
      }
      out.sort((a, b) => b.total - a.total);
      res.json({
        lastRunAt, count: out.length, rows: out,
        note: lastRunAt ? "Ranked from the last scan. Past performance does not predict future returns." : "Run a scan on the Alerts page first.",
      });
    } catch (e) { next(e); }
  });

  /** Historical record of fresh strategy BUY and SELL alerts, newest first. */
  r.get("/signals/log", (req, res, next) => {
    try {
      const q = z.object({ strategy: z.enum(["rsiAdxSupertrend", "donchian"]).optional() }).parse(req.query);
      const entries = scanner.signalLog(q.strategy);
      res.json({ count: entries.length, entries, note: "Alerts only. No orders are placed. Recorded in memory since the server last started." });
    } catch (e) { next(e); }
  });

  r.get("/fundamentals/:symbol", async (req, res, next) => {
    try {
      const sym = symbolParam.parse(req.params.symbol);
      const f = await fundamentalsFor(sym);
      if ("error" in f) return res.status(502).json({ error: { code: "FUNDAMENTALS_UNAVAILABLE", message: f.error } });
      res.json({ ...f.data, score: f.score });
    } catch (e) { next(e); }
  });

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
      const fund = await fundamentalsFor(sym);
      const fundScore = "score" in fund ? fund.score : null;
      const longTermBase = weeklyScore ? `${weeklyScore.label} (${weeklyScore.score}/${weeklyScore.max} on weekly)` : "Not enough data";
      res.json({
        symbol: sym,
        group: lists.groupOf(sym),
        daily, weekly,
        verdict: {
          swing: dailyScore ? `${dailyScore.label} (${dailyScore.score}/${dailyScore.max} on daily)` : "Not enough data",
          longTerm: fundScore ? `${fundScore.label} fundamentals (${fundScore.score}/${fundScore.max}); technicals ${longTermBase}` : `${longTermBase}; fundamentals unavailable`,
        },
        fundamentals: "data" in fund
          ? { available: true, source: fund.data.source, fetchedAt: fund.data.fetchedAt, score: fund.score }
          : { available: false, note: `Fundamentals unavailable: ${fund.error}. Kite does not provide fundamentals.` },
      });
    } catch (e) { next(e); }
  });

  return r;
}
