/**
 * Fundamentals from Yahoo Finance's quote summary (free, unofficial, no key).
 * Yahoo can change or block this endpoint at any time, so every failure is reported as
 * "unavailable" and never shown as a number. Results are cached for 24 hours.
 */
import { AppError } from "../utils/errors.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CRORE = 10_000_000;

export interface Fundamentals {
  symbol: string;
  source: string;
  fetchedAt: string;
  marketCapCr: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  priceToBook: number | null;
  dividendYieldPct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  profitMarginPct: number | null;
  revenueGrowthPct: number | null;
  earningsGrowthPct: number | null;
  freeCashFlowCr: number | null;
  recommendation: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
/** Yahoo wraps numbers as { raw, fmt }. Returns the raw number or null. */
const num = (parent: unknown, key: string): number | null => {
  const v = obj(parent)[key];
  const raw = typeof v === "object" && v !== null ? (v as Obj).raw : v;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
};
const scaled = (parent: unknown, key: string, factor: number): number | null => {
  const v = num(parent, key);
  return v === null ? null : v * factor;
};
const round = (v: number | null, digits = 2) => (v === null ? null : Number(v.toFixed(digits)));

/** Converts Yahoo's quote summary JSON to the fundamentals we use. Pure, so it is unit-tested. */
export function parseQuoteSummary(json: unknown, symbol: string, fetchedAt = new Date().toISOString()): Fundamentals {
  const result = obj(obj(json).quoteSummary).result;
  const r = Array.isArray(result) ? obj(result[0]) : {};
  const price = obj(r.price), detail = obj(r.summaryDetail), stats = obj(r.defaultKeyStatistics), fin = obj(r.financialData);
  const mcap = num(price, "marketCap");
  const fcf = num(fin, "freeCashflow");
  const de = num(fin, "debtToEquity"); // Yahoo reports this as a percentage, e.g. 45 means 0.45
  const rec = fin.recommendationKey;
  if (mcap === null && num(detail, "trailingPE") === null && num(fin, "returnOnEquity") === null) {
    throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", `No fundamentals returned for ${symbol}`);
  }
  return {
    symbol,
    source: "Yahoo Finance (unofficial)",
    fetchedAt,
    marketCapCr: mcap === null ? null : round(mcap / CRORE, 0),
    trailingPE: round(num(detail, "trailingPE")),
    forwardPE: round(num(stats, "forwardPE") ?? num(detail, "forwardPE")),
    priceToBook: round(num(stats, "priceToBook")),
    dividendYieldPct: round(scaled(detail, "dividendYield", 100)),
    roePct: round(scaled(fin, "returnOnEquity", 100)),
    debtToEquity: round(de === null ? null : de / 100),
    profitMarginPct: round(scaled(fin, "profitMargins", 100)),
    revenueGrowthPct: round(scaled(fin, "revenueGrowth", 100)),
    earningsGrowthPct: round(scaled(fin, "earningsGrowth", 100)),
    freeCashFlowCr: fcf === null ? null : round(fcf / CRORE, 0),
    recommendation: typeof rec === "string" ? rec : null,
  };
}

export class YahooFundamentals {
  private cache = new Map<string, { at: number; data: Fundamentals }>();
  private cookie: string | null = null;
  private crumb: string | null = null;
  private crumbAt = 0;
  private lastCall = 0;
  private backoffUntil = 0;

  constructor(private fetchImpl: typeof fetch = fetch, private ttlMs = 24 * 60 * 60_000, private spacingMs = 1500) {}

  async get(symbol: string): Promise<Fundamentals> {
    const hit = this.cache.get(symbol);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.data;
    if (Date.now() < this.backoffUntil) {
      const mins = Math.ceil((this.backoffUntil - Date.now()) / 60_000);
      throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", `Yahoo Finance is rate-limiting this server. Requests paused for about ${mins} more minute(s).`);
    }

    const wait = this.lastCall + this.spacingMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCall = Date.now();

    const { cookie, crumb } = await this.session();
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}.NS?modules=price,summaryDetail,defaultKeyStatistics,financialData&crumb=${encodeURIComponent(crumb)}`;
    const res = await this.fetchImpl(url, { headers: { "User-Agent": UA, Cookie: cookie }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 429) this.pause();
    if (res.status === 401 || res.status === 403) {
      this.crumb = null; // session expired: the next call starts a new one
      throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", "Yahoo Finance refused the request. Try again in a few minutes.");
    }
    if (!res.ok) throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", `Yahoo Finance returned HTTP ${res.status} for ${symbol}`);
    const data = parseQuoteSummary(await res.json(), symbol);
    this.cache.set(symbol, { at: Date.now(), data });
    return data;
  }

  private pause() { this.backoffUntil = Date.now() + 30 * 60_000; this.cookie = null; this.crumb = null; }

  /**
   * Yahoo needs a cookie and then a crumb (a short token) before the summary endpoint answers.
   * Tries the known cookie hosts and crumb hosts in turn, and reports the real HTTP status when all fail.
   */
  private async session(): Promise<{ cookie: string; crumb: string }> {
    if (this.cookie && this.crumb && Date.now() - this.crumbAt < 60 * 60_000) return { cookie: this.cookie, crumb: this.crumb };
    const problems: string[] = [];
    const cookieSources = ["https://fc.yahoo.com", "https://finance.yahoo.com/quote/RELIANCE.NS"];
    const crumbHosts = ["https://query2.finance.yahoo.com", "https://query1.finance.yahoo.com"];
    for (const src of cookieSources) {
      let cookie = "";
      try {
        const res = await this.fetchImpl(src, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
        const setCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
        cookie = setCookie.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
        if (!cookie) problems.push(`${src}: no cookie (HTTP ${res.status})`);
      } catch (e) { problems.push(`${src}: ${(e as Error).message}`); continue; }
      if (!cookie) continue;
      for (const host of crumbHosts) {
        try {
          const res = await this.fetchImpl(`${host}/v1/test/getcrumb`, { headers: { "User-Agent": UA, Accept: "text/plain,*/*", Cookie: cookie }, signal: AbortSignal.timeout(15_000) });
          const crumb = (await res.text()).trim();
          if (res.ok && crumb && !crumb.includes("<") && crumb.length < 60) {
            this.cookie = cookie;
            this.crumb = crumb;
            this.crumbAt = Date.now();
            return { cookie, crumb };
          }
          if (res.status === 429) { this.pause(); throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", "Yahoo Finance is rate-limiting this server (HTTP 429). Requests paused for 30 minutes."); }
          problems.push(`${host} getcrumb: HTTP ${res.status}`);
        } catch (e) {
          if (e instanceof AppError) throw e;
          problems.push(`${host} getcrumb: ${(e as Error).message}`);
        }
      }
    }
    throw new AppError(502, "FUNDAMENTALS_UNAVAILABLE", `Yahoo Finance session failed (${problems.join("; ")})`);
  }
}
