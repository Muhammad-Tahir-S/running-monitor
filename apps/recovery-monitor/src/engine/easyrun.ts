// Easy-run heart rate at a matched speed, like for like: each steady easy run (heart rate from minute 10 on), or the
// run bouts of each run–walk pattern, is compared only with earlier runs of the same family in the last 90 days
// (180 if there are too few), at a matched speed and temperature. No calendar trend term: the window absorbs fitness
// drift. Every run is scored only from earlier runs, so history and the latest reading follow one rule.
import type { Config } from './config';
import type { RawWorkout, Session } from './types';
import type { RunSeries } from './runseries';
import { familyKey, type Structure } from './structure';
import { bootstrapMeanCI, hashString, mean, median, ols, quantile, sd, tToZ, xtxInverse } from './stats';
import { DEMANDING } from './sessions';

/** One run's unit for the easy-run marker: its family, heart rate, speed and temperature. */
export interface EasyUnit {
  sessionId: number;
  workoutId: number;
  day: number;
  family: string;
  hr: number;
  kmh: number;
  tempC: number;
  daysSince: number;
}

export interface EasyRunReading {
  sessionId: number;
  workoutId: number;
  day: number;
  family: string; // 'steady' | 'run-walk 4:1' | … (the peer family key)
  hr: number;
  kmh: number;
  tempC: number;
  expected: number;
  resid: number;
  noise: number;
  z: number;
  nRef: number;
  refWindowDays: number;
  alpha: number;
  beta: number;
  gamma: number; // per °C (NaN when the model had no temperature term)
  betaClamped: boolean;
  noTemp: boolean;
  daysSince: number; // days since the last demanding (P4+: high-load) day
}

export interface EasyRunResult {
  readings: EasyRunReading[];
  /** kept for older screens: one row per reading */
  residualByRun: { sessionId: number; day: number; resid: number; daysSince: number; kmh: number }[];
  noiseSd: number; // SD of residuals on runs at least cleanAfterDays from a demanding day
  bins: { bin: string; mean: number; lo: number; hi: number; n: number }[];
  families: { family: string; runs: number; scored: number }[];
  fixedSpeedIndex: { month: string; hr: number; n: number }[]; // steady family only
  refSpeedKmh: number;
  note: string;
  runs: number; // = readings.length
  windows: number; // = readings.length (kept for older screens)
  coefficients: Record<string, number>; // the latest reading's model
  speedBand: [number, number]; // 5–95% of steady-family speeds (display only)
}

export function daysSinceDemanding(sessions: Session[], day: number): number {
  let best = Infinity;
  for (const s of sessions) if (DEMANDING.includes(s.cls) && s.counts !== false && s.day < day) best = Math.min(best, day - s.day);
  return best;
}

/** The unit of one run: steady → running seconds after minute `skipMin` within the core of the run; run–walk → the
 * seconds of its run bouts, the first one excluded. Other families give no unit. */
export function unitOf(rs: RunSeries, st: Structure, c: Config): { hr: number; kmh: number; sec: number } | null {
  const k = c.easyRun;
  const stop = c.structure.split.stopKmh;
  if (!rs.hrDense || rs.speed.length !== rs.L) return null;
  const mask = new Uint8Array(rs.L);
  if (st.family === 'steady') {
    const work = st.bouts.filter((b) => b.kind === 'work');
    const a = Math.max(k.skipMin * 60, work.length ? work[0].a : 0), b = work.length ? work[work.length - 1].b : rs.L;
    for (let i = a; i < Math.min(b, rs.L); i++) mask[i] = 1;
  } else if (st.family === 'run-walk') {
    const work = st.bouts.filter((b) => b.kind === 'work').slice(1);
    for (const x of work) for (let i = x.a; i < Math.min(x.b, rs.L); i++) mask[i] = 1;
  } else return null;
  let hs = 0, vs = 0, n = 0;
  for (let i = 0; i < rs.L; i++) {
    // running seconds only (smoothed speed at or above the walk/run split): a walk break in a steady run is left out
    const sm = rs.smooth.length === rs.L && Number.isFinite(rs.smooth[i]) ? rs.smooth[i] : rs.speed[i];
    if (!mask[i] || !(rs.speed[i] >= stop) || !(sm >= st.splitKmh) || !Number.isFinite(rs.hr[i])) continue;
    hs += rs.hr[i];
    vs += rs.speed[i];
    n++;
  }
  if (n < k.minUnitMin * 60) return null;
  return { hr: hs / n, kmh: vs / n, sec: n };
}

interface Fit {
  beta: number[]; // [α, β] or [α, β, γ]
  se: number[];
  resid: number[];
  ok: boolean;
}
const design = (u: EasyUnit, temp: boolean) => (temp ? [1, u.kmh, u.tempC] : [1, u.kmh]);
function fitUnits(us: EasyUnit[], temp: boolean): Fit {
  return ols(us.map((u) => design(u, temp)), us.map((u) => u.hr));
}

/** z for the speed-slope range (two-sided `ci`): 1.645 for 90%. */
function zOf(ci: number): number {
  // inverse normal CDF for the few values used; Acklam's approximation is overkill here
  const table: Record<string, number> = { '0.8': 1.2816, '0.9': 1.6449, '0.95': 1.96, '0.99': 2.5758 };
  return table[String(ci)] ?? 1.6449;
}

/** Score every unit against earlier units of its own family (causal). Exported for tests. */
export function scoreUnits(units: EasyUnit[], c: Config): { readings: EasyRunReading[]; refIds: Map<number, number[]> } {
  const k = c.easyRun;
  const sortedUnits = [...units].sort((a, b) => a.day - b.day || a.sessionId - b.sessionId);
  const readings: EasyRunReading[] = [];
  const refIds = new Map<number, number[]>();
  for (const u of sortedUnits) {
    const same = sortedUnits.filter((x) => x.family === u.family && x.day < u.day);
    const refIn = (days: number) => same.filter((x) => x.day >= u.day - days && x.daysSince >= k.refMinDaysAfter);
    let refWindowDays = k.refDays;
    let ref = refIn(k.refDays);
    if (ref.length < k.minRef) {
      refWindowDays = k.refFallbackDays;
      ref = refIn(k.refFallbackDays);
    }
    if (ref.length < k.minRef) continue;
    const temp = Number.isFinite(u.tempC) && ref.every((x) => Number.isFinite(x.tempC));
    // slope range: 90% range of the slope over the last 365 days of this family, else the prior
    const year = same.filter((x) => x.day >= u.day - 365 && (!temp || Number.isFinite(x.tempC)));
    let range: [number, number] = [k.betaPrior[0], k.betaPrior[1]];
    if (year.length >= k.minSlopeRuns) {
      const f = fitUnits(year, temp);
      if (f.ok && Number.isFinite(f.se[1])) range = [f.beta[1] - zOf(k.slopeCi) * f.se[1], f.beta[1] + zOf(k.slopeCi) * f.se[1]];
    }
    let fit = fitUnits(ref, temp);
    let beta = fit.ok ? fit.beta[1] : NaN;
    let clamped = false;
    if (!(beta >= range[0] && beta <= range[1])) {
      beta = Number.isFinite(beta) ? Math.min(range[1], Math.max(range[0], beta)) : (range[0] + range[1]) / 2;
      clamped = true;
      // refit the intercept (and temperature) with the slope fixed
      const rest = ols(ref.map((x) => (temp ? [1, x.tempC] : [1])), ref.map((x) => x.hr - beta * x.kmh));
      if (!rest.ok) continue;
      fit = { beta: temp ? [rest.beta[0], beta, rest.beta[1]] : [rest.beta[0], beta], se: [], resid: rest.resid, ok: true };
    }
    if (!fit.ok) continue;
    const pred = (x: EasyUnit) => design(x, temp).reduce((s, v, i) => s + v * fit.beta[i], 0);
    const expected = pred(u);
    // prediction error, not the in-sample residual SD (review I4): s² = RSS / (n − p) over the fitted parameters, times
    // 1 + x₀ᵀ(XᵀX)⁻¹x₀ for the uncertainty of the fit at this run's speed and temperature; a clamped slope is held fixed
    // (its parameters are the intercept and temperature). The t statistic is then mapped to the normal z with the same
    // tail probability, so P(z ≥ the amber line) on runs with no real change is the nominal rate whatever the n.
    const Xf = ref.map((x) => (clamped ? (temp ? [1, x.tempC] : [1]) : design(x, temp)));
    const x0 = clamped ? (temp ? [1, u.tempC] : [1]) : design(u, temp);
    const pN = Xf[0].length, df = ref.length - pN;
    const inv = xtxInverse(Xf);
    if (!inv || df < 1) continue;
    const rss = ref.reduce((a, x) => a + (x.hr - pred(x)) ** 2, 0);
    let lev = 0;
    for (let i = 0; i < pN; i++) for (let j = 0; j < pN; j++) lev += x0[i] * inv[i][j] * x0[j];
    const noise = Math.max(k.minNoise, Math.sqrt(rss / df) * Math.sqrt(1 + Math.max(0, lev)));
    const resid = u.hr - expected;
    readings.push({
      sessionId: u.sessionId,
      workoutId: u.workoutId,
      day: u.day,
      family: u.family,
      hr: u.hr,
      kmh: u.kmh,
      tempC: u.tempC,
      expected,
      resid,
      noise,
      z: tToZ(resid / noise, df),
      nRef: ref.length,
      refWindowDays,
      alpha: fit.beta[0],
      beta,
      gamma: temp ? fit.beta[2] : NaN,
      betaClamped: clamped,
      noTemp: !temp,
      daysSince: u.daysSince,
    });
    refIds.set(u.sessionId, ref.map((x) => x.sessionId));
  }
  return { readings, refIds };
}

export function easyRunAnalysis(
  sessions: Session[],
  workoutsById: Map<number, RawWorkout>,
  series: Map<number, RunSeries>,
  structures: Map<number, Structure>,
  excluded: Set<number>,
  c: Config,
  isEasy: (s: Session) => boolean = (s) => s.cls === 'easy',
  daysSince: (day: number) => number = (day) => daysSinceDemanding(sessions, day),
): EasyRunResult {
  const units: EasyUnit[] = [];
  const famRuns = new Map<string, number>();
  for (const s of sessions) {
    if (!isEasy(s) || excluded.has(s.day)) continue;
    // the session's longest running workout with a unit
    let best: EasyUnit | null = null, bestSec = 0;
    for (const wid of s.workoutIds) {
      const w = workoutsById.get(wid);
      const rs = series.get(wid), st = structures.get(wid);
      if (!w || w.type !== 'Running' || !rs || !st) continue;
      const u = unitOf(rs, st, c);
      if (!u || u.sec <= bestSec) continue;
      bestSec = u.sec;
      best = { sessionId: s.id, workoutId: wid, day: s.day, family: familyKey(st), hr: u.hr, kmh: u.kmh, tempC: Number.isFinite(w.tempC) ? w.tempC : s.tempC, daysSince: daysSince(s.day) };
    }
    if (best) {
      units.push(best);
      famRuns.set(best.family, (famRuns.get(best.family) ?? 0) + 1);
    }
  }
  const { readings } = scoreUnits(units, c);
  const empty: EasyRunResult = {
    readings: [], residualByRun: [], noiseSd: NaN, bins: [], families: [], fixedSpeedIndex: [], refSpeedKmh: NaN, runs: 0, windows: 0, coefficients: {}, speedBand: [NaN, NaN],
    note: units.length ? `no run had ${c.easyRun.minRef} earlier runs of the same kind to compare with` : 'no easy steady or run–walk runs with per-second heart rate and speed',
  };
  const families = [...famRuns.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([family, runs]) => ({ family, runs, scored: readings.filter((r) => r.family === family).length }));
  if (!readings.length) return { ...empty, families };
  const clean = readings.filter((r) => r.daysSince >= c.easyRun.cleanAfterDays);
  const noiseSd = sd(clean.map((r) => r.resid));
  const binOf = (d: number) => (d === 1 ? '1' : d === 2 ? '2' : d <= 4 ? '3-4' : '5+');
  const bins = ['1', '2', '3-4', '5+'].map((bin) => {
    const xs = readings.filter((r) => binOf(r.daysSince) === bin).map((r) => r.resid);
    const [lo, hi] = bootstrapMeanCI(xs, c.evaluation.bootstrapReps, hashString(`easyrun-${bin}`, c.evaluation.seed));
    return { bin, mean: mean(xs), lo, hi, n: xs.length };
  });
  const lastDay = Math.max(...units.map((u) => u.day));
  const steadyUnits = units.filter((u) => u.family === 'steady');
  const refSpeed = median(steadyUnits.filter((u) => u.day > lastDay - 365).map((u) => u.kmh));
  const months = new Map<string, number[]>();
  for (const r of readings) {
    if (r.family !== 'steady' || !Number.isFinite(refSpeed)) continue;
    const m = new Date(r.day * 86400000).toISOString().slice(0, 7);
    (months.get(m) || months.set(m, []).get(m)!).push(r.hr - r.beta * (r.kmh - refSpeed));
  }
  const last = readings[readings.length - 1];
  const steadyKmh = steadyUnits.map((u) => u.kmh);
  return {
    readings,
    residualByRun: readings.map((r) => ({ sessionId: r.sessionId, day: r.day, resid: r.resid, daysSince: r.daysSince, kmh: r.kmh })),
    noiseSd,
    bins,
    families,
    fixedSpeedIndex: [...months.entries()].sort().map(([month, v]) => ({ month, hr: median(v), n: v.length })),
    refSpeedKmh: refSpeed,
    note: `${readings.length} runs scored against earlier runs of the same kind (${families.map((f) => `${f.family}: ${f.scored}`).join(', ')})`,
    runs: readings.length,
    windows: readings.length,
    coefficients: { intercept: last.alpha, per_kmh: last.beta, per_degC: last.gamma },
    speedBand: steadyKmh.length ? [quantile(steadyKmh, 0.05), quantile(steadyKmh, 0.95)] : [NaN, NaN],
  };
}
