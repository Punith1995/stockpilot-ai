# StockPilot AI

A personal alerts and backtesting app for NSE stocks: Zerodha Kite Connect for market data,
a TypeScript backend and a React frontend, deployed on Render.

**Alerts and backtests only.** Nothing in this app can place, modify or cancel an order. You read the
signals here and trade in your broker app.

## How you use it
1. Each trading day, log in to Kite on the Settings page (Zerodha ends every session at 6 am).
2. After the close, press **Scan now** on Signals. The scan checks NIFTY 100, Midcap 150 and Smallcap 250
   with every strategy and lists the fresh buy and sell signals (last 2 daily candles), each with entry,
   stop and targets, plus the trades each strategy would still be holding and the monthly lists.
3. Once, and again every few months: load 11 years of history and **rank the strategies** on the
   Backtest page. Signals from the top-ranked strategies are then listed first.

## Layout
```
backend/            Express + TypeScript API
  config/engine.json  the single config for strategies, risk limits, trading costs, scan and ranking
  data/               your CSV files (index history, fundamentals, results dates) and templates
  src/engine/         indicators, costs, risk, the 12 strategies, backtester, scan, ranking, stock reports
  src/data/           Kite daily history and index quotes
  src/broker/         Kite login and the encrypted session backup
frontend/           React + Vite + Tailwind app
render.yaml         Render Blueprint: backend web service + frontend static site (free plans)
```

## Pages
| Page | What it does |
|---|---|
| Signals | Market trend line (NIFTY 50 against its 200-day average), scan, buy and sell signals laid out as order slips with a stop–entry–target ladder, open holdings with their current stop, monthly picks, browser notifications |
| Charts | Daily candles with EMA 9/21/200, Supertrend and Donchian overlays, MACD and RSI panes, and buy and sell markers labelled by strategy (the same signals as the scan) |
| Backtest | Price history loading, the strategy ranking, and each strategy's rules, settings and backtest: metrics, account value, drawdown, in-sample/out-of-sample split, walk-forward, sensitivity, trades and CSV export |
| Stocks | One stock's report (daily checks, weekly trend for long-term holding, fundamentals from your file, what each strategy says now) and the strongest weekly trends from the last scan |
| Settings | Kite login, admin token, NSE list downloads, your data files, cost and risk rules |

## Strategies
One engine runs every strategy, so the scan, the chart markers and the backtests give the same answer.

| # | Strategy | Kind |
|---|---|---|
| 1 | Momentum 30 | Monthly list |
| 2 | Quality-Value (needs your fundamentals file) | Quarterly list |
| 3 | Dual-momentum rotation (NIFTYBEES, GOLDBEES, cash) | Monthly list |
| 4 | Trend-template breakout | Daily signals |
| 5 | RSI-2 pullback | Daily signals |
| 6 | Post-earnings drift (needs your results file) | Daily signals |
| 7 | EMA 9/21 trend cross | Daily signals |
| 8 | MACD trend pullback | Daily signals |
| 9 | STRONG: EMA + MACD crosses together in an uptrend | Daily signals |
| 10 | BUY ALL: EMA, MACD, RSI and STRONG all recent | Daily signals |
| 11 | RSI + ADX + Supertrend (half at 2R, rest at 3R or the trailing Supertrend) | Daily signals |
| 12 | Donchian 20-day breakout (2R and 3R targets, 2 ATR trailing stop) | Daily signals |

**Timing (no look-ahead):** signals are made at the close of day T from data up to T and fill at the open
of day T+1 with slippage. Stops are checked before targets within a day, and a gap through a stop fills at
the open. A test cuts history at a day and checks every strategy's signals up to that day match the uncut run.

**Ranking:** each strategy is backtested over 10 years and ranked by the Sharpe ratio of the last 30% of the
period, after costs. A strategy needs at least 20 closed trades and 3 years to be ranked; the top 3 that made
money out of sample are marked. The settings are in `engine.json` under `ranking`.

**Risk rules** (`src/engine/risk.ts`): position size = equity × 1% ÷ stop distance (2 ATR by default),
capped at 20% of equity; at most 25% in one sector (ETFs exempt); at most 10 open swing trades; size halved
when NIFTY 50 is below its 200-day average.

**Costs** (`backend/config/engine.json`): Zerodha equity-delivery rates (zero brokerage, STT 0.1% each side,
NSE 0.00307%, SEBI ₹10/crore, stamp 0.015% on buys, GST 18%, DP ₹15.34 per stock sold) plus 10 bps slippage.
Checked on zerodha.com/charges in December 2026; re-check them before relying on results.

### Adding a strategy
1. Create `backend/src/engine/strategies/my-strategy.ts`.
   - For a stock-by-stock rule, use `swingStrategy(base, rules)` and write `prepareSymbol` (indicators, which
     must only use bars up to each index), `candidates`, `entry` (reason, stop, optional targets and holding
     limit), `exit`, and optionally `trail` to raise the stop.
   - For a ranked list held at target weights, write a `StrategyDef` with `kind: "portfolio"`, an
     `isRebalanceDay` and a `generateSignals` that returns `BUY` signals with `targetWeight`.
2. Give every parameter a default in `defaults`, list text choices in `choices`, and add named variants to
   `scenarios` (they feed the sensitivity report and walk-forward).
3. Register it in `backend/src/engine/strategies/index.ts`. It then appears in the scan, charts, backtests and
   the ranking.
4. Add tests with small synthetic data. The no-look-ahead test picks up every registered strategy.

## Data
- **Prices:** Kite daily history. A scan keeps about 1.6 years; backtests need 11 years, loaded on the
  Backtest page (rate-limited to about 3 requests a second, with retries). One-day moves over 25% are
  flagged in Settings as possible missed split adjustments.
- **Your files:** see `backend/data/README.md` for dated index membership, fundamentals and results dates.

## Tests
```bash
cd backend && npm test      # engine, strategies, scan, ranking, Kite, API
cd frontend && npm test
```

## Run locally
```bash
cp .env.example backend/.env         # fill ADMIN_TOKEN (16+ chars) and ENCRYPTION_KEY (32+ chars)
cd backend && npm install && npm run dev
# another terminal
cd frontend && npm install && npm run dev   # http://localhost:5173
```

## Deploy on Render (free)
1. Push to GitHub. Render redeploys both services from `render.yaml`.
2. Backend env vars: `CORS_ORIGINS`, `FRONTEND_URL`, `ADMIN_TOKEN`, `ENCRYPTION_KEY`, `KITE_API_KEY`, `KITE_API_SECRET`, `KITE_REDIRECT_URL`.
3. Frontend env var: `VITE_API_URL` = the backend URL.

## Limitations
- **No database (free plan).** Price history, scan and backtest results and settings edits are in memory and
  are lost when the server restarts or sleeps (after 15 idle minutes). Your browser keeps an encrypted copy of
  the day's Kite session and restores it after a restart, and keeps a copy of the latest ranking.
- **Daily Kite login.** Zerodha requires a manual login each day.
- **Survivorship bias** until you supply dated index membership.
- **Quality-Value and post-earnings drift** need your fundamentals and results files.
- **Dual momentum** uses a cash rate you set (default 6.5%) instead of a liquid ETF's price.
- **No orders** by design. Past results do not predict future returns. Nothing here is investment advice.
