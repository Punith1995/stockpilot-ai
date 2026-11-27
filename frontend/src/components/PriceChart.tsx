import { useEffect, useRef } from "react";
import { ColorType, createChart, type UTCTimestamp } from "lightweight-charts";
import type { Candle } from "../types";
import { bollinger, ema } from "../lib/indicators";

const IST_SHIFT = 19_800; // shows the chart's time axis in IST wall-clock time
const toSec = (ms: number) => (Math.floor(ms / 1000) + IST_SHIFT) as UTCTimestamp;

/** Candlesticks with optional EMA and Bollinger overlays, and volume at the bottom. */
export function PriceChart({ candles, emas, bands, height = 380 }: { candles: Candle[]; emas: number[]; bands: boolean; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || candles.length === 0) return;
    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8b96ab", fontSize: 11 },
      grid: { vertLines: { color: "#152036" }, horzLines: { color: "#152036" } },
      rightPriceScale: { borderColor: "#1c2740" },
      timeScale: { borderColor: "#1c2740", timeVisible: true, secondsVisible: false },
      crosshair: { mode: 1 },
    });
    const candle = chart.addCandlestickSeries({ upColor: "#22c58b", downColor: "#ef4a5c", borderVisible: false, wickUpColor: "#22c58b", wickDownColor: "#ef4a5c" });
    candle.setData(candles.map((c) => ({ time: toSec(c.time), open: c.open, high: c.high, low: c.low, close: c.close })));

    const colors = ["#f5b942", "#3b6cf5", "#b9a6ff"];
    const closes = candles.map((c) => c.close);
    emas.forEach((period, i) => {
      const values = ema(closes, period);
      const line = chart.addLineSeries({ color: colors[i % colors.length], lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
      line.setData(candles.map((c, j) => (values[j] === null ? null : { time: toSec(c.time), value: values[j] as number })).filter((p): p is { time: UTCTimestamp; value: number } => p !== null));
    });
    if (bands) {
      const b = bollinger(closes, 20, 2);
      (["upper", "lower"] as const).forEach((k) => {
        const line = chart.addLineSeries({ color: "#4f7cff", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
        line.setData(candles.map((c, j) => (b[k][j] === null ? null : { time: toSec(c.time), value: b[k][j] as number })).filter((p): p is { time: UTCTimestamp; value: number } => p !== null));
      });
    }

    const volume = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, borderVisible: false });
    volume.setData(candles.map((c) => ({ time: toSec(c.time), value: c.volume, color: c.close >= c.open ? "rgba(34,197,139,0.35)" : "rgba(239,74,92,0.35)" })));

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); };
  }, [candles, emas, bands, height]);

  if (candles.length === 0) return <div className="flex items-center justify-center text-sm text-muted" style={{ height }}>No candles loaded yet.</div>;
  return <div ref={ref} className="w-full" style={{ height }} />;
}
