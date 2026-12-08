# Your data files

Kite does not provide index history, fundamentals or results dates, so the strategy engine reads them
from CSV files here. Copy a template, drop `.template` from its name, fill it in, then commit and push.
Files here are read when the backend starts. You can also upload a file on the Settings page (Your data files) to try
it; an upload lasts until the server restarts.

The `EXAMPLE` rows in the templates are made-up placeholders, not real company figures.

| File | Columns | Used by |
|---|---|---|
| `index_constituents_history.csv` | `index` (nifty50, nifty200 or nifty500), `symbol`, `from`, `to` (blank = still a member) | Every backtest. Without it, today's index members are used for every past year, which makes results look better than they were (survivorship bias). |
| `fundamentals.csv` | `symbol`, `published` (date the figures became public), `fiscal_year`, `roe` (%), `debt_to_equity`, `operating_cash_flow`, `eps_ttm` | Quality-Value. Backtests need `published` on every row, so they never use figures before they were public. |
| `results_calendar.csv` | `symbol`, `date` (results announcement day) | Post-earnings drift, and the 3-day pre-results blackout in the EMA and MACD strategies. |

Dates are `YYYY-MM-DD` in IST. Symbols are NSE trading symbols (for example `RELIANCE`).
Get the figures from sources whose terms allow your use; this app does not download them for you.
