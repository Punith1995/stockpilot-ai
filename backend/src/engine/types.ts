/**
 * Shared types for the strategy engine. Alerts and backtests only: nothing here places an order.
 *
 * Days are IST calendar day numbers (days since 1970-01-01 in IST), which makes daily bars
 * from different symbols line up exactly.
 */

/** Daily bars for one symbol, stored column by column to keep memory low. */
export interface Bars {
  symbol: string;
  day: Int32Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  length: number;
}

/**
 * large = NIFTY 100, mid = NIFTY Midcap 150, small = NIFTY Smallcap 250.
 * selected = the lists switched on in Settings (or chosen for one backtest).
 */
export type UniverseId = "large" | "mid" | "small" | "selected" | "nifty50" | "nifty200" | "nifty500" | "etfs" | "custom";

/** Who belongs to an index on a given day. */
export interface Universe {
  members(id: UniverseId, day: number): ReadonlySet<string>;
  /** True when the index has dated membership; false means today's list is used for every day (survivorship bias). */
  isPointInTime(id: UniverseId): boolean;
}

export interface FundamentalRow {
  symbol: string;
  published: number | null; // IST day the figures became public; null = unknown (look-ahead risk)
  fiscalYear: number;
  roe: number | null; // %
  debtToEquity: number | null;
  operatingCashFlow: number | null;
  epsTtm: number | null;
  revenue: number | null; // for revenue growth
  netProfit: number | null; // for profit growth
}

export interface FundamentalsTable {
  rows: FundamentalRow[];
  pointInTime: boolean; // every row has a published date
  /** Rows known on `day`, newest fiscal year first. */
  asOf(symbol: string, day: number): FundamentalRow[];
}

export interface ResultsCalendar {
  dates(symbol: string): readonly number[]; // ascending IST days
  /** Days on which results were announced for the symbol, within [from, to]. */
  between(symbol: string, from: number, to: number): number[];
}

/** Everything a strategy may read. Data for day d is reached only through ctx helpers that stop at d. */
export interface Dataset {
  days: number[]; // NSE trading calendar, ascending
  bars: Map<string, Bars>;
  /** last[symbol][d] = index of the symbol's last bar on or before days[d]; -1 when none. */
  last: Map<string, Int32Array>;
  index: Bars; // NIFTY 50
  indexLast: Int32Array;
  universe: Universe;
  sectors: Map<string, string>;
  etfs: Set<string>;
  fundamentals: FundamentalsTable | null;
  results: ResultsCalendar | null;
  warnings: string[];
  /** The day whose candle is still forming from live quotes (market open at the scan), else null. */
  liveDay?: number | null;
}

/** How a swing entry's stop is set once the fill price is known: the highest of the candidates. */
export interface StopSpec {
  level?: number; // absolute price, e.g. a swing low
  atr?: number; // ATR value at the signal
  atrMult?: number; // stop = fill − atrMult × atr
  maxPct?: number; // stop no lower than fill × (1 − maxPct / 100)
}

/** Partial profit at r × risk; optionally the rest at secondR × risk. */
export interface TargetSpec { r: number; fraction: number; breakeven: boolean; secondR?: number }

/** One condition a strategy checked, for the explanation shown with every signal. */
export interface Check { label: string; pass: boolean; kind?: "setup" | "trigger" | "optional" | "risk" }

/** BUY and SELL fill at the next open. STOP raises an open position's stop (trailing stop), from the next day. */
export type Action = "BUY" | "SELL" | "STOP";

/** One strategy output: what to do at the next open and why. */
export interface Signal {
  symbol: string;
  action: Action;
  reason: string;
  targetWeight?: number; // portfolio strategies: share of book equity (0 to 1)
  stop?: StopSpec; // swing entries
  target?: TargetSpec; // swing entries: partial profit at r × risk
  maxHoldDays?: number; // swing entries: exit at the close after this many trading days
  maxEntryPrice?: number; // skip the fill if the next open is above this
  fraction?: number; // SELL: share of the position to sell (default all)
  stopLevel?: number; // STOP: the new stop (only ever raised)
  tag?: string; // e.g. "Crossover" or "Pullback"
  checks?: Check[]; // the conditions behind the signal
  score?: number; // strategy score or ranking value (higher is stronger)
}

export interface Position {
  id: string;
  strategyId: string;
  symbol: string;
  qty: number;
  entryPrice: number;
  entryD: number; // calendar index of the fill
  entryDay: number;
  stop: number | null;
  initialStop: number | null;
  riskPerShare: number | null;
  target: { price: number; fraction: number; breakeven: boolean; done: boolean; secondPrice: number | null } | null;
  maxHoldDays: number | null;
  tag: string | null;
  reason: string;
  costsPaid: number; // entry costs not yet assigned to a closed trade
}

export interface PendingOrder {
  strategyId: string;
  signalD: number; // calendar index in the dataset that made it (informational)
  signalDay: number; // IST day of the signal close; the order fills on a later day
  signal: Signal;
}

export interface Trade {
  positionId: string; // partial exits of one position share this
  strategyId: string;
  symbol: string;
  tag: string | null;
  entryDay: number;
  entryPrice: number;
  exitDay: number;
  exitPrice: number;
  qty: number;
  grossPnl: number;
  costs: number;
  netPnl: number;
  rMultiple: number | null;
  daysHeld: number;
  exitReason: string;
  initialStop: number | null;
  target1: number | null;
  target2: number | null;
  remainingQty: number; // still held after this exit (partial exits)
}

export interface JournalEntry {
  day: number;
  strategyId: string | null;
  symbol: string | null;
  kind: "SIGNAL" | "FILL" | "SKIP" | "EXIT" | "STOP" | "TARGET" | "PAUSE" | "INFO";
  text: string;
}

export interface EquityPoint { day: number; equity: number; invested: number }
