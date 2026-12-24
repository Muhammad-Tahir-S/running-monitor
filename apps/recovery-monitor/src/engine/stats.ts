// Deterministic statistics helpers (no external dependencies).

/** cyrb53 string hash -> 53-bit integer; used for seeds and fingerprints. */
export function hashString(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Incremental hash for fingerprints over many values. */
export class Hasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x01000193;
  addNumber(x: number) {
    // quantise to 1e-6 so float formatting does not matter
    const v = Number.isFinite(x) ? Math.round(x * 1e6) : 0;
    const lo = v >>> 0, hi = Math.floor(v / 4294967296) >>> 0;
    this.h1 = Math.imul(this.h1 ^ lo, 16777619) >>> 0;
    this.h2 = Math.imul(this.h2 ^ hi ^ this.h1, 2246822519) >>> 0;
  }
  addString(s: string) {
    this.addNumber(hashString(s));
  }
  digest(): string {
    return this.h1.toString(16).padStart(8, '0') + this.h2.toString(16).padStart(8, '0');
  }
}

/** Two fingerprints at once: the full one, and one without the step counts (the pre-round-4 fingerprint, which keys
 * dismissals saved by older builds; round 5). Set `stepRecord` while hashing a step-count record. */
export class TeeHasher {
  private a = new Hasher();
  private b = new Hasher();
  stepRecord = false;
  addNumber(x: number) {
    this.a.addNumber(x);
    if (!this.stepRecord) this.b.addNumber(x);
  }
  addString(s: string) {
    this.addNumber(hashString(s));
  }
  digest(): string {
    return this.a.digest();
  }
  digestNoSteps(): string {
    return this.b.digest();
  }
}

/** mulberry32 seeded PRNG in [0,1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function finite(xs: number[]): number[] {
  return xs.filter((x) => Number.isFinite(x));
}

export function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function mean(xs: number[]): number {
  const f = finite(xs);
  return f.length ? sum(f) / f.length : NaN;
}

export function sd(xs: number[]): number {
  const f = finite(xs);
  if (f.length < 2) return NaN;
  const m = sum(f) / f.length;
  let s = 0;
  for (const x of f) s += (x - m) * (x - m);
  return Math.sqrt(s / (f.length - 1));
}

/** Quantile, linear interpolation (R type 7). */
export function quantile(xs: number[], q: number): number {
  const f = finite(xs).sort((a, b) => a - b);
  if (!f.length) return NaN;
  const pos = (f.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return f[lo] + (f[hi] - f[lo]) * (pos - lo);
}

export function median(xs: number[]): number {
  return quantile(xs, 0.5);
}

/** Percentile bootstrap CI of the mean, resampling items with replacement. */
export function bootstrapMeanCI(xs: number[], reps: number, seed: number, alpha = 0.05): [number, number] {
  const f = finite(xs);
  if (f.length < 2) return [NaN, NaN];
  const r = rng(seed);
  const means = new Array<number>(reps);
  for (let b = 0; b < reps; b++) {
    let s = 0;
    for (let i = 0; i < f.length; i++) s += f[Math.floor(r() * f.length)];
    means[b] = s / f.length;
  }
  return [quantile(means, alpha / 2), quantile(means, 1 - alpha / 2)];
}

/** Ordinary least squares with optional Newey-West (HAC) standard errors.
 *  X is row-major (n rows, p cols). Returns beta, se, residuals. Rows must be in time order for HAC. */
export function ols(X: number[][], y: number[], hacLag = 0): { beta: number[]; se: number[]; resid: number[]; V: number[][]; ok: boolean } {
  const n = X.length;
  const p = n ? X[0].length : 0;
  if (n <= p || p === 0) return { beta: [], se: [], resid: [], V: [], ok: false };
  const XtX: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const xi = X[i];
    for (let a = 0; a < p; a++) {
      const xa = xi[a];
      if (xa === 0) continue;
      Xty[a] += xa * y[i];
      for (let b = a; b < p; b++) XtX[a][b] += xa * xi[b];
    }
  }
  for (let a = 0; a < p; a++) for (let b = 0; b < a; b++) XtX[a][b] = XtX[b][a];
  const inv = invertSPD(XtX);
  if (!inv) return { beta: [], se: [], resid: [], V: [], ok: false };
  const beta = inv.map((row) => row.reduce((s, v, j) => s + v * Xty[j], 0));
  const resid = X.map((xi, i) => y[i] - xi.reduce((s, v, j) => s + v * beta[j], 0));
  // meat of the sandwich
  const S: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
  const addOuter = (u: number[], v: number[], w: number) => {
    for (let a = 0; a < p; a++) {
      if (u[a] === 0) continue;
      for (let b = 0; b < p; b++) S[a][b] += w * u[a] * v[b];
    }
  };
  const g = X.map((xi, i) => xi.map((v) => v * resid[i]));
  for (let i = 0; i < n; i++) addOuter(g[i], g[i], 1);
  for (let l = 1; l <= hacLag; l++) {
    const w = 1 - l / (hacLag + 1);
    for (let i = l; i < n; i++) {
      addOuter(g[i], g[i - l], w);
      addOuter(g[i - l], g[i], w);
    }
  }
  const V = matMul(matMul(inv, S), inv);
  const se = V.map((row, a) => Math.sqrt(Math.max(row[a], 0)));
  return { beta, se, resid, V, ok: true };
}

/** Weighted least squares: rows scaled by √w, then OLS (with the same HAC option). Residuals are on the scaled rows. */
export function wls(X: number[][], y: number[], w: number[], hacLag = 0) {
  const r = w.map((x) => Math.sqrt(Math.max(0, x)));
  return ols(X.map((row, i) => row.map((v) => v * r[i])), y.map((v, i) => v * r[i]), hacLag);
}

/** Kish effective sample size (Σw)² / Σw². */
export function kishN(w: number[]): number {
  let s = 0, s2 = 0;
  for (const x of w) {
    s += x;
    s2 += x * x;
  }
  return s2 > 0 ? (s * s) / s2 : 0;
}

export function weightedMean(xs: number[], w: number[]): number {
  let s = 0, sw = 0;
  for (let i = 0; i < xs.length; i++)
    if (Number.isFinite(xs[i]) && w[i] > 0) {
      s += w[i] * xs[i];
      sw += w[i];
    }
  return sw > 0 ? s / sw : NaN;
}

/** Percentile bootstrap CI of a weighted mean: resample items (with their weights), take the weighted mean. */
export function bootstrapWeightedMeanCI(xs: number[], w: number[], reps: number, seed: number, alpha = 0.05): [number, number] {
  const idx = xs.map((_, i) => i).filter((i) => Number.isFinite(xs[i]) && w[i] > 0);
  if (idx.length < 2) return [NaN, NaN];
  const r = rng(seed);
  const means = new Array<number>(reps);
  for (let b = 0; b < reps; b++) {
    let s = 0, sw = 0;
    for (let i = 0; i < idx.length; i++) {
      const j = idx[Math.floor(r() * idx.length)];
      s += w[j] * xs[j];
      sw += w[j];
    }
    means[b] = s / sw;
  }
  return [quantile(means, alpha / 2), quantile(means, 1 - alpha / 2)];
}

/**
 * Moving-block bootstrap CI of a difference of two statistics computed on two periods. Each period is a list of
 * days (in order) with values; blocks of `block` consecutive days are drawn with replacement within each period,
 * independently, until the period's length is reached. `stat` maps a resampled period to a number.
 */
export function blockBootstrapDiff<T>(a: T[], b: T[], stat: (xs: T[]) => number, block: number, reps: number, seed: number, alpha = 0.05): { diff: number; lo: number; hi: number } {
  const diff = stat(b) - stat(a);
  if (a.length < block || b.length < block) return { diff, lo: NaN, hi: NaN };
  const r = rng(seed);
  const draw = (xs: T[]) => {
    const out: T[] = [];
    const starts = xs.length - block + 1;
    while (out.length < xs.length) {
      const s0 = Math.floor(r() * starts);
      for (let i = 0; i < block && out.length < xs.length; i++) out.push(xs[s0 + i]);
    }
    return out;
  };
  const ds: number[] = [];
  for (let k = 0; k < reps; k++) {
    const d = stat(draw(b)) - stat(draw(a));
    if (Number.isFinite(d)) ds.push(d);
  }
  if (ds.length < reps / 2) return { diff, lo: NaN, hi: NaN };
  return { diff, lo: quantile(ds, alpha / 2), hi: quantile(ds, 1 - alpha / 2) };
}

function matMul(A: number[][], B: number[][]): number[][] {
  const n = A.length, m = B[0].length, k = B.length;
  const C: number[][] = Array.from({ length: n }, () => new Array(m).fill(0));
  for (let i = 0; i < n; i++)
    for (let t = 0; t < k; t++) {
      const a = A[i][t];
      if (a === 0) continue;
      for (let j = 0; j < m; j++) C[i][j] += a * B[t][j];
    }
  return C;
}

/** Inverse of a symmetric positive (semi)definite matrix via Gauss-Jordan with ridge fallback. */
function invertSPD(M: number[][]): number[][] | null {
  const n = M.length;
  // relative tolerance: a pivot this small compared with the largest diagonal entry means the
  // design is (near-)collinear and the coefficients are not identifiable
  const tol = 1e-9 * Math.max(1e-300, ...M.map((r, i) => Math.abs(r[i])));
  const A = M.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < tol) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    const d = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((r) => r.slice(n));
}

export function round(x: number, d = 2): number {
  if (!Number.isFinite(x)) return NaN;
  const f = 10 ** d;
  return Math.round(x * f) / f;
}

/** (XᵀX)⁻¹ of a design matrix, null when singular. */
export function xtxInverse(X: number[][]): number[][] | null {
  const p = X.length ? X[0].length : 0;
  if (!p) return null;
  const XtX: number[][] = Array.from({ length: p }, () => new Array(p).fill(0));
  for (const xi of X) for (let a = 0; a < p; a++) for (let b = 0; b < p; b++) XtX[a][b] += xi[a] * xi[b];
  return invertSPD(XtX);
}

function lgamma(x: number): number {
  // Lanczos approximation (g = 7, n = 9)
  const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1;
  let a = g[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += g[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Regularised incomplete beta I_x(a, b) (continued fraction, Numerical Recipes). */
function incBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (xx: number, aa: number, bb: number) => {
    const tiny = 1e-300;
    let c = 1, d = 1 - ((aa + bb) * xx) / (aa + 1);
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 200; m++) {
      const m2 = 2 * m;
      let an = (m * (bb - m) * xx) / ((aa + m2 - 1) * (aa + m2));
      d = 1 + an * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + an / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      h *= d * c;
      an = (-(aa + m) * (aa + bb + m) * xx) / ((aa + m2) * (aa + m2 + 1));
      d = 1 + an * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + an / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-12) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (bt * cf(x, a, b)) / a : 1 - (bt * cf(1 - x, b, a)) / b;
}

/** Student-t CDF with `df` degrees of freedom. */
export function tCdf(t: number, df: number): number {
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
  const x = df / (df + t * t);
  const tail = 0.5 * incBeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const cc = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((cc[0] * q + cc[1]) * q + cc[2]) * q + cc[3]) * q + cc[4]) * q + cc[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -normInv(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Student-t quantile: the t with tCdf(t, df) = p (bisection; df may be fractional, e.g. an effective n − 1). */
export function tInv(p: number, df: number): number {
  if (!(df > 0) || !(p > 0 && p < 1)) return NaN;
  if (p < 0.5) return -tInv(1 - p, df);
  let lo = 0, hi = 1;
  while (tCdf(hi, df) < p && hi < 1e6) hi *= 2;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A t statistic with `df` degrees of freedom as the normal z with the same tail probability (so a z line means
 * the same false-alarm rate whatever the sample size). */
export const tToZ = (t: number, df: number) => (df > 0 ? Math.max(-8, Math.min(8, normInv(tCdf(t, df)))) : NaN);
