import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, Card, Empty, Stat, fmt, tone } from "../components/ui";
import { Icon } from "../components/Icon";
import { ErrorLine, NotAvailable } from "../components/AdminNote";
import type { PaperReport } from "../types";

type Period = "daily" | "weekly" | "monthly";

function downloadCsv(report: PaperReport) {
  const head = ["Period", "Trades", "Wins", "Losses", "Win rate %", "Gross P/L", "Costs", "Net P/L", "Avg win", "Avg loss", "Max drawdown"];
  const rows = report.rows.map((r) => [r.label, r.trades, r.wins, r.losses, r.winRate, r.grossPnl, r.costs, r.netPnl, r.avgWin, r.avgLoss, r.maxDrawdown]);
  const csv = [head, ...rows].map((line) => line.join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `paper-report-${report.period}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function Reports() {
  const [period, setPeriod] = useState<Period>("monthly");
  const report = useQuery({ queryKey: ["paper-report", period], queryFn: () => api<PaperReport>(`/reports/paper?period=${period}`) });
  const t = report.data?.totals;
  const rows = report.data?.rows ?? [];
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.netPnl)));
  const best = rows.reduce<typeof rows[number] | null>((b, r) => (!b || r.netPnl > b.netPnl ? r : b), null);
  const worst = rows.reduce<typeof rows[number] | null>((w, r) => (!w || r.netPnl < w.netPnl ? r : w), null);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {(["daily", "weekly", "monthly"] as Period[]).map((p) => (
            <button key={p} onClick={() => setPeriod(p)} aria-pressed={period === p}
              className={`rounded-md px-3 py-1.5 text-xs capitalize ${period === p ? "bg-accent text-white" : "text-muted hover:bg-white/5"}`}>{p}</button>
          ))}
          <span className="px-2 py-1.5 text-xs text-muted">Paper trading only · {report.data?.note ?? ""}</span>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" disabled={!report.data || rows.length === 0} onClick={() => report.data && downloadCsv(report.data)}><Icon name="download" /> Export CSV</Button>
          <NotAvailable>Download PDF</NotAvailable>
        </div>
      </div>
      <ErrorLine error={report.error} />

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <Stat icon={<Icon name="chart" />} label="Trades" value={t ? t.trades : "—"} sub={t ? `${t.wins} wins · ${t.losses} losses` : undefined} />
        <Stat icon={<Icon name="check" />} label="Win rate" value={t ? `${t.winRate.toFixed(1)}%` : "—"} />
        <Stat icon={<Icon name="file" />} label="Net P/L" value={t ? fmt.signed(t.netPnl) : "—"} subTone={tone(t?.netPnl)} sub={t ? `Costs ${fmt.inr(t.costs)}` : undefined} />
        <Stat icon={<Icon name="target" />} label="Max drawdown" value={t ? fmt.inr(t.maxDrawdown) : "—"} />
        <Stat icon={<Icon name="eye" />} label="Open positions" value={report.data ? report.data.risk.openPositions : "—"} sub={report.data ? `Exposure ${fmt.inr(report.data.risk.exposure)}` : undefined} />
      </div>

      <Card title="Net P/L by period" right={<span className="text-xs text-muted">{best ? `Best ${best.label} ${fmt.signed(best.netPnl)}` : ""}{worst ? ` · Worst ${worst.label} ${fmt.signed(worst.netPnl)}` : ""}</span>}>
        {rows.length === 0 ? <Empty>No closed paper trades in this period yet.</Empty> : (
          <div className="flex h-44 items-end gap-2 overflow-x-auto pb-2" role="img" aria-label="Net P/L by period">
            {rows.map((r) => {
              const h = Math.max(4, (Math.abs(r.netPnl) / maxAbs) * 140);
              return (
                <div key={r.label} className="flex min-w-[36px] flex-1 flex-col items-center justify-end gap-1" title={`${r.label}: ${fmt.signed(r.netPnl)}`}>
                  <div className={`w-full rounded-t ${r.netPnl >= 0 ? "bg-up/70" : "bg-down/70"}`} style={{ height: h }} />
                  <span className="text-[10px] text-muted">{r.label}</span>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="Trade breakdown" right={<span className="text-xs text-muted">{rows.length} rows</span>}>
        {rows.length === 0 ? <Empty>Nothing to show yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted"><tr>
                <th className="pb-2 font-medium">Period</th><th className="pb-2 text-right font-medium">Trades</th><th className="pb-2 text-right font-medium">Wins</th><th className="pb-2 text-right font-medium">Losses</th><th className="pb-2 text-right font-medium">Win rate</th><th className="pb-2 text-right font-medium">Gross P/L</th><th className="pb-2 text-right font-medium">Costs</th><th className="pb-2 text-right font-medium">Net P/L</th><th className="pb-2 text-right font-medium">Max DD</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label} className="border-t border-line">
                    <td className="py-2 font-semibold">{r.label}</td>
                    <td className="py-2 text-right">{r.trades}</td>
                    <td className="py-2 text-right">{r.wins}</td>
                    <td className="py-2 text-right">{r.losses}</td>
                    <td className="py-2 text-right">{r.winRate.toFixed(1)}%</td>
                    <td className={`py-2 text-right ${tone(r.grossPnl)}`}>{fmt.signed(r.grossPnl)}</td>
                    <td className="py-2 text-right text-muted">{fmt.inr(r.costs)}</td>
                    <td className={`py-2 text-right font-semibold ${tone(r.netPnl)}`}>{fmt.signed(r.netPnl)}</td>
                    <td className="py-2 text-right text-down">{fmt.inr(r.maxDrawdown)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Saved reports"><p className="text-sm text-muted">Saved and scheduled reports are <NotAvailable /></p></Card>
    </div>
  );
}
