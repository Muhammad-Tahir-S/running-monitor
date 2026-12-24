// Performance: how each run went and how running is changing. Strictly descriptive: no advice, no pass or fail.
// Every threshold is either personal (from Refs) or in config.performance. Runs are analysed on a 1-second grid
// built from Apple's running speed samples (or the GPS route when there are none), watch heart rate and power.
import type { Config } from './config';
import type { RawData, RawWorkout, Session } from './types';
import type { Refs } from './sessions';
import { lowerBound, trainingLoad } from './sessions';
import { hrLagMask, meanWhere, runningMask, sorted, type RunSeries } from './runseries';
import { familyKey, roundTo, type Structure } from './structure';
import type { Anchors } from './anchors';
import { hrZoneEdges } from './zones';
import { ewma } from './load';
import { dayToIso, localDay, monthKey, weekStart } from './time';
import { mean, median, sd } from './stats';
import { CHECK_UNVERIFIED, fastestWindow, zeroReasons, type ArtefactSummary } from './artefacts';

export interface RunWalk {
  kind: string; // e.g. "4–1": run minutes – walk minutes
  pairs: number;
  runPaceSecKm: number;
  runHr: number;
  walkHr: number;
  /** run HR minus the lowest HR on the following walk, averaged */
  hrDrop: number;
  pieces: { runMin: number; walkMin: number; paceSecKm: number; runHr: number; walkHrMin: number; drop: number }[];
}

export interface RunPerf {
  workoutId: number;
  sessionId: number;
  date: string;
  start: number;
  time: string; // local start time, HH:MM
  cls: string;
  speedSource: 'samples' | 'gps' | 'none';
  durationMin: number;
  movingMin: number; // seconds at or above the stop speed (walking included)
  /** running seconds (cadence where the watch counted steps, else smoothed speed at or above your walk/run split): the
   * run metrics below are over these (review B2, round 3 I3) */
  runningMin?: number;
  /** how running seconds were told from walking: by step cadence (on most of them) or by speed */
  runningBy?: 'cadence' | 'speed';
  /** mean step cadence over the running seconds (steps per minute), from the watch's step counts */
  cadenceSpm?: number;
  distKm: number;
  paceSecKm: number; // running pace (walk breaks and stops excluded); older analyses: moving pace
  movingPaceSecKm?: number; // moving pace (walking included; stops excluded)
  /** seconds left out of records and best efforts as sensor artefacts */
  artefactSec?: number;
  /** work-bout pace and heart rate (run bouts of a run–walk, reps of intervals); the moving values for continuous runs */
  runPaceSecKm: number;
  runHr: number;
  hrAvg: number;
  hrMax: number;
  powerW: number;
  efSpeed: number; // metres per minute per beat (running seconds, the first hrLagSec after each walk left out)
  efPower: number; // watts per beat (same seconds)
  decSpeed: number; // % change in speed:HR from first to second half (+ = efficiency fell)
  decPower: number;
  cv: number; // variation of moving speed in 15 s bins
  steady: boolean; // structure is continuous steady and decoupling is computable
  runWalk: RunWalk | null;
  /** detected structure (family, pattern, bouts) */
  structure: Omit<Structure, never>;
  splitKmh: number; // the walk/run split speed used
  /** the session's label (sport / structure / intensity / duration) */
  label?: import('./taxonomy').SessionLabel;
  tempC: number;
  humidity: number;
  elevM: number;
  kcal: number;
  gctMs: number;
  voCm: number;
  strideM: number;
  zonesSec: number[]; // seconds in Friel's five zones from the LTHR of the run's month
  splits: { km: number; sec: number; hr: number }[];
  trace: { min: number[]; hr: (number | null)[]; paceSecKm: (number | null)[]; power: (number | null)[] };
  bestSec: Record<string, number>; // record distance (m) -> fastest time inside this run
  bestSpeedKmh: Record<string, number>; // window minutes -> best mean speed inside this run
  bestPowerW: Record<string, number>;
  /** record distances whose fastest window holds a burst no sensor could confirm (artefacts.ts) */
  bestUnverified?: Record<string, boolean>;
  /** record distances where a window holding unverified seconds is faster than the verified one: its time (round 5, I7) */
  bestUnconfirmedSec?: Record<string, number>;
  peakKmh: number;
}

export interface RecordRow {
  key: string;
  label: string;
  meters: number;
  sec: number;
  paceSecKm: number;
  date: string;
  workoutId: number;
  source: 'segment' | 'whole run';
  /** the window holds a burst of speed that no other sensor (power, steps, heart rate) could confirm */
  unverified?: boolean;
  /** a faster window that holds unverified seconds, shown beside the confirmed record, flagged (round 5, I7) */
  unconfirmed?: { sec: number; paceSecKm: number; date: string; workoutId: number };
}

export interface Performance {
  runs: RunPerf[];
  records: RecordRow[];
  /** sensor artefacts left out of records, best efforts and peak speed (review B1, round 3 C1) */
  artefacts?: ArtefactSummary;
  peakSpeed: { kmh: number; date: string; workoutId: number } | null;
  mmp: { min: number; speedKmh: number; speedDate: string; powerW: number; powerDate: string }[];
  fatigue: { speed: FatigueFit | null; power: FatigueFit | null };
  weeks: VolumeRow[];
  months: VolumeRow[];
  trends: TrendRow[];
  latest: Comparison | null;
  /** bpm edges of the five zones from the latest running LTHR (Friel) */
  zoneEdgesLatest: number[];
  zoneBasis: 'lthr' | 'lthr-estimated';
  /** older analyses: the % of max HR edges */
  zonesPct?: number[];
}

export interface FatigueFit {
  n: number;
  index: number; // exponent of output vs hours
  hourValue: number; // fitted value at 1 hour
  fadePct: number; // % fall when duration doubles
}

export interface VolumeRow {
  key: string; // week start (YYYY-MM-DD) or month (YYYY-MM)
  runKm: number;
  runMin: number;
  runs: number;
  longestKm: number;
  otherMin: Record<string, number>; // other training minutes by activity group
}

export interface TrendRow {
  month: string;
  runs: number;
  /** per family: steady easy runs, and each run–walk pattern with at least 3 runs in the month (run-bout pace and HR) */
  byFamily?: Record<string, { efSpeed: number; paceSecKm: number; hr: number; runs: number }>;
  efSpeed: number; // median, steady easy runs
  efPower: number;
  easyPaceSecKm: number;
  easyHr: number;
  decSpeed: number; // median, steady runs of durabilityMin or more
  durableRuns: number;
  gctMs: number;
  voCm: number;
  strideM: number;
}

export type { Comparison } from './compare';
import type { Comparison } from './compare';

/** Repeated run-then-walk steps from the watch's interval steps, any durations (at least 3 pairs). Kept for reference
 * and its tests; the engine detects structure in structure.ts (steps first, then speed). */
export function detectRunWalk(w: RawWorkout, c: Config): RunWalk | null {
  const p = c.performance;
  const steps = w.steps.filter((s) => s.durationMin >= 0.25 && s.durationMin < 0.9 * w.durationMin).sort((a, b) => a.t - b.t);
  if (steps.length < 6) return null;
  const pairs: [typeof steps[number], typeof steps[number]][] = [];
  for (let i = 0; i + 1 < steps.length; i++) {
    const r = steps[i], k = steps[i + 1];
    const faster = Number.isFinite(r.speedKmh) && Number.isFinite(k.speedKmh) ? r.speedKmh >= k.speedKmh * (1 + p.runWalkSpeedGap) : Number.isFinite(r.hrAvg) && Number.isFinite(k.hrAvg) && r.hrAvg > k.hrAvg;
    if (faster && k.durationMin <= r.durationMin) {
      pairs.push([r, k]);
      i++;
    }
  }
  if (pairs.length < 3) return null;
  const runD = median(pairs.map(([r]) => r.durationMin)), walkD = median(pairs.map(([, k]) => k.durationMin));
  const regular = pairs.filter(([r, k]) => Math.abs(r.durationMin - runD) <= Math.max(0.6, 0.2 * runD) && Math.abs(k.durationMin - walkD) <= Math.max(0.35, 0.3 * walkD));
  if (regular.length < 3) return null;
  const pieces = regular.map(([r, k]) => ({
    runMin: r.durationMin,
    walkMin: k.durationMin,
    paceSecKm: Number.isFinite(r.speedKmh) && r.speedKmh > 1 ? 3600 / r.speedKmh : NaN,
    runHr: r.hrAvg,
    walkHrMin: k.hrMin,
    drop: r.hrAvg - k.hrMin,
  }));
  const fmt = (m: number) => (Math.abs(m - Math.round(m)) < 0.15 ? String(Math.round(m)) : m.toFixed(1));
  return {
    kind: `${fmt(runD)}–${fmt(walkD)}`,
    pairs: pieces.length,
    runPaceSecKm: mean(pieces.map((x) => x.paceSecKm).filter(Number.isFinite)),
    runHr: mean(pieces.map((x) => x.runHr).filter(Number.isFinite)),
    walkHr: mean(regular.map(([, k]) => k.hrAvg).filter(Number.isFinite)),
    hrDrop: mean(pieces.map((x) => x.drop).filter(Number.isFinite)),
    pieces,
  };
}

/** Fastest time over `meters` within contiguous seconds where every second is at least `floorKmh` (artefacts.ts). */
export function fastestOver(speed: Float64Array, meters: number, floorKmh: number): number {
  return fastestWindow(speed, meters, floorKmh).sec;
}

export function bestWindow(g: Float64Array, sec: number, zeroGaps: boolean, minCover = 0.8): number {
  if (g.length < sec) return NaN;
  let s = 0, n = 0, best = NaN;
  for (let i = 0; i < g.length; i++) {
    const x = g[i];
    if (Number.isFinite(x)) {
      s += x;
      n++;
    }
    if (i >= sec) {
      const y = g[i - sec];
      if (Number.isFinite(y)) {
        s -= y;
        n--;
      }
    }
    if (i >= sec - 1 && n >= minCover * sec) {
      const m = zeroGaps ? s / sec : s / n;
      if (!(m <= best)) best = m;
    }
  }
  return best;
}

export function fit(points: [number, number][]): FatigueFit | null {
  const xs: number[] = [], ys: number[] = [];
  for (const [min, v] of points) if (min > 0 && v > 0) {
    xs.push(Math.log(min / 60));
    ys.push(Math.log(v));
  }
  if (xs.length < 3) return null;
  const mx = mean(xs), my = mean(ys);
  let num = 0, den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i] - my);
    den += (x - mx) ** 2;
  });
  if (!(den > 0)) return null;
  const index = num / den;
  return { n: xs.length, index, hourValue: Math.exp(my - index * mx), fadePct: (1 - 2 ** index) * 100 };
}

/** A run–walk summary from the detected bouts (run bout, then the walk after it), for the run–walk card. */
export function runWalkFromBouts(st: Structure, roundMin: number): RunWalk | null {
  if (st.family !== 'run-walk') return null;
  const b = st.bouts;
  const pieces: RunWalk['pieces'] = [];
  const walks: number[] = [];
  for (let i = 0; i + 1 < b.length; i++) {
    const r = b[i], k = b[i + 1];
    if (r.kind !== 'work' || k.kind !== 'recovery') continue;
    pieces.push({ runMin: (r.b - r.a) / 60, walkMin: (k.b - k.a) / 60, paceSecKm: r.kmh > 1 ? 3600 / r.kmh : NaN, runHr: r.hr, walkHrMin: k.hrMin, drop: r.hr - k.hrMin });
    walks.push(k.hr);
  }
  if (!pieces.length) return null;
  const fin = (xs: number[]) => xs.filter(Number.isFinite);
  return {
    kind: `${roundTo(st.workMin, roundMin)}–${roundTo(st.recMin, roundMin)}`,
    pairs: pieces.length,
    runPaceSecKm: mean(fin(pieces.map((x) => x.paceSecKm))),
    runHr: mean(fin(pieces.map((x) => x.runHr))),
    walkHr: mean(fin(walks)),
    hrDrop: mean(fin(pieces.map((x) => x.drop))),
    pieces,
  };
}

/** The record per distance: the fastest window in any run, or a whole run that covers the distance. Exported for tests. */
export function pickRecords(runs: Pick<RunPerf, 'bestSec' | 'bestUnverified' | 'bestUnconfirmedSec' | 'date' | 'workoutId' | 'distKm' | 'durationMin'>[], c: Config): RecordRow[] {
  const p = c.performance;
  const records: RecordRow[] = [];
  for (const m of p.recordMeters) {
    const label = m === 1609.344 ? '1 mile' : m >= 1000 ? `${m / 1000} km` : `${m} m`;
    let best: RecordRow | null = null;
    // a flagged (unverified) window only when no run has a verified one
    const anyVerified = runs.some((r) => Number.isFinite(r.bestSec[m]) && !r.bestUnverified?.[m]);
    for (const r of runs) {
      const t = r.bestSec[m];
      if (anyVerified && r.bestUnverified?.[m]) continue;
      if (Number.isFinite(t) && (!best || t < best.sec)) best = { key: String(m), label, meters: m, sec: t, paceSecKm: (t / m) * 1000, date: r.date, workoutId: r.workoutId, source: 'segment', ...(r.bestUnverified?.[m] ? { unverified: true } : {}) };
      if (m >= 1000 && r.distKm >= (0.97 * m) / 1000 && r.distKm <= (2 * m) / 1000) {
        const pace = (r.durationMin * 60) / r.distKm;
        const sec = (pace * m) / 1000;
        if (!best || sec < best.sec) best = { key: String(m), label, meters: m, sec, paceSecKm: pace, date: r.date, workoutId: r.workoutId, source: 'whole run' };
      }
    }
    // a faster window holding unverified seconds is never hidden for good: shown beside the record, flagged (round 5, I7)
    if (best && !best.unverified) {
      let u: RecordRow['unconfirmed'] | undefined;
      for (const r of runs) {
        const t = r.bestUnverified?.[m] ? r.bestSec[m] : r.bestUnconfirmedSec?.[m];
        if (t !== undefined && Number.isFinite(t) && t < best.sec && (!u || t < u.sec)) u = { sec: t, paceSecKm: (t / m) * 1000, date: r.date, workoutId: r.workoutId };
      }
      if (u) best.unconfirmed = u;
    }
    if (best) records.push(best);
  }
  return records;
}

export function analyzePerformance(
  raw: RawData,
  workouts: RawWorkout[],
  sessions: Session[],
  series: Map<number, RunSeries>,
  structures: Map<number, Structure>,
  refs: Refs,
  anchorsAt: (day: number) => Anchors,
  latestAnchors: Anchors,
  c: Config,
  artefactSummary?: ArtefactSummary,
): Performance {
  const p = c.performance;
  const stop = c.structure.split.stopKmh;
  const sp = sorted(raw.records.RunningSpeed);
  const okSpeed = (v: number) => v >= 0 && v <= p.maxKmh;
  const sessionOf = new Map<number, Session>();
  for (const s of sessions) for (const id of s.workoutIds) sessionOf.set(id, s);
  void refs;

  const runs: RunPerf[] = [];
  for (const w of workouts) {
    if (w.type !== 'Running') continue;
    const s = sessionOf.get(w.id);
    const rs = series.get(w.id);
    const st = structures.get(w.id);
    if (!s || !rs || !st) continue;
    const t0 = w.t, t1 = w.t2, L = rs.L;
    const speed = rs.speed, speedSource = rs.speedSource;
    const hrG = rs.hr;
    const pwG = rs.power;
    const has = speed.length === L;
    const moving = (i: number) => has && speed[i] >= stop;
    // running seconds (review B2, round 3 I3): where the watch counted steps the cadence tells running from walking, so
    // a slow uphill stretch still counts; elsewhere the smoothed speed against your walk/run split. A run with too few
    // running seconds uses its moving seconds.
    const runMask = runningMask(rs, st.splitKmh, stop, c);
    const isRunning = (i: number) => runMask[i] === 1;
    let movingSec = 0, runningSec = 0, byCadence = 0;
    const cad = rs.cadence?.length === L ? rs.cadence : null;
    if (has)
      for (let i = 0; i < L; i++) {
        if (moving(i)) movingSec++;
        if (isRunning(i)) {
          runningSec++;
          if (cad && Number.isFinite(cad[i])) byCadence++;
        }
      }
    const useRunning = runningSec >= p.minRunningSec;
    const running = useRunning ? isRunning : moving;
    // heart-rate ratios leave out the first hrLagSec of running after each walk (heart rate lags the change of pace)
    const lagMask = useRunning ? hrLagMask(runMask, c) : null;
    const hrRunning = (i: number) => (lagMask ? lagMask[i] === 1 : moving(i));
    const vMoving = has ? meanWhere(speed, moving) : NaN;
    const vMove = has ? meanWhere(speed, running) : NaN;
    const hrMove = has ? meanWhere(hrG, running) : meanWhere(hrG, () => true);
    const pwMove = has ? meanWhere(pwG, running) : NaN;
    const vLag = has ? meanWhere(speed, (i) => hrRunning(i) && Number.isFinite(hrG[i])) : NaN;
    const hrLag = has ? meanWhere(hrG, hrRunning) : NaN;
    const pwLag = has ? meanWhere(pwG, (i) => hrRunning(i) && Number.isFinite(hrG[i])) : NaN;
    const hrLagP = has ? meanWhere(hrG, (i) => hrRunning(i) && Number.isFinite(pwG[i])) : NaN;
    const cadenceSpm = cad ? meanWhere(cad, running) : NaN;
    // decoupling on the same seconds, halves by clock time, outputs matched within halfMatch
    let decSpeed = NaN, decPower = NaN;
    if (has) {
      const mid = Math.floor(L / 2);
      const half = (a: number, b: number) => {
        let n = 0;
        for (let i = a; i < b; i++) if (hrRunning(i)) n++;
        const both = (g: Float64Array) => (i: number) => hrRunning(i) && Number.isFinite(g[i]) && Number.isFinite(hrG[i]);
        return { n, hr: meanWhere(hrG, both(speed), a, b), v: meanWhere(speed, both(speed), a, b), p: meanWhere(pwG, both(pwG), a, b), hrP: meanWhere(hrG, both(pwG), a, b) };
      };
      const A = half(0, mid), B = half(mid, L);
      const matched = (x: number, y: number) => x > 0 && y > 0 && Math.abs(x - y) / Math.max(x, y) <= p.halfMatch;
      if (A.n >= p.minHalfSec && B.n >= p.minHalfSec && A.hr > 0 && B.hr > 0) {
        if (matched(A.v, B.v)) decSpeed = ((A.v / A.hr - B.v / B.hr) / (A.v / A.hr)) * 100;
        if (matched(A.p, B.p) && A.hrP > 0 && B.hrP > 0) decPower = ((A.p / A.hrP - B.p / B.hrP) / (A.p / A.hrP)) * 100;
      }
    }
    // steadiness: coefficient of variation of moving speed in bins
    let cv = NaN;
    if (has) {
      const bins: number[] = [];
      for (let a = 0; a < L; a += p.binSec) {
        const m = meanWhere(speed, running, a, Math.min(L, a + p.binSec));
        if (Number.isFinite(m)) bins.push(m);
      }
      if (bins.length >= 4) cv = sd(bins) / mean(bins);
    }
    const runWalk = runWalkFromBouts(st, c.structure.roundMin);
    const steady = st.family === 'steady' && (Number.isFinite(decSpeed) || Number.isFinite(decPower));
    // work-bout pace and heart rate: the run bouts of a run–walk or the reps of intervals; moving values otherwise
    let runKmh = vMove, runHr = hrMove;
    if (st.family === 'run-walk' || st.family === 'intervals') {
      const work = st.bouts.filter((x) => x.kind === 'work');
      const mask = new Uint8Array(L);
      for (const x of work) for (let i = x.a; i < Math.min(L, x.b); i++) mask[i] = 1;
      runKmh = has ? meanWhere(speed, (i) => mask[i] === 1 && moving(i)) : mean(work.map((x) => x.kmh));
      runHr = meanWhere(hrG, (i) => mask[i] === 1);
    }
    // zones from the threshold heart rate of the run's month (Friel)
    const edges = hrZoneEdges(anchorsAt(s.day), 'run', c);
    const zonesSec = new Array(edges.length + 1).fill(0);
    for (let i = 0; i < L; i++) if (Number.isFinite(hrG[i])) {
      let z = 0;
      while (z < edges.length && hrG[i] >= edges[z]) z++;
      zonesSec[z]++;
    }
    // splits per km
    const splits: RunPerf['splits'] = [];
    if (has) {
      let d = 0, lastT = 0, k = 1;
      for (let i = 0; i < L && k <= p.maxSplits; i++) {
        if (Number.isFinite(speed[i])) d += speed[i] / 3.6;
        if (d >= k * 1000) {
          splits.push({ km: k, sec: i + 1 - lastT, hr: Math.round(meanWhere(hrG, () => true, lastT, i + 1) * 10) / 10 });
          lastT = i + 1;
          k++;
        }
      }
    }
    // trace, at most traceMax points
    const step = Math.max(1, Math.ceil(L / p.traceMax));
    const trace: RunPerf['trace'] = { min: [], hr: [], paceSecKm: [], power: [] };
    for (let a = 0; a < L; a += step) {
      const b = Math.min(L, a + step);
      const v = has ? meanWhere(speed, moving, a, b) : NaN;
      const h = meanWhere(hrG, () => true, a, b), q = meanWhere(pwG, () => true, a, b);
      trace.min.push(Math.round(((a + b) / 2 / 60) * 100) / 100);
      trace.hr.push(Number.isFinite(h) ? Math.round(h) : null);
      trace.paceSecKm.push(v > 0 ? Math.round(3600 / v) : null);
      trace.power.push(Number.isFinite(q) ? Math.round(q) : null);
    }
    const bestSec: Record<string, number> = {};
    const bestSpeedKmh: Record<string, number> = {};
    const bestPowerW: Record<string, number> = {};
    const bestUnverified: Record<string, boolean> = {};
    const bestUnconfirmedSec: Record<string, number> = {};
    let peakKmh = NaN;
    if (has) {
      // efforts use the cleaned series: artefact seconds are NaN, so no window spans them (artefacts.ts)
      const eSpeed = rs.effortSpeed ?? speed, ePower = rs.effortPower ?? pwG;
      const chk = rs.effortCheck;
      const vSpeed = chk ? Float64Array.from(eSpeed, (x, i) => (chk[i] === CHECK_UNVERIFIED ? NaN : x)) : eSpeed;
      for (const m of p.recordMeters) {
        if (m < p.gpsMinEffortM && speedSource !== 'samples') continue; // GPS is too noisy for short efforts
        // round 4, M7: the best window of verified seconds; a window holding a second no sensor could confirm only
        // when there is no other, flagged
        const minK = m >= p.sustainedFromM ? Math.max(st.splitKmh, p.recordMinKmh) : stop;
        const fv = fastestWindow(vSpeed, m, minK);
        const fw = Number.isFinite(fv.sec) ? fv : fastestWindow(eSpeed, m, minK);
        if (Number.isFinite(fw.sec)) {
          bestSec[m] = fw.sec;
          if (fw !== fv) bestUnverified[m] = true;
          else {
            const fa = fastestWindow(eSpeed, m, minK);
            if (fa.sec < fv.sec) bestUnconfirmedSec[m] = fa.sec;
          }
        }
      }
      for (const min of p.windowMin) {
        const v = bestWindow(eSpeed, min * 60, true);
        if (Number.isFinite(v)) bestSpeedKmh[min] = v;
        const q = bestWindow(ePower, min * 60, false);
        if (Number.isFinite(q)) bestPowerW[min] = q;
      }
      if (speedSource === 'samples') for (let i = 0; i < vSpeed.length; i++) if (!(vSpeed[i] <= peakKmh) && Number.isFinite(vSpeed[i])) peakKmh = vSpeed[i]; // verified seconds only (M7)
    }
    const part = s.parts.find((x, i) => s.workoutIds[i] === w.id);
    const distKm = Number.isFinite(part?.km ?? NaN) && (part!.km as number) > 0 ? (part!.km as number) : w.distKm;
    runs.push({
      workoutId: w.id,
      sessionId: s.id,
      date: dayToIso(localDay(t0, w.off)),
      start: t0,
      time: new Date((t0 + w.off * 60) * 1000).toISOString().slice(11, 16),
      cls: s.cls,
      speedSource,
      durationMin: w.durationMin,
      movingMin: movingSec / 60,
      runningMin: (useRunning ? runningSec : movingSec) / 60,
      runningBy: useRunning && byCadence >= 0.5 * runningSec ? 'cadence' : 'speed',
      ...(Number.isFinite(cadenceSpm) ? { cadenceSpm } : {}),
      distKm,
      paceSecKm: vMove > 0 ? 3600 / vMove : distKm > 0 ? (w.durationMin * 60) / distKm : NaN,
      movingPaceSecKm: vMoving > 0 ? 3600 / vMoving : distKm > 0 ? (w.durationMin * 60) / distKm : NaN,
      artefactSec: rs.artefacts?.rejectedSec ?? 0,
      runPaceSecKm: runKmh > 0 ? 3600 / runKmh : vMove > 0 ? 3600 / vMove : distKm > 0 ? (w.durationMin * 60) / distKm : NaN,
      runHr: Number.isFinite(runHr) ? runHr : Number.isFinite(hrMove) ? hrMove : w.hrAvg,
      hrAvg: Number.isFinite(hrMove) ? hrMove : w.hrAvg,
      hrMax: w.hrMax,
      powerW: Number.isFinite(pwMove) ? pwMove : w.powerW,
      efSpeed: vLag > 0 && hrLag > 0 ? (vLag * 1000) / 60 / hrLag : NaN,
      efPower: pwLag > 0 && hrLagP > 0 ? pwLag / hrLagP : NaN,
      decSpeed,
      decPower,
      cv,
      steady,
      runWalk,
      structure: st,
      splitKmh: st.splitKmh,
      // the workout's own label in a multi-workout session, else the session's
      ...(s.partLabels?.[w.id] ? { label: s.partLabels[w.id] } : s.label ? { label: s.label } : {}),
      tempC: w.tempC,
      humidity: w.humidity,
      elevM: w.elevM,
      kcal: w.kcal,
      gctMs: w.gctMs,
      voCm: w.voCm,
      strideM: w.strideM,
      zonesSec,
      splits,
      trace,
      bestSec,
      bestSpeedKmh,
      bestPowerW,
      ...(Object.keys(bestUnverified).length ? { bestUnverified } : {}),
      ...(Object.keys(bestUnconfirmedSec).length ? { bestUnconfirmedSec } : {}),
      peakKmh,
    });
  }
  runs.sort((a, b) => a.start - b.start || a.workoutId - b.workoutId);

  // records: the fastest segment inside any run, or a whole run that covers the distance (runs without speed data).
  // There is no cross-distance check (review round 3, C2): an interval session with walking recoveries makes 400 m much
  // faster than 800 m, and that is real. Glitches are removed second by second (artefacts.ts); a record whose window
  // holds a burst no sensor could confirm is flagged `unverified`, never dropped.
  const records = pickRecords(runs, c);
  const artefacts: ArtefactSummary = artefactSummary ?? { runs: 0, seconds: 0, reasons: zeroReasons(), corroboratedSec: 0, unverifiedSec: 0 };
  let peakSpeed: Performance['peakSpeed'] = null;
  for (const r of runs) if (Number.isFinite(r.peakKmh) && (!peakSpeed || r.peakKmh > peakSpeed.kmh)) peakSpeed = { kmh: r.peakKmh, date: r.date, workoutId: r.workoutId };

  const mmp = p.windowMin.map((min) => {
    let s = NaN, sd0 = '', q = NaN, qd = '';
    for (const r of runs) {
      if (r.bestSpeedKmh[min] > (Number.isFinite(s) ? s : -1)) {
        s = r.bestSpeedKmh[min];
        sd0 = r.date;
      }
      if (r.bestPowerW[min] > (Number.isFinite(q) ? q : -1)) {
        q = r.bestPowerW[min];
        qd = r.date;
      }
    }
    return { min, speedKmh: s, speedDate: sd0, powerW: q, powerDate: qd };
  });
  const fatigue = { speed: fit(mmp.map((x) => [x.min, x.speedKmh])), power: fit(mmp.map((x) => [x.min, x.powerW])) };

  // volume, every session (including those before the recovery span)
  const volume = (keyOf: (day: number) => string) => {
    const m = new Map<string, VolumeRow>();
    for (const s of sessions) {
      if (s.cls === 'other' && s.group !== 'run') continue;
      const k = keyOf(s.day);
      const row = m.get(k) ?? { key: k, runKm: 0, runMin: 0, runs: 0, longestKm: 0, otherMin: {} };
      if (s.runMin > 0) {
        row.runKm += Number.isFinite(s.runKm) ? s.runKm : 0;
        row.runMin += s.runMin;
        row.runs++;
        row.longestKm = Math.max(row.longestKm, Number.isFinite(s.runKm) ? s.runKm : 0);
      }
      if (s.group !== 'run' && s.cls !== 'other') row.otherMin[s.group] = (row.otherMin[s.group] ?? 0) + s.groupMin;
      m.set(k, row);
    }
    return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
  };
  // weeks and months without sessions are filled in, so gaps show as zero
  const fill = (rows: VolumeRow[], next: (k: string) => string) => {
    if (!rows.length) return rows;
    const out: VolumeRow[] = [];
    const by = new Map(rows.map((r) => [r.key, r]));
    for (let k = rows[0].key; k <= rows[rows.length - 1].key; k = next(k)) out.push(by.get(k) ?? { key: k, runKm: 0, runMin: 0, runs: 0, longestKm: 0, otherMin: {} });
    return out;
  };
  const isoPlus = (iso: string, d: number) => new Date(Date.parse(iso + 'T00:00:00Z') + d * 864e5).toISOString().slice(0, 10);
  const weeks = fill(volume((d) => dayToIso(weekStart(d))), (k) => isoPlus(k, 7));
  const months = fill(volume((d) => monthKey(d)), (k) => {
    const [y, mo] = k.split('-').map(Number);
    return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  });

  // monthly trends: efficiency on steady easy runs (like for like), durability on long steady runs, running form
  const byMonth = new Map<string, RunPerf[]>();
  for (const r of runs) (byMonth.get(r.date.slice(0, 7)) || byMonth.set(r.date.slice(0, 7), []).get(r.date.slice(0, 7))!).push(r);
  const med = (xs: number[]) => (xs.filter(Number.isFinite).length ? median(xs.filter(Number.isFinite)) : NaN);
  const trends: TrendRow[] = [...byMonth.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, rs]) => {
      const isEasy = (r: RunPerf) => (r.label ? r.label.intensity === 'easy' : r.cls === 'easy');
      const easy = rs.filter((r) => r.steady && isEasy(r));
      const byFamily: NonNullable<TrendRow['byFamily']> = {};
      if (easy.length) byFamily.steady = { efSpeed: med(easy.map((r) => r.efSpeed)), paceSecKm: med(easy.map((r) => r.paceSecKm)), hr: med(easy.map((r) => r.hrAvg)), runs: easy.length };
      const rw = new Map<string, RunPerf[]>();
      for (const r of rs) if (r.structure?.family === 'run-walk' && r.structure.pattern && isEasy(r)) (rw.get(r.structure.pattern) || rw.set(r.structure.pattern, []).get(r.structure.pattern)!).push(r);
      for (const [k, xs] of rw)
        if (xs.length >= 3) byFamily[k] = { efSpeed: med(xs.map((r) => (r.runPaceSecKm > 0 && r.runHr > 0 ? 1000 / r.runPaceSecKm * 60 / r.runHr : NaN))), paceSecKm: med(xs.map((r) => r.runPaceSecKm)), hr: med(xs.map((r) => r.runHr)), runs: xs.length };
      const durable = rs.filter((r) => r.steady && r.durationMin >= p.durabilityMin);
      return {
        month,
        runs: rs.length,
        byFamily,
        efSpeed: med(easy.map((r) => r.efSpeed)),
        efPower: med(easy.map((r) => r.efPower)),
        easyPaceSecKm: med(easy.map((r) => r.paceSecKm)),
        easyHr: med(easy.map((r) => r.hrAvg)),
        decSpeed: med(durable.map((r) => r.decSpeed)),
        durableRuns: durable.length,
        gctMs: med(rs.map((r) => r.gctMs)),
        voCm: med(rs.map((r) => r.voCm)),
        strideM: med(rs.map((r) => r.strideM)),
      };
    });

  // the latest run's comparison is filled in by analyze (compare.ts)
  const latest: Comparison | null = null;

  const lr = latestAnchors.lthr.run;
  return { runs, records, artefacts, peakSpeed, mmp, fatigue, weeks, months, trends, latest, zoneEdgesLatest: hrZoneEdges(latestAnchors, 'run', c), zoneBasis: lr.confidence === 'low' || lr.confidence === 'default' ? 'lthr-estimated' : 'lthr' };
}

/** Training load by day: the last 7 days' load (acute, a plain total), fitness and fatigue (exponentially weighted
 * load with time constants load.fitnessTau and load.fatigueTau, starting at 0), and the day's load and band. No ratio
 * is computed (Impellizzeri 2020). Load is `trainingLoad` (every workout except yoga and stretching), and the series
 * runs to `lastDay` so rest days lower it. */
export function loadSeries(sessions: Session[], lastDay: number, c?: Config, bands?: Map<number, string>): { day: string; acute: number; trimp: number; load: number; fitness: number; fatigue: number; band?: string }[] {
  const byDay = new Map<number, number>();
  for (const s of sessions) {
    const t = trainingLoad(s);
    if (t > 0) byDay.set(s.day, (byDay.get(s.day) ?? 0) + t);
  }
  if (!byDay.size) return [];
  const days = [...byDay.keys()];
  const d0 = Math.min(...days), d1 = Math.max(lastDay, ...days);
  const daily: number[] = [];
  for (let d = d0; d <= d1; d++) daily.push(byDay.get(d) ?? 0);
  const fit = ewma(daily, c?.load.fitnessTau ?? 42), fat = ewma(daily, c?.load.fatigueTau ?? 7);
  const out: { day: string; acute: number; trimp: number; load: number; fitness: number; fatigue: number; band?: string }[] = [];
  for (let d = d0; d <= d1; d++) {
    let a = 0;
    for (let k = 0; k < 7; k++) a += byDay.get(d - k) ?? 0;
    const i = d - d0;
    const r1 = (x: number) => Math.round(x * 10) / 10;
    const band = bands?.get(d);
    out.push({ day: dayToIso(d), acute: r1(a), trimp: r1(daily[i]), load: r1(daily[i]), fitness: r1(fit[i]), fatigue: r1(fat[i]), ...(band ? { band } : {}) });
  }
  return out;
}
