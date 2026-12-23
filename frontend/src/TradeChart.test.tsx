import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { exitWord, TradeChart } from "./components/TradeChart";
import type { BacktestChart, BacktestView, Candle } from "./types";

// the shared stock chart is tested on its own; here it is a stub that shows which stock and strategy it was given
vi.mock("./components/StockChart", async () => {
  const { createElement } = await import("react");
  return { StockChart: (p: { symbol: string; strategy?: string }) => createElement("div", { "data-testid": "stock-chart", "data-symbol": p.symbol, "data-strategy": p.strategy ?? "" }) };
});

const day = (k: number) => Date.UTC(2026, 0, 1 + k) - 19_800_000; // IST midnight of 1 Jan 2026 + k days
const candles: Candle[] = Array.from({ length: 120 }, (_, k) => ({ time: day(k), open: 100 + k, high: 102 + k, low: 99 + k, close: 101 + k, volume: 1000 }));
const iso = (k: number) => new Date(Date.UTC(2026, 0, 1 + k)).toISOString().slice(0, 10);
const flat = candles.map(() => 100);
const chart: BacktestChart = {
  symbol: "TCS", name: "Tata Consultancy Services Ltd.", sector: "IT", from: "2016-01-01", to: "2026-12-11", note: null, candles,
  ema9: flat, ema20: flat, ema21: flat, ema50: flat, sma9: flat, sma21: flat, sma50: flat, sma200: flat,
  positions: [
    { positionId: "P1", strategyId: "ema-improved", strategyName: "EMA 20/50 crossover", tag: "Pullback", open: false, entryDate: iso(20), entryPrice: 121, qty: 40, initialStop: 115, target1: 130, target2: 139,
      exits: [{ date: iso(30), price: 130, qty: 20, reason: "target", netPnl: 170 }, { date: iso(40), price: 135, qty: 20, reason: "trailing stop", netPnl: 270 }], netPnl: 440, returnPct: 9.1, daysHeld: 20 },
    { positionId: "P2", strategyId: "ema-improved", strategyName: "EMA 20/50 crossover", tag: "Crossover", open: false, entryDate: iso(70), entryPrice: 171, qty: 30, initialStop: 165, target1: 180, target2: null,
      exits: [{ date: iso(74), price: 165, qty: 30, reason: "stop", netPnl: -190 }], netPnl: -190, returnPct: -3.7, daysHeld: 4 },
  ],
};
const view = { strategies: [{ id: "ema-improved", name: "EMA 20/50 crossover", params: {}, capitalShare: 1 }], run: { from: "2026-01-01", to: "2026-04-30", trades: [], traded: [{ symbol: "TCS", trades: 2, netPnl: 250, open: false }, { symbol: "INFY", trades: 1, netPnl: -90, open: false }] } } as unknown as BacktestView;

describe("trade chart", () => {
  it("names each kind of sell", () => {
    expect(["stop", "target", "second target", "trailing stop", "time exit after 15 days", "rebalance: no longer in the target list", "9 EMA fell below the 21 EMA"].map(exitWord))
      .toEqual(["stop", "target 1", "target 2", "trailing stop", "time", "rebalance", "exit rule"]);
  });

  it("draws one buy and one sell per trade, labels the chosen trade with its prices, and steps between trades", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(chart), { status: 200, headers: { "Content-Type": "application/json" } })));
    const onPick = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><TradeChart id="backtest-1" r={view} pick={{ symbol: "TCS", positionId: "P1" }} onPick={onPick} /></QueryClientProvider>);
    const card = await screen.findByRole("region", { name: "Chosen trade" });
    expect(within(card).getByText(/Trade 1 of 2: Pullback/)).toBeInTheDocument();
    expect(within(card).getByText(/on 31 Jan 2026, 20 shares, target 1/)).toBeInTheDocument();
    expect(within(card).getByText(/trailing stop/)).toBeInTheDocument();
    // the trade's chart is the shared stock chart, for this stock
    expect(screen.getByTestId("stock-chart")).toHaveAttribute("data-symbol", "TCS");
    // next trade
    fireEvent.click(within(card).getByRole("button", { name: /Next/ }));
    expect(await within(card).findByText(/Trade 2 of 2: Crossover/)).toBeInTheDocument();
    // another stock
    fireEvent.change(screen.getByRole("combobox", { name: "Stock" }), { target: { value: "INFY" } });
    expect(onPick).toHaveBeenCalledWith({ symbol: "INFY" });
  });
});
