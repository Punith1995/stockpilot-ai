# Your data files

Kite does not provide index history or fundamentals, so the strategy engine reads them from CSV files
here. Copy a template, drop `.template` from its name, fill it in, then commit and push. Files here are
read when the backend starts. You can also upload a file on the Settings page (Data) to try it; an
upload lasts until the server restarts.

The `EXAMPLE` rows in the templates are made-up placeholders, not real company figures.

| File | Columns | Used by |
|---|---|---|
| `index_constituents_history.csv` | `index` (`nifty100`, `niftymidcap150` or `niftysmallcap250`), `symbol`, `from`, `to` (blank = still a member) | Every backtest and the scan. Without it, today's index members are used for every past year, which makes results look better than they were (survivorship bias). |
| `fundamentals.csv` | `symbol`, `published` (date the figures became public), `fiscal_year`, `roe` (%), `debt_to_equity`, `operating_cash_flow`, `eps_ttm`, `revenue`, `net_profit` (the last two are optional) | Stock pages, and the optional fundamental filter and score of the multi-factor momentum strategy (switch on `useFundamentals`). Signals and backtests use a row only from its `published` date, and only if every row has one, so no figure is used before it was public. |

Dates are `YYYY-MM-DD` in IST. Symbols are NSE trading symbols (for example `RELIANCE`).
Get the figures from sources whose terms allow your use; this app does not download them for you.
