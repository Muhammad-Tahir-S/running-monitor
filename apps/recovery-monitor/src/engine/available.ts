// What this export contains, per kind of data. Modules and screens check this list before computing or showing
// anything, so a person without a watch (or without running power, sleep tracking, etc.) sees only what their data
// supports. Counts and first/last dates only; no values.
import type { RawData, RawWorkout, Series } from './types';
import { dayToIso, localDay } from './time';

export interface Available {
  n: number;
  first: string | null;
  last: string | null;
}

export type AvailableKey =
  | 'workouts' | 'runs' | 'runRoutes' | 'watchWorkouts' | 'workoutHeartRate' | 'watchHeartRate' | 'sleepWatch' | 'sleepOther'
  | 'hrvBeats' | 'breathingRate' | 'wristTemperature' | 'bloodOxygen' | 'restingHeartRate' | 'walkingHeartRate'
  | 'effortScores' | 'runSpeed' | 'runPower' | 'runForm' | 'intervalSteps' | 'bodyMass' | 'vo2Max';

function span(days: number[]): Available {
  if (!days.length) return { n: 0, first: null, last: null };
  let lo = Infinity, hi = -Infinity;
  for (const d of days) {
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return { n: days.length, first: dayToIso(lo), last: dayToIso(hi) };
}
const seriesDays = (s: Series | undefined, keep: (i: number) => boolean = () => true) => {
  const out: number[] = [];
  if (!s) return out;
  for (let i = 0; i < s.t.length; i++) if (Number.isFinite(s.v[i]) && keep(i)) out.push(localDay(s.t[i], s.off[i]));
  return out;
};

export function dataAvailable(raw: RawData, workouts: RawWorkout[]): Record<AvailableKey, Available> {
  const watch = (src: number) => raw.sources[src]?.isWatch ?? false;
  const wd = (f: (w: RawWorkout) => boolean) => workouts.filter(f).map((w) => localDay(w.t, w.off));
  const runs = (w: RawWorkout) => w.type === 'Running';
  const sl = raw.sleep;
  const sleepDays = (isWatch: boolean) => {
    const out: number[] = [];
    for (let i = 0; i < sl.t.length; i++) if (watch(sl.src[i]) === isWatch && /^Asleep/.test(sl.stage[i])) out.push(localDay(sl.t2[i], sl.off[i]));
    return out;
  };
  const hr = raw.records.HeartRate;
  return {
    workouts: span(wd(() => true)),
    runs: span(wd(runs)),
    runRoutes: span(wd((w) => runs(w) && !!w.route && !!raw.routes[w.route])),
    watchWorkouts: span(wd((w) => watch(w.src))),
    workoutHeartRate: span(wd((w) => Number.isFinite(w.hrAvg))),
    watchHeartRate: span(seriesDays(hr, (i) => watch(hr.src[i]))),
    sleepWatch: span(sleepDays(true)),
    sleepOther: span(sleepDays(false)),
    hrvBeats: span(raw.hrv.t.map((t, i) => (raw.hrv.rmssd[i] > 0 ? localDay(t, raw.hrv.off[i]) : NaN)).filter(Number.isFinite)),
    breathingRate: span(seriesDays(raw.records.RespiratoryRate)),
    wristTemperature: span(seriesDays(raw.records.AppleSleepingWristTemperature)),
    bloodOxygen: span(seriesDays(raw.records.OxygenSaturation)),
    restingHeartRate: span(seriesDays(raw.records.RestingHeartRate)),
    walkingHeartRate: span(seriesDays(raw.records.WalkingHeartRateAverage)),
    effortScores: span([...seriesDays(raw.records.WorkoutEffortScore), ...seriesDays(raw.records.EstimatedWorkoutEffortScore)]),
    runSpeed: span(seriesDays(raw.records.RunningSpeed)),
    runPower: span(seriesDays(raw.records.RunningPower)),
    runForm: span(seriesDays(raw.records.RunningGroundContactTime)),
    intervalSteps: span(wd((w) => w.steps.length >= 2)),
    bodyMass: span(seriesDays(raw.records.BodyMass)),
    vo2Max: span(seriesDays(raw.records.VO2Max)),
  };
}
