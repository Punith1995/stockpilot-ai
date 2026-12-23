/** Shapes of the backend's responses. */

export type Group = "large" | "mid" | "small";
export type ParamValue = number | string | boolean;
export type SignalType = "BUY" | "EXIT" | "WATCH";

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface Check { label: string; pass: boolean; kind?: "setup" | "trigger" | "optional" | "risk" }

export interface BrokerStatus { configured: boolean; connected: boolean; apiKeyMasked: string | null; tokenSetAt: string | null; tokenExpiresAt: string | null; note: string }
export interface AppStatus { app: string; mode: string; orders: "NONE"; marketOpen: boolean; kite: BrokerStatus; serverStartedAt: string; serverTime: string; note: string }
export interface ListsStatus {
  loadedAt: string | null;
  groups: { group: Group; name: string; count: number; error: string | null }[];
  universes?: { id: string; name: string; count: number; error: string | null }[];
  note: string;
}
export interface IndexQuote { name: string; last: number; change: number; changePct: number }

// ------------------------------------------------------------------ strategies, settings and backtests

export type RankStatus = "top" | "ranked" | "unqualified" | "not-run";
export interface RankInfo { rank: number | null; status: RankStatus; score: number | null; why: string }

export interface Strategy {
  id: string; number: number; name: string; summary: string; kind: "swing" | "portfolio"; rebalance: string;
  params: Record<string, ParamValue>; defaults: Record<string, ParamValue>; choices: Record<string, string[]>; edited: boolean;
  scenarios: string[]; enabled: boolean; capitalPct: number; rank: RankInfo | null;
}

export interface Settings {
  capital: number;
  risk: { riskPerTradePct: number; maxPositionPct: number; maxSectorPct: number; maxOpenPositions: number; regimeFilter: { enabled: boolean; maPeriod: number; exposureMultiplier: number } };
  costs: { brokeragePct: number; brokerageMaxPerOrder: number; sttPct: number; exchangePct: number; sebiPerCrore: number; ipftPerCrore: number; stampBuyPct: number; gstPct: number; dpPerSell: number; slippageBps: number };
  universes: Record<Group, boolean>;
  strategyControl: Record<string, { enabled: boolean; capitalPct: number }>;
  backtest: { riskFreePct: number };
}
export interface SettingsResponse { settings: Settings; edited: boolean }

export interface Metrics {
  startEquity: number; endEquity: number; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number;
  sharpe: number | null; sortino: number | null; calmar: number | null; positions: number; winRatePct: number | null;
  avgWin: number | null; avgLoss: number | null; avgWinPct: number | null; avgLossPct: number | null;
  turnoverPerYear: number | null; exposurePct: number | null; costDragPctPerYear: number | null; costs: number; slippage: number; years: number; days: number;
  profitFactor: number | null; avgHoldingDays: number | null; grossReturnPct: number;
}
export interface Benchmark { name: string; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number }

export interface RankRow extends RankInfo { id: string; name: string; kind: "swing" | "portfolio"; blocked: string | null; warnings: string[]; metrics: Metrics | null; outOfSample: Metrics | null }
export interface Leaderboard { rows: RankRow[]; from: string; to: string; years: number; warnings: string[]; finishedAt: string; benchmark: Benchmark | null }

export interface Job<T = unknown> { id: string; kind: "backtest" | "compare"; status: "running" | "done" | "failed"; progress: string; startedAt: string; finishedAt: string | null; error: string | null; result: T | null }

export interface Trade {
  positionId: string; strategyId: string; strategyName: string; symbol: string; tag: string | null; entryDate: string; entryPrice: number; exitDate: string; exitPrice: number;
  qty: number; remainingQty: number; grossPnl: number; costs: number; netPnl: number; rMultiple: number | null; daysHeld: number; exitReason: string;
  initialStop: number | null; target1: number | null; target2: number | null;
}
export interface PeriodReturn { period: string; returnPct: number; benchmarkPct: number | null }

export interface BacktestView {
  strategies: { id: string; name: string; params: Record<string, ParamValue>; capitalShare: number }[];
  universes: Group[]; symbols: string[]; capital: number; warnings: string[]; dataFrom: string; dataTo: string;
  run: {
    from: string; to: string; metrics: Metrics; tradeCount: number; trades: Trade[];
    equity: { date: string; equity: number; drawdownPct: number }[];
    open: { positionId: string; strategyId: string; symbol: string; qty: number; entryPrice: number; entryDate: string; lastClose: number; unrealized: number }[];
    /** Every stock the backtest traded, most traded first. */
    traded?: { symbol: string; trades: number; netPnl: number; open: boolean }[];
    yearly: PeriodReturn[]; monthly: PeriodReturn[];
  };
  benchmark: Benchmark | null;
  split: { inSample: Metrics; outOfSample: Metrics; splitDate: string } | null;
  walkForward: { folds: { trainFrom: string; trainTo: string; testFrom: string; testTo: string; chosen: string; trainSharpe: number | null; test: Metrics }[]; combined: Metrics | null; note: string } | null;
  sensitivity: { name: string; params: Record<string, ParamValue>; metrics: Metrics; outOfSample: Metrics | null }[] | null;
}

export interface LoadJob { id: string; status: "running" | "done" | "failed" | "cancelled"; years: number; total: number; done: number; failed: string[]; startedAt: string; finishedAt: string | null; error: string | null }
export interface ReferenceStatus { kind: "constituents" | "fundamentals"; source: "file" | "upload" | null; rows: number; errors: string[]; note: string }
export interface DataStatus {
  symbols: number; indexBars: number; firstDate: string | null; lastDate: string | null; years: number; updatedAt: string | null; job: LoadJob | null;
  suspectGaps: { symbol: string; date: string; movePct: number }[]; suspectGapCount: number;
  reference: ReferenceStatus[]; universes: { id: Group; members: number; pointInTime: boolean }[]; note: string;
}

// ------------------------------------------------------------------ scan

export interface Levels {
  entry: number; entryKind: "filled" | "estimate"; stop: number | null; target1: number | null; target2: number | null;
  targetsKind: "strategy" | "reference" | "none"; riskPerShare: number | null; rewardRisk: number | null;
}
export interface Sizing { method: "risk" | "equal-weight"; qty: number; capital: number; maxLoss: number | null; riskPctOfCapital: number | null; limitedBy: string | null }
export interface StockTag { name: string | null; group: Group | null; sector: string | null }

export interface Signal extends StockTag {
  key: string; strategyId: string; strategyName: string; strategyNumber: number; symbol: string; type: SignalType;
  date: string; barsAgo: number; fresh: boolean; reason: string; tag: string | null; close: number; changePct: number | null;
  levels: Levels | null; sizing: Sizing | null; score: number | null; checks: Check[]; failed: Check[]; note: string | null; remainingQty: number | null;
}
export interface Position extends StockTag {
  strategyId: string; strategyName: string; symbol: string; tag: string | null; entryDate: string; entry: number; qty: number;
  stop: number | null; target1: number | null; target2: number | null; close: number; value: number; pnlPct: number; daysHeld: number;
}
export interface Exposure {
  capital: number; equity: number; invested: number; investedPct: number; cash: number; openPositions: number; maxOpenPositions: number;
  bySector: { sector: string; value: number; pct: number }[];
  byStrategy: { strategyId: string; value: number; pct: number; capitalPct: number; positions: number; places: number }[];
}
export interface Regime {
  close: number; changePct: number | null; sma200: number | null; aboveSma200: boolean;
  maPeriod: number; ma: number | null; aboveMa: boolean; multiplier: number; filterEnabled: boolean;
}
export interface MomentumRow extends StockTag {
  symbol: string; close: number; eligible: boolean; rank: number | null; score: number | null; checks: Check[];
  m1: number | null; m6: number | null; m12: number | null; m6x: number | null; m12x: number | null; rsNifty: number | null; rsSector: number | null;
  volAdj: number | null; trend: number | null; tradedValueCr: number | null; avgVol20: number | null; avgVol50: number | null; quality: number | null;
}
export type StrategyStatus = "BUY" | "WATCH" | "HOLD" | "no";
export interface StockRow extends StockTag {
  symbol: string; close: number; changePct: number | null; sma50: number | null; sma200: number | null; trend: "Uptrend" | "Downtrend" | "Sideways";
  rsNifty: number | null; rsPercentile: number | null; momentumRank: number | null; momentumScore: number | null;
  strategies: { strategyId: string; status: StrategyStatus; passed: number; total: number }[];
}
/** Today's watchlist, with each stock's row from the last scan when there is one. */
export interface WatchlistView { symbols: string[]; rows: StockRow[]; scannedAt: string | null }
export interface ScanJob { id: string; status: "running" | "done" | "failed"; progress: string; groups: Group[]; startedAt: string; finishedAt: string | null; error: string | null }
export interface ScanResult {
  /** When the scan used live candles for today (set only when the market was open at the scan). */
  liveAsOf?: string | null;
  finishedAt: string; groups: Group[]; lastDate: string; lookback: number; regime: Regime | null;
  strategies: { id: string; name: string; number: number; capitalShare: number }[];
  /** positions: open trades from the alerts; portfolioPositions: the portfolio within your limits. */
  signals: Signal[]; positions: Position[]; portfolioPositions: Position[]; exposure: Exposure;
  ranking: MomentumRow[]; rankingTotal: number; stocks: StockRow[];
  skipped: { strategyId: string; strategyName: string; why: string }[]; warnings: string[];
}
/** A live check of one buy alert or open alert trade against its levels from the scan. */
export type LiveAlert = "AT_BUY" | "ABOVE_BUY" | "STOP_HIT" | "TARGET_1" | "TARGET_2";
export interface LivePrice { last: number; prevClose: number; changePct: number }
export interface LiveAlertRow { key: string; symbol: string; kind: "BUY" | "POSITION"; last: number; changePct: number; alert: LiveAlert | null }
export interface LiveBoard {
  asOf: string; scannedAt: string | null; marketOpen: boolean; note: string | null;
  prices: Record<string, LivePrice>;
  /** Keyed by the signal's key for buy alerts, and by "pos:strategy|symbol" for open alert trades. */
  alerts: Record<string, LiveAlertRow>;
}
/** What the server took from an uploaded price CSV. */
export interface PriceImportResult { stocks: number; rows: number; skipped: number; errors: string[]; index: boolean }
export interface ScanResponse {
  job: ScanJob | null; result: ScanResult | null; note: string;
  /** Set when the server had no scan (it restarted) and this is the browser's saved copy, from this time. */
  savedFrom?: string;
}

// ------------------------------------------------------------------ charts and stock reports

export type Series = (number | null)[];
export interface ChartMarker { time: number; day: string; strategyId: string; action: "BUY" | "SELL"; reason: string }
export interface ChartLevels { strategyId: string; kind: "position"; entry: number; stop: number | null; target1: number | null; target2: number | null }
export interface ChartData extends StockTag {
  symbol: string; timeframe: "1D" | "1W"; candles: Candle[];
  ema9: Series; ema20: Series; ema21: Series; ema50: Series; sma9: Series; sma21: Series; sma20: Series; sma50: Series; sma150: Series; sma200: Series;
  rsi14: Series; macd: Series; macdSignal: Series; macdHist: Series; adx14: Series; atr14: Series;
  markers: ChartMarker[]; markerSource: "scan" | "none"; scannedAt: string | null; levels: ChartLevels[]; names: Record<string, string>;
}
export interface TechnicalSnapshot {
  close: number; changePct: number | null; ema9: number | null; ema21: number | null; ema50: number | null; ema200: number | null;
  macd: number | null; macdSignal: number | null; rsi14: number | null; adx14: number | null; atr14: number | null; atrPct: number | null;
  supertrendBullish: boolean | null; high52: number | null; low52: number | null; fromHigh52Pct: number | null;
  score: number; max: number; label: string; checks: Check[];
}
export interface LongTerm { weeklyUptrend: boolean; weeklySupertrendUp: boolean; weeklyMacdUp: boolean; weeklyRsi: number | null; weeklyAdx: number | null; techScore: number; max: number }
export interface FundScore { score: number; max: number; known: number; label: string; asOf: number | null; checks: { label: string; pass: boolean | null }[] }
export interface StockReport extends StockTag {
  symbol: string; date: string; technical: TechnicalSnapshot | null; longTerm: LongTerm | null; fundamentals: FundScore | null;
  row: StockRow | null; momentum: (MomentumRow & { total: number }) | null;
  strategies: { strategyId: string; strategyName: string; number: number; status: StrategyStatus; checks: Check[]; watch: string | null; entry: string | null }[];
  signals: Signal[]; positions: Position[]; scannedAt: string | null;
}

/** One traded stock of a backtest, for the trade chart. */
export interface BacktestTradePosition {
  positionId: string; strategyId: string; strategyName: string; tag: string | null; open: boolean;
  entryDate: string; entryPrice: number; qty: number; initialStop: number | null; target1: number | null; target2: number | null;
  exits: { date: string; price: number; qty: number; reason: string; netPnl: number }[];
  netPnl: number; returnPct: number; daysHeld: number;
}
export interface BacktestChart {
  symbol: string; name: string | null; sector: string | null; from: string | null; to: string; note: string | null;
  candles: Candle[]; ema9: Series; ema20: Series; ema21: Series; ema50: Series; sma9: Series; sma21: Series; sma50: Series; sma200: Series;
  positions: BacktestTradePosition[];
  /** Every bearish EMA cross of the strategies traded in this stock, in the chart's range (SELL signals). */
  sellCrosses: { time: number; date: string; strategyId: string; reason: string }[];
}
