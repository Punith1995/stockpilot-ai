# StockPilot AI

A personal research and paper-trading app for NSE stocks: Zerodha Kite Connect for market data,
a TypeScript backend and a React frontend, deployed on Render.

**Paper trading only.** Nothing in this app can place, modify or cancel a real order. All fills are simulated.

## Layout
```
backend/            Express + TypeScript API
  config/engine.json  the single config for strategies, risk limits and trading costs
  data/               your CSV files (index history, fundamentals, results dates) and templates
  src/engine/         strategy engine: data, indicators, costs, risk, strategies, backtester, paper trading
  src/signals/        daily scanner, alert tabs, chart markers, long-term picks
frontend/           React + Vite + Tailwind app
render.yaml         Render Blueprint: backend web service + frontend static site (free plans)
```

## Pages
| Page | What it does |
|---|---|
| Alerts | Daily scan of NIFTY 100 / Midcap 150 / Smallcap 250. Tabs: EMA trend (strategy 7), MACD pullback (strategy 8), STRONG, BUY ALL, their sell and exit tabs, Supertrend and Donchian strategies. Recent signals only (last 2 daily candles). |
| Charts | Daily candles with EMA 9/21, MACD and RSI, buy and sell markers with names, Donchian and Supertrend overlays |
| Analysis | Technical view of one stock and long-term picks by weekly trend |
| Strategies | The 8 engine strategies: parameters, price-history loading, backtests (with in-sample/out-of-sample, walk-forward and sensitivity), side-by-side comparison, CSV export |
| Paper | Paper books, positions, pending orders, P&L, journal, "Run today", backup and restore |
| Settings | Admin token, Kite login, NSE list downloads |

## Strategy engine

Each strategy is a plugin that returns signals. The signals go through one risk manager into either
the backtester or the paper executor; both use the same daily step (`src/engine/book.ts`), so a strategy
runs unchanged in both.

**Timing (no look-ahead):** signals are made at the close of day T from data up to T, and fill at the
open of day T+1 with slippage. Stops are checked before targets within a day, and a gap through a stop
fills at the open. A test cuts history at a day and checks that every strategy's signals up to that
day match the uncut run (`tests/engine-backtest.test.ts`).

**Strategies** (numbered as in the brief):
1. Momentum 30 (monthly) · 2. Quality-Value (quarterly) · 3. Dual-momentum rotation (monthly) ·
4. Trend-template breakout (daily) · 5. RSI-2 pullback (daily) · 6. Post-earnings drift (daily) ·
7. EMA 9/21 trend cross (daily, EMA tab) · 8. MACD trend pullback (daily, MACD tab).

**Risk manager** (`src/engine/risk.ts`): position size = equity × risk per trade ÷ stop distance (1% and
2 ATR by default), capped by position size and cash; at most 25% of equity in one sector (ETFs exempt);
a maximum number of open swing positions per book; exposure halved when NIFTY 50 is below its
200-day average; and a kill switch that pauses a strategy when its paper drawdown exceeds 1.5 × its
backtest maximum drawdown.

**Costs** (`backend/config/engine.json`): Zerodha equity-delivery rates (zero brokerage, STT 0.1% each
side, NSE 0.00307%, SEBI ₹10/crore, stamp 0.015% on buys, GST 18%, DP ₹15.34 per stock sold) plus
10 bps slippage. Checked on zerodha.com/charges in December 2026; re-check them before relying on results.

**Books:** strategies that share capital and limits run in one book. Strategies 7 and 8 share one book
(`paper.books` in `engine.json`), so they share cash, the position limit and the sector cap.

### Adding a strategy
1. Create `backend/src/engine/strategies/my-strategy.ts`.
   - For a stock-by-stock rule, use `swingStrategy(base, rules)` and write `prepareSymbol` (indicators,
     which must only use bars up to each index), `candidates`, `entry` (returns the reason, stop, optional
     target and holding limit) and `exit`.
   - For a ranked list held at target weights, write a `StrategyDef` with `kind: "portfolio"`, an
     `isRebalanceDay` and a `generateSignals` that returns `BUY` signals with `targetWeight`.
2. Give every parameter a default in `defaults`, list text choices in `choices`, and add named variants
   to `scenarios` (they feed the sensitivity report and walk-forward).
3. Register it in `backend/src/engine/strategies/index.ts`.
4. Add tests with small synthetic data. The no-look-ahead test in `tests/engine-backtest.test.ts` picks up
   every registered strategy automatically.
5. Optional: change its parameters in `engine.json` under `strategies.<id>`, or add it to a paper book.

## Data
- **Prices:** Kite daily history, loaded on the Strategies page (up to 11 years, rate-limited to about
  3 requests a second, with retries). Kite adjusts daily history for splits and bonuses; one-day moves
  over 25% are flagged as possible missed adjustments.
- **Your files:** see `backend/data/README.md` for dated index membership, fundamentals and results dates.

## Tests
```bash
cd backend && npm test      # engine, strategies, risk, costs, scanner, API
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
- **No database (free plan).** Price history, backtest results, parameter edits, paper books and the Kite
  login are in memory and are lost when the server restarts or sleeps (after 15 idle minutes). The Paper
  page keeps a backup in your browser and offers download and restore.
- **Daily Kite login.** Zerodha requires a manual login each day, so paper runs work only on days you log in.
- **Survivorship bias** until you supply dated index membership.
- **Quality-Value and post-earnings drift** need your fundamentals and results files.
- **Dual momentum** uses a cash rate you set (default 6.5%) instead of a liquid ETF's price, because
  liquid ETFs such as LIQUIDBEES pay their return as units, so their price stays flat.
- **No live trading** by design.
- Past results do not predict future returns. Nothing here is investment advice.
