import { istDay } from "./data/bars.js";

/**
 * Stocks you are following today. Kept in memory and emptied when the IST trading day changes or the server restarts,
 * so each morning starts empty. Nothing is written to disk.
 */
export class Watchlist {
  private day = -1;
  private symbols = new Set<string>();

  constructor(private now: () => number = () => Date.now()) {}

  private fresh(): void {
    const today = istDay(this.now());
    if (today !== this.day) { this.day = today; this.symbols.clear(); }
  }

  list(): string[] { this.fresh(); return [...this.symbols].sort(); }
  add(symbol: string): void { this.fresh(); this.symbols.add(symbol); }
  remove(symbol: string): void { this.fresh(); this.symbols.delete(symbol); }
  /** IST trading day the list belongs to, as an index into the day count. */
  currentDay(): number { this.fresh(); return this.day; }
}
