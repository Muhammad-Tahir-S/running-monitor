// Artefact rejection for the speed and power behind records, best efforts, peak speed and critical speed (config
// performance.artefact; review round 3, C1 and I1). A watch's running-speed samples can jump from walking to 30+ km/h
// for a few seconds; one such spike made a 100 m "record". Real strides and reps jump just as fast, so no fixed limit
// can tell them apart. Instead, a suspect sample is kept when what else the watch measured backs it, and rejected
// when it contradicts it. Deterministic; every threshold is in config.
//
// Suspect samples: speed above a soft prior (max(priorFloorKmh, priorMult × your 2nd-best 10-s speed of earlier runs,
// learned from what was kept, so it rises with you)), or a burst well above the median speed of the surrounding
// ±contextSec. Each run of consecutive suspect samples (a span) is judged on the evidence, strongest first:
//  1. Apple's running power, when the run has power: per sample, the speed its power implies (power ÷ the run's own
//     watts per km/h; the higher of this sample's and the next one's power, as power trails a change of speed) must be
//     at least 1/speedPerPowerMax of the sample. The watch writes no power on seconds it does
//     not trust, so a missing power sample inside a run with power contradicts the speed.
//  2. Step cadence and stride, when the watch counted steps: running cadence (≥ runCadenceSpm) and a stride (speed ÷
//     cadence) of at most strideMaxM back the span; walking cadence or an impossible stride contradict it.
//  3. The heart-rate response (bursts below the prior only; it shows effort, not speed): a rise of hrRiseBpm within
//     hrResponseSec backs the span, none contradicts it.
//  4. No evidence at all: a burst below the prior is kept when it lasts at least burstMinSec (as long as a stride);
//     speed above the prior is kept only when sustained for sustainSec. These are kept as "unverified".
// The GPS route is checked on every sample: a sample far above the route's speed is rejected unless its power backs
// it (the route cannot vouch for a sample: the watch's speed and the route come from the same location fix).
// Rejected seconds are NaN in the effort series, so no best-effort window spans them. Power is dropped on the same
// seconds, and where it is far above what the kept speed implies. Nothing here deletes a record: a record is the
// fastest window of kept seconds, flagged when a second in it is unverified.
import type { Config } from './config';
import type { RunSeries } from './runseries';
import { bestWindowAt } from './runseries';
import { lowerBound, type RunGps } from './sessions';
import { haversine } from './parse/gpx';
import { median } from './stats';

export type ArtefactReason = 'gps' | 'power' | 'cadence' | 'hr' | 'uncorroborated' | 'powerSpike';
export const ARTEFACT_REASONS: ArtefactReason[] = ['gps', 'power', 'cadence', 'hr', 'uncorroborated', 'powerSpike'];

/** Per-second check of the effort series: 0 not suspect, 1 suspect and backed by evidence, 2 suspect and kept without
 * evidence (unverified). */
export const CHECK_PLAIN = 0, CHECK_CORROBORATED = 1, CHECK_UNVERIFIED = 2;

export interface RunArtefacts {
  rejectedSec: number; // speed seconds rejected
  reasons: Record<ArtefactReason, number>; // seconds by reason (powerSpike: power seconds)
  corroboratedSec: number; // suspect seconds kept because the evidence backs them
  unverifiedSec: number; // suspect seconds kept with no evidence either way
  priorKmh: number;
  priorSource: 'personal' | 'default';
  hasPower: boolean;
  hasSteps: boolean;
}

export interface ArtefactSummary {
  runs: number; // runs with at least one rejected second
  seconds: number; // speed seconds rejected
  reasons: Record<ArtefactReason, number>;
  corroboratedSec: number;
  unverifiedSec: number;
}

export const zeroReasons = (): Record<ArtefactReason, number> => ({ gps: 0, power: 0, cadence: 0, hr: 0, uncorroborated: 0, powerSpike: 0 });

/** What else the watch measured during the run, on the run's clock (seconds from its start). */
export interface Evidence {
  /** Apple's running power at each speed sample (W), NaN where none is within powerMatchSec */
  power?: number[];
  /** the run's watts per km/h (NaN: no power) */
  wPerKmh?: number;
  /** the run has power on enough of its running samples for power to decide */
  hasPower?: boolean;
  /** steps per minute per second (RunSeries.cadence), length 0 when none */
  cadence?: Float64Array;
  /** heart rate per second (RunSeries.hr) */
  hr?: Float64Array;
  /** the route's speed (km/h) per second, NaN where none */
  gpsKmh?: Float64Array | null;
}

export interface Flags {
  why: (ArtefactReason | null)[];
  /** CHECK_* per sample */
  check: Uint8Array;
}

/** The run's own speed samples (time from the run start, km/h), or its per-second GPS values. */
function samplesOf(rs: RunSeries, sampleT: Float64Array, sampleV: Float64Array, maxKmh: number): { t: number[]; v: number[] } {
  const t: number[] = [], v: number[] = [];
  if (rs.speedSource === 'samples') {
    const a = lowerBound(sampleT, rs.t0), b = lowerBound(sampleT, rs.t0 + rs.L);
    for (let i = a; i < b; i++)
      if (sampleV[i] >= 0 && sampleV[i] <= maxKmh) {
        t.push(sampleT[i] - rs.t0);
        v.push(sampleV[i]);
      }
  } else
    for (let i = 0; i < rs.speed.length; i++)
      if (Number.isFinite(rs.speed[i])) {
        t.push(i);
        v.push(rs.speed[i]);
      }
  return { t, v };
}

/** The route's speed (km/h) on the run's grid, NaN where there is none. */
export function gpsOnGrid(rs: RunSeries, g: RunGps | undefined): Float64Array | null {
  if (!g) return null;
  const out = new Float64Array(rs.L).fill(NaN);
  for (let i = 0; i < rs.L; i++) {
    const j = Math.floor(rs.t0 + i - g.t0);
    if (j >= 0 && j < g.speed.length && Number.isFinite(g.speed[j])) out[i] = g.speed[j] * 3.6;
  }
  return out;
}

/** Apple's power matched to each speed sample, the run's watts per km/h, and whether power can decide. */
export function powerEvidence(t: number[], v: number[], t0: number, powT: Float64Array, powV: Float64Array, c: Config, fallbackWPerKmh = NaN): Pick<Evidence, 'power' | 'wPerKmh' | 'hasPower'> & { ownRatio: boolean } {
  const k = c.performance.artefact;
  const power = t.map(() => NaN);
  if (!powT.length) return { power, wPerKmh: NaN, hasPower: false, ownRatio: false };
  for (let i = 0; i < t.length; i++) {
    const at = t0 + t[i];
    let j = lowerBound(powT, at - k.powerMatchSec), best = NaN, bestD = Infinity;
    for (; j < powT.length && powT[j] <= at + k.powerMatchSec; j++) {
      const d = Math.abs(powT[j] - at);
      if (d < bestD && powV[j] >= c.performance.powerMin && powV[j] <= c.performance.powerMax) (bestD = d, best = powV[j]);
    }
    power[i] = best;
  }
  // watts per km/h from steady samples only (both neighbours within powerSteadyPct): power and speed are not in step
  // while you speed up or slow down. Too few in this run: the ratio of your earlier runs.
  const ratios: number[] = [];
  let running = 0, withPower = 0;
  const near = (a: number, b: number) => Math.abs(a - b) <= (k.powerSteadyPct / 100) * b;
  for (let i = 0; i < t.length; i++) {
    if (!(v[i] >= k.powerRatioMinKmh)) continue;
    running++;
    if (!Number.isFinite(power[i])) continue;
    withPower++;
    if (i > 0 && i + 1 < t.length && near(v[i - 1], v[i]) && near(v[i + 1], v[i])) ratios.push(power[i] / v[i]);
  }
  const hasPower = running > 0 && withPower >= k.powerCoverMin * running;
  const ownRatio = ratios.length >= k.powerRatioMinN;
  return { power, wPerKmh: ownRatio ? median(ratios) : fallbackWPerKmh, hasPower: hasPower && (ownRatio || Number.isFinite(fallbackWPerKmh)), ownRatio };
}

/** Rolling median of the samples within ±sec of each sample (time-based). */
function contextMedian(t: number[], v: number[], sec: number): number[] {
  const out: number[] = new Array(t.length).fill(NaN);
  let a = 0, b = 0;
  const buf: number[] = [];
  for (let i = 0; i < t.length; i++) {
    while (t[a] < t[i] - sec) a++;
    while (b < t.length && t[b] <= t[i] + sec) b++;
    buf.length = 0;
    for (let j = a; j < b; j++) buf.push(v[j]);
    out[i] = median(buf);
  }
  return out;
}

type Verdict = 'support' | 'contradict' | 'none';

/** Which samples are artefacts (with the reason), and which suspect samples were kept with or without evidence. */
export function flagSamples(t: number[], v: number[], priorKmh: number, ev: Evidence, c: Config): Flags {
  const k = c.performance.artefact;
  const gapSec = c.performance.gridGapSec;
  const n = t.length;
  const why: (ArtefactReason | null)[] = new Array(n).fill(null);
  const check = new Uint8Array(n);
  if (!n) return { why, check };
  const hold = (i: number) => Math.min(gapSec, i + 1 < n ? t[i + 1] - t[i] : i > 0 ? t[i] - t[i - 1] : 1);
  // suspect samples: above the prior, or a burst above the surrounding speed
  const ctx = contextMedian(t, v, k.contextSec);
  const above = (i: number) => v[i] > priorKmh;
  const suspect = (i: number) => above(i) || (v[i] >= ctx[i] * k.burstRatio && v[i] - ctx[i] >= k.burstMinDiffKmh);
  // missing power is evidence only where the watch wrote power on nearly every sample around it (round 4, I7): the
  // share of the samples within ±powerLocalSec that are not suspect themselves and have power (prefix sums)
  const pw = ev.power;
  const nIdx = new Float64Array(n + 1), withP = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const r = suspect(i) ? 0 : 1;
    nIdx[i + 1] = nIdx[i] + r;
    withP[i + 1] = withP[i] + (r && pw && Number.isFinite(pw[i]) ? 1 : 0);
  }
  const localCover = new Float64Array(n);
  for (let i = 0, la = 0, lb = 0; i < n; i++) {
    while (t[la] < t[i] - k.powerLocalSec) la++;
    while (lb < n && t[lb] <= t[i] + k.powerLocalSec) lb++;
    const m = nIdx[lb] - nIdx[la];
    localCover[i] = m > 0 ? (withP[lb] - withP[la]) / m : 0;
  }
  // 1. power, per sample
  // the sample's power, or the next sample's (Apple's power trails a change of speed by about one sample)
  const powerVerdict = (i: number): Verdict => {
    if (!ev.hasPower || !ev.power || !(ev.wPerKmh! > 0)) return 'none';
    const pw = ev.power;
    const next = i + 1 < n && t[i + 1] - t[i] <= gapSec ? pw[i + 1] : NaN;
    const p = Math.max(Number.isFinite(pw[i]) ? pw[i] : -Infinity, Number.isFinite(next) ? next : -Infinity);
    const missing = localCover[i] >= k.powerLocalCoverMin ? 'contradict' : 'none';
    if (!Number.isFinite(p)) return missing;
    if (v[i] <= (p / ev.wPerKmh!) * k.speedPerPowerMax) return 'support';
    // only the next sample's power, and it does not back this one: as missing (the next sample may be slower)
    return Number.isFinite(pw[i]) ? 'contradict' : missing;
  };
  // GPS on every sample: the route's fastest second within ±gpsWinSec/2 (the route is smoothed and lags)
  const g = ev.gpsKmh;
  const gpsNear = (s: number) => {
    if (!g) return NaN;
    let mx = -Infinity, m = 0;
    for (let i = Math.max(0, Math.floor(s - k.gpsWinSec / 2)); i <= Math.min(g.length - 1, Math.floor(s + k.gpsWinSec / 2)); i++)
      if (Number.isFinite(g[i])) (mx = Math.max(mx, g[i]), m++);
    return m >= k.gpsWinSec / 2 ? mx : NaN;
  };
  for (let i = 0; i < n; i++) {
    const r = gpsNear(t[i]);
    if (Number.isFinite(r) && v[i] > r * k.gpsMaxRatio && v[i] - r > k.gpsMinDiffKmh && powerVerdict(i) !== 'support') why[i] = 'gps';
  }
  // per-second evidence over [s0, s1)
  const cadenceOver = (s0: number, s1: number) => {
    const cad = ev.cadence;
    if (!cad || !cad.length) return NaN;
    let sum = 0, m = 0, all = 0;
    for (let s = Math.max(0, Math.floor(s0)); s < Math.min(cad.length, Math.ceil(s1)); s++) {
      all++;
      if (Number.isFinite(cad[s])) (sum += cad[s], m++);
    }
    return all && m >= k.stepCoverMin * all ? sum / m : NaN;
  };
  const hrRange = (s0: number, s1: number, f: (a: number, b: number) => number, init: number) => {
    const hr = ev.hr;
    if (!hr) return NaN;
    let x = init, m = 0;
    for (let s = Math.max(0, Math.floor(s0)); s < Math.min(hr.length, Math.ceil(s1)); s++) if (Number.isFinite(hr[s])) (x = f(x, hr[s]), m++);
    return m ? x : NaN;
  };
  for (let i = 0; i < n; i++) {
    if (!suspect(i)) continue;
    let b = i;
    while (b + 1 < n && suspect(b + 1) && t[b + 1] - t[b] <= gapSec) b++;
    const s0 = t[i], s1 = t[b] + hold(b), dur = s1 - s0;
    // the span's mean speed over time
    let dist = 0;
    for (let x = i; x <= b; x++) dist += v[x] * hold(x);
    const vMean = dist / Math.max(1e-9, dur);
    const anyAbove = (() => {
      for (let x = i; x <= b; x++) if (above(x)) return true;
      return false;
    })();
    // 2. cadence and stride over the span; 3. heart rate (effort only: not for speed above the prior); with none, the
    // span must last long enough
    const cad = cadenceOver(s0, s1);
    let verdict: Verdict = 'none', reason: ArtefactReason = 'uncorroborated', veto = false;
    if (Number.isFinite(cad)) {
      const stride = vMean / 3.6 / (cad / 60);
      verdict = cad >= c.performance.runCadenceSpm && stride <= k.strideMaxM ? 'support' : 'contradict';
      reason = 'cadence';
      // only a clear contradiction overrides power: walking cadence, or a stride far too long (the 10-s cadence lags
      // a burst from a standstill, so a borderline stride is not enough)
      veto = cad < k.vetoMaxSpm || stride > k.vetoStrideM;
    } else if (!anyAbove) {
      const pre = hrRange(s0 - k.hrPreSec, s0 + 1, Math.min, Infinity);
      const post = hrRange(s0, s1 + k.hrResponseSec, Math.max, -Infinity);
      if (Number.isFinite(pre) && Number.isFinite(post)) {
        verdict = post - pre >= k.hrRiseBpm ? 'support' : 'contradict';
        reason = 'hr';
      }
    }
    const fallback: Verdict = verdict === 'none' ? (dur >= (anyAbove ? k.sustainSec : k.burstMinSec) ? 'none' : 'contradict') : verdict;
    for (let x = i; x <= b; x++) {
      if (why[x]) continue;
      // 1. power decides where it has a verdict, except that a clear cadence contradiction (walking cadence, or a
      // stride too long for the speed) vetoes it: Apple's power is computed from speed, so their agreement is partly
      // circular (round 4, I7)
      const pv = powerVerdict(x);
      if (reason === 'cadence' && verdict === 'contradict' && (veto || pv !== 'support')) why[x] = 'cadence';
      else if (pv === 'support') check[x] = CHECK_CORROBORATED;
      else if (pv === 'contradict') why[x] = 'power';
      else if (fallback === 'contradict') why[x] = reason;
      else check[x] = fallback === 'support' ? CHECK_CORROBORATED : CHECK_UNVERIFIED;
    }
    i = b;
  }
  return { why, check };
}

/** The per-second effort series: each second takes the sample that holds it (as on the speed grid); seconds held by a
 * rejected sample are NaN. `checkOut` gets each second's CHECK_* value. */
function effortGrid(rs: RunSeries, t: number[], f: Flags, reasons: Record<ArtefactReason, number>, gapSec: number, checkOut: Uint8Array): Float64Array {
  const out = Float64Array.from(rs.speed);
  for (let i = 0; i < t.length; i++) {
    if (!f.why[i] && !f.check[i]) continue;
    const a = Math.max(0, Math.floor(t[i]));
    const b = rs.speedSource !== 'samples' ? a + 1 : Math.min(rs.L, Math.floor(Math.min(i + 1 < t.length ? t[i + 1] : t[i] + gapSec, t[i] + gapSec)));
    for (let s = a; s < Math.min(b, out.length); s++) {
      if (!Number.isFinite(out[s])) continue;
      if (f.why[i]) {
        out[s] = NaN;
        reasons[f.why[i]!]++;
      } else checkOut[s] = f.check[i];
    }
  }
  return out;
}

/** Fastest window covering `meters` in a per-second speed series (NaN breaks a window), with its seconds. */
export function fastestWindow(speed: Float64Array, meters: number, floorKmh: number): { sec: number; a: number; b: number } {
  let best = { sec: Infinity, a: -1, b: -1 };
  let a = 0, dist = 0;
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
      // the distance over `meters` is trimmed from the slower end of the window, as far as that end's second covers it
      // (the shrink loop above keeps it under the first second's distance). Trimming the last second regardless let a
      // window ending in a near-stop subtract many seconds (100 m in 11.5 s at 15.5 km/h, found in round 3).
      const over = dist - meters, va = speed[a] / 3.6, vb = speed[b] / 3.6;
      const sec = b - a + 1 - (vb < va && over <= vb ? over / vb : over / va);
      if (sec < best.sec) best = { sec, a, b };
    }
  }
  return best;
}

/** Where a run was at epoch second t: the nearest route point within 30 s, else null (round 6, M4). */
export function whereAt(g: RunGps | undefined, t: number): [number, number] | null {
  const r = g?.route;
  if (!r || !r.t.length) return null;
  const i = lowerBound(r.t, t);
  const j = [i - 1, i].filter((x) => x >= 0 && x < r.t.length).sort((a, b) => Math.abs(r.t[a] - t) - Math.abs(r.t[b] - t))[0];
  return j !== undefined && Math.abs(r.t[j] - t) <= 30 && Number.isFinite(r.lat[j]) && Number.isFinite(r.lon[j]) ? [r.lat[j], r.lon[j]] : null;
}

/**
 * The speed confirmed by repetition (round 5, I7; round 6, M4): the highest set of `n` runs (one per day) whose bursts
 * have a position, are pairwise at least `apartM` apart, and agree (the set's lowest ≥ `agree` × its highest); the
 * set's lowest speed, else NaN. Exported for tests.
 */
export function repeatedSpeed(xs: { kmh: number; at: [number, number] | null }[], n: number, agree: number, apartM: number): number {
  const s = xs.filter((x) => x.at).sort((a, b) => b.kmh - a.kmh);
  for (let i = 0; i + n <= s.length; i++) {
    const pick = [s[i]];
    for (let j = i + 1; j < s.length && pick.length < n; j++) if (pick.every((p) => haversine(p.at![0], p.at![1], s[j].at![0], s[j].at![1]) >= apartM)) pick.push(s[j]);
    if (pick.length === n && pick[n - 1].kmh >= agree * pick[0].kmh) return pick[n - 1].kmh;
  }
  return NaN;
}

/**
 * Cleans every run's speed and power for efforts, in date order, so each run's soft prior comes only from runs before
 * it (and from what was kept in them, so it rises when you get faster). Sets `rs.effortSpeed`, `rs.effortPower`,
 * `rs.effortCheck` and `rs.artefacts`; returns the summary for the analysis.
 */
export function cleanEffortSeries(
  series: Map<number, RunSeries>,
  runDays: Map<number, number>,
  sampleT: Float64Array,
  sampleV: Float64Array,
  gps: Map<number, RunGps>,
  c: Config,
  powerT: Float64Array = new Float64Array(0),
  powerV: Float64Array = new Float64Array(0),
): ArtefactSummary {
  const k = c.performance.artefact, p = c.performance;
  const ids = [...series.keys()].filter((id) => series.get(id)!.speed.length === series.get(id)!.L).sort((x, y) => runDays.get(x)! - runDays.get(y)! || series.get(x)!.t0 - series.get(y)!.t0 || x - y);
  const bests: { day: number; kmh: number }[] = []; // best kept priorWindowSec speed of earlier runs
  const unverifiedBests: { day: number; kmh: number; at: [number, number] | null }[] = []; // best priorWindowSec speed holding unverified seconds, and where
  const ratios: { day: number; w: number }[] = []; // watts per km/h of earlier runs
  const sum: ArtefactSummary = { runs: 0, seconds: 0, reasons: zeroReasons(), corroboratedSec: 0, unverifiedSec: 0 };
  const rank = (xs: number[], r: number) => [...xs].sort((a, b) => b - a)[Math.min(r, xs.length) - 1];
  for (const id of ids) {
    const rs = series.get(id)!;
    const day = runDays.get(id)!;
    const earlier = bests.filter((e) => e.day < day);
    // round 5, I7: unverified bursts never raise the prior one by one, but a speed reached in repeatRuns separate
    // earlier runs (on different days, within repeatDays) counts as confirmed by repetition: the repeatRuns-th best of
    // those runs' unverified 10-s speeds joins the earlier bests, once for each of those runs
    // round 6, M4: those runs' speeds must agree (the lowest ≥ repeatAgree × the highest) and their bursts must be at
    // least repeatMinApartM apart, so a spike that recurs at one spot of one route does not confirm itself
    const perDay = new Map<number, { kmh: number; at: [number, number] | null }>();
    for (const e of unverifiedBests) if (e.day < day && e.day >= day - k.repeatDays && !(e.kmh <= (perDay.get(e.day)?.kmh ?? -Infinity))) perDay.set(e.day, e);
    const repeated = repeatedSpeed([...perDay.values()], k.repeatRuns, k.repeatAgree, k.repeatMinApartM);
    const pool = [...earlier.map((e) => e.kmh), ...(Number.isFinite(repeated) ? Array<number>(k.repeatRuns).fill(repeated) : [])];
    const personal = new Set(earlier.map((e) => e.day)).size >= k.priorMinRuns ? k.priorMult * rank(pool, k.priorRank) : NaN;
    const priorKmh = Math.min(p.maxKmh, Math.max(k.priorFloorKmh, Number.isFinite(personal) ? personal : -Infinity));
    const { t, v } = samplesOf(rs, sampleT, sampleV, p.maxKmh);
    const g = gpsOnGrid(rs, gps.get(id));
    const earlierR = ratios.filter((x) => x.day < day).map((x) => x.w);
    const pe = powerEvidence(t, v, rs.t0, powerT, powerV, c, earlierR.length ? median(earlierR) : NaN);
    if (pe.ownRatio) ratios.push({ day, w: pe.wPerKmh! });
    const ev: Evidence = { ...pe, cadence: rs.cadence, hr: rs.hr, gpsKmh: rs.speedSource === 'samples' ? g : null };
    // the cadence evidence uses the walk/run split as of this run (round 5, I6)
    const f = flagSamples(t, v, priorKmh, ev, rs.cadSplitSpm !== undefined ? { ...c, performance: { ...c.performance, runCadenceSpm: rs.cadSplitSpm } } : c);
    const reasons = zeroReasons();
    const check = new Uint8Array(rs.L);
    const effortSpeed = effortGrid(rs, t, f, reasons, p.gridGapSec, check);
    // power: dropped where speed was rejected, and where far above what the kept speed implies
    const effortPower = Float64Array.from(rs.power);
    for (let i = 0; i < effortPower.length; i++) {
      if (!Number.isFinite(effortPower[i]) || i >= effortSpeed.length) continue;
      if (Number.isFinite(rs.speed[i]) && !Number.isFinite(effortSpeed[i])) effortPower[i] = NaN;
      else if (pe.wPerKmh! > 0 && effortSpeed[i] >= k.powerRatioMinKmh && effortPower[i] / pe.wPerKmh! > k.powerSpikeRatio * effortSpeed[i]) {
        effortPower[i] = NaN;
        reasons.powerSpike++;
      }
    }
    const rejectedSec = reasons.gps + reasons.power + reasons.cadence + reasons.hr + reasons.uncorroborated;
    let corroboratedSec = 0, unverifiedSec = 0;
    for (let i = 0; i < check.length; i++) if (check[i] === CHECK_CORROBORATED) corroboratedSec++;
    else if (check[i] === CHECK_UNVERIFIED) unverifiedSec++;
    rs.effortSpeed = effortSpeed;
    rs.effortPower = effortPower;
    rs.effortCheck = check;
    rs.artefacts = { rejectedSec, reasons, corroboratedSec, unverifiedSec, priorKmh, priorSource: Number.isFinite(personal) && personal > k.priorFloorKmh ? 'personal' : 'default', hasPower: !!pe.hasPower, hasSteps: (rs.cadence?.length ?? 0) > 0 };
    if (rejectedSec + reasons.powerSpike > 0) sum.runs++;
    sum.seconds += rejectedSec;
    sum.corroboratedSec += corroboratedSec;
    sum.unverifiedSec += unverifiedSec;
    for (const r of ARTEFACT_REASONS) sum.reasons[r] += reasons[r];
    // what this run kept feeds later runs' prior
    // (verified seconds only: an unconfirmed burst must not raise the next runs' prior; round 4, M7)
    const best = bestWindowAt(Float64Array.from(effortSpeed, (x, i) => (check[i] === CHECK_UNVERIFIED ? NaN : x)), k.priorWindowSec, false).value;
    if (Number.isFinite(best)) bests.push({ day, kmh: best });
    const bw = bestWindowAt(effortSpeed, k.priorWindowSec, false), bestAny = bw.value;
    if (Number.isFinite(bestAny) && !(bestAny <= best)) unverifiedBests.push({ day, kmh: bestAny, at: whereAt(gps.get(id), rs.t0 + bw.start + k.priorWindowSec / 2) });
  }
  return sum;
}
