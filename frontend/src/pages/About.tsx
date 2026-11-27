import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Card, fmt } from "../components/ui";
import { NotAvailable } from "../components/AdminNote";
import type { AppStatus } from "../types";

const VERSION = "1.0.0";

const STEPS = [
  { title: "Build a strategy", body: "Combine indicators like EMA, RSI and MACD into entry and exit rules — no code needed." },
  { title: "Backtest it", body: "Run it on daily or intraday candles and review win rate, drawdown and every trade." },
  { title: "Go live with alerts", body: "Activate it and AlgoTrade scans live prices from your broker feed every candle." },
  { title: "Review results", body: "Reports track how each signal played out so you can refine what works." },
];

export function About() {
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<AppStatus>("/status"), refetchInterval: 60_000 });
  const s = status.data;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-accent text-xl font-bold text-white">A</div>
        <div>
          <div className="text-xl font-bold">AlgoTrade v{VERSION}</div>
          <p className="max-w-2xl text-sm text-muted">Rule-based strategy alerts for Indian equities. Build a strategy, test it on history, and get notified the moment live prices match your conditions.</p>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="System information">
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between"><dt className="text-muted">Version</dt><dd className="font-semibold">{VERSION}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Data source</dt><dd className="font-semibold">{s ? (s.kite.connected ? "Kite Connect" : "Sample data") : "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Feed status</dt><dd className="font-semibold">{s ? (s.kite.connected ? "Live" : "Not connected") : "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Market hours</dt><dd className="font-semibold">09:15 – 15:30 IST {s ? (s.marketOpen ? "· open" : "· closed") : ""}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Last data load</dt><dd className="font-semibold">{s?.marketData.loadedAt ? fmt.time(Date.parse(s.marketData.loadedAt)) : "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Server started</dt><dd className="font-semibold">{s?.serverStartedAt ? fmt.time(Date.parse(s.serverStartedAt)) : "—"}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Live trading</dt><dd className="font-semibold">Not available (paper only)</dd></div>
          </dl>
          {s && <p className="mt-4 text-xs text-muted">{s.note}</p>}
        </Card>

        <Card title="Help & resources">
          <ul className="divide-y divide-line text-sm">
            {["Getting started guide", "Indicator reference", "Keyboard shortcuts", "Contact support", "Report a bug"].map((x) => (
              <li key={x} className="flex items-center justify-between py-3"><span>{x}</span><NotAvailable /></li>
            ))}
          </ul>
        </Card>
      </div>

      <Card title="How it works">
        <ol className="grid grid-cols-1 gap-4 md:grid-cols-4">
          {STEPS.map((st, i) => (
            <li key={st.title} className="rounded-lg border border-line bg-field p-4">
              <div className="text-xs font-semibold text-[#7aa2ff]">STEP {i + 1}</div>
              <div className="mt-1 font-semibold">{st.title}</div>
              <p className="mt-2 text-sm text-muted">{st.body}</p>
            </li>
          ))}
        </ol>
      </Card>

      <Card title="Disclaimer">
        <p className="text-sm text-muted">
          AlgoTrade is an analysis and alerting tool. Signals and backtest results are not investment advice, and past performance does not guarantee future returns. AlgoTrade does not place orders on your behalf. Please consult a SEBI-registered adviser before making investment decisions.
        </p>
        <p className="mt-4 text-xs text-muted">© 2026 AlgoTrade. All rights reserved.</p>
      </Card>
    </div>
  );
}
