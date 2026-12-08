import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { fmt, tone } from "./components/ui";
import { useAdmin } from "./lib/store";
import { syncKiteSession } from "./lib/kite-session";
import { rankSortKey } from "./lib/strategies";
import type { RankRow } from "./types";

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

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const metrics = (sharpe: number) => ({ startEquity: 1e6, endEquity: 2e6, totalReturnPct: 100, cagrPct: 7.2, maxDrawdownPct: 18, sharpe, sortino: 1, calmar: 0.4, positions: 120, winRatePct: 48, avgWin: 1, avgLoss: -1, avgWinPct: 6, avgLossPct: -3, turnoverPerYear: 4, exposurePct: 70, costDragPctPerYear: 0.6, costs: 1000, slippage: 500, years: 10, days: 2500 });
const row = (id: string, name: string, rank: number | null, status: RankRow["status"]): RankRow => ({ id, name, kind: "swing", blocked: null, warnings: [], metrics: metrics(1), outOfSample: metrics(rank ? 2 - rank / 10 : 0.2), rank, status, score: 1, why: "" });

const SCAN = {
  job: { id: "scan-1", status: "done", progress: "done", groups: ["large", "mid", "small"], startedAt: "2026-12-08T10:30:00Z", finishedAt: "2026-12-08T10:33:00Z", error: null },
  result: {
    finishedAt: "2026-12-08T10:33:00Z", groups: ["large", "mid", "small"], lastDate: "2026-12-08", lookback: 2,
    regime: { close: 24500, changePct: 0.4, ema200: 23800, sma200: 23700, aboveEma200: true, aboveSma200: true },
    signals: [
      { strategyId: "ema-trend-cross", strategyName: "EMA 9/21 trend cross", strategyNumber: 7, symbol: "TCS", group: "large", sector: "IT", action: "BUY", date: "2026-12-08", barsAgo: 0, reason: "EMA 9 crossed above EMA 21", tag: null, close: 4000, changePct: 1.2, levels: { entry: 4000, entryKind: "estimate", stop: 3880, target1: 4240, target2: null }, note: null },
      { strategyId: "donchian-breakout", strategyName: "Donchian breakout", strategyNumber: 12, symbol: "INFY", group: "large", sector: "IT", action: "BUY", date: "2026-12-05", barsAgo: 1, reason: "Close above the 20-day high", tag: null, close: 1900, changePct: 2.1, levels: { entry: 1900, entryKind: "estimate", stop: 1840, target1: 2020, target2: 2080 }, note: null },
      { strategyId: "macd-trend-pullback", strategyName: "MACD trend pullback", strategyNumber: 8, symbol: "HDFCBANK", group: "large", sector: "Banks", action: "SELL", date: "2026-12-08", barsAgo: 0, reason: "MACD crossed below its signal line", tag: null, close: 1700, changePct: -0.8, levels: null, note: null },
    ],
    holdings: [{ strategyId: "ema-trend-cross", strategyName: "EMA 9/21 trend cross", strategyNumber: 7, symbol: "ITC", group: "large", sector: "FMCG", tag: null, entryDate: "2026-11-20", entry: 400, stop: 390, target1: 420, target2: null, close: 410, pnlPct: 2.5, daysHeld: 12 }],
    portfolios: [{ strategyId: "momentum-30", name: "Momentum 30", number: 1, rebalance: "monthly", blocked: null, regimeMultiplier: 1, picks: [{ symbol: "BEL", weight: 3.33, reason: "12-1 month momentum", group: "large", sector: "Defence" }] }],
    stocks: [{ symbol: "TCS", group: "large", sector: "IT", close: 4000, changePct: 1.2, tech: { score: 5, max: 6, label: "Strong" }, long: { weeklyUptrend: true, weeklySupertrendUp: true, weeklyMacdUp: true, weeklyRsi: 62, weeklyAdx: 25, techScore: 5, max: 5 }, fund: null }],
    skipped: [],
  },
  note: "",
};

function mockApi(opts: { scan?: boolean; ranked?: boolean } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes("/broker/status")) return json({ configured: true, connected: false, apiKeyMasked: "ab…cd", tokenSetAt: null, tokenExpiresAt: null, note: "" });
    if (url.includes("/market/indices")) return json({ connected: false, items: [], marketOpen: false });
    if (url.includes("/index-lists/status")) return json({ loadedAt: null, groups: [{ group: "large", name: "NIFTY 100", count: 100, error: null }], universes: [], note: "" });
    if (url.includes("/engine/scan")) return json(opts.scan === false ? { job: null, result: null, note: "" } : SCAN);
    if (url.includes("/engine/leaderboard")) return json({ result: opts.ranked ? { rows: [row("donchian-breakout", "Donchian breakout", 1, "top"), row("ema-trend-cross", "EMA 9/21 trend cross", 2, "top"), row("macd-trend-pullback", "MACD trend pullback", null, "too-few-trades")], from: "2016-12-08", to: "2026-12-08", years: 10, warnings: [], finishedAt: "2026-12-08T11:00:00Z" } : null });
    if (url.includes("/engine/strategies")) {
      const mk = (number: number, id: string, name: string) => ({ id, name, number, summary: "Rules here.", kind: "swing", rebalance: "daily", params: { stopAtr: 2 }, defaults: { stopAtr: 2 }, choices: {}, edited: false, scenarios: [], requires: {}, rank: null });
      return json({ items: [mk(1, "momentum-30", "Momentum 30"), mk(7, "ema-trend-cross", "EMA 9/21 trend cross"), mk(12, "donchian-breakout", "Donchian breakout")], note: "" });
    }
    if (url.includes("/engine/data")) return json({ symbols: 0, indexBars: 0, firstDate: null, lastDate: null, updatedAt: null, job: null, suspectGaps: [], suspectGapCount: 0, reference: [], universes: [], note: "" });
    if (url.includes("/engine/config")) return json({ capital: 1e6, costs: { sttPct: 0.1, slippageBps: 10 }, risk: { riskPerTradePct: 1, defaultStopAtr: 2, maxPositionPct: 20, maxSectorPct: 25, maxSwingPositions: 10, regimeFilter: { enabled: true, maPeriod: 200, exposureMultiplier: 0.5 } }, backtest: {}, scan: {}, ranking: {} });
    if (url.includes("/status")) return json({ kite: { note: "" } });
    return json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("formatters", () => {
  it("formats INR and signed values in en-IN style", () => {
    expect(fmt.inr(1234567.5)).toBe("12,34,567.50");
    expect(fmt.signed(-12.5)).toBe("−12.50");
    expect(fmt.pct(null)).toBe("—");
    expect(fmt.date("2026-12-08")).toBe("8 Dec");
    expect(tone(0)).toBe("text-muted");
  });

  it("puts top-ranked strategies first, then ranked, then unranked", () => {
    const keys = [row("a", "A", 3, "ranked"), row("b", "B", null, "not-run"), row("c", "C", 1, "top")].map(rankSortKey);
    expect(keys[2]).toBeLessThan(keys[0]);
    expect(keys[0]).toBeLessThan(keys[1]);
    expect(rankSortKey(null)).toBe(1000);
  });
});

describe("admin token and Kite session backup", () => {
  beforeEach(() => window.localStorage.clear());

  it("saves the token in this browser and removes it", () => {
    useAdmin.getState().setAdminToken("abc123");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBe("abc123");
    useAdmin.getState().setAdminToken("");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBeNull();
  });

  it("keeps the encrypted session while connected and restores it after a restart", async () => {
    const exp = new Date(Date.now() + 3_600_000).toISOString();
    const status = { configured: true, connected: true, apiKeyMasked: null, tokenSetAt: null, tokenExpiresAt: exp, note: "" };
    vi.stubGlobal("fetch", vi.fn(async () => json({ blob: "x".repeat(40), expiresAt: exp })));
    await syncKiteSession(status, "tok");
    expect(JSON.parse(window.localStorage.getItem("stockpilot.kiteSession")!).blob).toHaveLength(40);
    const restore = vi.fn(async (_u: string, init: RequestInit) => json({ restored: JSON.parse(String(init.body)).blob.length === 40 }));
    vi.stubGlobal("fetch", restore);
    expect(await syncKiteSession({ ...status, connected: false }, "tok")).toBe(true);
    expect(restore.mock.calls[0][0]).toContain("/broker/session-restore");
  });

  it("drops an expired backup without calling the server", async () => {
    window.localStorage.setItem("stockpilot.kiteSession", JSON.stringify({ blob: "y".repeat(40), expiresAt: "2020-01-01T00:30:00Z" }));
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await syncKiteSession({ configured: true, connected: false, apiKeyMasked: null, tokenSetAt: null, tokenExpiresAt: null, note: "" }, "tok")).toBe(false);
    expect(f).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("stockpilot.kiteSession")).toBeNull();
  });
});

describe("app", () => {
  beforeEach(() => window.localStorage.clear());

  it("opens Signals at the root, with buy slips and their price ladder", async () => {
    mockApi();
    renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: "Signals" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "TCS" })).toBeInTheDocument();
    expect(screen.getAllByText("Stop")).toHaveLength(2);
    expect(screen.getAllByText("3,880.00").length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: /Buy 2/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/above its 200-day average/)).toBeInTheDocument();
    // no paper trading or order buttons anywhere
    expect(screen.queryByText(/paper/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /place order|buy now/i })).toBeNull();
  });

  it("lists top-ranked strategies' signals first once ranked", async () => {
    mockApi({ ranked: true });
    renderAt("/signals");
    await screen.findByRole("link", { name: "INFY" });
    await waitFor(() => expect(screen.getAllByText("Rank 1").length).toBeGreaterThan(0));
    const names = screen.getAllByRole("article").map((a) => a.querySelector("a")?.textContent);
    expect(names).toEqual(["INFY", "TCS"]);
  });

  it("switches to sells, holdings and monthly picks", async () => {
    mockApi();
    renderAt("/signals");
    await screen.findByRole("link", { name: "TCS" });
    fireEvent.click(screen.getByRole("tab", { name: /Sell 1/ }));
    expect(await screen.findByRole("link", { name: "HDFCBANK" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Holding 1/ }));
    expect(await screen.findByRole("link", { name: "ITC" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Monthly picks" }));
    expect(await screen.findByRole("link", { name: "BEL" })).toBeInTheDocument();
  });

  it("asks for the admin token before a scan", async () => {
    mockApi({ scan: false });
    renderAt("/signals");
    expect(await screen.findByRole("button", { name: "Scan now" })).toBeDisabled();
    expect(screen.getAllByText(/admin token/i).length).toBeGreaterThan(0);
  });

  it("shows the backtest steps and the twelve-strategy list", async () => {
    mockApi({ ranked: true });
    renderAt("/backtest");
    expect(await screen.findByText("Step 1: price history")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load 11 years" })).toBeDisabled();
    expect(await screen.findByText("Donchian breakout", { selector: "td div" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /EMA 9\/21 trend cross/ }));
    expect(await screen.findByText("Rules here.")).toBeInTheDocument();
    expect(screen.getByLabelText(/Stop ATR/)).toHaveValue(2);
  });

  it("shows the long-term list on Stocks from the last scan", async () => {
    mockApi();
    renderAt("/stocks");
    expect(await screen.findByText("Strongest trends")).toBeInTheDocument();
    expect(await screen.findByLabelText("5 of 5")).toBeInTheDocument();
  });

  it("offers the Kite login in Settings and redirects old addresses", async () => {
    mockApi();
    renderAt("/settings");
    await waitFor(() => expect(screen.getByRole("button", { name: "Log in to Kite" })).toBeEnabled());
    renderAt("/alerts");
    expect(await screen.findAllByRole("heading", { level: 1, name: "Signals" })).not.toHaveLength(0);
  });

  it("shows a not-found message for an unknown route", async () => {
    mockApi();
    renderAt("/nope");
    await waitFor(() => expect(screen.getByText("Page not found.")).toBeInTheDocument());
  });
});
