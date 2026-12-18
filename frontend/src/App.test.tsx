import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { fmt, tone } from "./components/ui";
import { useAdmin } from "./lib/store";
import { syncKiteSession } from "./lib/kite-session";
import { syncSettings } from "./lib/settings-sync";
import type { Check, RankRow, ScanResponse, Settings, Signal, Strategy } from "./types";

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
const ok = (label: string): Check => ({ label, pass: true, kind: "setup" });
const metrics = (sharpe: number, cagr: number) => ({ startEquity: 1e6, endEquity: 2e6, totalReturnPct: 100, cagrPct: cagr, maxDrawdownPct: 18, sharpe, sortino: 1, calmar: 0.4, positions: 120, winRatePct: 48, avgWin: 1, avgLoss: -1, avgWinPct: 6, avgLossPct: -3, turnoverPerYear: 4, exposurePct: 70, costDragPctPerYear: 0.6, costs: 1000, slippage: 500, years: 10, days: 2500, profitFactor: 1.6, avgHoldingDays: 30, grossReturnPct: 110 });
const row = (id: string, name: string, rank: number | null, status: RankRow["status"]): RankRow => ({ id, name, kind: id === "multi-factor-momentum" ? "portfolio" : "swing", blocked: null, warnings: [], metrics: metrics(1, 12), outOfSample: metrics(rank ? 1.5 - rank / 10 : 0.2, 10), rank, status, score: 1, why: "" });

const sig = (over: Partial<Signal>): Signal => ({
  key: `${over.strategyId}|${over.symbol}|${over.type}`, strategyId: "momentum-swing", strategyName: "Momentum swing", strategyNumber: 2, symbol: "TCS", name: "Tata Consultancy Services Ltd.", group: "large", sector: "Information Technology",
  type: "BUY", date: "2026-12-11", barsAgo: 0, fresh: true, reason: "momentum rank 4 of 87: dip turned up: RSI(2) 12 in the last 3 candles, close 4,000.00 above the previous high 3,980.00", tag: "Dip", close: 4000, changePct: 1.2,
  levels: { entry: 4000, entryKind: "estimate", stop: 3880, target1: 4240, target2: 4360, targetsKind: "strategy", riskPerShare: 120, rewardRisk: 2 },
  sizing: { method: "risk", qty: 20, capital: 80000, maxLoss: 2400, riskPctOfCapital: 0.24, limitedBy: null }, score: 92,
  checks: [ok("Dip turned up: RSI(2) 12 in the last 3 candles, close 4,000.00 above the previous high 3,980.00"), ok("Traded value ₹412.6 cr a day (needs ₹5 cr)")], failed: [], note: null, remainingQty: null, ...over,
});

const SCAN: ScanResponse = {
  job: { id: "scan-1", status: "done", progress: "done", groups: ["large", "mid", "small"], startedAt: "2026-12-11T10:30:00Z", finishedAt: "2026-12-11T10:33:00Z", error: null },
  note: "",
  result: {
    finishedAt: "2026-12-11T10:33:00Z", groups: ["large", "mid", "small"], lastDate: "2026-12-11", lookback: 2,
    regime: { close: 24500, changePct: 0.4, sma200: 23700, aboveSma200: true, maPeriod: 200, ma: 23700, aboveMa: true, multiplier: 1, filterEnabled: true },
    strategies: [{ id: "multi-factor-momentum", name: "Multi-factor momentum", number: 1, capitalShare: 0.5 }, { id: "momentum-swing", name: "Momentum swing", number: 2, capitalShare: 0.25 }, { id: "ema-cross", name: "EMA 20/50 crossover", number: 3, capitalShare: 0.25 }],
    signals: [
      sig({}),
      sig({ strategyId: "ema-cross", strategyName: "EMA 20/50 crossover", strategyNumber: 3, symbol: "INFY", type: "BUY", tag: "Pullback", reason: "pulled back to the 20 EMA and closed back above it", levels: { entry: 1900, entryKind: "estimate", stop: 1850, target1: 2000, target2: 2050, targetsKind: "strategy", riskPerShare: 50, rewardRisk: 2 }, score: 12 }),
      sig({ strategyId: "ema-cross", strategyName: "EMA 20/50 crossover", strategyNumber: 3, symbol: "HDFCBANK", type: "EXIT", reason: "9 EMA fell below the 21 EMA", levels: null, sizing: null, checks: [] }),
      sig({ strategyId: "momentum-swing", symbol: "LT", type: "WATCH", reason: "momentum rank 9, dipping (RSI(2) 14): buy on a close above today's high 3,610.00", levels: null, sizing: null, failed: [{ label: "No bullish EMA cross in the window", pass: false, kind: "trigger" }] }),
      sig({ symbol: "OLD", fresh: false, barsAgo: 30, date: "2026-10-28" }),
    ],
    positions: [{ strategyId: "multi-factor-momentum", strategyName: "Multi-factor momentum", symbol: "BEL", name: "Bharat Electronics", group: "large", sector: "Capital Goods", tag: null, entryDate: "2026-11-03", entry: 300, qty: 1000, stop: 280, target1: null, target2: null, close: 320, value: 320000, pnlPct: 6.67, daysHeld: 27 }],
    portfolioPositions: [{ strategyId: "multi-factor-momentum", strategyName: "Multi-factor momentum", symbol: "BEL", name: "Bharat Electronics", group: "large", sector: "Capital Goods", tag: null, entryDate: "2026-11-03", entry: 300, qty: 1000, stop: 280, target1: null, target2: null, close: 320, value: 320000, pnlPct: 6.67, daysHeld: 27 }],
    exposure: { capital: 1e6, equity: 1.05e6, invested: 320000, investedPct: 30.5, cash: 730000, openPositions: 1, maxOpenPositions: 10, bySector: [{ sector: "Capital Goods", value: 320000, pct: 30.5 }], byStrategy: [{ strategyId: "multi-factor-momentum", value: 320000, pct: 30.5, capitalPct: 50, positions: 1, places: 5 }] },
    ranking: [{ symbol: "BEL", name: "Bharat Electronics", group: "large", sector: "Capital Goods", close: 320, eligible: true, rank: 1, score: 96, checks: [], m1: 0.03, m6: 0.4, m12: 0.8, m6x: 0.35, m12x: 0.7, rsNifty: 0.3, rsSector: 0.1, volAdj: 2, trend: 0.3, tradedValueCr: 400, avgVol20: 1e7, avgVol50: 9e6, quality: null }],
    rankingTotal: 87,
    stocks: [
      { symbol: "TCS", name: "Tata Consultancy Services Ltd.", group: "large", sector: "Information Technology", close: 4000, changePct: 1.2, sma50: 3800, sma200: 3600, trend: "Uptrend", rsNifty: 12, rsPercentile: 88, momentumRank: 5, momentumScore: 80, strategies: [{ strategyId: "multi-factor-momentum", status: "no", passed: 6, total: 8 }, { strategyId: "momentum-swing", status: "BUY", passed: 9, total: 9 }, { strategyId: "ema-cross", status: "WATCH", passed: 9, total: 12 }] },
    ],
    skipped: [], warnings: ["Today's index members are used for every past date (survivorship bias)."],
  },
};

const strategy = (number: number, id: string, name: string): Strategy => ({ id, name, number, summary: `${name} rules.`, kind: id === "multi-factor-momentum" ? "portfolio" : "swing", rebalance: "daily", params: { stopAtr: 2, entryMethod: "both" }, defaults: { stopAtr: 2, entryMethod: "both" }, choices: { entryMethod: ["both", "crossover", "pullback"] }, edited: false, scenarios: [], enabled: true, capitalPct: number === 1 ? 50 : 25, rank: null });
const SETTINGS: Settings = {
  capital: 1_000_000,
  risk: { riskPerTradePct: 1, maxPositionPct: 20, maxSectorPct: 25, maxOpenPositions: 10, regimeFilter: { enabled: true, maPeriod: 200, exposureMultiplier: 0.5 } },
  costs: { brokeragePct: 0, brokerageMaxPerOrder: 0, sttPct: 0.1, exchangePct: 0.00307, sebiPerCrore: 10, ipftPerCrore: 0.01, stampBuyPct: 0.015, gstPct: 18, dpPerSell: 15.34, slippageBps: 10 },
  universes: { large: true, mid: true, small: true },
  strategyControl: { "multi-factor-momentum": { enabled: true, capitalPct: 50 }, "momentum-swing": { enabled: true, capitalPct: 25 }, "ema-cross": { enabled: true, capitalPct: 25 } },
  backtest: { riskFreePct: 6.5 },
};

function mockApi(opts: { scan?: boolean; ranked?: boolean; edited?: boolean } = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/broker/status")) return json({ configured: true, connected: true, apiKeyMasked: "ab…cd", tokenSetAt: "2026-12-11T03:00:00Z", tokenExpiresAt: "2026-12-12T00:30:00Z", note: "" });
    if (url.includes("/market/indices")) return json({ connected: true, items: [{ name: "NIFTY 50", last: 24500, change: 98, changePct: 0.4 }], marketOpen: false });
    if (url.includes("/index-lists/status")) return json({ loadedAt: null, groups: [{ group: "large", name: "NIFTY 100", count: 100, error: null }, { group: "mid", name: "NIFTY Midcap 150", count: 150, error: null }, { group: "small", name: "NIFTY Smallcap 250", count: 250, error: null }], note: "" });
    if (url.includes("/engine/chart/")) return new Response(JSON.stringify({ error: { code: "NO_HISTORY", message: "Load price history first." } }), { status: 409, headers: { "Content-Type": "application/json" } });
    if (url.includes("/engine/symbols")) return json({ items: [{ symbol: "TATAMOTORS", name: "Tata Motors Ltd.", group: "large", sector: "Automobile", inLists: true }, { symbol: "TATAELXSI", name: "Tata Elxsi Ltd.", group: "mid", sector: "Information Technology", inLists: true }] });
    if (url.includes("/engine/scan")) return json(opts.scan === false ? { job: null, result: null, note: "" } : SCAN);
    if (url.includes("/engine/live")) return json({ asOf: "2026-12-11T10:00:00Z", scannedAt: "2026-12-11T09:00:00Z", marketOpen: false, note: "The market is closed, so these are the last traded prices.", prices: {}, alerts: {} });
    if (url.includes("/engine/leaderboard")) return json({ result: opts.ranked ? { rows: [row("momentum-swing", "Momentum swing", 1, "top"), row("multi-factor-momentum", "Multi-factor momentum", 2, "top"), row("ema-cross", "EMA 20/50 crossover", null, "too-few-trades")], from: "2016-12-09", to: "2026-12-11", years: 10, warnings: [], finishedAt: "2026-12-11T11:00:00Z", benchmark: { name: "NIFTY 50", totalReturnPct: 180, cagrPct: 10.8, maxDrawdownPct: 38 } } : null });
    if (url.includes("/engine/strategies")) return json({ items: [strategy(1, "multi-factor-momentum", "Multi-factor momentum"), strategy(2, "momentum-swing", "Momentum swing"), strategy(3, "ema-cross", "EMA 20/50 crossover")], note: "" });
    if (url.includes("/engine/settings/export")) return json({ app: "StockPilot AI", version: 2, settings: SETTINGS, strategyParams: {} });
    if (url.includes("/engine/settings")) return json({ settings: SETTINGS, edited: opts.edited ?? false, method: init?.method });
    if (url.includes("/engine/data")) return json({ symbols: 0, indexBars: 0, firstDate: null, lastDate: null, years: 0, updatedAt: null, job: null, suspectGaps: [], suspectGapCount: 0, reference: [], universes: [], note: "In memory." });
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
});

describe("kept in this browser", () => {
  beforeEach(() => window.localStorage.clear());

  it("saves the admin token and removes it", () => {
    useAdmin.getState().setAdminToken("abc123");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBe("abc123");
    useAdmin.getState().setAdminToken("");
    expect(window.localStorage.getItem("stockpilot.adminToken")).toBeNull();
  });

  it("keeps the encrypted Kite session while connected and restores it after a restart", async () => {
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

  it("drops an expired Kite backup without calling the server", async () => {
    window.localStorage.setItem("stockpilot.kiteSession", JSON.stringify({ blob: "y".repeat(40), expiresAt: "2020-01-01T00:30:00Z" }));
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await syncKiteSession({ configured: true, connected: false, apiKeyMasked: null, tokenSetAt: null, tokenExpiresAt: null, note: "" }, "tok")).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("puts saved settings back when the server has restarted on its defaults", async () => {
    window.localStorage.setItem("stockpilot.settings.v2", JSON.stringify({ settings: { capital: 500000 } }));
    const f = vi.fn(async (_u: string) => json({ settings: SETTINGS, edited: true }));
    vi.stubGlobal("fetch", f);
    expect(await syncSettings({ settings: SETTINGS, edited: true }, "tok")).toBe(false); // the server already has changes
    expect(await syncSettings({ settings: SETTINGS, edited: false }, "")).toBe(false); // no admin token
    expect(await syncSettings({ settings: SETTINGS, edited: false }, "tok")).toBe(true);
    expect(f.mock.calls[0][0]).toContain("/engine/settings/import");
  });
});

describe("pages", () => {
  beforeEach(() => { window.localStorage.clear(); useAdmin.getState().setAdminToken(""); });

  it("opens the dashboard at the root with market status, alert counts, positions and top-ranked stocks", async () => {
    mockApi();
    renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeInTheDocument();
    expect(await screen.findByText(/above its 200-day SMA/)).toBeInTheDocument();
    expect(screen.getByText("Buy alerts", { selector: "div" }).nextSibling).toHaveTextContent("2");
    expect(screen.getByText("Sell alerts", { selector: "div" }).nextSibling).toHaveTextContent("1");
    expect(screen.getByText("Portfolio places used").nextSibling).toHaveTextContent("1 of 10");
    expect(await screen.findByText("Portfolio within your limits")).toBeInTheDocument();
    expect(screen.getByText("Open trades from alerts")).toBeInTheDocument();
    // every fresh buy and sell alert is listed with its levels
    const buyPanel = screen.getByRole("heading", { name: "Buy alerts" }).closest("section")!;
    expect(within(buyPanel).getByText("TCS")).toBeInTheDocument();
    expect(within(buyPanel).getByText("INFY")).toBeInTheDocument();
    expect(within(buyPanel).getAllByText("Stop").length).toBe(2);
    const sellPanel = screen.getByRole("heading", { name: "Sell alerts" }).closest("section")!;
    expect(within(sellPanel).getByText("HDFCBANK")).toBeInTheDocument();
    expect(within(sellPanel).getByText(/9 EMA fell below the 21 EMA/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "BEL" }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/paper/i)).toBeNull();
  });

  it("shows buy slips with the ladder, quantity, maximum loss and the conditions behind them", async () => {
    mockApi();
    renderAt("/signals");
    const tcs = (await screen.findByRole("link", { name: "TCS" })).closest("article")!;
    expect(within(tcs).getByText("Stop")).toBeInTheDocument();
    expect(within(tcs).getByText("3,880.00")).toBeInTheDocument();
    expect(within(tcs).getByText("20")).toBeInTheDocument(); // quantity
    expect(within(tcs).getByText("₹2,400")).toBeInTheDocument(); // max loss
    expect(within(tcs).getByText("2.0 to 1")).toBeInTheDocument();
    expect(within(tcs).getByText("Dip")).toBeInTheDocument();
    fireEvent.click(within(tcs).getByRole("button", { name: /Why \(2 of 2 conditions\)/ }));
    expect(within(tcs).getByText(/Traded value ₹412.6 cr/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "OLD" })).toBeNull(); // history is hidden until asked for
    expect(screen.queryByRole("button", { name: /place order|buy now/i })).toBeNull();
  });

  it("filters exits and the watchlist, and shows history on request", async () => {
    mockApi();
    renderAt("/signals?type=EXIT");
    expect(await screen.findByRole("link", { name: "HDFCBANK" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "TCS" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Watch 1/ }));
    expect(await screen.findByRole("link", { name: "LT" })).toBeInTheDocument();
    expect(screen.getByText(/Waiting for: No bullish EMA cross in the window/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /All/ }));
    fireEvent.change(screen.getByLabelText("Signal date"), { target: { value: "all" } });
    expect(await screen.findByRole("link", { name: "OLD" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search a symbol"), { target: { value: "inf" } });
    await waitFor(() => expect(screen.queryByRole("link", { name: "TCS" })).toBeNull());
    expect(screen.getByRole("link", { name: "INFY" })).toBeInTheDocument();
  });

  it("asks for the admin token before a scan", async () => {
    mockApi({ scan: false });
    renderAt("/signals");
    expect(await screen.findByRole("button", { name: "Scan now" })).toBeDisabled();
    expect(screen.getAllByText(/admin token/i).length).toBeGreaterThan(0);
  });

  it("backtest: compares the three strategies against NIFTY 50 and offers each one or all three together", async () => {
    mockApi({ ranked: true });
    renderAt("/backtest");
    expect(await screen.findByText("Compare and rank the three strategies")).toBeInTheDocument();
    expect(await screen.findByText("NIFTY 50 bought and held")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load 11 years" })).toBeDisabled();
    expect(await screen.findByRole("radio", { name: /1\. Multi-factor momentum/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /3\. EMA 20\/50 crossover/ }));
    expect(screen.getByText("EMA 20/50 crossover rules.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "All three together" }));
    expect(screen.getByText(/share one account/)).toBeInTheDocument();
    expect(screen.getByLabelText("Capital (₹)")).toHaveValue(1000000);
    // test chosen stocks: search by company name and pick from the suggestions
    fireEvent.click(screen.getByRole("tab", { name: "Chosen stocks" }));
    expect(screen.getByRole("button", { name: "Run backtest" })).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox", { name: "Add a stock" }), { target: { value: "tata" } });
    fireEvent.click(await screen.findByRole("button", { name: /TATAELXSI/ }));
    expect(screen.getByRole("button", { name: "Remove TATAELXSI" })).toBeInTheDocument();
  });

  it("charts: finds a stock by company name", async () => {
    mockApi();
    renderAt("/charts");
    const box = await screen.findByRole("combobox", { name: "Search a stock" });
    fireEvent.change(box, { target: { value: "tata mo" } });
    expect(await screen.findByText("Tata Motors Ltd.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /TATAMOTORS/ }));
    expect(await screen.findByRole("link", { name: "Backtest TATAMOTORS" })).toHaveAttribute("href", "/backtest?symbol=TATAMOTORS");
  });

  it("stocks: lists each stock with its trend, strength and every strategy's status", async () => {
    mockApi();
    renderAt("/stocks");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("MOM-S")).toBeInTheDocument();
    const tcs = within(table).getByRole("button", { name: "TCS" }).closest("tr")!;
    expect(within(tcs).getByText("Uptrend")).toBeInTheDocument();
    expect(within(tcs).getByText("Buy")).toBeInTheDocument();
    expect(within(tcs).getByText("Watch")).toBeInTheDocument();
    expect(within(tcs).getByText("6/8")).toBeInTheDocument();
  });

  it("settings: capital and risk, the strategy split, lists, costs and the settings file", async () => {
    mockApi();
    useAdmin.getState().setAdminToken("tok");
    renderAt("/settings");
    expect(await screen.findByLabelText(/^Capital/)).toHaveValue(1000000);
    expect(screen.getByLabelText(/^Open positions at most/)).toHaveValue(10);
    expect(await screen.findByText("Capital split: 100% of 100%")).toBeInTheDocument();
    expect(screen.getByText("Transaction costs")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Export settings/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Risk per trade/), { target: { value: "0.5" } });
    expect(screen.getAllByRole("button", { name: "Save" })[0]).toBeEnabled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Log in again" })).toBeEnabled());
  });

  it("redirects old addresses and shows a not-found message", async () => {
    mockApi();
    renderAt("/alerts");
    expect(await screen.findByRole("heading", { level: 1, name: "Signals" })).toBeInTheDocument();
    renderAt("/nope");
    await waitFor(() => expect(screen.getByText("Page not found.")).toBeInTheDocument());
  });
});
