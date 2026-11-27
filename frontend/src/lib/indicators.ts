import type { Candle } from "../types";

/** Exponential moving average. Returns null until the first `period` values exist. */
export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  const k = 2 / (period + 1);
  let prev: number | null = null;
  values.forEach((v, i) => {
    if (i < period - 1) { out.push(null); return; }
    if (prev === null) {
      const seed = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period;
      prev = seed;
    } else {
      prev = v * k + prev * (1 - k);
    }
    out.push(prev);
  });
  return out;
}

export function sma(values: number[], period: number): (number | null)[] {
  return values.map((_, i) => (i < period - 1 ? null : values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period));
}

/** Bollinger bands: middle = SMA, upper/lower = middle ± k standard deviations. */
export function bollinger(values: number[], period = 20, k = 2) {
  const mid = sma(values, period);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  values.forEach((_, i) => {
    const m = mid[i];
    if (m === null) { upper.push(null); lower.push(null); return; }
    const slice = values.slice(i - period + 1, i + 1);
    const sd = Math.sqrt(slice.reduce((a, b) => a + (b - m) ** 2, 0) / period);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  });
  return { mid, upper, lower };
}

/** Wilder's RSI. */
export function rsi(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** MACD line, signal line and histogram. */
export function macd(values: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(values, fast), s = ema(values, slow);
  const line = values.map((_, i) => (f[i] === null || s[i] === null ? null : (f[i] as number) - (s[i] as number)));
  const idx = line.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0);
  const sig: (number | null)[] = values.map(() => null);
  if (idx.length > signal) {
    const compact = idx.map((i) => line[i] as number);
    const sigCompact = ema(compact, signal);
    idx.forEach((i, j) => { sig[i] = sigCompact[j]; });
  }
  const hist = line.map((v, i) => (v === null || sig[i] === null ? null : v - (sig[i] as number)));
  return { line, signal: sig, hist };
}

/** Converts candles to the chart's {time, value} shape for a line. */
export function lineData(cs: Candle[], values: (number | null)[]) {
  return cs.map((c, i) => (values[i] === null || values[i] === undefined ? null : { time: Math.floor(c.time / 1000) as never, value: values[i] as number })).filter(Boolean) as { time: never; value: number }[];
}
