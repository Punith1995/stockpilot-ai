import { useEffect, useRef } from "react";
import { ColorType, createChart, type IChartApi, type SeriesMarker, type Time, type UTCTimestamp } from "lightweight-charts";
import type { Candle, ChartMarker } from "../types";

/** Shows the chart's time axis in IST wall-clock time. */
const IST = 19_800;
export const toT = (ms: number) => (Math.floor(ms / 1000) + IST) as UTCTimestamp;

export interface Line { name: string; color: string; values: (number | null)[] }
export interface Pane { name: string; color: string; values: (number | null)[]; kind?: "line" | "hist" }

function baseOptions(height: number, width: number) {
  return {
    width, height,
    layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8b96ab", fontSize: 11 },
    grid: { vertLines: { color: "#152036" }, horzLines: { color: "#152036" } },
    rightPriceScale: { borderColor: "#1c2740" },
    timeScale: { borderColor: "#1c2740", timeVisible: true, secondsVisible: false },
    crosshair: { mode: 1 as const },
  };
}

function useChart(height: number, draw: (chart: IChartApi) => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, baseOptions(height, el.clientWidth));
    draw(chart);
    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); };
    // draw is rebuilt from deps on purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

function addLine(chart: IChartApi, candles: Candle[], l: Pane | Line, lineWidth = 2) {
  const s = chart.addLineSeries({ color: l.color, lineWidth: lineWidth as 1 | 2 | 3 | 4, priceLineVisible: false, lastValueVisible: false });
  s.setData(candles.flatMap((c, i) => (l.values[i] == null ? [] : [{ time: toT(c.time), value: l.values[i] as number }])));
}

/** Candles with EMA lines and volume at the bottom. */
export function PriceChart({ candles, lines, markers = [], height = 420 }: { candles: Candle[]; lines: Line[]; markers?: ChartMarker[]; height?: number }) {
  const ref = useChart(height, (chart) => {
    const cs = chart.addCandlestickSeries({ upColor: "#22c58b", downColor: "#ef4a5c", borderVisible: false, wickUpColor: "#22c58b", wickDownColor: "#ef4a5c" });
    cs.setData(candles.map((c) => ({ time: toT(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
    // One marker per candle: buy names below the candle (green arrow), sell names above it (red arrow).
    const byBar = new Map<number, ChartMarker[]>();
    markers.forEach((m) => { const list = byBar.get(candles[m.index]?.time ?? -1) ?? []; if (candles[m.index]) { list.push(m); byBar.set(candles[m.index].time, list); } });
    const ms: SeriesMarker<Time>[] = [...byBar.entries()].sort((a, b) => a[0] - b[0]).map(([t, list]) => {
      const buy = list.some((m) => m.side === "buy");
      return { time: toT(t), position: buy ? "belowBar" : "aboveBar", color: buy ? "#22c58b" : "#ef4a5c", shape: buy ? "arrowUp" : "arrowDown", text: list.map((m) => m.label).join(" · ") };
    });
    cs.setMarkers(ms);
    lines.forEach((l) => addLine(chart, candles, l));
    const vol = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, borderVisible: false });
    vol.setData(candles.map((c) => ({ time: toT(c.time), value: c.volume, color: c.close >= c.open ? "rgba(34,197,139,0.35)" : "rgba(239,74,92,0.35)" })));
  }, [candles, lines, height, markers]);
  if (candles.length === 0) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No candles yet.</div>;
  return <div ref={ref} className="w-full" style={{ height }} />;
}

/** A small panel under the price chart: MACD (histogram and lines) or RSI with level lines. */
export function PaneChart({ candles, panes, levels = [], height = 150 }: { candles: Candle[]; panes: Pane[]; levels?: number[]; height?: number }) {
  const ref = useChart(height, (chart) => {
    panes.forEach((p) => {
      if (p.kind === "hist") {
        const h = chart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
        h.setData(candles.flatMap((c, i) => (p.values[i] == null ? [] : [{ time: toT(c.time), value: p.values[i] as number, color: (p.values[i] as number) >= 0 ? "rgba(34,197,139,0.6)" : "rgba(239,74,92,0.6)" }])));
      } else {
        addLine(chart, candles, p, 1);
      }
    });
    levels.forEach((lv) => addLine(chart, candles, { name: `level ${lv}`, color: "#3a4762", values: candles.map(() => lv) }, 1));
  }, [candles, panes, levels, height]);
  if (candles.length === 0) return null;
  return <div ref={ref} className="w-full" style={{ height }} />;
}
