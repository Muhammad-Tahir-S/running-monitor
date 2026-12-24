// What the export supports and what is shown instead (METHOD §11; the review's degradation table). The wording lives
// here, in one table, so the screens and the status say the same thing.
import type { Config } from './config';
import type { MarkerEval, RawData, Session } from './types';

export interface Capabilities {
  nights: number;
  watch: boolean;
  denseHr: boolean;
  ratings: 'none' | 'some' | 'most';
  gps: boolean;
  speed: boolean;
  power: boolean;
  menstrual: boolean;
  extSources: string[]; // non-watch sources supplying markers
  mode: 'new-user' | 'unvalidated' | 'full' | 'no-watch';
  notes: { id: string; text: string }[];
}

/** The degradation table: id → what is shown instead. */
export const DEGRADE_NOTES: Record<string, (x: { c: Config; ext: string[]; hrZones?: boolean }) => string> = {
  // 'no-watch' (id kept for saved analyses): no overnight source at all, whatever records the workouts
  'no-watch': ({ hrZones }) => `Readiness needs overnight data (a watch, ring or strap worn to sleep).${hrZones ? '' : ' Load comes from your effort ratings or the workout duration, and zones are estimated from your age.'}`,
  'new-user': ({ c }) => `Building baseline: your markers need ${c.degrade.newUserNights} nights before they can be read. Recovery days use research defaults until then.`,
  unvalidated: ({ c }) => `Your markers are not validated yet: fewer than ${c.qualify.minHighPerHalf} high-load days in one half of your data. They can raise caution, never more, and recovery days lean on research defaults.`,
  'no-dense-hr': () => 'Time in zones needs per-second heart rate (newer watchOS); intensity comes from workout averages.',
  'no-ratings': ({ c }) => `No effort ratings: unrated strength sessions count as effort ${c.load.assumedEffort}. Rate your workouts in the Workout app, or here.`,
  'no-speed': () => 'No GPS or running speed: run structure is unknown unless the watch recorded interval steps, and there is no easy pace.',
  ext: ({ ext }) => `Overnight values from ${ext.join(', ')} are tested as separate markers and never mixed with the watch's.`,
  'strength-first': ({ c }) => `Your overnight markers don't track your lifting; the spacing rule applies: ${c.recovery.strengthEasyDays.high} easy days after a high-load strength day.`,
  menstrual: () => 'Cycle phases are tracked: for the illness screen, wrist temperature is compared with the same phase of your earlier cycles.',
};

export function capabilities(x: { raw: RawData; sessions: Session[]; evals: MarkerEval[]; nights: number; primaryGroup: string; ext: string[]; menstrual: boolean; available: Record<string, { n: number }>; c: Config }): Capabilities {
  const { c } = x;
  const watch = x.raw.sources.some((s) => s.isWatch);
  const training = x.sessions.filter((s) => s.cls !== 'other');
  const rated = training.filter((s) => Number.isFinite(s.effort)).length;
  const ratings: Capabilities['ratings'] = rated === 0 ? 'none' : rated / Math.max(1, training.length) >= c.degrade.ratingsMost ? 'most' : 'some';
  const denseHr = x.sessions.some((s) => s.hrMode === 'dense');
  const runs = x.sessions.filter((s) => s.group === 'run');
  const speed = (x.available.runSpeed?.n ?? 0) > 0;
  const gps = (x.available.runRoutes?.n ?? 0) > 0;
  const power = (x.raw.records.CyclingPower?.t.length ?? 0) > 0 || (x.available.runPower?.n ?? 0) > 0;
  const directional = x.evals.filter((e) => e.dir !== 0 && e.kind !== 'run');
  const anyUsable = x.evals.some((e) => e.tier === 'dependable' || e.tier === 'supporting');
  const mode: Capabilities['mode'] = x.nights === 0 ? 'no-watch' : x.nights < c.degrade.newUserNights ? 'new-user' : !anyUsable && directional.some((e) => e.tier === 'insufficient') ? 'unvalidated' : 'full';
  const ids: string[] = [];
  if (mode === 'no-watch') ids.push('no-watch');
  if (mode === 'new-user') ids.push('new-user');
  if (mode === 'unvalidated') ids.push('unvalidated');
  if (watch && !denseHr && x.sessions.some((s) => s.hrMode === 'averaged')) ids.push('no-dense-hr');
  if (ratings === 'none' && training.length) ids.push('no-ratings');
  if (runs.length && !speed && !gps) ids.push('no-speed');
  if (x.ext.length) ids.push('ext');
  if (x.primaryGroup === 'strength' && !x.evals.some((e) => e.tier === 'dependable')) ids.push('strength-first');
  if (x.menstrual) ids.push('menstrual');
  return { nights: x.nights, watch, denseHr, ratings, gps, speed, power, menstrual: x.menstrual, extSources: x.ext, mode, notes: ids.map((id) => ({ id, text: DEGRADE_NOTES[id]({ c, ext: x.ext, hrZones: denseHr || x.sessions.some((s) => s.hrMode === 'averaged') }) })) };
}
