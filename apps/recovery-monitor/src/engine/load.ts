// Continuous load (METHOD §5): one load per session on the person's own TRIMP scale, daily loads, the personal load
// band (today's load as a percentile of your own training days) and the fitness and fatigue lines.
import type { Config } from './config';
import type { PersonalValue, Session } from './types';
import { groupOf } from './activity';
import { median, quantile } from './stats';
import { dayToIso } from './time';

export interface SessionLoad {
  trimp: number; // HR-based, recovery-group parts excluded
  srpe: number; // Σ part effort × part minutes (rated parts only), NaN if none
  effortUsed: number;
  effortAssumed: boolean; // assumed = load.assumedEffort
  factor: PersonalValue; // TRIMP per sRPE unit used for conversion
  load: number; // the session load used everywhere
  basis: 'trimp' | 'srpe' | 'max(trimp,srpe)' | 'duration-default' | 'none';
}

export type Band = 'rest' | 'low' | 'mid' | 'high' | 'very-high' | 'unknown';
export interface DayLoad {
  day: number;
  load: number;
  countedLoad: number; // load from the activity groups that count toward recovery (Phase 5)
  band: Band; // 'unknown' when there are too few earlier training days for a percentile ...
  labelBand?: Band; // ... then this band, from the day's session label, is used instead
  pct: number; // share of earlier training days in the window with a load at or below today's
  cut: { p33: number; p67: number; p90: number; n: number };
}

const ENDURANCE = new Set(['run', 'cycle', 'swim', 'cardio', 'walk']);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** HR TRIMP of a session's non-recovery parts. */
export function hrTrimp(s: Session): number {
  if (!s.parts?.length) return Number.isFinite(s.trimp) && s.group !== 'recovery' ? s.trimp : 0;
  let t = 0;
  for (const p of s.parts) if (groupOf(p.type) !== 'recovery' && Number.isFinite(p.trimp)) t += p.trimp;
  return t;
}

/** sRPE of a session: effort × minutes over its rated non-recovery parts (NaN when none is rated) and their minutes. */
export function srpeOf(s: Session): { srpe: number; ratedMin: number; min: number } {
  let srpe = 0, rated = 0, min = 0;
  for (const p of s.parts ?? []) {
    if (groupOf(p.type) === 'recovery') continue;
    min += p.min;
    if (Number.isFinite(p.effort)) {
      srpe += p.effort * p.min;
      rated += p.min;
    }
  }
  return { srpe: rated > 0 ? srpe : NaN, ratedMin: rated, min };
}

/** TRIMP per sRPE unit at day D: the median over rated endurance sessions with heart rate in [D − factorDays, D). */
export function sessionFactor(rated: { day: number; ratio: number }[], D: number, c: Config): PersonalValue {
  const k = c.load;
  const inWin = rated.filter((x) => x.day >= D - k.factorDays && x.day < D).map((x) => x.ratio);
  if (inWin.length >= k.factorMinSessions) return { value: median(inWin), source: 'trimp-per-srpe-180d', detail: `median TRIMP per effort-minute of ${inWin.length} rated endurance sessions`, window: `last ${k.factorDays} days to ${dayToIso(D)}`, n: inWin.length, confidence: inWin.length >= 3 * k.factorMinSessions ? 'high' : 'medium' };
  // fallback: all earlier history only, never sessions after D (review I2)
  const earlier = rated.filter((x) => x.day < D).map((x) => x.ratio);
  if (earlier.length) return { value: median(earlier), source: 'trimp-per-srpe-export', detail: `median over all ${earlier.length} earlier rated endurance sessions (fewer than ${k.factorMinSessions} recently)`, window: `all history to ${dayToIso(D)}`, n: earlier.length, confidence: 'low' };
  return { value: k.factorDefault, source: 'config-fallback', detail: `no rated endurance sessions with heart rate: the default ${k.factorDefault}`, window: 'all history', n: 0, confidence: 'default' };
}

/** The load of each session (METHOD §5). Sessions in time order. */
export function sessionLoads(sessions: Session[], c: Config): void {
  const k = c.load;
  const rated: { day: number; ratio: number }[] = [];
  for (const s of sessions) {
    const t = hrTrimp(s);
    const sr = srpeOf(s);
    if (ENDURANCE.has(s.group) && s.hrMode !== 'none' && t > 0 && sr.srpe > 0) rated.push({ day: s.day, ratio: t / sr.srpe });
  }
  // the fallback uses every earlier rated endurance session; recent ones are preferred
  const factorCache = new Map<number, PersonalValue>();
  for (const s of sessions) {
    const t = hrTrimp(s);
    const sr = srpeOf(s);
    if (!factorCache.has(s.day)) factorCache.set(s.day, sessionFactor(rated, s.day, c));
    const factor = factorCache.get(s.day)!;
    const f = factor.value;
    const hasHr = s.hrMode !== 'none' && t > 0;
    const rated_ = Number.isFinite(sr.srpe);
    let load = 0, basis: SessionLoad['basis'] = 'none', effortAssumed = false, effortUsed = rated_ ? sr.srpe / Math.max(sr.ratedMin, 1e-9) : NaN;
    if (s.group === 'recovery') {
      load = 0;
      basis = 'none';
    } else if (s.group === 'strength') {
      if (rated_) {
        load = sr.srpe * f;
        basis = 'srpe';
      } else {
        load = k.assumedEffort * sr.min * f;
        basis = 'duration-default'; // the effort was assumed, whether or not there was heart rate (review M5)
        effortAssumed = true;
        effortUsed = k.assumedEffort;
      }
    } else if (!hasHr) {
      if (rated_) {
        load = sr.srpe * f;
        basis = 'srpe';
      } else {
        load = k.assumedEffort * sr.min * f;
        basis = 'duration-default';
        effortAssumed = true;
        effortUsed = k.assumedEffort;
      }
    } else if (ENDURANCE.has(s.group)) {
      load = t;
      basis = 'trimp';
    } else if (rated_) {
      load = Math.max(t, sr.srpe * f);
      basis = 'max(trimp,srpe)';
    } else {
      load = t;
      basis = 'trimp';
    }
    s.load = { trimp: t, srpe: sr.srpe, effortUsed, effortAssumed, factor, load, basis };
  }
}

/** Daily load bands (causal): today's load against training days in [D − bandDays, D). */
export function dayLoads(sessions: Session[], firstDay: number, lastDay: number, counts: (s: Session) => boolean, c: Config): DayLoad[] {
  const k = c.load;
  const byDay = new Map<number, { load: number; counted: number; label: string }>();
  const rankOf = (s: Session) => (s.cls === 'hard+long' ? 4 : s.cls === 'hard' ? 3 : s.cls === 'long' || s.label?.intensity === 'moderate' ? 2 : 1);
  for (const s of sessions) {
    const l = s.load?.load ?? 0;
    if (!(l > 0)) continue;
    const o = byDay.get(s.day) ?? { load: 0, counted: 0, label: 'easy' };
    o.load += l;
    if (counts(s)) o.counted += l;
    const lab = rankOf(s) === 4 ? 'hard+long' : rankOf(s) === 3 ? 'hard' : rankOf(s) === 2 ? 'mid' : 'easy';
    const order = ['easy', 'mid', 'hard', 'hard+long'];
    if (order.indexOf(lab) > order.indexOf(o.label)) o.label = lab;
    byDay.set(s.day, o);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const out: DayLoad[] = [];
  for (let d = firstDay; d <= lastDay; d++) {
    const o = byDay.get(d);
    const counted = o?.counted ?? 0;
    const prior = (from: number) => days.filter((x) => x >= from && x < d).map((x) => byDay.get(x)!.counted).filter((x) => x > 0);
    let xs = prior(d - k.bandDays);
    if (xs.length < k.bandMinDays) xs = prior(-Infinity);
    const cut = xs.length ? { p33: r2(quantile(xs, k.bandPct.low)), p67: r2(quantile(xs, k.bandPct.high)), p90: r2(quantile(xs, k.bandPct.veryHigh)), n: xs.length } : { p33: NaN, p67: NaN, p90: NaN, n: 0 };
    let band: Band;
    const pct = xs.length ? xs.filter((x) => x <= counted).length / xs.length : NaN;
    if (!(counted > 0)) band = 'rest';
    else if (xs.length < k.bandMinDays) {
      // too few training days for a percentile: from the session label (hard → high, hard+long → very high, long or moderate → mid, easy → low)
      const labelBand: Band = o!.label === 'hard+long' ? 'very-high' : o!.label === 'hard' ? 'high' : o!.label === 'mid' ? 'mid' : 'low';
      out.push({ day: d, load: o?.load ?? 0, countedLoad: counted, band: 'unknown', labelBand, pct, cut });
      continue;
    } else band = counted >= cut.p90 ? 'very-high' : counted >= cut.p67 ? 'high' : counted >= cut.p33 ? 'mid' : 'low';
    out.push({ day: d, load: o?.load ?? 0, countedLoad: counted, band, pct, cut });
  }
  return out;
}

/** The band used for decisions: the percentile band, or the label band when there were too few training days. */
export const effectiveBand = (d: Pick<DayLoad, 'band' | 'labelBand'> | undefined): Band => (!d ? 'rest' : d.band === 'unknown' ? d.labelBand ?? 'unknown' : d.band);
export const isHighBand = (b: Band | string | undefined) => b === 'high' || b === 'very-high';

/** Exponentially weighted load with time constant `tau` days, starting at 0. */
export function ewma(xs: number[], tau: number): number[] {
  const lam = 1 - Math.exp(-1 / tau);
  const out: number[] = [];
  let v = 0;
  for (const x of xs) {
    v += lam * (x - v);
    out.push(v);
  }
  return out;
}
