import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ema, sma } from "./lib/indicators";
import { fmt, tone } from "./components/ui";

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

describe("indicators", () => {
  it("EMA seeds with an SMA and leaves early bars empty", () => {
    const v = ema([1, 2, 3, 4, 5], 3);
    expect(v[0]).toBeNull();
    expect(v[1]).toBeNull();
    expect(v[2]).toBeCloseTo(2, 6);
  });
  it("SMA averages the window", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
  });
});

describe("formatters", () => {
  it("formats INR and signed values in en-IN style", () => {
    expect(fmt.inr(1234567.5)).toBe("12,34,567.50");
    expect(fmt.signed(-12.5)).toBe("−12.50");
    expect(fmt.pct(null)).toBe("—");
    expect(tone(0)).toBe("text-muted");
  });
});

describe("App shell", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "Content-Type": "application/json" } })));
  });

  it("renders the sidebar navigation and the dashboard", async () => {
    renderAt("/");
    expect(await screen.findByText("Total Signals")).toBeInTheDocument();
    expect(screen.getAllByText("Backtesting").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Watchlist").length).toBeGreaterThan(0);
  });

  it("shows a not-found message for an unknown route", async () => {
    renderAt("/nope");
    await waitFor(() => expect(screen.getByText("Page not found.")).toBeInTheDocument());
  });

  it("renders the About disclaimer without a backend", async () => {
    renderAt("/about");
    expect(await screen.findByText("Disclaimer")).toBeInTheDocument();
    expect(screen.getByText(/does not place orders on your behalf/)).toBeInTheDocument();
  });
});
