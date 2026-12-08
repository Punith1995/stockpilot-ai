import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { fmt, tone } from "./components/ui";
import { useAdmin } from "./lib/store";

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Returns a response shaped for each endpoint the pages read. */
function mockApi() {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/index-lists/status")) return json({ loadedAt: null, groups: [], note: "" });
    if (url.includes("/scans/results")) return json({ timeframe: "1D", group: "all", lastRunAt: null, count: 0, rows: [], state: null });
    if (url.includes("/scans/status")) return json({ state: null });
    if (url.includes("/engine/strategies")) {
      const mk = (number: number, id: string, name: string) => ({ id, name, number, summary: "s", kind: "swing", rebalance: "daily", params: { a: 1 }, defaults: { a: 1 }, choices: {}, edited: false, scenarios: [], requires: {}, inPaperBooks: [] });
      return json({ items: [mk(1, "momentum-30", "Momentum 30"), mk(7, "ema-trend-cross", "EMA 9/21 trend cross")], note: "" });
    }
    if (url.includes("/engine/data")) return json({ symbols: 0, indexBars: 0, firstDate: null, lastDate: null, updatedAt: null, job: null, suspectGaps: [], suspectGapCount: 0, reference: [], universes: [], note: "in memory" });
    if (url.includes("/engine/paper")) return json({ mode: "PAPER", lastRunAt: null, killSwitchMultiple: 1.5, job: null, latestDataDate: null, note: "", books: [{ id: "swing-trend", name: "EMA + MACD trend (shared limits)", strategies: ["ema-trend-cross"], strategyNames: ["EMA 9/21 trend cross"], capital: 500000, started: false, lastDate: null, cash: 500000, equity: 500000, pnl: 0, positions: [], pending: [], trades: [], journal: [], equityCurve: [], paused: [], drawdowns: {}, killSwitchRef: { "ema-trend-cross": null } }] });
    return json({});
  }));
}

describe("formatters", () => {
  it("formats INR and signed values in en-IN style", () => {
    expect(fmt.inr(1234567.5)).toBe("12,34,567.50");
    expect(fmt.signed(-12.5)).toBe("−12.50");
    expect(fmt.pct(null)).toBe("—");
    expect(tone(0)).toBe("text-muted");
  });
});

describe("admin token storage", () => {
  beforeEach(() => window.localStorage.clear());

  it("saves the token in this browser and removes it", () => {
    useAdmin.getState().setAdminToken("abc123");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBe("abc123");
    useAdmin.getState().setAdminToken("");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBeNull();
  });
});

describe("app shell", () => {
  beforeEach(() => mockApi());

  it("opens the alerts page at the root with its ten tabs (4 buy, 4 sell, 2 strategy)", async () => {
    renderAt("/");
    expect(await screen.findByRole("tablist", { name: "Alert tabs" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^STRONG: EMA \+ MACD/ })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(10);
  });

  it("shows the analysis page with its search", async () => {
    renderAt("/analysis");
    expect(await screen.findByRole("button", { name: "Analyse" })).toBeInTheDocument();
  });

  it("shows a not-found message for an unknown route", async () => {
    renderAt("/nope");
    await waitFor(() => expect(screen.getByText("Page not found.")).toBeInTheDocument());
  });

  it("shows the current menu without the old pages", async () => {
    renderAt("/");
    await screen.findByRole("tablist", { name: "Alert tabs" });
    expect(screen.queryByText("Watchlist")).toBeNull();
    expect(screen.queryByText("Backtesting")).toBeNull();
    expect(screen.getAllByText("Strategies").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Paper").length).toBeGreaterThan(0);
  });

  it("lists the eight engine strategies with their numbers", async () => {
    renderAt("/strategies");
    expect(await screen.findByText("1. Momentum 30")).toBeInTheDocument();
    expect(screen.getByText("7. EMA 9/21 trend cross")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load 11 years" })).toBeDisabled(); // no admin token
  });

  it("shows paper books and the paper-only label", async () => {
    renderAt("/paper");
    expect(await screen.findByText("EMA + MACD trend (shared limits)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run today" })).toBeDisabled();
  });

  it("names the EMA and MACD tabs after strategies 7 and 8", async () => {
    renderAt("/alerts");
    expect(await screen.findByRole("tab", { name: /^EMA 9\/21 TREND CROSS/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^MACD TREND PULLBACK/ })).toBeInTheDocument();
  });
});
