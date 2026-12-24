// The session label: sport / structure / intensity / duration (METHOD §4). Structure says what kind of session it
// was (steady, run–walk 4:1, intervals…), intensity how hard it was for you (from your own zones, or sRPE against
// your own sessions for strength and sports), duration how long against your typical session of the same kind.
import type { Config } from './config';
import type { RawWorkout, Session } from './types';
import type { ActivityGroup } from './activity';
import { groupOf } from './activity';
import type { Anchors } from './anchors';
import type { RunSeries } from './runseries';
import { familyKey, type Structure, type StructureFamily } from './structure';
import { median, quantile } from './stats';
import { sportKey, lowerBound, type HrSamples } from './sessions';
import { speedDomain } from './zones';

export type Intensity = 'easy' | 'moderate' | 'hard' | 'hard-rated' | 'unrated' | 'unknown';
export type DurationClass = 'short' | 'normal' | 'long';

export interface SessionLabel {
  sport: ActivityGroup;
  family: StructureFamily | 'session'; // 'session' for strength/sport/other non-speed groups
  pattern: string | null; // 'run-walk 4:1', 'intervals medium', 'TraditionalStrengthTraining', 'intervals (HR)', '5 km'
  intensity: Intensity;
  intensityBasis: 'hr' | 'speed' | 'power' | 'hr-average' | 'srpe-relative' | 'effort' | 'none';
  domainMin: { easy: number; moderate: number; hard: number };
  duration: DurationClass;
  typMin: number;
  text: string; // 'Run / Run–walk 4:1 / Easy / Normal'
  srpe?: number; // effort × minutes, when rated
}

const SPORT_WORD: Record<string, string> = { run: 'Run', walk: 'Walk', cycle: 'Cycle', swim: 'Swim', cardio: 'Cardio', strength: 'Strength', intervals: 'Intervals', sport: 'Sport', recovery: 'Recovery', other: 'Other' };
const FAMILY_WORD: Record<string, string> = { steady: 'Steady', progressive: 'Progressive', variable: 'Variable', 'run-walk': 'Run–walk', intervals: 'Intervals', race: 'Race', unknown: 'Unknown structure', session: 'Session' };
const INTENSITY_WORD: Record<Intensity, string> = { easy: 'Easy', moderate: 'Moderate', hard: 'Hard', 'hard-rated': 'Hard (by your rating)', unrated: 'Unrated', unknown: 'Unknown intensity' };
const words = (t: string) => t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/ Training$/, '').toLowerCase().replace(/^./, (x) => x.toUpperCase());

export function raceLabel(m: number): string {
  return m === 1609.344 ? '1 mile' : m === 21097.5 ? 'half marathon' : m === 42195 ? 'marathon' : `${m / 1000} km`;
}

export function labelText(l: Pick<SessionLabel, 'sport' | 'family' | 'pattern' | 'intensity' | 'duration' | 'intensityBasis'>): string {
  const fam = l.family === 'session' ? (l.pattern && l.pattern !== 'intervals (HR)' ? words(l.pattern) : l.pattern === 'intervals (HR)' ? 'Intervals (HR)' : 'Session') : l.pattern ? l.pattern.replace(/^run-walk/, 'Run–walk').replace(/^intervals/, 'Intervals').replace(/^(\d|half|marathon)/, 'Race $1') : FAMILY_WORD[l.family];
  const inten = l.intensityBasis === 'srpe-relative' && (l.intensity === 'easy' || l.intensity === 'moderate' || l.intensity === 'hard') ? `sRPE ${l.intensity === 'easy' ? 'low' : l.intensity === 'moderate' ? 'mid' : 'high'}` : INTENSITY_WORD[l.intensity];
  const dur = l.sport === 'strength' ? '—' : l.duration[0].toUpperCase() + l.duration.slice(1);
  return `${SPORT_WORD[l.sport] ?? l.sport} / ${fam} / ${inten} / ${dur}`;
}

/** A walk is training when at least load.walkTrainingModerateMin of its minutes are moderate or hard. */
export const walkIsTraining = (dm: { moderate: number; hard: number }, c: Config) => dm.moderate + dm.hard >= c.load.walkTrainingModerateMin;

/** Rises of heart rate above `thr`, each followed by a fall of more than `drop` bpm before the next counts. */
export function hrOscillations(vs: ArrayLike<number>, thr: number, drop: number): number {
  let n = 0, armed = true, peak = -Infinity;
  for (let i = 0; i < vs.length; i++) {
    const h = vs[i];
    if (!Number.isFinite(h)) continue;
    if (armed && h >= thr) {
      n++;
      armed = false;
      peak = h;
    } else if (!armed) {
      if (h > peak) peak = h;
      if (h < peak - drop) armed = true;
    }
  }
  return n;
}

export interface LabelContext {
  workoutsById: Map<number, RawWorkout>;
  structures: Map<number, Structure>; // runs
  cycleStructures: Map<number, Structure>; // rides with power
  series: Map<number, RunSeries>; // runs and rides with power (speed = power for rides)
  hr: HrSamples;
  anchorsAt: (day: number) => Anchors;
  races?: Set<number>; // ids of the sessions tagged as races in the journal: the longest run of each tagged day (review M11)
  c: Config;
}

/** The family and pattern of a session (step 1). */
function structureOf(s: Session, x: LabelContext): { family: StructureFamily | 'session'; pattern: string | null; st: Structure | null } {
  const c = x.c;
  const mainId = s.mainWorkoutId ?? -1;
  const mainW = x.workoutsById.get(mainId) ?? s.workoutIds.map((id) => x.workoutsById.get(id)!).filter((w) => w && groupOf(w.type) === s.group).sort((a, b) => b.durationMin - a.durationMin)[0];
  if (s.group === 'run') {
    const st = mainW ? x.structures.get(mainW.id) ?? null : null;
    if (!st) return { family: 'unknown', pattern: null, st: null };
    // a race: tagged in the journal, or a continuous effort at a standard distance at 0.97 × LTHR or more
    const A = x.anchorsAt(s.day);
    const continuous = st.family === 'steady' || st.family === 'progressive' || st.family === 'variable';
    const km = s.groupKm;
    const dist = c.taxonomy.raceDistancesM.find((m) => Math.abs(km * 1000 - m) <= (c.taxonomy.raceTolPct / 100) * m);
    if ((x.races?.has(s.id) && dist !== undefined) || (continuous && dist !== undefined && s.mainHrAvg >= c.taxonomy.raceHrFrac * A.lthr.run.value)) return { family: 'race', pattern: raceLabel(dist!), st };
    if (x.races?.has(s.id)) return { family: 'race', pattern: Number.isFinite(km) ? `${km.toFixed(1)} km` : null, st };
    return { family: st.family, pattern: st.pattern, st };
  }
  if (s.group === 'cycle') {
    const st = mainW ? x.cycleStructures.get(mainW.id) ?? null : null;
    return st ? { family: st.family, pattern: st.pattern, st } : { family: 'unknown', pattern: null, st: null };
  }
  if (s.group === 'walk' || s.group === 'swim' || s.group === 'cardio') return { family: 'unknown', pattern: null, st: null };
  // strength, intervals, sport, other: the Apple workout type; HIIT and sports can show intervals in heart rate
  const type = mainW?.type ?? s.types[0];
  if ((s.group === 'intervals' || s.group === 'sport') && mainW) {
    const A = x.anchorsAt(s.day);
    const a = lowerBound(x.hr.t, mainW.t), b = lowerBound(x.hr.t, mainW.t2 + 1);
    const vs: number[] = [];
    for (let i = a; i < b; i++) if (x.hr.span[i] < 5) vs.push(x.hr.v[i]);
    if (vs.length / Math.max(1, mainW.durationMin) >= 4 && hrOscillations(vs, c.taxonomy.hrOscFrac * A.lthr[sportKey(s.group)].value, c.taxonomy.hrOscDropBpm) >= c.taxonomy.hrOscReps) return { family: 'session', pattern: 'intervals (HR)', st: null };
  }
  return { family: 'session', pattern: type, st: null };
}

/**
 * Label every session (sessions in time order). Sets `s.label` and re-derives the legacy class from it: hard + long →
 * hard+long, hard → hard, long → long, otherwise easy; "hard (by your rating)" counts as easy.
 */
export function labelSessions(sessions: Session[], x: LabelContext): void {
  const c = x.c;
  const t = c.taxonomy;
  const k = c.classify;
  const done: Session[] = [];
  for (const s of sessions) {
    if (s.cls === 'other' && s.group !== 'walk') {
      done.push(s);
      continue;
    }
    const A = x.anchorsAt(s.day);
    const sport = sportKey(s.group);
    const { family, pattern, st } = structureOf(s, x);
    // 2. intensity: domain minutes from the best basis available
    const dm = { easy: 0, moderate: 0, hard: 0 };
    let basis: SessionLabel['intensityBasis'] = 'none';
    const ownParts = s.parts.map((p, i) => ({ p, w: x.workoutsById.get(s.workoutIds[i]) })).filter(({ p }) => groupOf(p.type) !== 'recovery');
    const srpeGroup = s.group === 'strength' || s.group === 'sport' || s.group === 'other';
    const addMin = (d: 'easy' | 'moderate' | 'hard', min: number) => (dm[d] += min);
    if (!srpeGroup && ownParts.some(({ p }) => p.dense && p.hrHist.length > 1)) {
      basis = 'hr';
      for (const { p } of ownParts) {
        const h = p.hrHist;
        if (!h || h.length < 2) continue;
        const ps = sportKey(groupOf(p.type));
        const ce = A.easyCeiling[ps].value, lt = A.lthr[ps].value;
        for (let i = 1; i < h.length; i++) {
          const bpm = h[0] + i - 1;
          addMin(bpm < ce ? 'easy' : bpm < lt ? 'moderate' : 'hard', h[i] / 60);
        }
      }
    } else if (!srpeGroup && st && (s.group === 'run' || s.group === 'cycle')) {
      const id = s.mainWorkoutId ?? -1;
      const rs = x.series.get(id);
      const isPower = s.group === 'cycle';
      const ref = isPower ? A.ftp.value : A.cs.value;
      if (rs && rs.speed.length === rs.L && Number.isFinite(ref)) {
        basis = isPower ? 'power' : 'speed';
        for (let i = 0; i < rs.L; i++) {
          const v = rs.speed[i];
          if (!Number.isFinite(v) || v < (isPower ? c.performance.powerMin : c.structure.split.stopKmh)) continue;
          const d = isPower ? (v < c.zones.speedEasyFrac * ref ? 'easy' : v < c.zones.speedHardFrac * ref ? 'moderate' : 'hard') : speedDomain(v, A, c)!;
          addMin(d, 1 / 60);
        }
      }
    }
    if (basis === 'none' && !srpeGroup && Number.isFinite(s.mainHrAvg)) {
      basis = 'hr-average';
      addMin(s.mainHrAvg < A.easyCeiling[sport].value ? 'easy' : s.mainHrAvg < A.lthr[sport].value ? 'moderate' : 'hard', s.groupMin);
    }
    if (basis === 'none' && !srpeGroup && Number.isFinite(s.effort)) {
      basis = 'effort';
      addMin(s.effort <= t.effortScale.easyMax ? 'easy' : s.effort >= t.effortScale.hardMin ? 'hard' : 'moderate', s.groupMin);
    }
    let intensity: Intensity;
    const srpe = Number.isFinite(s.effort) ? s.effort * s.groupMin : NaN;
    const hardPhys = s.crit.atThreshold || s.crit.nearThreshold;
    if (srpeGroup && s.group !== 'strength' && hardPhys) {
      // sports and other sessions: heart rate at threshold still makes them hard (only strength ignores heart rate)
      basis = 'hr';
      intensity = 'hard';
    } else if (srpeGroup) {
      basis = 'srpe-relative';
      const type = pattern;
      if (!Number.isFinite(srpe)) intensity = 'unrated';
      else {
        const prior = done.filter((p) => p.group === s.group && p.label && p.label.pattern === type && p.day >= s.day - t.srpeDays && p.day < s.day && Number.isFinite(p.label.srpe ?? NaN)).map((p) => p.label!.srpe!);
        if (prior.length >= t.srpeMinRated) {
          const lo = quantile(prior, t.srpePct[0]), hi = quantile(prior, t.srpePct[1]);
          intensity = srpe >= hi ? 'hard' : srpe <= lo ? 'easy' : 'moderate';
        } else intensity = s.effort >= t.effortScale.hardMin ? 'hard' : s.effort <= t.effortScale.easyMax ? 'easy' : 'moderate';
        addMin(intensity as 'easy' | 'moderate' | 'hard', s.groupMin);
      }
    } else if (hardPhys || (s.crit.effort && !s.crit.effortContradicted)) intensity = 'hard';
    else if (s.crit.effortContradicted) intensity = 'hard-rated';
    else if (basis === 'none') intensity = 'unknown';
    else if (dm.moderate + dm.hard >= t.moderateMin || family === 'intervals' || family === 'race') intensity = 'moderate';
    else intensity = 'easy';
    // 3. duration against the typical session of the same sport and family (else the same sport)
    const same = done.filter((p) => p.group === s.group && p.cls !== 'other' && p.groupMin >= c.sessions.minRunMin && p.day < s.day);
    const recent = (xs: Session[]) => xs.filter((p) => p.day >= s.day - k.typicalWindowDays);
    const sameFam = recent(same.filter((p) => p.label?.family === family));
    const pool = sameFam.length >= k.typicalMinSessions ? sameFam : recent(same).length >= k.typicalMinSessions ? recent(same) : same;
    const typMin = pool.length ? median(pool.map((p) => p.groupMin)) : NaN;
    let duration: DurationClass = 'normal';
    if (s.group !== 'strength') {
      const minKm = s.group === 'run' ? k.longMinKm : k.longMinKmByGroup[s.group];
      const absMin = s.group === 'run' ? k.longAbsMin : k.longAbsMinByGroup[s.group];
      const byTime = s.group !== 'walk' && Number.isFinite(typMin) && s.groupMin >= k.longRel * typMin && s.groupMin >= k.longMinMin;
      const byAbs = absMin !== undefined && s.groupMin >= absMin;
      const byDist = minKm !== undefined && s.crit.longByDist;
      s.crit.longByTime = byTime;
      s.crit.longAbs = byAbs;
      if (byTime || byAbs || byDist) duration = 'long';
      else if (Number.isFinite(typMin) && s.groupMin <= t.shortRel * typMin) duration = 'short';
    } else {
      s.crit.longByTime = s.crit.longByDist = s.crit.longAbs = false;
    }
    s.typMin = typMin;
    const label: SessionLabel = { sport: s.group, family, pattern, intensity, intensityBasis: basis, domainMin: dm, duration, typMin, text: '', ...(Number.isFinite(srpe) ? { srpe } : {}) };
    label.text = labelText(label);
    s.label = label;
    // the legacy class, from the label
    if (!(s.cls === 'nodata' && (intensity === 'unknown' || intensity === 'unrated'))) {
      const hard = intensity === 'hard';
      const long = duration === 'long';
      // walks are training only when at least walkTrainingModerateMin minutes are moderate or hard (METHOD §5)
      const walkTraining = s.group === 'walk' && walkIsTraining(dm, c);
      s.cls = hard && long ? 'hard+long' : hard ? 'hard' : long ? 'long' : s.group === 'walk' && !walkTraining ? 'other' : 'easy';
      s.hardByRating = intensity === 'hard-rated';
    }
    done.push(s);
  }
}

export { familyKey };
