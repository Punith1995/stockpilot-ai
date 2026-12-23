import { Link, useSearchParams } from "react-router-dom";
import { PageTitle } from "../components/ui";
import { SymbolSearch } from "../components/SymbolSearch";
import { StockChart, type Tf } from "../components/StockChart";

export function Charts() {
  const [params, setParams] = useSearchParams();
  const symbol = (params.get("symbol") ?? "RELIANCE").toUpperCase();
  const strategy = params.get("strategy") ?? "all";
  const tf: Tf = params.get("tf") === "1W" ? "1W" : params.get("tf") === "1H" ? "1H" : "1D";
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); p.set(k, v); setParams(p, { replace: true }); };

  return (
    <div>
      <PageTitle title="Charts">Candles with each strategy's indicators, its buy and exit points, and the entry, stop and target lines of the latest signal.</PageTitle>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SymbolSearch current={symbol} onPick={(s) => set("symbol", s)} />
        <Link to={`/backtest?symbol=${encodeURIComponent(symbol)}${strategy !== "all" ? `&strategy=${strategy}` : ""}`} className="text-sm text-gold underline">Backtest {symbol}</Link>
      </div>
      <StockChart symbol={symbol} strategy={strategy} tf={tf} onStrategy={(v) => set("strategy", v)} onTf={(v) => set("tf", v)} />
    </div>
  );
}
