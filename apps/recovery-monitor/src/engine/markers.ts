import type { MarkerDef } from './types';

/** Every candidate recovery marker the export can support. The analysis decides, per person,
 *  which of them respond to training and which are too noisy. `dir` is the direction research
 *  expects after hard training (+1 up, -1 down, 0 no clear expectation: tested two-sided). */
export const MARKERS: MarkerDef[] = [
  { id: 'night_hr', label: 'Sleeping heart rate', unit: 'bpm', kind: 'nightly', dir: 1, decimals: 1,
    what: 'Mean of watch heart-rate samples taken while asleep.',
    research: 'Nocturnal heart rate rises after harder and longer sessions (Myllymäki 2012); averaging several nights is recommended (Buchheit 2014).' },
  { id: 'night_hr_low', label: 'Lowest sleeping heart rate', unit: 'bpm', kind: 'nightly', dir: 1, decimals: 1,
    what: 'Lowest average of 5 consecutive heart-rate samples while asleep.',
    research: 'A floor measure; less affected by brief arousals but sampled only every few minutes.' },
  { id: 'night_resp', label: 'Breathing rate during sleep', unit: '/min', kind: 'nightly', dir: 1, decimals: 2,
    what: 'Median of the watch respiratory-rate readings while asleep.',
    research: 'Nightly breathing rate is very stable within a person, so small rises stand out; illness also raises it (Miller 2020).' },
  { id: 'night_lnrmssd', label: 'HRV (ln RMSSD)', unit: 'ln ms', kind: 'nightly', dir: -1, decimals: 3,
    what: 'Natural log of RMSSD rebuilt from the beat timestamps of the watch HRV readings taken during sleep.',
    research: 'ln RMSSD is the preferred HRV index for training monitoring (Plews 2013); parasympathetic recovery takes 24 to 48 h or more after hard work (Stanley 2013).' },
  { id: 'night_lnsdnn', label: 'HRV (ln SDNN, Apple)', unit: 'ln ms', kind: 'nightly', dir: -1, decimals: 3,
    what: "Natural log of Apple's SDNN readings taken during sleep.",
    research: 'SDNN from ~1-minute wrist readings is noisy as a nightly value (Bonneval 2025).' },
  { id: 'wrist_temp', label: 'Wrist temperature during sleep', unit: '°C', kind: 'nightly', dir: 1, decimals: 2,
    what: "Apple's sleeping wrist temperature for the night.",
    research: 'Mainly an illness and cycle signal; small rises after heavy sessions are possible.' },
  { id: 'night_spo2', label: 'Blood oxygen during sleep', unit: '%', kind: 'nightly', dir: 0, decimals: 1,
    what: 'Median blood-oxygen reading while asleep.',
    research: 'No consistent training response expected in healthy athletes at sea level.' },
  { id: 'breath_dist', label: 'Breathing disturbances', unit: '/h', kind: 'nightly', dir: 0, decimals: 2,
    what: "Apple's breathing-disturbance count for the night.",
    research: 'Designed for sleep-apnoea screening; no training response expected.' },
  { id: 'asleep_h', label: 'Sleep duration', unit: 'h', kind: 'nightly', dir: 0, decimals: 2,
    what: 'Hours asleep in the main night (naps excluded).',
    research: 'Hard or long sessions rarely disrupt sleep (Myllymäki 2012); some people sleep longer after big sessions.' },
  { id: 'deep_h', label: 'Deep sleep', unit: 'h', kind: 'nightly', dir: 0, decimals: 2,
    what: 'Hours staged as deep sleep.',
    research: 'Wearables underestimate deep sleep and staging changes with software updates (Robbins 2024).' },
  { id: 'rem_h', label: 'REM sleep', unit: 'h', kind: 'nightly', dir: 0, decimals: 2,
    what: 'Hours staged as REM sleep.',
    research: 'Stage estimates from wrist devices are approximate.' },
  { id: 'apple_rhr', label: 'Apple resting heart rate', unit: 'bpm', kind: 'daily', dir: 1, decimals: 1,
    what: "Apple's daily resting heart rate (estimated across the day).",
    research: 'Morning or nocturnal HR is a cleaner signal than all-day estimates (Buchheit 2014).' },
  { id: 'walking_hr', label: 'Walking heart rate', unit: 'bpm', kind: 'daily', dir: 1, decimals: 1,
    what: "The median of the watch's heart-rate samples while you walk (steady walking minutes by step cadence), leaving out walks within 7 hours after a workout.",
    research: 'Heart rate at a fixed, light workload rises with residual fatigue (Buchheit 2014); walking pace and heat still move it.' },
  { id: 'easy_hr', label: 'Easy-run heart rate at matched speed', unit: 'bpm', kind: 'run', dir: 1, decimals: 1,
    what: 'Heart rate on easy runs against your earlier runs of the same kind (steady, or the same run–walk pattern) in the last 90 days, at matched speed and temperature.',
    research: 'Exercise heart rate at a fixed submaximal workload rises with acute fatigue and falls with fitness (Buchheit 2014).' },
];

/** Walking heart rate when the export has too few walking minutes with heart rate: Apple's daily average (round 3, R1). */
export function appleWalkingDef(base: MarkerDef): MarkerDef {
  return { ...base, label: 'Apple walking heart rate (daily average)', what: "Apple's daily walking heart-rate average, used because the export has too few walking minutes with heart rate. It is one value per day and cannot leave out walks just after a workout.", research: 'Affected by walk speed, heat and walks just after runs.' };
}

/** Markers from other devices: the same definitions with the suffix `_ext`, never mixed with the watch's values. */
export const EXT_BASES = ['night_hr', 'night_hr_low', 'night_resp'];

/** A night "has overnight data" when any overnight source (the watch, or a ring or strap) gave sleeping heart rate or
 * breathing rate. Readiness needs such nights, not a watch as such (review C1). */
export const OVERNIGHT_SOURCE_IDS = ['night_hr', 'night_resp', 'night_hr_ext', 'night_resp_ext'];
export function extDef(base: MarkerDef, source?: string | null): MarkerDef {
  return { ...base, id: `${base.id}_ext`, label: `${base.label} (from ${source ?? 'another device'})`, what: `${base.what} From ${source ?? 'another device'}, on nights without the watch's own value.` };
}

export const markerById = (id: string): MarkerDef => {
  const m = MARKERS.find((x) => x.id === id);
  if (m) return m;
  if (id.endsWith('_ext')) {
    const base = MARKERS.find((x) => x.id === id.slice(0, -4));
    if (base) return extDef(base);
  }
  return undefined as unknown as MarkerDef;
};
