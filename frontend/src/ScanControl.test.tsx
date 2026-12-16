import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ScanControl } from "./components/ScanControl";
import { useScan } from "./lib/strategies";

const respond = (body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })));
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ScanControl /></QueryClientProvider>);
const running = { id: "scan-1", status: "running", progress: "checking the strategies: day 40 / 251", groups: ["large"], startedAt: "2026-12-17T10:00:00Z", finishedAt: null, error: null };

describe("scan button", () => {
  it("shows the replay progress while scanning", async () => {
    sessionStorage.clear();
    respond({ job: running, result: null, note: "" });
    show();
    expect(await screen.findByText(/checking the strategies: day 40 \/ 251/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  });

  it("says so when the server restarted during a scan, instead of showing nothing", async () => {
    sessionStorage.clear();
    respond({ job: running, result: null, note: "" });
    const first = show();
    await screen.findByText(/checking the strategies/);
    first.unmount();
    respond({ job: null, result: null, note: "" }); // the server came back with no memory of the scan
    show();
    expect(await screen.findByText(/The server restarted during the last scan/)).toBeInTheDocument();
  });

  it("does not warn when the scan finished normally", async () => {
    sessionStorage.clear();
    respond({ job: running, result: null, note: "" });
    const first = show();
    await screen.findByText(/checking the strategies/);
    first.unmount();
    respond({ job: { ...running, status: "done", progress: "done", finishedAt: "2026-12-17T10:01:00Z" }, result: null, note: "" });
    show();
    expect(await screen.findByText(/Last scan/)).toBeInTheDocument();
    expect(screen.queryByText(/The server restarted/)).toBeNull();
  });

  it("keeps showing the last scan from this browser after a server restart, and says so", async () => {
    sessionStorage.clear(); localStorage.clear();
    const done = { ...running, status: "done", progress: "done", finishedAt: "2026-12-17T10:01:00Z" };
    const result = { lastDate: "2026-12-16", stocks: [{ symbol: "TCS" }], ranking: [], signals: [{ key: "a", fresh: true, barsAgo: 0 }, { key: "b", fresh: false, barsAgo: 90 }] };
    function Probe() { const q = useScan(); return <p>{q.data?.result ? `${q.data.result.signals.length} signals${q.data.savedFrom ? " (saved)" : ""}` : "none"}</p>; }
    const view = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ScanControl /><Probe /></QueryClientProvider>);
    respond({ job: done, result, note: "" });
    const first = view();
    expect(await screen.findByText("2 signals")).toBeInTheDocument();
    first.unmount();
    respond({ job: null, result: null, note: "" });
    view();
    expect(await screen.findByText("1 signals (saved)")).toBeInTheDocument(); // older history is not kept in the copy
    expect(screen.getByText(/Showing this browser's copy of the scan to the close of 16 Dec: the server restarted since/)).toBeInTheDocument();
    localStorage.clear();
  });
});
