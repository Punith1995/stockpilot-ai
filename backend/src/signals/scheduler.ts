/**
 * Automatic scans in market hours (every 5 minutes, Mon to Fri, 09:15 to 15:30 IST)
 * and one full scan after the close (15:45 IST). Runs only while Kite is connected.
 */
import type { MarketData } from "../data/market.js";
import type { Scanner } from "./scanner.js";

const IST_MS = 19_800_000;
export const OPEN_MIN = 9 * 60 + 15;
export const CLOSE_MIN = 15 * 60 + 30;
export const AFTER_CLOSE_MIN = 15 * 60 + 45;

/** Weekday and minutes since midnight in IST. */
export function istClock(now: number) {
  const d = new Date(now + IST_MS);
  return { day: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), dateKey: d.toISOString().slice(0, 10) };
}

export class ScanScheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastIntradayStart = 0;
  private afterCloseDoneFor: string | null = null;

  constructor(private scanner: Scanner, private market: MarketData, private intervalMs = 5 * 60_000) {}

  start(): void {
    this.timer = setInterval(() => this.tick(), 30_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Starts an automatic scan if one is due. Returns what it did. */
  tick(now = Date.now()): "started" | "skipped" {
    if (!this.market.live || this.scanner.running) return "skipped";
    const c = istClock(now);
    if (c.day === 0 || c.day === 6) return "skipped";

    const inMarket = c.minutes >= OPEN_MIN && c.minutes < CLOSE_MIN;
    const dueIntraday = inMarket && now - this.lastIntradayStart >= this.intervalMs;
    const dueAfterClose = c.minutes >= AFTER_CLOSE_MIN && this.afterCloseDoneFor !== c.dateKey;
    if (!dueIntraday && !dueAfterClose) return "skipped";

    try {
      this.scanner.start(["large", "mid", "small"], "auto");
    } catch {
      return "skipped";
    }
    if (dueAfterClose) this.afterCloseDoneFor = c.dateKey;
    if (dueIntraday) this.lastIntradayStart = now;
    return "started";
  }
}
