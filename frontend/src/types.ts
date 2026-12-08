/** Shared API shapes. Mirrors the backend responses; keep in sync with backend/src. */
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface Instrument { symbol: string; name: string; exchange: string; basePrice: number }

export interface CheckResult { id: string; label: string; enabled: boolean; mandatory: boolean; pass: boolean | null; detail: string }
export interface RiskPlan { entry: number; stop: number; target: number; qty: number; riskPerShare: number; riskAmount: number; rewardRisk: number }
export interface Evaluation { index: number; time: number; signal: "BUY" | "WAIT"; checks: CheckResult[]; failedMandatory: string[]; plan: RiskPlan | null; planReason?: string }

export interface ScanRow { symbol: string; signal: "BUY" | "WAIT"; failedMandatory: string[]; passedChecks: number; totalChecks: number; plan: RiskPlan | null }

export interface StrategyInfo {
  id: string;
  name: string;
  config: Record<string, unknown> & { conditions: Record<string, { enabled: boolean; mandatory: boolean }> };
  labels: Record<string, string>;
  note: string;
}

export interface Metrics {
  trades: number; wins: number; losses: number; winRate: number | null; netProfit: number; netReturnPct: number;
  profitFactor: number | null; maxDrawdown: number; maxDrawdownPct: number; averageWin: number | null; averageLoss: number | null;
  expectancyR: number | null; rewardToRisk: number | null; warnings: string[];
}

export interface TradeRecord { symbol: string; entryPrice: number; exitPrice: number; qty: number; exitReason: string; netPnl: number; rMultiple: number; barsHeld: number; exitTime: number }

export interface BacktestResult { id: string; createdAt: string; source: "SAMPLE"; symbol: string; strategyId?: string; strategyName?: string; interval?: string; capital?: number; bars: number; signals: number; skipped: number; metrics: Metrics; trades: TradeRecord[]; equity?: { time: number; equity: number }[]; walkForward?: { oosFraction: number; inSample: { bars: number; metrics: Metrics }; outOfSample: { bars: number; metrics: Metrics }; note: string } | null; rolling?: { folds: { fold: number; sessions: number; from: string | null; to: string | null; trades: number; netProfit: number; winRate: number | null }[]; positiveFolds: number; note: string } | null }

export interface PaperPosition { symbol: string; qty: number; entry: number; stop: number; target: number; strategy?: string; entryReason?: string }
export interface PaperOrder { id: string; symbol: string; status: "PENDING" | "FILLED" | "REJECTED"; reason?: string; fillPrice?: number; plan: RiskPlan }
export interface PaperTrade { symbol: string; qty: number; entry: number; exit: number; reason: string; netPnl: number; exitTime: number; costs?: number; entryTime?: number; strategy?: string; entryReason?: string }
export interface PaperSnapshot { mode: "PAPER"; startCapital: number; cash: number; realizedPnl: number; emergencyStop: boolean; positions: PaperPosition[]; orders: PaperOrder[]; trades: PaperTrade[]; note: string }

export interface AppStatus { mode: string; dataSource: string; liveTrading: string; marketOpen: boolean; kite: { configured: boolean; connected: boolean; tokenSetAt: string | null; note: string }; serverTime: string; serverStartedAt?: string; marketData: { live: boolean; source: string; loadedAt: string | null; symbols: number; universeSize: number; lastError: string | null; minuteDays: number; dailyDays: number }; alertWebhookConfigured?: boolean; note: string }
export interface BrokerStatus { configured: boolean; connected: boolean; tokenSetAt: string | null; tokenExpiresAt?: string | null; apiKeyMasked?: string | null; note: string }
export interface RecentError { at: string; status: number; code: string; path: string; message: string }

export interface Watchlist { name: string; symbols: string[] }
export interface RiskView { limits: { capital: number; maxOpenPositions: number; maxDailyLossPct: number; maxTradesPerDay: number; maxOrderValuePct: number; maxExposurePerStockPct: number }; current: { openPositions: number; dailyRealizedPnl: number; emergencyStop: boolean } }
export interface AuditEntry { at: string; action: string; target?: string; outcome: "OK" | "FAILED" }

export interface IndicatorSnapshot { source: "SAMPLE"; symbol: string; interval: number | "D"; asOf: string; close: number; changePct: number | null; values: Record<string, number | null>; summary: { trend: string; momentum: string; volume: string; emaAlignment: string; supportLevels: number[]; resistanceLevels: number[]; final: string }; note: string }
export interface MtfFrame { timeframe: string; bars: number; close: number | null; ema20: number | null; ema50: number | null; ema200: number | null; rsi14: number | null; macd: number | null; macdSignal: number | null; adx14: number | null; relVolume: number | null; trend: string; emaAlignment: string; signal: "BUY" | "WAIT"; historyEnough: boolean }
export interface MtfSummary { trendScore: number | null; bullishFrames: number; bearishFrames: number; decidedFrames: number; totalFrames: number; agreement: number | null; majorityTrend: string; buySignals: number; finalSignal: string }
export interface MtfResult { source: string; symbol: string; frames: MtfFrame[]; summary: MtfSummary; note: string }
export interface DataQuality { symbol: string; received: number; kept: number; dropped: number; duplicates: number; droppedByReason: Record<string, number>; sufficientForStrategy: boolean; lastBar: string | null }
export interface LiveGates { enabled: boolean; implemented: boolean; gates: { id: string; label: string; ok: boolean; detail?: string }[]; note: string }

export interface MarketOverviewItem { symbol: string; name: string; last: number; changePct: number; volume: number }
export interface JournalItem { key: string; symbol: string; qty: number; entry: number; exit: number; entryTime: number; exitTime: number; reason: string; netPnl: number; costs: number; note: string; noteAt: number | null; strategy?: string; entryReason?: string }
export interface ScanConfig { conditions: Record<string, { enabled: boolean; mandatory: boolean }>; rsiMin: number; rsiMax: number; minRelativeVolume: number; minAdx: number }

export interface LibraryPreset { id: string; name: string; overrides: Record<string, number>; createdAt: string }
export interface SweepRow { targetR: number; atrMultiple: number; inSample: { trades: number; netProfit: number; profitFactor: number | null; winRate?: number | null }; outOfSample: { trades: number; netProfit: number; profitFactor: number | null; maxDrawdownPct: number; winRate?: number | null; monthly?: { month: string; netPnl: number }[]; equity?: { time: number; equity: number }[] } }
export interface AlertRuleView { id: string; symbol: string; type: "PRICE_ABOVE" | "PRICE_BELOW" | "SIGNAL_BUY"; value?: number; createdAt: string; enabled: boolean; triggeredAt?: string; currentValue?: number | null }
export interface NotificationView { at: string; ruleId: string; symbol: string; message: string; delivery?: "NOT_CONFIGURED" | "DELIVERED" | "FAILED"; deliveryError?: string }
export interface KiteDataSource { defaultSource: string; kiteSessionActive: boolean; kiteInstruments: number; instrumentsLoadedAt: string | null; note: string }

export interface QuoteRow { symbol: string; last: number; change: number; changePct: number }
export interface QuotesResponse {
  source: "SAMPLE" | "KITE";
  fallbackReason: string | null;
  indices: QuoteRow[];
  stocks: QuoteRow[];
  breadth: { advancing: number; declining: number; unchanged: number };
  topGainers: QuoteRow[];
  topLosers: QuoteRow[];
  note: string;
}

export interface SimpleStrategyInfo { id: string; name: string; summary: string; bestFor: string; product: "DELIVERY" | "INTRADAY"; targetR: number; maxHoldBars: number }
export interface SimpleCompareRow {
  id: string; name: string; product: string;
  full: { trades: number; winRate: number; netProfit: number; profitFactor: number | null; maxDrawdownPct: number };
  outOfSample: { trades: number; winRate: number; netProfit: number; profitFactor: number | null; maxDrawdownPct: number };
}
export interface SimpleCompareResponse { source: string; symbol: string; ranking: string; rows: SimpleCompareRow[]; warning: string }

export interface PaperReportRow { label: string; trades: number; wins: number; losses: number; winRate: number; grossPnl: number; costs: number; netPnl: number; avgWin: number; avgLoss: number; maxDrawdown: number }
export interface PaperReport { period: "daily" | "weekly" | "monthly"; rows: PaperReportRow[]; totals: PaperReportRow; risk: { openPositions: number; capitalAtRisk: number; exposure: number; dailyLossLimit: number; todayRealizedPnl: number; dailyLossUsedPct: number }; note: string }

/** Alert tabs and signals from the backend (signals module). */
export type TabKey = "tab1" | "tab2" | "tab3" | "tab4" | "tab5" | "sell1" | "sell2" | "sell3" | "sell4" | "sell5";
export interface TabStatus { fired: boolean; at: number | null; barsAgo: number | null }
export interface Snapshot { time: number; close: number; changePct: number | null; ema9: number | null; ema21: number | null; macd: number | null; signal: number | null; histogram: number | null; rsi14: number | null; rsiSma14: number | null; uptrend: boolean }
export interface Check { label: string; pass: boolean }
export interface TechScore { score: number; max: number; label: "Strong" | "Moderate" | "Weak"; checks: Check[] }
export type Group = "large" | "mid" | "small";
export interface ScanRun { id: string; trigger: "manual" | "auto"; timeframes: string[]; groups: Group[]; status: "running" | "done" | "cancelled" | "failed"; total: number; done: number; failed: number; startedAt: string; finishedAt: string | null; error: string | null; notes?: string[] }
export type StrategySignal = "BUY" | "SELL" | "HOLD" | "WAIT";
export type StrategyKey = "rsiAdxSupertrend" | "donchian";
export interface StrategyLevels { entry: number; stop: number; target1: number; target2: number; trailingStop: number }
export interface StrategyStatus { id: string; signal: StrategySignal; fresh: boolean; at: number | null; barsAgo: number | null; trend: "Bullish" | "Bearish"; levels: StrategyLevels | null; values: Record<string, number | null>; history: { signals: number; avgForward20Pct: number | null; winRatePct: number | null } }
export interface SignalLogEntry { key: string; symbol: string; group: Group; strategy: StrategyKey; signal: "BUY" | "SELL"; time: number; close: number; loggedAt: string; levels: StrategyLevels | null }
export interface ScanRow { symbol: string; group: Group; timeframe: string; time: number; close: number; changePct: number | null; tabs: Record<TabKey, TabStatus>; tabReasons?: Partial<Record<TabKey, string>>; strategies: Record<StrategyKey, StrategyStatus> | null; dailyBars: number; latest: Snapshot; daily: TechScore | null; weekly: TechScore | null }
export interface ListsStatus { loadedAt: string | null; groups: { group: Group; name: string; count: number; error: string | null }[]; note: string }
export interface ChartData { symbol: string; timeframe: string; group: Group | null; lastClosedIndex: number; candles: Candle[]; ema9: (number | null)[]; ema21: (number | null)[]; macd: (number | null)[]; macdSignal: (number | null)[]; macdHist: (number | null)[]; rsi14: (number | null)[]; rsiSma14: (number | null)[]; markers: ChartMarker[]; tabNote?: string | null; bands: { donchianUpper: (number | null)[]; donchianMiddle: (number | null)[]; donchianLower: (number | null)[]; supertrend: (number | null)[] } }
export interface LongPick { symbol: string; group: Group; close: number; weeklyUptrend: boolean; weeklySupertrendUp: boolean; weeklyMacdUp: boolean; weeklyRsi: number | null; weeklyAdx: number | null; techScore: number; total: number; fund: { score: number; max: number; known: number; label: string } | null; fundError: string | null }
export interface ChartMarker { index: number; time: number; label: string; side: "buy" | "sell"; score: number | null }
export interface AnalysisView { symbol: string; group: Group | null; daily: { timeframe: string; latest?: Snapshot; score?: TechScore | null; tabs?: Record<TabKey, TabStatus>; error?: string }; weekly: { timeframe: string; latest?: Snapshot; score?: TechScore | null; tabs?: Record<TabKey, TabStatus>; error?: string }; verdict: { swing: string; longTerm: string }; fundamentals: FundamentalsView }

export interface FundCheck { label: string; value: string; pass: boolean | null }
export interface FundamentalsView {
  available: boolean; note?: string; source?: string; fetchedAt?: string;
  marketCapCr?: number | null; trailingPE?: number | null; forwardPE?: number | null; priceToBook?: number | null;
  dividendYieldPct?: number | null; roePct?: number | null; debtToEquity?: number | null; profitMarginPct?: number | null;
  revenueGrowthPct?: number | null; earningsGrowthPct?: number | null; freeCashFlowCr?: number | null; recommendation?: string | null;
  score?: { score: number; known: number; max: number; label: string; checks: FundCheck[] };
}
export interface RankRow { symbol: string; group: Group; close: number; changePct: number | null; dailyScore: number; dailyLabel: string; weeklyScore: number; weeklyLabel: string; alerts: string[] }

// ------------------------------------------------------------------ strategy engine

export type ParamValue = number | string | boolean;
export interface EngineStrategy {
  id: string; name: string; summary: string; kind: "swing" | "portfolio"; rebalance: "daily" | "monthly" | "quarterly"; number: number;
  params: Record<string, ParamValue>; defaults: Record<string, ParamValue>; choices: Record<string, string[]>; edited: boolean;
  scenarios: string[]; requires: { fundamentals?: string; results?: string }; inPaperBooks: string[];
}
export interface EngineMetrics {
  startEquity: number; endEquity: number; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number;
  sharpe: number | null; sortino: number | null; calmar: number | null; positions: number; winRatePct: number | null;
  avgWin: number | null; avgLoss: number | null; avgWinPct: number | null; avgLossPct: number | null;
  turnoverPerYear: number | null; exposurePct: number | null; costDragPctPerYear: number | null; costs: number; slippage: number; years: number; days: number;
}
export interface LoadJob { id: string; status: "running" | "done" | "failed" | "cancelled"; years: number; total: number; done: number; failed: string[]; startedAt: string; finishedAt: string | null; error: string | null }
export interface ReferenceStatus { kind: "constituents" | "fundamentals" | "results"; source: "file" | "upload" | null; rows: number; errors: string[]; note: string }
export interface EngineDataStatus {
  symbols: number; indexBars: number; firstDate: string | null; lastDate: string | null; updatedAt: string | null; job: LoadJob | null;
  suspectGaps: { symbol: string; date: string; movePct: number }[]; suspectGapCount: number;
  reference: ReferenceStatus[]; universes: { id: string; members: number; pointInTime: boolean }[]; note: string;
}
export interface EngineJob<T = unknown> { id: string; kind: "backtest" | "compare" | "paper"; status: "running" | "done" | "failed"; progress: string; startedAt: string; finishedAt: string | null; error: string | null; request: unknown; result: T | null }
export interface EngineTrade { positionId: string; strategyId: string; symbol: string; tag: string | null; entryDate: string; entryPrice: number; exitDate: string; exitPrice: number; qty: number; grossPnl: number; costs: number; netPnl: number; rMultiple: number | null; daysHeld: number; exitReason: string }
export interface BacktestView {
  strategies: { id: string; name: string; params: Record<string, ParamValue> }[];
  warnings: string[];
  run: { from: string; to: string; metrics: EngineMetrics; equity: { date: string; equity: number; invested: number }[]; trades: EngineTrade[]; tradeCount: number; open: { strategyId: string; symbol: string; qty: number; entryPrice: number; entryDate: string; lastClose: number; unrealized: number }[]; skipped: number };
  split: { inSample: EngineMetrics; outOfSample: EngineMetrics; splitDate: string } | null;
  walkForward: { folds: { trainFrom: string; trainTo: string; testFrom: string; testTo: string; chosen: string; trainSharpe: number | null; test: EngineMetrics }[]; combined: EngineMetrics | null; note: string } | null;
  sensitivity: { name: string; params: Record<string, ParamValue>; metrics: EngineMetrics }[] | null;
}
export interface CompareView { rows: { id: string; name: string; blocked: string | null; warnings: string[]; metrics: EngineMetrics | null; outOfSample: EngineMetrics | null }[]; from: string; to: string; warnings: string[] }
export interface EnginePosition { id: string; strategyId: string; symbol: string; qty: number; entryPrice: number; entryDate: string; stop: number | null; target: { price: number; fraction: number; done: boolean } | null; tag: string | null; reason: string; lastClose: number | null; unrealized: number | null }
export interface PaperBookView {
  id: string; name: string; strategies: string[]; strategyNames: string[]; capital: number; started: boolean; lastDate: string | null;
  cash: number; equity: number; pnl: number; positions: EnginePosition[];
  pending: { strategyId: string; signalDate: string; symbol: string; action: "BUY" | "SELL"; reason: string; targetWeight?: number; tag?: string }[];
  trades: EngineTrade[]; journal: { date: string; strategyId: string | null; symbol: string | null; kind: string; text: string }[];
  equityCurve: { date: string; equity: number }[]; paused: string[]; drawdowns: Record<string, { peak: number; ddPct: number }>; killSwitchRef: Record<string, number | null>;
}
export interface PaperView { mode: "PAPER"; lastRunAt: string | null; killSwitchMultiple: number; job: EngineJob<{ reports: { bookId: string; daysProcessed: number; skippedStrategies: { id: string; why: string }[] }[]; dataDay: string | null }> | null; latestDataDate: string | null; books: PaperBookView[]; note: string }
