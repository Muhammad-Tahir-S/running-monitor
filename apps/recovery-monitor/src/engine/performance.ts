// Performance: how each run went and how running is changing. Strictly descriptive: no advice, no pass or fail.
// Every threshold is either personal (from Refs) or in config.performance. Runs are analysed on a 1-second grid
// built from Apple's running speed samples (or the GPS route when there are none), watch heart rate and power.
import type { Config } from './config';
import type { RawData, RawWorkout, Series, Session } from './types';
import type { HrSamples, Refs, RunGps } from './sessions';
import { lowerBound, trainingLoad } from './sessions';
import { dayToIso, localDay, monthKey, weekStart } from './time';
import { mean, median, sd } from './stats';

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
  movingMin: number;
  distKm: number;
  paceSecKm: number; // moving pace
  hrAvg: number;
  hrMax: number;
  powerW: number;
  efSpeed: number; // metres per minute per beat (moving)
  efPower: number; // watts per beat (moving)
  decSpeed: number; // % change in speed:HR from first to second half (+ = efficiency fell)
  decPower: number;
  cv: number; // variation of moving speed in 15 s bins
  steady: boolean;
  runWalk: RunWalk | null;
  tempC: number;
  humidity: number;
  elevM: number;
  kcal: number;
  gctMs: number;
  voCm: number;
  strideM: number;
  zonesSec: number[]; // seconds below 60, 60–70, 70–80, 80–90, 90+ % of max HR
  splits: { km: number; sec: number; hr: number }[];
  trace: { min: number[]; hr: (number | null)[]; paceSecKm: (number | null)[]; power: (number | null)[] };
  bestSec: Record<string, number>; // record distance (m) -> fastest time inside this run
  bestSpeedKmh: Record<string, number>; // window minutes -> best mean speed inside this run
  bestPowerW: Record<string, number>;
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
}

export interface Performance {
  runs: RunPerf[];
  records: RecordRow[];
  peakSpeed: { kmh: number; date: string; workoutId: number } | null;
  mmp: { min: number; speedKmh: number; speedDate: string; powerW: number; powerDate: string }[];
  fatigue: { speed: FatigueFit | null; power: FatigueFit | null };
  weeks: VolumeRow[];
  months: VolumeRow[];
  trends: TrendRow[];
  latest: Comparison | null;
  zonesPct: number[]; // the % of max HR edges used for zones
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

export interface Comparison {
  workoutId: number;
  peers: number; // earlier runs of the same class and similar length in the window
  metrics: { key: string; value: number; peerMedian: number; betterThanPct: number; higherIsBetter: boolean }[];
}

const GRID_GAP = 10; // seconds a sample value is held when the next one is missing

/** Sorted (by start time) view of a record series, for slicing by time. */
function sorted(s: Series | undefined) {
  if (!s) return { t: new Float64Array(0), v: new Float64Array(0) };
  const idx = s.t.map((_, i) => i).filter((i) => Number.isFinite(s.v[i])).sort((a, b) => s.t[a] - s.t[b] || a - b);
  return { t: Float64Array.from(idx.map((i) => s.t[i])), v: Float64Array.from(idx.map((i) => s.v[i])) };
}

/** Per-second grid over [t0, t1): each sample's value held until the next sample, at most GRID_GAP seconds. */
function grid(ts: Float64Array, vs: Float64Array, t0: number, t1: number, ok: (v: number) => boolean): Float64Array {
  const L = Math.max(0, Math.floor(t1 - t0));
  const g = new Float64Array(L).fill(NaN);
  let i = Math.max(0, lowerBound(ts, t0) - 1);
  for (; i < ts.length && ts[i] < t1; i++) {
    if (!ok(vs[i])) continue;
    const a = Math.max(0, Math.floor(ts[i] - t0));
    const next = i + 1 < ts.length ? ts[i + 1] : ts[i] + GRID_GAP;
    const b = Math.min(L, Math.floor(Math.min(next, ts[i] + GRID_GAP) - t0));
    for (let s = a; s < b; s++) g[s] = vs[i];
  }
  return g;
}

function meanWhere(g: Float64Array, keep: (i: number) => boolean, a = 0, b = g.length): number {
  let s = 0, n = 0;
  for (let i = a; i < b; i++) if (Number.isFinite(g[i]) && keep(i)) {
    s += g[i];
    n++;
  }
  return n ? s / n : NaN;
}

/** Repeated run-then-walk steps from the watch's interval steps, any durations (at least 3 pairs). */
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

/** Fastest time over `meters` within contiguous seconds where every second is at least `floorKmh`. */
export function fastestOver(speed: Float64Array, meters: number, floorKmh: number): number {
  let best = Infinity;
  let a = 0, dist = 0; // window [a, b], dist in metres
  for (let b = 0; b < speed.length; b++) {
    const v = speed[b];
    if (!(v >= floorKmh)) {
      a = b + 1;
      dist = 0;
      continue;
    }
    dist += v / 3.6;
    while (a < b && dist - speed[a] / 3.6 >= meters) {
      dist -= speed[a] / 3.6;
      a++;
    }
    if (dist >= meters) {
      const over = (dist - meters) / (speed[b] / 3.6); // part of the last second not needed
      best = Math.min(best, b - a + 1 - over);
    }
  }
  return best;
}

/** Best mean over a window of `sec` seconds; NaN seconds count as 0 for speed (`zeroGaps`) or are skipped. */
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

export function analyzePerformance(raw: RawData, workouts: RawWorkout[], sessions: Session[], hr: HrSamples, gps: Map<number, RunGps>, refs: Refs, c: Config): Performance {
  const p = c.performance;
  const sp = sorted(raw.records.RunningSpeed);
  const pw = sorted(raw.records.RunningPower);
  const okSpeed = (v: number) => v >= 0 && v <= p.maxKmh;
  const okHr = (v: number) => v >= p.hrMin && v <= p.hrMax;
  const okPower = (v: number) => v >= p.powerMin && v <= p.powerMax;
  const sessionOf = new Map<number, Session>();
  for (const s of sessions) for (const id of s.workoutIds) sessionOf.set(id, s);
  const edges = p.zonePct.map((f) => f * refs.hrMax);

  const runs: RunPerf[] = [];
  for (const w of workouts) {
    if (w.type !== 'Running') continue;
    const s = sessionOf.get(w.id);
    if (!s) continue;
    const t0 = w.t, t1 = w.t2, L = Math.max(0, Math.floor(t1 - t0));
    // speed: Apple's samples when there are enough, else the GPS route, else none
    const nSamples = lowerBound(sp.t, t1) - lowerBound(sp.t, t0);
    let speed: Float64Array = new Float64Array(0);
    let speedSource: RunPerf['speedSource'] = 'none';
    if (nSamples >= p.minSpeedSamples) {
      speed = grid(sp.t, sp.v, t0, t1, okSpeed);
      speedSource = 'samples';
    } else if (gps.has(w.id)) {
      const g = gps.get(w.id)!;
      speed = new Float64Array(L).fill(NaN);
      for (let i = 0; i < L; i++) {
        const j = Math.floor(t0 + i - g.t0);
        const v = j >= 0 && j < g.speed.length ? g.speed[j] * 3.6 : NaN;
        if (okSpeed(v)) speed[i] = v;
      }
      speedSource = 'gps';
    }
    const hrG = grid(hr.t, hr.v, t0, t1, okHr);
    const pwG = grid(pw.t, pw.v, t0, t1, okPower);
    const has = speed.length === L;
    const moving = (i: number) => has && speed[i] >= p.moveKmh;
    let movingSec = 0;
    if (has) for (let i = 0; i < L; i++) if (moving(i)) movingSec++;
    const vMove = has ? meanWhere(speed, moving) : NaN;
    const hrMove = has ? meanWhere(hrG, moving) : meanWhere(hrG, () => true);
    const pwMove = has ? meanWhere(pwG, moving) : NaN;
    // decoupling on moving seconds, halves by clock time, outputs matched within halfMatch
    let decSpeed = NaN, decPower = NaN;
    if (has) {
      const mid = Math.floor(L / 2);
      const half = (a: number, b: number) => {
        let n = 0;
        for (let i = a; i < b; i++) if (moving(i)) n++;
        return { n, hr: meanWhere(hrG, moving, a, b), v: meanWhere(speed, moving, a, b), p: meanWhere(pwG, moving, a, b) };
      };
      const A = half(0, mid), B = half(mid, L);
      const matched = (x: number, y: number) => x > 0 && y > 0 && Math.abs(x - y) / Math.max(x, y) <= p.halfMatch;
      if (A.n >= p.minHalfSec && B.n >= p.minHalfSec && A.hr > 0 && B.hr > 0) {
        if (matched(A.v, B.v)) decSpeed = ((A.v / A.hr - B.v / B.hr) / (A.v / A.hr)) * 100;
        if (matched(A.p, B.p)) decPower = ((A.p / A.hr - B.p / B.hr) / (A.p / A.hr)) * 100;
      }
    }
    // steadiness: coefficient of variation of moving speed in bins
    let cv = NaN;
    if (has) {
      const bins: number[] = [];
      for (let a = 0; a < L; a += p.binSec) {
        const m = meanWhere(speed, moving, a, Math.min(L, a + p.binSec));
        if (Number.isFinite(m)) bins.push(m);
      }
      if (bins.length >= 4) cv = sd(bins) / mean(bins);
    }
    const runWalk = detectRunWalk(w, c);
    const steady = !runWalk && w.durationMin >= p.minSteadyMin && cv <= p.steadyCv && (Number.isFinite(decSpeed) || Number.isFinite(decPower));
    // zones by % of personal max HR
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
    let peakKmh = NaN;
    if (has) {
      for (const m of p.recordMeters) {
        if (m < p.gpsMinEffortM && speedSource !== 'samples') continue; // GPS is too noisy for short efforts
        const t = fastestOver(speed, m, m >= p.sustainedFromM ? p.sustainedMinKmh : p.moveKmh);
        if (Number.isFinite(t)) bestSec[m] = t;
      }
      for (const min of p.windowMin) {
        const v = bestWindow(speed, min * 60, true);
        if (Number.isFinite(v)) bestSpeedKmh[min] = v;
        const q = bestWindow(pwG, min * 60, false);
        if (Number.isFinite(q)) bestPowerW[min] = q;
      }
      if (speedSource === 'samples') {
        const a = lowerBound(sp.t, t0), b = lowerBound(sp.t, t1);
        for (let i = a; i < b; i++) if (okSpeed(sp.v[i]) && !(sp.v[i] <= peakKmh)) peakKmh = sp.v[i];
      }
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
      distKm,
      paceSecKm: vMove > 0 ? 3600 / vMove : distKm > 0 ? (w.durationMin * 60) / distKm : NaN,
      hrAvg: Number.isFinite(hrMove) ? hrMove : w.hrAvg,
      hrMax: w.hrMax,
      powerW: Number.isFinite(pwMove) ? pwMove : w.powerW,
      efSpeed: vMove > 0 && hrMove > 0 ? (vMove * 1000) / 60 / hrMove : NaN,
      efPower: pwMove > 0 && hrMove > 0 ? pwMove / hrMove : NaN,
      decSpeed,
      decPower,
      cv,
      steady,
      runWalk,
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
      peakKmh,
    });
  }
  runs.sort((a, b) => a.start - b.start || a.workoutId - b.workoutId);

  // records: fastest segment inside any run, or a whole run that covers the distance (runs without speed data)
  const records: RecordRow[] = [];
  for (const m of p.recordMeters) {
    let best: RecordRow | null = null;
    const label = m === 1609.344 ? '1 mile' : m >= 1000 ? `${m / 1000} km` : `${m} m`;
    for (const r of runs) {
      const t = r.bestSec[m];
      if (Number.isFinite(t) && (!best || t < best.sec)) best = { key: String(m), label, meters: m, sec: t, paceSecKm: (t / m) * 1000, date: r.date, workoutId: r.workoutId, source: 'segment' };
      if (m >= 1000 && r.distKm >= (0.97 * m) / 1000 && r.distKm <= (2 * m) / 1000) {
        const pace = (r.durationMin * 60) / r.distKm;
        const sec = (pace * m) / 1000;
        if (!best || sec < best.sec) best = { key: String(m), label, meters: m, sec, paceSecKm: pace, date: r.date, workoutId: r.workoutId, source: 'whole run' };
      }
    }
    if (best) records.push(best);
  }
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
      const easy = rs.filter((r) => r.steady && r.cls === 'easy');
      const durable = rs.filter((r) => r.steady && r.durationMin >= p.durabilityMin);
      return {
        month,
        runs: rs.length,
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

  // the latest run against earlier runs of the same class and similar length
  let latest: Comparison | null = null;
  const last = runs[runs.length - 1];
  if (last) {
    const lo = last.start - p.peerDays * 86400;
    const peers = runs.filter((r) => r !== last && r.start >= lo && r.start < last.start && r.cls === last.cls && Math.abs(r.durationMin - last.durationMin) <= p.peerDurationTol * last.durationMin);
    const metric = (key: string, get: (r: RunPerf) => number, higherIsBetter: boolean) => {
      const v = get(last), xs = peers.map(get).filter(Number.isFinite);
      if (!Number.isFinite(v) || xs.length < 3) return null;
      const better = xs.filter((x) => (higherIsBetter ? v > x : v < x)).length / xs.length;
      return { key, value: v, peerMedian: median(xs), betterThanPct: better * 100, higherIsBetter };
    };
    latest = {
      workoutId: last.workoutId,
      peers: peers.length,
      metrics: [
        metric('paceSecKm', (r) => r.paceSecKm, false),
        metric('hrAvg', (r) => r.hrAvg, false),
        metric('efSpeed', (r) => r.efSpeed, true),
        metric('efPower', (r) => r.efPower, true),
        metric('decSpeed', (r) => Math.abs(r.decSpeed), false),
      ].filter((x): x is NonNullable<typeof x> => !!x),
    };
  }

  return { runs, records, peakSpeed, mmp, fatigue, weeks, months, trends, latest, zonesPct: p.zonePct };
}

/** Training load by day: the last 7 days' TRIMP (acute) and the weekly average of the last 28 days (chronic).
 * Load is `trainingLoad` (every workout except yoga and stretching), and the series runs to `lastDay` so rest days
 * after the last workout lower it. */
export function loadSeries(sessions: Session[], lastDay: number): { day: string; acute: number; chronic: number; trimp: number }[] {
  const byDay = new Map<number, number>();
  for (const s of sessions) {
    const t = trainingLoad(s);
    if (t > 0) byDay.set(s.day, (byDay.get(s.day) ?? 0) + t);
  }
  if (!byDay.size) return [];
  const days = [...byDay.keys()];
  const d0 = Math.min(...days), d1 = Math.max(lastDay, ...days);
  const out: { day: string; acute: number; chronic: number; trimp: number }[] = [];
  for (let d = d0; d <= d1; d++) {
    let a = 0, c = 0;
    for (let k = 0; k < 28; k++) {
      const v = byDay.get(d - k) ?? 0;
      c += v;
      if (k < 7) a += v;
    }
    out.push({ day: dayToIso(d), acute: Math.round(a * 10) / 10, chronic: d - d0 >= 27 ? Math.round((c / 4) * 10) / 10 : NaN, trimp: Math.round((byDay.get(d) ?? 0) * 10) / 10 });
  }
  return out;
}
