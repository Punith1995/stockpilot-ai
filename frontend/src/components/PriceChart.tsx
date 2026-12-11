import { useEffect, useRef } from "react";
import { ColorType, createChart, type IChartApi, type SeriesMarker, type Time, type UTCTimestamp } from "lightweight-charts";
import type { Candle, ChartMarker } from "../types";
import { SHORT } from "../lib/strategies";

/** Daily candles: show each bar on its IST date. */
const IST = 19_800;
const toT = (ms: number) => (Math.floor(ms / 1000) + IST) as UTCTimestamp;

export const COLORS = { up: "#2DB89D", down: "#E5574F", gold: "#F2B84B", blue: "#6E9BF5", violet: "#B49CF5", cyan: "#4FC3D9", grey: "#5E6F8C", pale: "#C7D2E3", grid: "#1A2943", text: "#8B9BB4" };

export interface Line { name: string; color: string; values: (number | null)[]; width?: 1 | 2; dashed?: boolean }
export interface Pane { name: string; color: string; values: (number | null)[]; kind?: "line" | "hist" }
export interface PriceLevel { price: number; color: string; title: string; dashed?: boolean }

function useChart(height: number, draw: (chart: IChartApi) => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      width: el.clientWidth, height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: COLORS.text, fontSize: 11, fontFamily: "Archivo, system-ui, sans-serif" },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: "#22334F" },
      timeScale: { borderColor: "#22334F", timeVisible: false },
      crosshair: { mode: 1 },
    });
    draw(chart);
    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

function addLine(chart: IChartApi, candles: Candle[], l: Line | Pane, width: 1 | 2 = 2, dashed = false) {
  const s = chart.addLineSeries({ color: l.color, lineWidth: width, lineStyle: dashed ? 2 : 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  s.setData(candles.flatMap((c, i) => (l.values[i] == null ? [] : [{ time: toT(c.time), value: l.values[i] as number }])));
}

/**
 * Candles with overlay lines, volume, strategy markers and level lines.
 * Buys sit under the candle (green arrow), exits over it (red arrow), labelled with the strategy's short name.
 */
export function PriceChart({ candles, lines, markers = [], levels = [], height = 420 }: { candles: Candle[]; lines: Line[]; markers?: ChartMarker[]; levels?: PriceLevel[]; height?: number }) {
  const ref = useChart(height, (chart) => {
    const cs = chart.addCandlestickSeries({ upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down });
    cs.setData(candles.map((c) => ({ time: toT(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
    const group = new Map<string, ChartMarker[]>();
    for (const m of markers) { const k = `${m.time}|${m.action}`; group.set(k, [...(group.get(k) ?? []), m]); }
    const ms = [...group.values()].map((list): SeriesMarker<Time> => {
      const buy = list[0].action === "BUY";
      const names = [...new Set(list.map((m) => SHORT[m.strategyId] ?? m.strategyId))];
      return { time: toT(list[0].time), position: buy ? "belowBar" : "aboveBar", color: buy ? COLORS.up : COLORS.down, shape: buy ? "arrowUp" : "arrowDown", text: names.join(", ") };
    }).sort((a, b) => (a.time as number) - (b.time as number));
    cs.setMarkers(ms);
    for (const lv of levels) cs.createPriceLine({ price: lv.price, color: lv.color, lineWidth: 1, lineStyle: lv.dashed ? 2 : 0, axisLabelVisible: true, title: lv.title });
    lines.forEach((l) => addLine(chart, candles, l, l.width ?? 2, l.dashed));
    const vol = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 }, borderVisible: false });
    vol.setData(candles.map((c) => ({ time: toT(c.time), value: c.volume, color: c.close >= c.open ? "rgba(45,184,157,0.3)" : "rgba(229,87,79,0.3)" })));
  }, [candles, lines, height, markers, levels]);
  if (!candles.length) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No candles yet.</div>;
  return <div ref={ref} className="w-full" style={{ height }} />;
}

/** A small panel under the price chart: MACD, RSI, ADX or ATR, with optional level lines. */
export function PaneChart({ candles, panes, levels = [], height = 130 }: { candles: Candle[]; panes: Pane[]; levels?: number[]; height?: number }) {
  const ref = useChart(height, (chart) => {
    panes.forEach((p) => {
      if (p.kind === "hist") {
        const h = chart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
        h.setData(candles.flatMap((c, i) => (p.values[i] == null ? [] : [{ time: toT(c.time), value: p.values[i] as number, color: (p.values[i] as number) >= 0 ? "rgba(45,184,157,0.55)" : "rgba(229,87,79,0.55)" }])));
      } else addLine(chart, candles, p, 1);
    });
    levels.forEach((lv) => addLine(chart, candles, { name: `level ${lv}`, color: COLORS.grey, values: candles.map(() => lv) }, 1, true));
  }, [candles, panes, levels, height]);
  if (!candles.length) return null;
  return <div ref={ref} className="w-full" style={{ height }} />;
}
