/**
 * Vectorised indicators for the engine. Each takes whole columns and returns a column of the same
 * length, with NaN where there is not yet enough history. Every value at index i uses only data
 * up to and including i, so the indicators cannot see the future (tested in engine-indicators.test.ts).
 */
type Col = ArrayLike<number>;

const nanArray = (n: number) => new Float64Array(n).fill(NaN);

export function sma(x: Col, n: number): Float64Array {
  const out = nanArray(x.length);
  let sum = 0, bad = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (Number.isFinite(v)) sum += v; else bad++;
    if (i >= n) {
      const old = x[i - n];
      if (Number.isFinite(old)) sum -= old; else bad--;
    }
    if (i >= n - 1 && bad === 0) out[i] = sum / n;
  }
  return out;
}

/** EMA seeded with the simple average of the first n values. */
export function ema(x: Col, n: number): Float64Array {
  const out = nanArray(x.length);
  const k = 2 / (n + 1);
  let prev = NaN, sum = 0, count = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (!Number.isFinite(v)) { prev = NaN; sum = 0; count = 0; continue; }
    if (Number.isNaN(prev)) {
      sum += v; count++;
      if (count === n) { prev = sum / n; out[i] = prev; }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder's RSI. */
export function rsi(x: Col, n: number): Float64Array {
  const out = nanArray(x.length);
  let gain = 0, loss = 0;
  for (let i = 1; i < x.length; i++) {
    const ch = x[i] - x[i - 1];
    const g = Math.max(ch, 0), l = Math.max(-ch, 0);
    if (i <= n) {
      gain += g; loss += l;
      if (i === n) { gain /= n; loss /= n; out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss); }
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
  }
  return out;
}

export function trueRange(h: Col, l: Col, c: Col): Float64Array {
  const out = new Float64Array(h.length);
  for (let i = 0; i < h.length; i++) {
    out[i] = i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  return out;
}

/** Wilder's ATR: first value is the average of the first n true ranges. */
export function atr(h: Col, l: Col, c: Col, n: number): Float64Array {
  const tr = trueRange(h, l, c);
  const out = nanArray(h.length);
  let prev = NaN, sum = 0;
  for (let i = 0; i < tr.length; i++) {
    if (i < n) { sum += tr[i]; if (i === n - 1) { prev = sum / n; out[i] = prev; } continue; }
    prev = (prev * (n - 1) + tr[i]) / n;
    out[i] = prev;
  }
  return out;
}

/** Wilder's ADX with +DI and -DI. */
export function adx(h: Col, l: Col, c: Col, n: number): { adx: Float64Array; plusDI: Float64Array; minusDI: Float64Array } {
  const len = h.length;
  const adxOut = nanArray(len), pdiOut = nanArray(len), mdiOut = nanArray(len);
  const tr = trueRange(h, l, c);
  let trS = 0, pS = 0, mS = 0, dxSum = 0, adxPrev = NaN;
  for (let i = 1; i < len; i++) {
    const up = h[i] - h[i - 1], down = l[i - 1] - l[i];
    const pdm = up > down && up > 0 ? up : 0;
    const mdm = down > up && down > 0 ? down : 0;
    if (i <= n) {
      trS += tr[i]; pS += pdm; mS += mdm;
      if (i < n) continue;
    } else {
      trS = trS - trS / n + tr[i];
      pS = pS - pS / n + pdm;
      mS = mS - mS / n + mdm;
    }
    const pdi = trS === 0 ? 0 : (100 * pS) / trS;
    const mdi = trS === 0 ? 0 : (100 * mS) / trS;
    pdiOut[i] = pdi; mdiOut[i] = mdi;
    const dx = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
    if (i < 2 * n - 1) { dxSum += dx; continue; }
    if (i === 2 * n - 1) { dxSum += dx; adxPrev = dxSum / n; }
    else adxPrev = (adxPrev * (n - 1) + dx) / n;
    adxOut[i] = adxPrev;
  }
  return { adx: adxOut, plusDI: pdiOut, minusDI: mdiOut };
}

export function macd(x: Col, fast = 12, slow = 26, signal = 9): { line: Float64Array; signal: Float64Array; hist: Float64Array } {
  const ef = ema(x, fast), es = ema(x, slow);
  const line = nanArray(x.length);
  for (let i = 0; i < x.length; i++) if (Number.isFinite(ef[i]) && Number.isFinite(es[i])) line[i] = ef[i] - es[i];
  const sig = ema(line, signal);
  const hist = nanArray(x.length);
  for (let i = 0; i < x.length; i++) if (Number.isFinite(sig[i])) hist[i] = line[i] - sig[i];
  return { line, signal: sig, hist };
}

/** Highest value over the last n bars. With includeCurrent false the window is the n bars before i. */
export function rollingMax(x: Col, n: number, includeCurrent = true): Float64Array {
  const out = nanArray(x.length);
  const shift = includeCurrent ? 0 : 1;
  for (let i = n - 1 + shift; i < x.length; i++) {
    let m = -Infinity;
    for (let j = i - n + 1 - shift; j <= i - shift; j++) if (x[j] > m) m = x[j];
    out[i] = m;
  }
  return out;
}

export function rollingMin(x: Col, n: number, includeCurrent = true): Float64Array {
  const out = nanArray(x.length);
  const shift = includeCurrent ? 0 : 1;
  for (let i = n - 1 + shift; i < x.length; i++) {
    let m = Infinity;
    for (let j = i - n + 1 - shift; j <= i - shift; j++) if (x[j] < m) m = x[j];
    out[i] = m;
  }
  return out;
}

/** Average of the n values before i (today excluded), e.g. average volume to compare today's volume against. */
export function avgPrior(x: Col, n: number): Float64Array {
  const s = sma(x, n);
  const out = nanArray(x.length);
  for (let i = 1; i < x.length; i++) out[i] = s[i - 1];
  return out;
}

/** Standard deviation of daily log returns over n bars (not annualised). */
export function rollingVol(c: Col, n: number): Float64Array {
  const out = nanArray(c.length);
  const r = new Float64Array(c.length).fill(NaN);
  for (let i = 1; i < c.length; i++) r[i] = Math.log(c[i] / c[i - 1]);
  for (let i = n; i < c.length; i++) {
    let mean = 0;
    for (let j = i - n + 1; j <= i; j++) mean += r[j];
    mean /= n;
    let ss = 0;
    for (let j = i - n + 1; j <= i; j++) ss += (r[j] - mean) ** 2;
    out[i] = Math.sqrt(ss / (n - 1));
  }
  return out;
}

/** Return over n bars: c[i] / c[i − n] − 1. */
export function roc(c: Col, n: number): Float64Array {
  const out = nanArray(c.length);
  for (let i = n; i < c.length; i++) out[i] = c[i] / c[i - n] - 1;
  return out;
}

/** 52-week (252-bar) high and low, including today. */
export const high52 = (h: Col) => rollingMax(h, 252);
export const low52 = (l: Col) => rollingMin(l, 252);

/**
 * Percentile rank (0 to 100) of each value among the given values; NaN stays NaN.
 * The highest value gets 100, the lowest 0. Ties share the lower rank.
 */
export function percentileRanks(values: number[]): number[] {
  const valid = values.map((v, i) => ({ v, i })).filter((x) => Number.isFinite(x.v)).sort((a, b) => a.v - b.v);
  const out = values.map(() => NaN);
  const n = valid.length;
  for (let k = 0; k < n; k++) {
    let first = k;
    while (first > 0 && valid[first - 1].v === valid[k].v) first--;
    out[valid[k].i] = n === 1 ? 100 : (first / (n - 1)) * 100;
  }
  return out;
}

/** IBD-style relative-strength score: 40% last quarter return plus 20% each of the 6, 9 and 12 month returns. */
export function rsScore(c: Col): Float64Array {
  const r63 = roc(c, 63), r126 = roc(c, 126), r189 = roc(c, 189), r252 = roc(c, 252);
  const out = nanArray(c.length);
  for (let i = 0; i < c.length; i++) out[i] = 0.4 * r63[i] + 0.2 * r126[i] + 0.2 * r189[i] + 0.2 * r252[i];
  return out;
}

export const crossedAbove = (a: Col, b: Col, i: number): boolean =>
  i >= 1 && a[i - 1] <= b[i - 1] && a[i] > b[i];
export const crossedBelow = (a: Col, b: Col, i: number): boolean =>
  i >= 1 && a[i - 1] >= b[i - 1] && a[i] < b[i];

/**
 * Supertrend (ATR `n`, band multiplier `mult`). dir: 1 bullish, −1 bearish, NaN during warm-up.
 * line: the trailing band (lower band when bullish, upper band when bearish).
 */
export function supertrend(h: Col, l: Col, c: Col, n = 10, mult = 3): { dir: Float64Array; line: Float64Array } {
  const a = atr(h, l, c, n);
  const len = c.length;
  const dir = nanArray(len), line = nanArray(len);
  let up = NaN, lo = NaN, prevClose = NaN, d = 1;
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(a[i])) continue;
    const mid = (h[i] + l[i]) / 2;
    const u = mid + mult * a[i], lw = mid - mult * a[i];
    up = Number.isNaN(up) || u < up || prevClose > up ? u : up;
    lo = Number.isNaN(lo) || lw > lo || prevClose < lo ? lw : lo;
    if (d === -1 && c[i] > up) d = 1;
    else if (d === 1 && c[i] < lo) d = -1;
    dir[i] = d;
    line[i] = d === 1 ? lo : up;
    prevClose = c[i];
  }
  return { dir, line };
}
