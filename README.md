# StockPilot AI

A personal alerts and backtesting app for NSE cash-equity stocks (holding about 1 week to 6 months):
Zerodha Kite Connect for daily candles, a TypeScript backend and a React frontend, deployed on Render.

**Alerts and backtests only.** Nothing in this app can place, modify or cancel an order. You read the
signals here and trade in your broker app. No options, futures or intraday trading.

## How you use it
1. Each trading day, log in to Kite on the Settings page (Zerodha ends every session around 6 am).
2. After the close, press **Scan now** on the Dashboard or Signals page. The six strategy configurations are run
   together over NIFTY 100, Midcap 150 and Smallcap 250 (switch lists on or off in Settings), and the app
   lists fresh BUY, EXIT and WATCH signals from the last 2 completed daily candles, each with entry, stop,
   targets, suggested quantity, capital, maximum loss, reward to risk, score, and the conditions that
   passed or failed.
   The scan works through the last year of candles a day at a time and pauses between days, so the free
   Render server keeps answering its health check (Render restarts a server that stops answering for 60
   seconds). If the server restarts or sleeps anyway, the Dashboard shows this browser's copy of the last
   scan, marked as such, and says when a scan was lost; backtests pause the same way.
3. Once, and again every few months: load 11 years of history on the Backtest page, then **Compare all
   six** to see how each held up out of sample.

## The four strategies

The app runs four strategies, each with its own parameters, signals, backtest, statistics, alerts and on/off switch:

| # | Strategy | Rules |
|---|---|---|
| 1 | Multi-factor momentum – Original | Positional, 1 to 6 months. Top 25 by composite momentum score, equal weight, held while in the top 40. Exits on a close below the 50-day SMA, negative momentum, or a 20% fall from the highest close since entry |
| 2 | Multi-factor momentum – Improved | Positional, 1 to 6 months. Top 25 by composite momentum score, equal weight, held while in the top 40. Optional filters, each switchable: RSI(14) between 55 and 75, ADX(14) above 20, sector stronger than NIFTY 50, NIFTY 50 above its 50-day SMA |
| 3 | Momentum swing – Improved | Swing, 2 to 10 trading days. Top 25 momentum stocks. Pullback: 9 SMA above 21 SMA, RSI(2) at 20 or lower, close above previous high, RSI(14) above 50, NIFTY above 50-day SMA. Breakout: close above 10-day high, 1.5× volume, RSI(14) 55 to 75, ADX(14) above 20, NIFTY above 50-day SMA. Stop 1.5 ATR, 6% max risk, half at 1.5R, rest at 3R |
| 4 | EMA trend confirmation – Improved | Swing, 2 weeks to 3 months. 20 EMA above 50 EMA, 50 EMA rising over 10 days, close above 20 EMA, RSI(14) 55 to 70, ADX(14) above 20, 1.3× volume, NIFTY above 50-day SMA. One alert, on the first qualifying candle. Stop 2 ATR, 8% max risk, half at 2R, rest at 3R |

Ranking: only out-of-sample results count, across the four. A strategy needs at least 3 years of history, at least 20 closed
trades (100 preferred), and a positive out-of-sample return and expectancy; otherwise it shows **UNQUALIFIED**
with the reasons. Qualified strategies are scored 0 to 100: out-of-sample Sharpe 25, profit factor 20,
expectancy 20, maximum drawdown 15, CAGR 10, win rate 10. A high win rate alone never ranks first.

## The rules in detail
| # | Strategy | Holding | Entry | Exit |
|---|---|---|---|---|
| 1 | Multi-factor momentum (monthly portfolio) | 1 to 6 months | Close above the 50 and 200-day SMAs, 50 above 200, 200 rising, stronger than NIFTY 50, positive momentum, enough liquidity; ranked by a composite of 6 and 12-month momentum (last month left out), relative strength, volatility-adjusted momentum and trend strength (plus an optional point-in-time fundamentals score). The top 25 are held at equal weight. | Rank outside the top 40, momentum turns negative, a close below the 50-day SMA, or the 20% trailing stop. |
| 2 | Momentum swing (short swing) | 2 to 10 trading days | Strategy 1's momentum ranking (stronger than NIFTY 50, positive 6 and 12-month momentum, enough liquidity, the same composite score) with a short-term trend instead of the 50 and 200-day SMAs: the 9-day SMA above the 21-day SMA and the 21-day SMA rising (the close may dip under them). Only the top 25 are traded. Buy when a short dip turns up (RSI(2) at 20 or lower in the last 3 candles, then a close above the previous candle's high) or on a close above the 10-day high with 1.3× volume. One alert per move; no buy if the next open gaps more than 1 ATR higher. | Stop 1.5 ATR below entry (more than 6% away rejects the trade). Half at 1.5R (stop to breakeven), the rest at 3R or a trailing stop 2 ATR below the highest close; sold after 10 trading days at the latest, or earlier when the stock leaves the top 40 or fails a filter (for example the 9-day SMA falling below the 21-day). |
| 3 | EMA 20/50 crossover | 2 weeks to 3 months | Buy alert when the 20 EMA crosses above the 50 EMA today or 1 candle ago (and is still above), with the close above the 20 EMA, RSI(14) at 50 or more and enough liquidity. One alert per cross. Optional: close above the 200-day SMA, stronger than NIFTY 50, volume above average. | Stop 2 ATR below entry (more than 8% away rejects the trade). Target 1 at entry + 2× the risk: sell half and move the stop to breakeven. Target 2 at entry + 3× the risk: sell the rest. Sell everything when the 20 EMA crosses back below the 50 EMA or the close falls below the 50 EMA. |

Every parameter is editable on the Settings or Backtest page, and each strategy can be switched off.

**One engine.** Alerts, chart markers, stock pages, backtests and CSV exports all run the same strategy
code (`backend/src/engine`). Signals are made at the close of day T from data up to T and fill at the open
of T+1 with slippage. When one candle touches both the stop and a target, the stop is taken; a gap
through the stop fills at the open. A test cuts history at a day and checks that every strategy's
signals up to that day are unchanged.

**Alerts and the portfolio are worked out separately.** Each strategy's alerts come from that strategy
alone, so a full portfolio never hides a buy or sell alert; a buy alert only gets a note when its places
are full. The Dashboard also shows a portfolio within your limits.

**Risk rules** (shared): risk amount = strategy capital × 1%, quantity = floor(risk ÷ (entry − stop)); at
most 20% of capital in one stock and 25% in one sector; at most 10 open positions in the portfolio, split
between the strategies by capital (5 / 3 / 2 by default; raise the limit in Settings for more); new
positions at half size when NIFTY 50 is below its 200-day SMA (holdings are never sold because of that
filter); one strategy at a time per stock. When the strategies run together the capital is split
50% / 25% / 25% (editable).

**Costs** (editable): Zerodha equity delivery: no brokerage, STT 0.1% on buy and sell, exchange 0.00307%,
SEBI ₹10 per crore, stamp 0.015% on buys, GST 18% on brokerage and fees only, DP ₹15.34 per stock sold, and
0.1% slippage per side. Checked in December 2026; re-check before relying on results.

**Backtests**: on the stock lists or on up to 30 chosen stocks (any NSE stock while Kite is connected);
up to 10 years after a year of warm-up; 70% in-sample and 30% out-of-sample, walk-forward, setting
variants side by side with their out-of-sample results and a button to use the best one, comparison of the three (ranked by out-of-sample Sharpe at a 6.5% risk-free rate; at
least 20 trades and 3 years), NIFTY 50 as the benchmark, yearly and monthly returns, gross and net
returns, and every trade with its stop, targets, charges and exit reason. CSV export of trades, account
value and returns.

## Pages
| Page | What it shows |
|---|---|
| Dashboard | Market status, Kite status, the scan time, live prices from Kite for the scanned stocks (refreshed every minute only while the market is open, or on **Refresh prices**), every fresh buy alert (entry, stop, target, quantity) with a live check against its levels (can buy, above the buy level, below the stop, or past a target) and sell alert, open trades from the alerts with today's stop and live price, the six configurations, top-ranked stocks, the portfolio within your limits and its sector exposure |
| Signals | All, buy, exit and watch signals with filters for strategy, stock list, date and symbol, sorting by score or relative strength, the reasons behind each signal, CSV export, browser notifications |
| Charts | Stock search by symbol or company name with suggestions; zoom and move buttons (the indicator panels follow); daily or weekly candles, volume, EMA 9/20/21/50, SMA 9/21/20/50/150/200, RSI, MACD, ADX, ATR (each strategy's own indicators by default), buy and exit markers, entry, stop and target lines |
| Backtest | Price history (load from Kite, or **download** all loaded prices as a CSV and **upload** a CSV in the same format to add to them; uploads last until the server restarts), comparison and ranking, and a backtest form: strategy (or all three together), stock lists or chosen stocks, capital, period, settings. A trade chart for every traded stock: candles with a green arrow on each buy and a red arrow on each sell (partial sells too), the buy, stop and target lines of the chosen trade, zoom and move buttons, pinch to zoom, and next and previous trade |
| Stocks | NIFTY 100, Midcap 150 and Smallcap 250 with trend, relative strength, momentum rank and each strategy's status; a page per stock with every strategy's conditions, momentum numbers, weekly trend and fundamentals |
| Settings | Kite, admin token, capital and risk, market filter, strategies and capital split, stock lists, costs, data files, settings export and import |

## Layout
```
backend/            Express + TypeScript API
  config/engine.json  defaults for every rate, limit and parameter (the Settings page overrides them in memory)
  data/               your CSV files (dated index members, fundamentals) and templates
  src/engine/         indicators, costs, risk, book (daily step), the three strategies, scan, backtests, ranking
  src/data/           Kite daily candles and index quotes
  src/broker/         Kite login and the encrypted session backup
frontend/           React + Vite + Tailwind app
render.yaml         Render Blueprint: backend web service + frontend static site (free plans)
```

## Tests
```bash
cd backend && npm test      # indicators, costs, risk, book, the three strategies, no look-ahead, scan, API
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
   `ENCRYPTION_KEY` must stay the same across deploys: it encrypts the Kite session your browser keeps.
3. Frontend env var: `VITE_API_URL` = the backend URL.

## Limitations
- **No database (free plan).** Prices, scan and backtest results are in memory and are lost when the
  server restarts or sleeps (after 15 idle minutes). Your browser keeps an encrypted copy of the day's
  Kite session, your settings and the latest ranking, and puts them back after a restart; settings can also
  be exported as a file. The first scan after a restart reloads about 2.3 years of prices.
- **Daily Kite login.** Zerodha requires a manual login each day.
- **Survivorship bias** until you supply dated index membership (`backend/data/README.md`).
- **Sector strength** is measured against an equal-weighted average of that sector's stocks in your lists,
  not an official NSE sector index.
- **Fundamentals** come only from your file; without published dates they are never used for signals or
  backtests.
- **No orders** by design. Past results do not predict future returns. Nothing here is investment advice.
