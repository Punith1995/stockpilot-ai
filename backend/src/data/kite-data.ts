/**
 * Market data from Kite for the engine: daily stock and index history and index quotes.
 * Every call needs an active Kite login; all Kite requests go through KiteHistorical's rate limiter.
 */
import type { Env } from "../config/env.js";
import type { KiteService } from "../broker/kite.js";
import type { Candle } from "../domain/candles.js";
import { AppError } from "../utils/errors.js";
import type { KiteHistorical, LiveFull } from "./kite-historical.js";

/** Indices shown in the top bar, with their Kite quote keys. */
export const TOP_INDICES = [
  { name: "NIFTY 50", key: "NSE:NIFTY 50" },
  { name: "NIFTY BANK", key: "NSE:NIFTY BANK" },
  { name: "NIFTY MIDCAP 100", key: "NSE:NIFTY MIDCAP 100" },
  { name: "SENSEX", key: "BSE:SENSEX" },
] as const;

export class KiteData {
  constructor(private env: Env, private kite: KiteService, private hist: KiteHistorical) {}

  get connected(): boolean { return this.kite.status().connected; }

  private creds(): { key: string; token: string } {
    const token = this.kite.accessToken();
    if (!token || !this.env.KITE_API_KEY) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite first (Settings).");
    return { key: this.env.KITE_API_KEY, token };
  }

  /** Runs a Kite call; a 403 from Kite means the session ended, so the login is cleared. */
  private async call<T>(fn: (key: string, token: string) => Promise<T>): Promise<T> {
    const { key, token } = this.creds();
    try {
      if (this.hist.instrumentCount === 0) await this.hist.loadInstruments(key, token);
      return await fn(key, token);
    } catch (e) {
      if ((e as { code?: string }).code === "SESSION_EXPIRED") {
        this.kite.markExpired();
        throw new AppError(401, "SESSION_EXPIRED", "Your Kite session has ended. Log in again in Settings.");
      }
      if ((e as { code?: string }).code === "UNKNOWN_INSTRUMENT") throw new AppError(404, "UNKNOWN_SYMBOL", `${(e as Error).message.split(" ")[0]} is not an NSE stock symbol. Pick one from the search suggestions.`);
      throw e;
    }
  }

  fetchDaily(symbol: string, days: number): Promise<Candle[]> {
    return this.call(async (k, t) => (await this.hist.fetchCandles(k, t, symbol, "D", days)).candles);
  }

  /** Hourly candles (Kite 60-minute) for the live 1-hour alert. */
  async fetchHourly(symbol: string, days = 30) {
    return this.call(async (k, t) => (await this.hist.fetchCandles(k, t, symbol, "60", days)).candles);
  }

  fetchIndexDaily(name: string, days: number): Promise<Candle[]> {
    return this.call(async (k, t) => (await this.hist.fetchIndexCandles(k, t, name, "D", days)).candles);
  }

  /** NSE equities from Kite's instrument list (loaded on first use), for the symbol search. */
  async symbols(): Promise<{ symbol: string; name: string }[]> {
    if (!this.connected) return [];
    if (this.hist.instrumentCount === 0) {
      try { const { key, token } = this.creds(); await this.hist.loadInstruments(key, token); } catch { return []; }
    }
    return this.hist.allInstruments().map((i) => ({ symbol: i.symbol, name: i.name }));
  }

  isKnown(symbol: string): boolean { return this.hist.instrumentCount === 0 || Boolean(this.hist.instrument(symbol)); }

  async indexQuotes(): Promise<{ name: string; last: number; change: number; changePct: number }[]> {
    const q = await this.call((k, t) => this.hist.fetchQuotes(k, t, TOP_INDICES.map((i) => i.key)));
    return TOP_INDICES.flatMap((i) => {
      const v = q[i.key];
      if (!v || !v.prevClose) return [];
      return [{ name: i.name, last: v.last, change: Math.round((v.last - v.prevClose) * 100) / 100, changePct: Math.round(((v.last - v.prevClose) / v.prevClose) * 10000) / 100 }];
    });
  }

  /** Today's open, high, low, last price and volume for NSE stocks (and the index), keyed by symbol. */
  async liveSnapshot(symbols: string[]): Promise<Record<string, LiveFull>> {
    if (!symbols.length) return {};
    const keys = [...new Set(symbols)].map((s) => `NSE:${s}`);
    const q = await this.call((k, t) => this.hist.fetchFullQuotes(k, t, keys));
    const out: Record<string, LiveFull> = {};
    for (const s of symbols) { const v = q[`NSE:${s}`]; if (v) out[s] = v; }
    return out;
  }

  /** Last price and previous close for NSE stocks, keyed by symbol. Keys Kite does not return are left out. */
  async liveQuotes(symbols: string[]): Promise<Record<string, { last: number; prevClose: number }>> {
    if (!symbols.length) return {};
    const keys = symbols.map((s) => `NSE:${s}`);
    const q = await this.call((k, t) => this.hist.fetchQuotes(k, t, keys));
    const out: Record<string, { last: number; prevClose: number }> = {};
    for (const s of symbols) { const v = q[`NSE:${s}`]; if (v) out[s] = v; }
    return out;
  }

  /** Connection checks shown in Settings. */
  async diagnose(): Promise<{ name: string; ok: boolean; detail: string; ms: number }[]> {
    const checks: { name: string; ok: boolean; detail: string; ms: number }[] = [];
    const run = async (name: string, fn: () => Promise<string>) => {
      const t = Date.now();
      try { checks.push({ name, ok: true, detail: await fn(), ms: Date.now() - t }); }
      catch (e) { checks.push({ name, ok: false, detail: (e as Error).message, ms: Date.now() - t }); }
    };
    await run("Profile", () => this.call(async (k, t) => `user ${(await this.hist.profile(k, t)).userId ?? "unknown"}`));
    await run("Instrument list", () => this.call(async (k, t) => `${await this.hist.loadInstruments(k, t)} NSE equities`));
    await run("Daily history RELIANCE (10 days)", async () => `${(await this.fetchDaily("RELIANCE", 10)).length} candles`);
    await run("Daily history NIFTY 50 (10 days)", async () => `${(await this.fetchIndexDaily("NIFTY 50", 10)).length} candles`);
    return checks;
  }
}
