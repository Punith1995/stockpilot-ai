/** Shapes of the backend's responses. */

export type Group = "large" | "mid" | "small";
export type ParamValue = number | string | boolean;

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }

export interface BrokerStatus { configured: boolean; connected: boolean; apiKeyMasked: string | null; tokenSetAt: string | null; tokenExpiresAt: string | null; note: string }
export interface AppStatus { app: string; mode: string; orders: "NONE"; marketOpen: boolean; kite: BrokerStatus; serverStartedAt: string; serverTime: string; note: string }
export interface ListsStatus {
  loadedAt: string | null;
  groups: { group: Group; name: string; count: number; error: string | null }[];
  universes?: { id: string; name: string; count: number; error: string | null }[];
  note: string;
}
export interface IndexQuote { name: string; last: number; change: number; changePct: number }

// ------------------------------------------------------------------ strategies and backtests

export interface RankInfo { rank: number | null; status: RankStatus; score: number | null; why: string }
export type RankStatus = "top" | "ranked" | "weak" | "too-few-trades" | "not-run";

export interface Strategy {
  id: string; number: number; name: string; summary: string; kind: "swing" | "portfolio"; rebalance: "daily" | "monthly" | "quarterly";
  params: Record<string, ParamValue>; defaults: Record<string, ParamValue>; choices: Record<string, string[]>; edited: boolean;
  scenarios: string[]; requires: { fundamentals?: string; results?: string }; rank: RankInfo | null;
}

export interface Metrics {
  startEquity: number; endEquity: number; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number;
  sharpe: number | null; sortino: number | null; calmar: number | null; positions: number; winRatePct: number | null;
  avgWin: number | null; avgLoss: number | null; avgWinPct: number | null; avgLossPct: number | null;
  turnoverPerYear: number | null; exposurePct: number | null; costDragPctPerYear: number | null; costs: number; slippage: number; years: number; days: number;
}

export interface RankRow extends RankInfo { id: string; name: string; kind: "swing" | "portfolio"; blocked: string | null; warnings: string[]; metrics: Metrics | null; outOfSample: Metrics | null }
export interface Leaderboard { rows: RankRow[]; from: string; to: string; years: number; warnings: string[]; finishedAt: string }

export interface Job<T = unknown> { id: string; kind: "backtest" | "compare"; status: "running" | "done" | "failed"; progress: string; startedAt: string; finishedAt: string | null; error: string | null; result: T | null }

export interface Trade { positionId: string; strategyId: string; symbol: string; tag: string | null; entryDate: string; entryPrice: number; exitDate: string; exitPrice: number; qty: number; grossPnl: number; costs: number; netPnl: number; rMultiple: number | null; daysHeld: number; exitReason: string }

export interface BacktestView {
  strategies: { id: string; name: string; params: Record<string, ParamValue> }[];
  warnings: string[];
  run: {
    from: string; to: string; metrics: Metrics; tradeCount: number; trades: Trade[];
    equity: { date: string; equity: number; drawdownPct: number }[];
    open: { strategyId: string; symbol: string; qty: number; entryPrice: number; entryDate: string; lastClose: number; unrealized: number }[];
  };
  split: { inSample: Metrics; outOfSample: Metrics; splitDate: string } | null;
  walkForward: { folds: { trainFrom: string; trainTo: string; testFrom: string; testTo: string; chosen: string; trainSharpe: number | null; test: Metrics }[]; combined: Metrics | null; note: string } | null;
  sensitivity: { name: string; metrics: Metrics }[] | null;
}

export interface LoadJob { id: string; status: "running" | "done" | "failed" | "cancelled"; years: number; total: number; done: number; failed: string[]; startedAt: string; finishedAt: string | null; error: string | null }
export interface ReferenceStatus { kind: "constituents" | "fundamentals" | "results"; source: "file" | "upload" | null; rows: number; errors: string[]; note: string }
export interface DataStatus {
  symbols: number; indexBars: number; firstDate: string | null; lastDate: string | null; updatedAt: string | null; job: LoadJob | null;
  suspectGaps: { symbol: string; date: string; movePct: number }[]; suspectGapCount: number;
  reference: ReferenceStatus[]; universes: { id: string; members: number; pointInTime: boolean }[]; note: string;
}

export interface EngineConfig {
  capital: number;
  costs: Record<string, number | string>;
  risk: { riskPerTradePct: number; defaultStopAtr: number; maxPositionPct: number; maxSectorPct: number; maxSwingPositions: number; regimeFilter: { enabled: boolean; maPeriod: number; exposureMultiplier: number } };
  backtest: { years: number; riskFreePct: number; oosFraction: number; walkForward: { trainYears: number; testYears: number } };
  scan: { lookback: number; historyYears: number };
  ranking: { minPositions: number; minYears: number; topCount: number };
}

// ------------------------------------------------------------------ scan

export interface Levels { entry: number; entryKind: "filled" | "estimate"; stop: number | null; target1: number | null; target2: number | null }
export interface Signal {
  strategyId: string; strategyName: string; strategyNumber: number; symbol: string; group: Group | null; sector: string | null;
  action: "BUY" | "SELL"; date: string; barsAgo: number; reason: string; tag: string | null;
  close: number; changePct: number | null; levels: Levels | null; note: string | null;
}
export interface Holding {
  strategyId: string; strategyName: string; strategyNumber: number; symbol: string; group: Group | null; sector: string | null; tag: string | null;
  entryDate: string; entry: number; stop: number | null; target1: number | null; target2: number | null; close: number; pnlPct: number; daysHeld: number;
}
export interface PortfolioPicks { strategyId: string; name: string; number: number; rebalance: string; blocked: string | null; regimeMultiplier: number; picks: { symbol: string; weight: number; reason: string; group: Group | null; sector: string | null }[] }
export interface LongTerm { weeklyUptrend: boolean; weeklySupertrendUp: boolean; weeklyMacdUp: boolean; weeklyRsi: number | null; weeklyAdx: number | null; techScore: number; max: number }
export interface FundScore { score: number; max: number; known: number; label: string; asOf: number | null; checks: { label: string; pass: boolean | null }[] }
export interface StockRow { symbol: string; group: Group | null; sector: string | null; close: number; changePct: number | null; tech: { score: number; max: number; label: string } | null; long: LongTerm | null; fund: FundScore | null }
export interface Regime { close: number; changePct: number | null; ema200: number | null; sma200: number | null; aboveEma200: boolean; aboveSma200: boolean }
export interface ScanJob { id: string; status: "running" | "done" | "failed"; progress: string; groups: Group[]; startedAt: string; finishedAt: string | null; error: string | null }
export interface ScanResult {
  finishedAt: string; groups: Group[]; lastDate: string; lookback: number; regime: Regime | null;
  signals: Signal[]; holdings: Holding[]; portfolios: PortfolioPicks[]; stocks: StockRow[]; skipped: { strategyId: string; strategyName: string; why: string }[];
}
export interface ScanResponse { job: ScanJob | null; result: ScanResult | null; note: string }

// ------------------------------------------------------------------ charts and stock reports

export interface ChartMarker { time: number; day: string; strategyId: string; action: "BUY" | "SELL"; reason: string }
export type Series = (number | null)[];
export interface ChartData {
  symbol: string; group: Group | null; sector: string | null; candles: Candle[];
  ema9: Series; ema21: Series; ema50: Series; ema200: Series; macd: Series; macdSignal: Series; macdHist: Series; rsi14: Series; rsiSma14: Series;
  supertrend: Series; supertrendDir: Series; donchianUpper: Series; donchianLower: Series;
  markers: ChartMarker[]; markerSource: "scan" | "this stock"; names: Record<string, string>;
}
export interface TechnicalSnapshot {
  close: number; changePct: number | null; ema9: number | null; ema21: number | null; ema50: number | null; ema200: number | null;
  macd: number | null; macdSignal: number | null; rsi14: number | null; adx14: number | null; atr14: number | null; atrPct: number | null;
  supertrendBullish: boolean | null; high52: number | null; low52: number | null; fromHigh52Pct: number | null;
  score: number; max: number; label: string; checks: { label: string; pass: boolean }[];
}
export interface StockReport {
  symbol: string; group: Group | null; sector: string | null; date: string;
  technical: TechnicalSnapshot | null; longTerm: LongTerm | null; fundamentals: FundScore | null; adx: number | null;
  signals: (Omit<Signal, "group" | "sector" | "strategyNumber">)[]; holdings: (Omit<Holding, "group" | "sector" | "strategyNumber">)[]; inPicks: string[]; scannedAt: string | null;
}
