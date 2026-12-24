// Marker evaluation on continuous load (METHOD §6–§7): recency-weighted baselines, a rolling normal range, marker
// qualification on all history plus a time split, recency-weighted response estimates with a change check, and
// response curves per personal load band.
import type { Config } from './config';
import type { DlCoef, MarkerDef, MarkerEval, Session, Tier, Trajectory } from './types';
import { blockBootstrapDiff, bootstrapMeanCI, hashString, kishN, mean, ols, quantile, rng, sd, weightedMean, wls } from './stats';
import { isHighBand, type Band } from './load';
import { DEMANDING } from './sessions';
import type { EasyRunResult } from './easyrun';

export type Panel = Map<number, Record<string, number>>;
export const BANDS = ['low', 'mid', 'high', 'very-high', 'rest'] as const;
const RANK: Record<string, number> = { 'hard+long': 4, hard: 3, long: 2, easy: 1 };

export interface EvalContext {
  panel: Panel;
  excluded: Set<number>;
  firstDay: number;
  lastDay: number;
  bands: Map<number, Band>; // effective band of each day's counted load
  loadUnits: Map<number, number>; // the day's counted load in units of its own high-load cut (P67)
  breakDay: number; // latest break at or before asOf (−Infinity when none)
  asOf: number;
  c: Config;
}

export interface Noise {
  sd: number;
  swc: number;
  sd3: number;
  n: number;
  scope: 'window' | 'all-history';
  typical: number;
}

/** One event per day: the most demanding session class of that day (legacy charts and older plan logic). */
export function eventsByDay(sessions: Session[]): Map<number, string> {
  const m = new Map<number, string>();
  for (const s of sessions) {
    if (!(s.cls in RANK) || s.counts === false) continue;
    const cur = m.get(s.day);
    if (!cur || RANK[s.cls] > RANK[cur]) m.set(s.day, s.cls);
  }
  return m;
}

export class MarkerEvaluator {
  private baseCache = new Map<string, number>();
  private noiseCache = new Map<string, Noise>();
  constructor(public ctx: EvalContext) {}

  value(day: number, m: string): number {
    if (this.ctx.excluded.has(day)) return NaN;
    const v = this.ctx.panel.get(day)?.[m];
    return v === undefined ? NaN : v;
  }
  isHigh(day: number): boolean {
    return isHighBand(this.ctx.bands.get(day));
  }
  band(day: number): Band | undefined {
    return this.ctx.bands.get(day);
  }
  /** nights (days) 1–2 after a high-load day are affected; for daily markers days 0–2 */
  affected(day: number, def: MarkerDef): boolean {
    const ks = def.kind === 'daily' ? [0, ...this.ctx.c.recency.baselineExcludeAfterHigh] : this.ctx.c.recency.baselineExcludeAfterHigh;
    return ks.some((k) => this.isHigh(day - k));
  }
  /** clean: no high-load day in the prior noiseCleanAfterHighDays days */
  clean(day: number, def: MarkerDef): boolean {
    const n = this.ctx.c.recency.noiseCleanAfterHighDays;
    for (let k = def.kind === 'daily' ? 0 : 1; k <= (def.kind === 'daily' ? n - 1 : n); k++) if (this.isHigh(day - k)) return false;
    return true;
  }

  /** Exponentially weighted mean of prior unaffected nights (10-day half-life, ≥ 5 nights), NaN while building. */
  baseline(day: number, def: MarkerDef): number {
    const key = `${def.id}|${day}`;
    const hit = this.baseCache.get(key);
    if (hit !== undefined) return hit;
    const r = this.ctx.c.recency;
    let s = 0, sw = 0, n = 0;
    for (let d = day - r.baselineLookbackDays; d < day; d++) {
      if (this.affected(d, def)) continue;
      const v = this.value(d, def.id);
      if (!Number.isFinite(v)) continue;
      const w = 0.5 ** ((day - d) / r.baselineHalfLifeDays);
      s += w * v;
      sw += w;
      n++;
    }
    const b = n >= r.baselineMinNights ? s / sw : NaN;
    this.baseCache.set(key, b);
    return b;
  }

  /** The normal range as of `asOf` (or over all history): deviations on clean nights. */
  noise(def: MarkerDef, asOf: number | 'all'): Noise {
    const key = `${def.id}|${asOf}`;
    const hit = this.noiseCache.get(key);
    if (hit) return hit;
    const r = this.ctx.c.recency;
    const collect = (from: number, to: number) => {
      const devs = new Map<number, number>();
      for (let d = from; d <= to; d++) {
        const v = this.value(d, def.id);
        if (!Number.isFinite(v) || !this.clean(d, def)) continue;
        const b = this.baseline(d, def);
        if (Number.isFinite(b)) devs.set(d, v - b);
      }
      return devs;
    };
    const end = asOf === 'all' ? this.ctx.lastDay : asOf;
    let devs = asOf === 'all' ? collect(this.ctx.firstDay, end) : collect(end - r.noiseWindowDays + 1, end);
    let scope: Noise['scope'] = asOf === 'all' ? 'all-history' : 'window';
    if (asOf !== 'all' && devs.size < r.noiseMinCleanNights) {
      devs = collect(this.ctx.firstDay, end);
      scope = 'all-history';
    }
    // the 3-night statistic built exactly as the status reads it: the window's mean against the baseline before the
    // window (review M9), over windows of three clean nights
    const three: number[] = [];
    for (const d of devs.keys())
      if (devs.has(d - 1) && devs.has(d - 2)) {
        const b = this.baseline(d - 2, def);
        if (Number.isFinite(b)) three.push((this.value(d, def.id) + this.value(d - 1, def.id) + this.value(d - 2, def.id)) / 3 - b);
      }
    const vals: number[] = [];
    for (let d = this.ctx.firstDay; d <= end; d++) {
      const v = this.value(d, def.id);
      if (Number.isFinite(v)) vals.push(v);
    }
    const sdv = sd([...devs.values()]);
    const out: Noise = { sd: sdv, swc: 0.5 * sdv, sd3: sd(three), n: devs.size, scope, typical: mean(vals) };
    this.noiseCache.set(key, out);
    return out;
  }

  /** The baseline an event on day e is measured against: the night after it (nightly) or the day itself (daily). */
  eventBase(e: number, def: MarkerDef): number {
    return this.baseline(def.kind === 'daily' ? e : e + 1, def);
  }
  /** Deviation at night (day) k after event e. */
  devAt(e: number, k: number, def: MarkerDef): number {
    const b = this.eventBase(e, def);
    const v = this.value(e + k + (def.kind === 'daily' ? -1 : 0), def.id);
    return Number.isFinite(b) && Number.isFinite(v) ? v - b : NaN;
  }
  /** The day's own deviation from its baseline (night t for nightly markers, day t for daily ones). */
  devDay(t: number, def: MarkerDef): number {
    const b = this.baseline(t, def);
    const v = this.value(t, def.id);
    return Number.isFinite(b) && Number.isFinite(v) ? v - b : NaN;
  }
  /** Mean deviation over nights 1–2 after event e (days 0–1 for daily markers). */
  dev12(e: number, def: MarkerDef): number {
    return mean([this.devAt(e, 1, def), this.devAt(e, 2, def)].filter(Number.isFinite));
  }

  /** Days of a band (not excluded) in [from, to]. */
  bandDays(pred: (b: Band | undefined) => boolean, from = this.ctx.firstDay, to = this.ctx.lastDay): number[] {
    const out: number[] = [];
    for (let d = from; d <= to; d++) if (!this.ctx.excluded.has(d) && pred(this.band(d))) out.push(d);
    return out;
  }

  /** Response curves per load band, k = kMin..kMax and the pooled nights 1–2 (k = 1.5), with seeded bootstrap CIs. */
  trajectories(def: MarkerDef): Trajectory[] {
    const e = this.ctx.c.evaluation;
    const out: Trajectory[] = [];
    for (const band of BANDS) {
      const days = this.bandDays((b) => b === band);
      for (let k = e.kMin; k <= e.kMax; k++) {
        const xs = days.map((d) => this.devAt(d, k, def)).filter(Number.isFinite);
        const [lo, hi] = bootstrapMeanCI(xs, e.bootstrapReps, hashString(`${def.id}|${band}|${k}`, e.seed));
        out.push({ marker: def.id, cls: band, k, mean: mean(xs), lo, hi, n: xs.length });
      }
      const pooled = days.map((d) => this.dev12(d, def)).filter(Number.isFinite);
      const [plo, phi] = bootstrapMeanCI(pooled, e.bootstrapReps, hashString(`${def.id}|${band}|pooled12`, e.seed));
      out.push({ marker: def.id, cls: band, k: 1.5, mean: mean(pooled), lo: plo, hi: phi, n: pooled.length });
    }
    return out;
  }

  /** Pooled nights 1–2 response for a set of event days, with a bootstrap CI. */
  pooledResponse(def: MarkerDef, days: number[], label: string): { mean: number; lo: number; hi: number; n: number } {
    const e = this.ctx.c.evaluation;
    const xs = [...days].sort((a, b) => a - b).filter((d) => !this.ctx.excluded.has(d)).map((d) => this.dev12(d, def)).filter(Number.isFinite);
    const [lo, hi] = bootstrapMeanCI(xs, e.bootstrapReps, hashString(`${def.id}|${label}|pooled`, e.seed));
    return { mean: mean(xs), lo, hi, n: xs.length };
  }

  /**
   * Distributed-lag regression of the marker on load (in units of your high-load cut) at lags 1 and 2 (daily: 0 and
   * 1), with block fixed effects and Newey–West errors. β12 = the sum of the two lags. Optional day weights (WLS).
   */
  dl(def: MarkerDef, from: number, to: number, weight?: (d: number) => number): { beta12: number; se: number; lo: number; hi: number; n: number; coefs: DlCoef[] } | null {
    const e = this.ctx.c.evaluation;
    const lags = def.kind === 'daily' ? [0, 1] : [1, 2];
    const L = (d: number) => this.ctx.loadUnits.get(d) ?? 0;
    const pre: { d: number; v: number; b: number }[] = [];
    for (let d = Math.max(from, this.ctx.firstDay); d <= Math.min(to, this.ctx.lastDay); d++) {
      const v = this.value(d, def.id);
      if (!Number.isFinite(v)) continue;
      pre.push({ d, v, b: Math.floor((d - this.ctx.firstDay) / e.dlBlockDays) });
    }
    if (pre.length < 20) return null;
    const blocks = [...new Set(pre.map((x) => x.b))].sort((a, b) => a - b);
    const bi = new Map(blocks.map((b, i) => [b, i]));
    const X = pre.map(({ d, b }) => {
      const row = new Array(blocks.length + lags.length).fill(0);
      row[bi.get(b)!] = 1;
      lags.forEach((g, i) => (row[blocks.length + i] = L(d - g)));
      return row;
    });
    const y = pre.map((x) => x.v);
    if (!X.some((r) => r[blocks.length] !== 0) || !X.some((r) => r[blocks.length + 1] !== 0)) return null;
    const fit = weight ? wls(X, y, pre.map((x) => weight(x.d)), e.dlHacLag) : ols(X, y, e.dlHacLag);
    if (!fit.ok) return null;
    const i1 = blocks.length, i2 = blocks.length + 1;
    const beta12 = fit.beta[i1] + fit.beta[i2];
    const v = fit.V[i1][i1] + fit.V[i2][i2] + 2 * fit.V[i1][i2];
    const se = Math.sqrt(Math.max(0, v));
    if (!(se > 1e-9)) return null;
    const coefs: DlCoef[] = lags.map((g, i) => ({ marker: def.id, cls: 'load', lag: g, est: fit.beta[blocks.length + i], lo: fit.beta[blocks.length + i] - 1.96 * fit.se[blocks.length + i], hi: fit.beta[blocks.length + i] + 1.96 * fit.se[blocks.length + i] }));
    coefs.push({ marker: def.id, cls: 'load', lag: 1.5, est: beta12, lo: beta12 - 1.96 * se, hi: beta12 + 1.96 * se });
    return { beta12, se, lo: beta12 - 1.96 * se, hi: beta12 + 1.96 * se, n: pre.length, coefs };
  }

  /** Nights 1–2 after high and very-high days minus the same after low and rest days, in [from, to]. */
  contrast(def: MarkerDef, from: number, to: number): { contrast: number; nHigh: number; nLow: number } {
    const hi = this.bandDays((b) => isHighBand(b), from, to).map((d) => this.dev12(d, def)).filter(Number.isFinite);
    const lo = this.bandDays((b) => b === 'low' || b === 'rest', from, to).map((d) => this.dev12(d, def)).filter(Number.isFinite);
    return { contrast: mean(hi) - mean(lo), nHigh: hi.length, nLow: lo.length };
  }

  /** Out-of-sample R²: deviations regressed on load at the two lags in the earlier half, scored on the later half. */
  oosR2(def: MarkerDef, split: number): number {
    const lags = def.kind === 'daily' ? [0, 1] : [1, 2];
    const L = (d: number) => this.ctx.loadUnits.get(d) ?? 0;
    const rows = (from: number, to: number) => {
      const out: { x: number[]; y: number }[] = [];
      for (let d = from; d <= to; d++) {
        const v = this.value(d, def.id), b = this.baseline(d, def);
        if (Number.isFinite(v) && Number.isFinite(b)) out.push({ x: [1, ...lags.map((g) => L(d - g))], y: v - b });
      }
      return out;
    };
    const tr = rows(this.ctx.firstDay, split - 1), te = rows(split, this.ctx.lastDay);
    if (tr.length < 20 || te.length < 20) return NaN;
    const f = ols(tr.map((r) => r.x), tr.map((r) => r.y));
    if (!f.ok) return NaN;
    const my = mean(te.map((r) => r.y));
    let sse = 0, sst = 0;
    for (const r of te) {
      const p = r.x.reduce((s, v, i) => s + v * f.beta[i], 0);
      sse += (r.y - p) ** 2;
      sst += (r.y - my) ** 2;
    }
    return sst > 0 ? 1 - sse / sst : NaN;
  }

  /** The change check (R3): nights 1–2 contrast of the last `recentDays` days against earlier data, as of day t. */
  changingAt(def: MarkerDef, t: number, sdAll: number): { diff: number; lo: number; hi: number; fires: boolean } {
    const cc = this.ctx.c.recency.changeCheck;
    const from = Math.max(this.ctx.firstDay, this.ctx.breakDay);
    if (t - cc.recentDays - from + 1 < cc.minEarlierDays) return { diff: NaN, lo: NaN, hi: NaN, fires: false };
    type DayRec = { hi: number; lo: number };
    const rec = (d: number): DayRec => {
      const b = this.band(d);
      const v = this.ctx.excluded.has(d) ? NaN : this.dev12(d, def);
      return { hi: isHighBand(b) ? v : NaN, lo: b === 'low' || b === 'rest' ? v : NaN };
    };
    const early: DayRec[] = [], late: DayRec[] = [];
    for (let d = from; d <= t; d++) (d > t - cc.recentDays ? late : early).push(rec(d));
    const stat = (xs: DayRec[]) => mean(xs.map((x) => x.hi)) - mean(xs.map((x) => x.lo));
    const r = blockBootstrapDiff(early, late, stat, cc.blockDays, cc.reps, hashString(`${def.id}|change|${t}`, this.ctx.c.evaluation.seed));
    const excl = Number.isFinite(r.lo) && (r.lo > 0 || r.hi < 0);
    return { ...r, fires: excl && Math.abs(r.diff) >= cc.minStdDiff * sdAll };
  }
}

export const excludesZeroDir = (lo: number, hi: number, dir: number) => (dir > 0 ? lo > 0 : dir < 0 ? hi < 0 : lo > 0 || hi < 0);

/**
 * Qualify an overnight or daily marker (METHOD §6): the full-history load response, the time split (each half: the
 * nights 1–2 contrast of high-load against low/rest days, in units of the all-history noise SD), the wrong-direction
 * test per half, out-of-sample R², then the recency-weighted reported response and the change check.
 */
export function qualifyMarker(ev: MarkerEvaluator, def: MarkerDef, coverage: number, nValues: number, traj: Trajectory[]): MarkerEval {
  const c = ev.ctx.c;
  const q = c.qualify;
  const r = c.recency;
  const asOf = ev.ctx.asOf;
  const noiseNow = ev.noise(def, asOf);
  const sdAll = ev.noise(def, 'all').sd;
  const reasons: string[] = [];
  // the split: where the cumulative count of high-load days with data reaches half
  const highWithData = ev.bandDays((b) => isHighBand(b)).filter((d) => Number.isFinite(ev.dev12(d, def)));
  const S = highWithData.length ? highWithData[Math.floor(highWithData.length / 2)] : ev.ctx.lastDay + 1;
  const full = ev.dl(def, ev.ctx.firstDay, ev.ctx.lastDay);
  const fullOk = !!full && def.dir !== 0 && full.beta12 * def.dir > 0 && excludesZeroDir(full.lo, full.hi, def.dir);
  const half = (from: number, to: number) => {
    const ct = ev.contrast(def, from, to);
    const d = ev.dl(def, from, to);
    return { contrast: sdAll > 0 ? ct.contrast / sdAll : NaN, n: ct.nHigh, betaLo: d?.lo ?? NaN, betaHi: d?.hi ?? NaN };
  };
  const early = half(ev.ctx.firstDay, S - 1), late = half(S, ev.ctx.lastDay);
  const wrong = (h: typeof early) => def.dir !== 0 && Number.isFinite(h.betaLo) && (def.dir > 0 ? h.betaHi < 0 : h.betaLo > 0);
  const okHalf = (h: typeof early) => Number.isFinite(h.contrast) && h.contrast * def.dir >= q.minStdEffect;
  let tier: Tier;
  if (def.dir === 0) {
    tier = 'too-noisy';
    reasons.push('context only: research gives no expected direction after training');
  } else if (coverage < c.evaluation.tierMinCoverage || early.n < q.minHighPerHalf || late.n < q.minHighPerHalf) {
    tier = 'insufficient';
    reasons.push(coverage < c.evaluation.tierMinCoverage ? `unvalidated: data on only ${Math.round(coverage * 100)}% of days` : `unvalidated: ${early.n} high-load days with data in your earlier data and ${late.n} in your later data (${q.minHighPerHalf} needed in each)`);
  } else if (wrong(early) || wrong(late)) {
    tier = 'too-noisy';
    reasons.push(`not usable for you: it went the wrong way in your ${wrong(early) ? 'earlier' : 'later'} data`);
  } else if (fullOk && okHalf(early) && okHalf(late)) {
    tier = 'dependable';
    reasons.push(`rises with your load across all your data (95% CI excludes zero), and after high-load days by ${early.contrast.toFixed(2)} SD in your earlier data and ${late.contrast.toFixed(2)} SD in your later data`);
  } else if (fullOk) {
    tier = 'supporting';
    reasons.push(`responds to load across all your data, but not by ${q.minStdEffect} SD in ${okHalf(early) ? 'your later' : 'your earlier'} data`);
  } else {
    tier = 'too-noisy';
    reasons.push('no response distinguishable from its normal variation');
  }
  // reported response: recency-weighted, from the last break on; the change check can shorten the half-life
  let changing = false;
  if (tier === 'dependable' || tier === 'supporting') {
    const a = ev.changingAt(def, asOf, sdAll), b = ev.changingAt(def, asOf - r.changeCheck.stepDays, sdAll);
    changing = a.fires && b.fires;
    if (changing) reasons.push(`response changing: the last ${Math.round(r.changeCheck.recentDays / 30)} months differ from earlier data, so recent data counts more`);
  }
  const H = changing ? r.responseFastHalfLifeDays : r.responseHalfLifeDays;
  const resp = ev.dl(def, Math.max(ev.ctx.firstDay, ev.ctx.breakDay), ev.ctx.lastDay, (d) => 0.5 ** ((asOf - d) / H));
  const nOf = (k: number) => traj.find((t) => t.cls === 'high' && t.k === k) ?? null;
  return {
    id: def.id,
    label: def.label,
    unit: def.unit,
    kind: def.kind,
    dir: def.dir,
    coverage,
    nValues,
    typical: noiseNow.typical,
    noiseSd: noiseNow.sd,
    swc: noiseNow.swc,
    sd3: noiseNow.sd3,
    nHard: highWithData.length,
    hardK1: nOf(1),
    hardK2: nOf(2),
    bestStdEffect: Math.min(early.contrast * def.dir, late.contrast * def.dir),
    dlAgrees: fullOk,
    consistency: NaN,
    tier,
    reasons,
    timeToBaseline: Object.fromEntries(['mid', 'high', 'very-high'].map((b) => [b, timeToBaseline(traj, def, b, noiseNow.swc, c.evaluation.kMax, def.kind === 'daily' ? 'day' : 'night')])),
    response: resp ? { beta12: resp.beta12, lo: resp.lo, hi: resp.hi, std: sdAll > 0 ? resp.beta12 / sdAll : NaN, lags: resp.coefs.filter((x) => Number.isInteger(x.lag)).map((x) => ({ lag: x.lag, est: x.est })) } : null,
    fullHistory: full ? { beta12: full.beta12, lo: full.lo, hi: full.hi } : null,
    halves: { early, late, splitDay: S },
    oosR2: ev.oosR2(def, S),
    noiseScope: noiseNow.scope,
    changing,
    halfLifeUsed: H,
  };
}

export function timeToBaseline(traj: Trajectory[], def: MarkerDef, cls: string, swc: number, kMax: number, unit: 'night' | 'day'): string {
  const byK = new Map(traj.filter((t) => t.cls === cls && Number.isInteger(t.k)).map((t) => [t.k, t]));
  const outside = (k: number) => {
    const t = byK.get(k);
    if (!t || !Number.isFinite(t.mean)) return false;
    return def.dir === 0 ? Math.abs(t.mean) > swc : t.mean * def.dir > swc;
  };
  let last = 0;
  for (let k = 1; k <= kMax; k++) if (outside(k)) last = k;
  if (last === 0) return 'never outside normal range';
  if (last === kMax) return `not back within ${kMax} ${unit}s`;
  return `${unit} ${last + 1}`;
}

/** Two-sample bootstrap CI of a difference of means (each sample resampled independently, seeded). */
export function diffCI(a: number[], b: number[], reps: number, seed: number, alpha = 0.05): [number, number] {
  if (a.length < 2 || b.length < 2) return [NaN, NaN];
  const r = rng(seed);
  const ds = new Array<number>(reps);
  for (let k = 0; k < reps; k++) {
    let sa = 0, sb = 0;
    for (let i = 0; i < a.length; i++) sa += a[Math.floor(r() * a.length)];
    for (let i = 0; i < b.length; i++) sb += b[Math.floor(r() * b.length)];
    ds[k] = sa / a.length - sb / b.length;
  }
  return [quantile(ds, alpha / 2), quantile(ds, 1 - alpha / 2)];
}

/**
 * The easy-run marker (METHOD §6): readings 1–2 days after a high-load day against readings 3+ days after, with the
 * same time split and tier rules (contrast = the difference in mean z). It can raise amber only, never red.
 */
export function qualifyEasyRun(def: MarkerDef, er: EasyRunResult, coverage: number, c: Config): MarkerEval {
  const q = c.qualify;
  const reads = er.readings ?? [];
  const near = (r: (typeof reads)[number]) => r.daysSince >= 1 && r.daysSince <= 2;
  const nearDays = reads.filter(near).map((r) => r.day);
  const S = nearDays.length ? nearDays[Math.floor(nearDays.length / 2)] : Infinity;
  const part = (xs: typeof reads, label: string) => {
    const a = xs.filter(near).map((r) => r.z), b = xs.filter((r) => r.daysSince >= 3).map((r) => r.z);
    const [lo, hi] = diffCI(a, b, c.evaluation.bootstrapReps, hashString(`easyrun|${label}|${xs.length}|${a.length}`, c.evaluation.seed));
    return { contrast: mean(a) - mean(b), n: a.length, betaLo: lo, betaHi: hi };
  };
  const all = part(reads, 'all'), early = part(reads.filter((r) => r.day < S), 'early'), late = part(reads.filter((r) => r.day >= S), 'late');
  const reasons: string[] = [];
  let tier: Tier;
  const fullOk = Number.isFinite(all.betaLo) && all.betaLo > 0;
  if (early.n < q.minHighPerHalf || late.n < q.minHighPerHalf) {
    tier = 'insufficient';
    reasons.push(`unvalidated: ${early.n} easy runs within 2 days of a high-load day in your earlier data and ${late.n} in your later data (${q.minHighPerHalf} needed in each)`);
  } else if (early.betaHi < 0 || late.betaHi < 0) {
    tier = 'too-noisy';
    reasons.push(`not usable for you: it went the wrong way in your ${early.betaHi < 0 ? 'earlier' : 'later'} data`);
  } else if (fullOk && early.contrast >= q.minStdEffect && late.contrast >= q.minStdEffect) {
    tier = 'dependable';
    reasons.push(`easy runs 1–2 days after high-load days run ${all.contrast.toFixed(2)} SD higher (95% CI excludes zero), in both halves of your data`);
  } else if (fullOk) {
    tier = 'supporting';
    reasons.push('a real rise after high-load days, but not in both halves of your data');
  } else {
    tier = 'too-noisy';
    reasons.push('no rise distinguishable from run-to-run variation');
  }
  const k1 = er.bins.find((b) => b.bin === '1'), k2 = er.bins.find((b) => b.bin === '2');
  const toTraj = (b: typeof k1, k: number): Trajectory | null => (b ? { marker: def.id, cls: 'high', k, mean: b.mean, lo: b.lo, hi: b.hi, n: b.n } : null);
  const swc = 0.5 * er.noiseSd;
  let last = 0;
  for (const b of er.bins) if (b.bin !== '5+' && b.mean > swc && b.lo > 0) last = b.bin === '1' ? 1 : b.bin === '2' ? 2 : 4;
  return {
    id: def.id, label: def.label, unit: def.unit, kind: def.kind, dir: def.dir,
    coverage, nValues: er.runs, typical: NaN, noiseSd: er.noiseSd, swc, sd3: NaN,
    nHard: all.n, hardK1: toTraj(k1, 1), hardK2: toTraj(k2, 2), bestStdEffect: Math.min(early.contrast, late.contrast), dlAgrees: fullOk,
    consistency: NaN, tier, reasons, timeToBaseline: { high: last === 0 ? 'never outside normal range' : last === 4 ? 'raised at 3–4 days' : `day ${last + 1}` },
    response: { beta12: all.contrast, lo: all.betaLo, hi: all.betaHi, std: all.contrast },
    fullHistory: { beta12: all.contrast, lo: all.betaLo, hi: all.betaHi },
    halves: { early, late, splitDay: S },
    oosR2: NaN,
    noiseScope: 'window',
    changing: false,
    halfLifeUsed: c.recency.responseHalfLifeDays,
  };
}

export { DEMANDING, weightedMean, kishN };
