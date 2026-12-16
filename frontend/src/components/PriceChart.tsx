import { useEffect, useRef, useState } from "react";
import { ColorType, createChart, type IChartApi, type LogicalRange, type MouseEventParams, type SeriesMarker, type Time, type UTCTimestamp } from "lightweight-charts";
import type { Candle, ChartMarker } from "../types";
import { SHORT } from "../lib/strategies";
import { Icon } from "./Icon";

/** Daily candles: show each bar on its IST date. */
const IST = 19_800;
const toT = (ms: number) => (Math.floor(ms / 1000) + IST) as UTCTimestamp;
/** The IST date of a candle, "2026-03-02". */
export const candleDate = (ms: number) => new Date(ms + IST * 1000).toISOString().slice(0, 10);

export const COLORS = { up: "#2DB89D", down: "#E5574F", gold: "#F2B84B", blue: "#6E9BF5", violet: "#B49CF5", cyan: "#4FC3D9", grey: "#5E6F8C", pale: "#C7D2E3", grid: "#1A2943", text: "#8B9BB4" };

export interface Line { name: string; color: string; values: (number | null)[]; width?: 1 | 2; dashed?: boolean }
export interface Pane { name: string; color: string; values: (number | null)[]; kind?: "line" | "hist" }
export interface PriceLevel { price: number; color: string; title: string; dashed?: boolean }
/** A buy or sell drawn on the chart: an arrow under (buy) or over (sell) the candle, with a label. */
export interface TradeMark { time: number; side: "buy" | "sell"; text: string; strong?: boolean }
/** Candle indexes to show: the chart zooms to this range. */
export interface Focus { from: number; to: number }

// stable empty defaults: a new [] on every render would rebuild the chart each time
const NO_MARKERS: ChartMarker[] = [];
const NO_MARKS: TradeMark[] = [];
const NO_LEVELS: PriceLevel[] = [];
const NO_PANE_LEVELS: number[] = [];

function useChart(height: number, draw: (chart: IChartApi) => void, deps: unknown[], after?: (chart: IChartApi) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      width: el.clientWidth, height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: COLORS.text, fontSize: 11, fontFamily: "Archivo, system-ui, sans-serif" },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: "#22334F" },
      timeScale: { borderColor: "#22334F", timeVisible: false, rightOffset: 4, minBarSpacing: 0.5 },
      crosshair: { mode: 1 },
      // drag sideways to move, pinch or scroll to zoom; an up-and-down swipe still scrolls the page
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true },
      kineticScroll: { touch: true, mouse: false },
    });
    chartRef.current = chart;
    draw(chart);
    chart.timeScale().fitContent();
    after?.(chart);
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => { ro.disconnect(); chartRef.current = null; chart.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { ref, chartRef };
}

function addLine(chart: IChartApi, candles: Candle[], l: Line | Pane, width: 1 | 2 = 2, dashed = false) {
  const s = chart.addLineSeries({ color: l.color, lineWidth: width, lineStyle: dashed ? 2 : 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  s.setData(candles.flatMap((c, i) => (l.values[i] == null ? [] : [{ time: toT(c.time), value: l.values[i] as number }])));
}

/** Shows candles from..to (indexes), with a little room on each side. */
function zoomTo(chart: IChartApi, f: Focus) {
  const pad = Math.max(3, Math.round((f.to - f.from) * 0.15));
  chart.timeScale().setVisibleLogicalRange({ from: f.from - pad, to: f.to + pad });
}

const fmtPx = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Candles with overlay lines, volume, buy and sell arrows and level lines, plus zoom and move buttons.
 * Strategy markers sit under the candle (buys, green) or over it (exits, red), labelled with the strategy's
 * short name; trade marks carry their own label. Touch a candle to read its prices.
 */
export function PriceChart({ candles, lines, markers = NO_MARKERS, tradeMarks = NO_MARKS, levels = NO_LEVELS, height = 420, focus = null, controls = true, onRange }: {
  candles: Candle[]; lines: Line[]; markers?: ChartMarker[]; tradeMarks?: TradeMark[]; levels?: PriceLevel[]; height?: number; focus?: Focus | null; controls?: boolean;
  /** Called when the visible candles change (zoom or move), to keep panels underneath in step. */
  onRange?: (r: LogicalRange | null) => void;
}) {
  const rangeCb = useRef(onRange);
  rangeCb.current = onRange;
  const [hover, setHover] = useState<Candle | null>(null);
  const byTime = useRef(new Map<number, Candle>());
  const { ref, chartRef } = useChart(height, (chart) => {
    byTime.current = new Map(candles.map((c) => [toT(c.time) as number, c]));
    const cs = chart.addCandlestickSeries({ upColor: COLORS.up, downColor: COLORS.down, borderVisible: false, wickUpColor: COLORS.up, wickDownColor: COLORS.down });
    cs.setData(candles.map((c) => ({ time: toT(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));
    const group = new Map<string, ChartMarker[]>();
    for (const m of markers) { const k = `${m.time}|${m.action}`; group.set(k, [...(group.get(k) ?? []), m]); }
    const ms: SeriesMarker<Time>[] = [...group.values()].map((list): SeriesMarker<Time> => {
      const buy = list[0].action === "BUY";
      const names = [...new Set(list.map((m) => SHORT[m.strategyId] ?? m.strategyId))];
      return { time: toT(list[0].time), position: buy ? "belowBar" : "aboveBar", color: buy ? COLORS.up : COLORS.down, shape: buy ? "arrowUp" : "arrowDown", text: names.join(", ") };
    });
    for (const t of tradeMarks) {
      const buy = t.side === "buy";
      ms.push({ time: toT(t.time), position: buy ? "belowBar" : "aboveBar", color: buy ? COLORS.up : COLORS.down, shape: buy ? "arrowUp" : "arrowDown", text: t.text, size: t.strong ? 2 : 1 });
    }
    ms.sort((a, b) => (a.time as number) - (b.time as number));
    cs.setMarkers(ms);
    for (const lv of levels) cs.createPriceLine({ price: lv.price, color: lv.color, lineWidth: lv.dashed ? 1 : 2, lineStyle: lv.dashed ? 2 : 0, axisLabelVisible: true, title: lv.title });
    lines.forEach((l) => addLine(chart, candles, l, l.width ?? 2, l.dashed));
    const vol = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 }, borderVisible: false });
    vol.setData(candles.map((c) => ({ time: toT(c.time), value: c.volume, color: c.close >= c.open ? "rgba(45,184,157,0.3)" : "rgba(229,87,79,0.3)" })));
    chart.subscribeCrosshairMove((p: MouseEventParams) => setHover(p.time != null ? byTime.current.get(p.time as number) ?? null : null));
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => rangeCb.current?.(r));
  }, [candles, lines, height, markers, tradeMarks, levels], (chart) => { if (focus) zoomTo(chart, focus); });

  // a new focus on the same chart (another trade): zoom without rebuilding
  useEffect(() => { if (focus && chartRef.current) zoomTo(chartRef.current, focus); }, [focus, chartRef]);

  if (!candles.length) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No candles yet.</div>;
  const zoom = (k: number) => {
    const ts = chartRef.current?.timeScale(); const r = ts?.getVisibleLogicalRange();
    if (!ts || !r) return;
    const mid = (r.from + r.to) / 2, half = Math.max(6, ((r.to - r.from) * k) / 2);
    ts.setVisibleLogicalRange({ from: mid - half, to: mid + half });
  };
  const move = (k: number) => {
    const ts = chartRef.current?.timeScale(); const r = ts?.getVisibleLogicalRange();
    if (!ts || !r) return;
    const step = (r.to - r.from) * k;
    ts.setVisibleLogicalRange({ from: r.from + step, to: r.to + step });
  };
  const last = candles[candles.length - 1];
  const c = hover ?? last;
  const chg = ((c.close - c.open) / c.open) * 100;
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <p className="tnum text-[11px] text-muted" aria-live="off">
          <span className="text-fg">{new Date(`${candleDate(c.time)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</span> O {fmtPx(c.open)} H {fmtPx(c.high)} L {fmtPx(c.low)} C <span className={c.close >= c.open ? "text-up" : "text-down"}>{fmtPx(c.close)} ({chg >= 0 ? "+" : "−"}{Math.abs(chg).toFixed(2)}%)</span>
        </p>
        {controls && (
          <div className="flex items-center gap-1" role="group" aria-label="Chart zoom">
            {([["minus", "Zoom out", () => zoom(1.6)], ["plus", "Zoom in", () => zoom(1 / 1.6)], ["left", "Move left", () => move(-0.4)], ["right", "Move right", () => move(0.4)], ["fit", "Show all", () => chartRef.current?.timeScale().fitContent()]] as const).map(([icon, label, fn]) => (
              <button key={label} type="button" onClick={fn} aria-label={label} title={label}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-ink text-muted hover:border-gold/50 hover:text-fg active:bg-raised">
                <Icon name={icon} size={16} />
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={ref} className="w-full touch-pan-y" style={{ height }} />
    </div>
  );
}

/** A small panel under the price chart: MACD, RSI, ADX or ATR, with optional level lines. */
export function PaneChart({ candles, panes, levels = NO_PANE_LEVELS, height = 130, range = null }: { candles: Candle[]; panes: Pane[]; levels?: number[]; height?: number; range?: LogicalRange | null }) {
  const { ref, chartRef } = useChart(height, (chart) => {
    panes.forEach((p) => {
      if (p.kind === "hist") {
        const h = chart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
        h.setData(candles.flatMap((c, i) => (p.values[i] == null ? [] : [{ time: toT(c.time), value: p.values[i] as number, color: (p.values[i] as number) >= 0 ? "rgba(45,184,157,0.55)" : "rgba(229,87,79,0.55)" }])));
      } else addLine(chart, candles, p, 1);
    });
    levels.forEach((lv) => addLine(chart, candles, { name: `level ${lv}`, color: COLORS.grey, values: candles.map(() => lv) }, 1, true));
  }, [candles, panes, levels, height], (chart) => { if (range) chart.timeScale().setVisibleLogicalRange(range); });
  // follow the price chart's zoom (same candles, so the same indexes)
  useEffect(() => { if (range && chartRef.current) chartRef.current.timeScale().setVisibleLogicalRange(range); }, [range, chartRef]);
  if (!candles.length) return null;
  return <div ref={ref} className="w-full" style={{ height }} />;
}
