// Heart rate at a matched easy speed: windows of easy runs, a regression for speed, time into the
// run, weather and a long-term trend, fitted on reference runs; residuals become a run-level marker.
import type { Config } from './config';
import type { RawWorkout, Session } from './types';
import { lowerBound, type HrSamples, type RunGps } from './sessions';
import { bootstrapMeanCI, hashString, mean, ols, quantile, sd } from './stats';
import { DEMANDING } from './sessions';

export interface EasyWindow {
  sessionId: number;
  day: number;
  hr: number;
  kmh: number;
  elapsedMin: number;
  first: number;
  tempC: number;
  humidity: number;
  daysSince: number;
}

export interface EasyRunResult {
  windows: number;
  runs: number;
  coefficients: Record<string, number>;
  residualByRun: { sessionId: number; day: number; resid: number; daysSince: number; kmh: number }[];
  noiseSd: number;
  bins: { bin: string; mean: number; lo: number; hi: number; n: number }[];
  refSpeedKmh: number;
  speedBand: [number, number];
  fixedSpeedIndex: { month: string; hr: number; n: number }[];
  note: string;
}

export function daysSinceDemanding(sessions: Session[], day: number): number {
  let best = Infinity;
  for (const s of sessions) if (DEMANDING.includes(s.cls) && s.counts !== false && s.day < day) best = Math.min(best, day - s.day);
  return best;
}

export function easyRunAnalysis(
  sessions: Session[],
  workoutsById: Map<number, RawWorkout>,
  hr: HrSamples,
  gps: Map<number, RunGps>,
  excluded: Set<number>,
  c: Config,
): EasyRunResult {
  const wins: EasyWindow[] = [];
  for (const s of sessions) {
    if (s.cls !== 'easy' || excluded.has(s.day)) continue;
    const ds = daysSinceDemanding(sessions, s.day);
    for (const wid of s.workoutIds) {
      const w = workoutsById.get(wid)!;
      if (w.type !== 'Running') continue;
      const g = gps.get(wid);
      if (!g) continue;
      const a = lowerBound(hr.t, w.t), b = lowerBound(hr.t, w.t2 + 1);
      const windows: [number, number, number][] = []; // start, end, hr
      const inst: number[] = [];
      for (let i = a; i < b; i++) if (hr.span[i] < 5) inst.push(i);
      if (inst.length / Math.max(w.durationMin, 1) >= 4) {
        const L = c.easyRun.windowMin * 60;
        for (let ws = w.t + c.easyRun.skipFirstMin * 60; ws + c.easyRun.minWindowMin * 60 <= w.t2; ws += L) {
          const we = Math.min(ws + L, w.t2);
          const vals = inst.filter((i) => hr.t[i] >= ws && hr.t[i] < we).map((i) => hr.v[i]);
          if (vals.length >= 10) windows.push([ws, we, mean(vals)]);
        }
      } else {
        for (let i = a; i < b; i++) if (hr.span[i] >= c.easyRun.minWindowMin * 60 && hr.t[i] + hr.span[i] <= w.t2 + 60) windows.push([hr.t[i], hr.t[i] + hr.span[i], hr.v[i]]);
      }
      windows.forEach(([ws, we, h], k) => {
        const i0 = Math.max(0, Math.floor(ws - g.t0)), i1 = Math.min(g.speed.length, Math.floor(we - g.t0));
        let sum = 0, n = 0;
        for (let i = i0; i < i1; i++) if (Number.isFinite(g.speed[i])) {
          sum += g.speed[i];
          n++;
        }
        if (i1 - i0 <= 0 || n / (i1 - i0) < c.easyRun.minGpsCoverage) return;
        wins.push({
          sessionId: s.id,
          day: s.day,
          hr: h,
          kmh: (sum / n) * 3.6,
          elapsedMin: ((ws + we) / 2 - w.t) / 60,
          first: k === 0 && ws - w.t < 300 ? 1 : 0,
          tempC: Number.isFinite(w.tempC) ? w.tempC : s.tempC,
          humidity: Number.isFinite(w.humidity) ? w.humidity : s.humidity,
          daysSince: ds,
        });
      });
    }
  }
  const empty: EasyRunResult = { windows: 0, runs: 0, coefficients: {}, residualByRun: [], noiseSd: NaN, bins: [], refSpeedKmh: NaN, speedBand: [NaN, NaN], fixedSpeedIndex: [], note: 'not enough easy runs with GPS and heart rate' };
  if (wins.length < 20) return empty;
  // shared speed band: middle 90% of windows from the most recent 365 days
  const lastDay = Math.max(...wins.map((w) => w.day));
  const recent = wins.filter((w) => w.day > lastDay - 365);
  const band: [number, number] = [quantile(recent.map((w) => w.kmh), 0.05), quantile(recent.map((w) => w.kmh), 0.95)];
  const use = wins.filter((w) => w.kmh >= band[0] && w.kmh <= band[1] && Number.isFinite(w.tempC) && Number.isFinite(w.humidity));
  const ref = use.filter((w) => w.daysSince >= c.easyRun.cleanAfterDays);
  const day0 = Math.min(...use.map((w) => w.day));
  const row = (w: EasyWindow) => [1, w.kmh, w.elapsedMin, w.first, w.tempC, w.humidity, (w.day - day0) / 365];
  const names = ['intercept', 'per_kmh', 'per_min_elapsed', 'first_window', 'per_degC', 'per_pct_humidity', 'per_year'];
  if (ref.length < 15) return { ...empty, windows: use.length, note: 'too few reference runs (5+ days after a demanding session)' };
  const fit = ols(ref.map(row), ref.map((w) => w.hr));
  if (!fit.ok) return { ...empty, windows: use.length, note: 'regression could not be solved' };
  const coef: Record<string, number> = {};
  names.forEach((n, i) => (coef[n] = fit.beta[i]));
  const pred = (w: EasyWindow) => row(w).reduce((s, x, i) => s + x * fit.beta[i], 0);
  const byRun = new Map<number, EasyWindow[]>();
  for (const w of use) (byRun.get(w.sessionId) || byRun.set(w.sessionId, []).get(w.sessionId)!).push(w);
  const residualByRun = [...byRun.entries()]
    .map(([sid, ws]) => ({ sessionId: sid, day: ws[0].day, resid: mean(ws.map((w) => w.hr - pred(w))), daysSince: ws[0].daysSince, kmh: mean(ws.map((w) => w.kmh)) }))
    .sort((a, b) => a.day - b.day || a.sessionId - b.sessionId);
  const refRuns = residualByRun.filter((r) => r.daysSince >= c.easyRun.cleanAfterDays);
  const noiseSd = sd(refRuns.map((r) => r.resid));
  const binOf = (d: number) => (d === 1 ? '1' : d === 2 ? '2' : d <= 4 ? '3-4' : '5+');
  const bins = ['1', '2', '3-4', '5+'].map((bin) => {
    const xs = residualByRun.filter((r) => binOf(r.daysSince) === bin).map((r) => r.resid);
    const [lo, hi] = bootstrapMeanCI(xs, c.evaluation.bootstrapReps, hashString(`easyrun-${bin}`, c.evaluation.seed));
    return { bin, mean: mean(xs), lo, hi, n: xs.length };
  });
  const refSpeed = quantile(recent.map((w) => w.kmh), 0.5);
  const refTemp = mean(use.map((w) => w.tempC)), refHum = mean(use.map((w) => w.humidity));
  const months = new Map<string, number[]>();
  for (const r of residualByRun) {
    const m = new Date(r.day * 86400000).toISOString().slice(0, 7);
    const base = [1, refSpeed, 30, 0, refTemp, refHum, (r.day - day0) / 365].reduce((s, x, i) => s + x * fit.beta[i], 0);
    (months.get(m) || months.set(m, []).get(m)!).push(base + r.resid);
  }
  return {
    windows: use.length,
    runs: residualByRun.length,
    coefficients: coef,
    residualByRun,
    noiseSd,
    bins,
    refSpeedKmh: refSpeed,
    speedBand: band,
    fixedSpeedIndex: [...months.entries()].sort().map(([month, v]) => ({ month, hr: mean(v), n: v.length })),
    note: `fitted on ${ref.length} windows from runs ${c.easyRun.cleanAfterDays}+ days after a demanding session`,
  };
}
