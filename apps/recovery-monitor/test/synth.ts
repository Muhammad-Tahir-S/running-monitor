// A synthetic Apple Health export for a made-up runner whose response to training is known in advance.
// Used to check that the engine finds planted effects and ignores pure noise. Every option defaults to off, and
// with all options off the output is byte-identical to the original fixture (new random draws happen only when an
// option is on), so older tests keep their meaning.
import { rng } from '../src/engine/stats';

export type SynthStructure = 'steady' | 'rw4:1' | 'rw9:1' | 'rw12:1' | 'int4x4walk3' | 'progressive' | 'fartlek';

export interface SynthOptions {
  days?: number;
  seed?: number;
  hrBump?: [number, number]; // sleeping HR rise on nights 1 and 2 after a hard session
  respBump?: number; // breathing-rate rise on night 1
  /** 'run' (default): heart rate high on hard days; 'lift': moderate heart rate, hard days marked by effort score 8 */
  sport?: 'run' | 'lift';
  /** emits <Me> with date of birth and biological sex */
  me?: { dob?: string; sex?: 'male' | 'female' | 'other' };
  /** RunningSpeed records every 3 s during runs (and per-second speed-driven heart rate on easy runs) */
  speed?: boolean;
  /** the structure of the easy runs, cycled over easy days (needs `speed`) */
  structures?: SynthStructure[];
  easyKmh?: number; // steady speed and run–walk average speed (default 9)
  walkKmh?: number; // walk-bout speed (default 4.2)
  runWalkHrOffset?: number; // bpm the run–walk run bouts sit below steady at the same average speed (default 6)
  steps?: boolean; // WorkoutActivity steps for run–walks and intervals
  /** two 12-minute walks a day (09:00 and 19:00), with step counts and watch heart rate every 15 s, and Apple's daily
   * walking heart-rate average of both: base 95 bpm; the 09:00 walk is `postRunRise` higher on days with a run at 07:00
   * (within 7 hours of it); the 19:00 walk is afterHard[k] higher k days after a hard session (k = 0, 1, 2…) */
  walks?: { postRunRise: number; afterHard?: number[] };
  /** StepCount records every 3 s during speed runs: 165 spm while running (≥ 6 km/h, or on an uphill), 105 spm walking */
  cadence?: boolean;
  /** steady easy runs climb: 2 minutes at 5.6 km/h (running, below the walk/run split) every 8 minutes, heart rate as on the flat */
  hills?: boolean;
  easyDrift?: number; // easy-run heart rate change (bpm) from the first to the last day (fitness drift)
  easyAfterHard?: number; // easy-run heart rate rise (bpm) the day after a hard session
  dayAfterHard?: boolean; // an extra steady easy run (evening) the day after each hard session (needs `speed`)
  hardEffort?: { minutes: number; hr: number }; // a continuous hard segment inside hard sessions (for LTHR)
  ratings?: 'all' | 'none' | 'some'; // WorkoutEffortScore on runs: hard 8, easy 3 ('some': every other run); 'none' also drops lifting ratings
  liftEfforts?: 'spread'; // lifting efforts drawn 3–9 instead of 8 (hard) / 4 (easy)
  cycling?: { power?: boolean }; // rides on Mondays (steady, 150 W) and Wednesdays (5 × 4 min at 220 W, 3 min at 90 W)
  hiit?: { peak: number; trough: number }; // a HIIT workout on Fridays: 4 rises of heart rate to `peak`, falls to `trough`
  race?: { day: number; km: number; kmh: number; hr: number }; // one continuous race run (evening), with speed
  easyLongDays?: number[]; // on these days the easy run is a 50-minute steady run (needs `speed`)
  /** sleeping HR rises the next night by perTrimp × the day's TRIMP (rest 55, max 190, male coefficients); `halves`
   * sets a different factor for each half of the export; `changeDay`/`after` switches the factor from that day */
  loadResponse?: { perTrimp: number; halves?: [number, number]; changeDay?: number; after?: number };
  deviceChangeDay?: number; // the watch hardware string changes from this day
  gapDays?: [number, number]; // no overnight or daily marker data in this day range (inclusive)
  noWatch?: boolean; // phone-only: workouts from the phone, no heart rate, no sleep, no overnight data
  ring?: { watchToo?: boolean }; // a ring ("Oura") records sleep, heart rate and breathing every night; with watchToo the watch is off every 3rd night
  avgOnly?: boolean; // workouts carry only their average heart rate (no per-second samples)
  menstrual?: { cycleDays: number; lutealTempC: number; lutealHr: number }; // flow for 5 days per cycle; luteal nights warmer and faster
  illnessLastNights?: { temp: number; hr: number }; // the last two nights: wrist temperature and sleeping HR up
}

const pad = (n: number) => String(n).padStart(2, '0');
export function stamp(ms: number): string {
  // local time is UTC+1, written the way Apple does
  const d = new Date(ms + 3600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0100`;
}

export const WATCH = 'sourceName="Test’s Apple Watch" device="&lt;&lt;HKDevice: 0x0&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,1, software:11.0&gt;"';

interface Plan1s {
  v: number[]; // km/h per second
  h: number[]; // bpm per second
  bouts: { a: number; b: number }[]; // for steps
  uphill?: boolean[]; // seconds on a climb (running, slower)
}

const PHONE = 'sourceName="Test’s iPhone" device="&lt;&lt;HKDevice: 0x0&gt;, name:iPhone, manufacturer:Apple Inc., model:iPhone, hardware:iPhone14,2, software:18.0&gt;"';
const RING = 'sourceName="Oura" device="&lt;&lt;HKDevice: 0x0&gt;, name:Oura Ring, manufacturer:Oura, model:Ring, hardware:Gen3, software:3.0&gt;"';

export function synthExport(o: SynthOptions = {}): string {
  const out0 = synthExportCore(o);
  if (!o.noWatch && !o.avgOnly) return out0;
  const lines = out0.split('\n');
  const kept: string[] = [];
  let inWorkout = false;
  for (const l of lines) {
    if (l.startsWith('<Workout ')) inWorkout = true;
    if (o.noWatch) {
      // the phone recorded the workouts; nothing from a watch
      if (/^<Record type="HKQuantityTypeIdentifier(HeartRate|RespiratoryRate|RestingHeartRate|AppleSleepingWristTemperature|RunningSpeed)"/.test(l) && l.includes('Test’s Apple Watch')) continue;
      if (/^<Record type="HKCategoryTypeIdentifierSleepAnalysis"/.test(l) && l.includes('Test’s Apple Watch')) continue;
      if (/^<MetadataEntry key="HKTimeZone"/.test(l) && !inWorkout) continue;
      if (l === '</Record>' && !inWorkout) continue;
      if (/WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate"/.test(l)) continue;
      kept.push(l.replace(WATCH, PHONE));
    } else {
      // averaged only: drop heart-rate samples taken during the day (07:00–19:59), keep the workout averages
      if (/^<Record type="HKQuantityTypeIdentifierHeartRate"/.test(l) && / (0[7-9]|1\d):\d\d:\d\d \+0100" endDate/.test(l)) continue;
      kept.push(l);
    }
    if (l.startsWith('</Workout>')) inWorkout = false;
  }
  return kept.join('\n');
}

function synthExportCore(o: SynthOptions): string {
  const days = o.days ?? 200, r = rng(o.seed ?? 7);
  const [b1, b2] = o.hrBump ?? [3, 1.5];
  const respBump = o.respBump ?? 0.8;
  const gauss = () => {
    let u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const W = WATCH;
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<HealthData locale="en_GB">', `<ExportDate value="${stamp(Date.UTC(2026, 0, 1) + days * 864e5)}"/>`];
  if (o.me) {
    const sex = o.me.sex === 'male' ? 'HKBiologicalSexMale' : o.me.sex === 'female' ? 'HKBiologicalSexFemale' : o.me.sex === 'other' ? 'HKBiologicalSexOther' : 'HKBiologicalSexNotSet';
    out.push(`<Me HKCharacteristicTypeIdentifierDateOfBirth="${o.me.dob ?? ''}" HKCharacteristicTypeIdentifierBiologicalSex="${sex}" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeNotSet" HKCharacteristicTypeIdentifierFitzpatrickSkinType="HKFitzpatrickSkinTypeNotSet" HKCharacteristicTypeIdentifierCardioFitnessMedicationsUse="None"/>`);
  }
  const t0 = Date.UTC(2026, 0, 1) - 3600_000; // local midnight 1 Jan 2026
  const hard = new Set<number>();
  const easyKmh = o.easyKmh ?? 9, walkKmh = o.walkKmh ?? 4.2, rwOff = o.runWalkHrOffset ?? 6;
  const SLOPE = 5; // bpm per km/h on easy runs
  let easyIdx = 0, runIdx = 0;
  /** one easy run, second by second, from its structure */
  const easyPlan = (st: SynthStructure, d: number): Plan1s => {
    const v: number[] = [], h: number[] = [], bouts: Plan1s['bouts'] = [];
    const vRun = easyKmh + 0.3 * gauss();
    const level = 132 + SLOPE * (vRun - easyKmh) + (o.easyDrift ?? 0) * (d / Math.max(1, days - 1)) + (hard.has(d - 1) ? (o.easyAfterHard ?? 0) : 0) + 0.5 * gauss();
    const push = (sec: number, kmh: (i: number) => number, bpm: (i: number) => number, mark = true) => {
      const a = v.length;
      for (let i = 0; i < sec; i++) {
        v.push(Math.max(0, kmh(i) + 0.15 * gauss()));
        h.push(bpm(i) + 2 * gauss());
      }
      if (mark) bouts.push({ a, b: v.length });
    };
    const climb = (i: number) => !!o.hills && i % 480 >= 360;
    if (st === 'steady') push((o.easyLongDays?.includes(d) ? 50 : 35) * 60, (i) => (climb(i) ? 5.6 : vRun), () => level, false);
    else if (st.startsWith('rw')) {
      const [A, B] = st.slice(2).split(':').map(Number);
      const cycles = A === 4 ? 8 : A === 9 ? 6 : 5;
      const fast = ((A + B) * vRun - B * walkKmh) / A; // run bouts so the average speed is the steady speed
      const runHr = level - rwOff;
      for (let c = 0; c < cycles; c++) {
        push(A * 60, () => fast, () => runHr);
        push(B * 60, () => walkKmh, (i) => runHr - 15 * Math.min(1, i / 40));
      }
    } else if (st === 'int4x4walk3') {
      push(8 * 60, () => vRun, () => level, false);
      for (let c = 0; c < 4; c++) {
        push(4 * 60, () => 11, (i) => 172 - 20 * Math.max(0, 1 - i / 45));
        if (c < 3) push(3 * 60, () => 4.5, (i) => 172 - 45 * Math.min(1, i / 60));
      }
      push(5 * 60, () => vRun, () => level, false);
    } else if (st === 'progressive') push(40 * 60, (i) => easyKmh - 1 + (2.5 * i) / 2400, (i) => level - 5 + (12 * i) / 2400, false);
    else if (st === 'fartlek') {
      let fast = false;
      while (v.length < 35 * 60) {
        const len = 30 + Math.floor(r() * 61);
        push(len, () => (fast ? easyKmh + 2 : easyKmh - 1), () => level + (fast ? 8 : -3), false);
        fast = !fast;
      }
    }
    return { v, h, bouts, ...(o.hills && st === 'steady' ? { uphill: v.map((_, i) => climb(i)) } : {}) };
  };

  /** a run with speed, second by second, as XML */
  const emitSpeedRun = (start: number, p: Plan1s, d: number, rated: boolean, effort: number) => {
    const L = p.v.length;
    const hs: number[] = [];
    for (let s = 0; s < L; s += 5) {
      const hh = Math.round(p.h[s]);
      hs.push(hh);
      out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(start + s * 1000)}" endDate="${stamp(start + s * 1000)}" value="${hh}"/>`);
    }
    for (let s = 0; s < L; s += 3) out.push(`<Record type="HKQuantityTypeIdentifierRunningSpeed" ${W} unit="km/hr" startDate="${stamp(start + s * 1000)}" endDate="${stamp(start + s * 1000)}" value="${p.v[s].toFixed(2)}"/>`);
    if (o.cadence)
      for (let s = 0; s + 3 <= L; s += 3) {
        const spm = p.v[s] >= 6 || p.uphill?.[s] ? 165 : 105;
        out.push(`<Record type="HKQuantityTypeIdentifierStepCount" ${W} unit="count" startDate="${stamp(start + s * 1000)}" endDate="${stamp(start + (s + 3) * 1000)}" value="${((spm / 60) * 3).toFixed(2)}"/>`);
      }
    const avg = hs.reduce((a, b) => a + b, 0) / hs.length;
    const km = p.v.reduce((a, b) => a + b, 0) / 3600;
    const end = start + L * 1000;
    out.push(
      `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="${(L / 60).toFixed(2)}" durationUnit="min" ${W} startDate="${stamp(start)}" endDate="${stamp(end)}">`,
      `<MetadataEntry key="HKIndoorWorkout" value="0"/>`,
      `<MetadataEntry key="HKWeatherTemperature" value="${(15 + 8 * Math.sin((2 * Math.PI * d) / 365)).toFixed(1)} degC"/>`,
      `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(start)}" endDate="${stamp(end)}" average="${avg.toFixed(1)}" minimum="${Math.min(...hs)}" maximum="${Math.max(...hs)}" unit="count/min"/>`,
      `<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="${stamp(start)}" endDate="${stamp(end)}" sum="${km.toFixed(2)}" unit="km"/>`,
    );
    if (o.steps && p.bouts.length >= 6)
      for (const b of p.bouts) {
        const bh = p.h.slice(b.a, b.b), bv = p.v.slice(b.a, b.b);
        const st0 = start + b.a * 1000, en0 = start + b.b * 1000;
        out.push(
          `<WorkoutActivity uuid="x" startDate="${stamp(st0)}" endDate="${stamp(en0)}" duration="${((b.b - b.a) / 60).toFixed(3)}" durationUnit="min">`,
          `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(st0)}" endDate="${stamp(en0)}" average="${(bh.reduce((a, x) => a + x, 0) / bh.length).toFixed(1)}" minimum="${Math.round(Math.min(...bh))}" maximum="${Math.round(Math.max(...bh))}" unit="count/min"/>`,
          `<WorkoutStatistics type="HKQuantityTypeIdentifierRunningSpeed" startDate="${stamp(st0)}" endDate="${stamp(en0)}" average="${(bv.reduce((a, x) => a + x, 0) / bv.length).toFixed(2)}" unit="km/hr"/>`,
          `</WorkoutActivity>`,
        );
      }
    out.push(`</Workout>`);
    if (rated) out.push(`<Record type="HKQuantityTypeIdentifierWorkoutEffortScore" ${W} unit="appleEffortScore" startDate="${stamp(start)}" endDate="${stamp(end)}" value="${effort}"/>`);
  };

  const trimpOf = (hrs: number[], stepSec: number) => {
    let t = 0;
    for (const h of hrs) {
      const x = Math.min(1, Math.max(0, (h - 55) / (190 - 55)));
      t += (stepSec / 60) * 0.64 * x * Math.exp(1.92 * x);
    }
    return t;
  };
  const dayTrimp = new Map<number, number>();
  const addTrimp = (d: number, t: number) => dayTrimp.set(d, (dayTrimp.get(d) ?? 0) + t);
  for (let d = 0; d < days; d++) {
    if (o.speed && o.dayAfterHard && hard.has(d - 1) && o.sport !== 'lift') emitSpeedRun(t0 + d * 864e5 + 18 * 3600_000, easyPlan('steady', d), d, false, 3);
    const dow = new Date(t0 + d * 864e5 + 3600_000).getUTCDay();
    const dayStart = t0 + d * 864e5;
    // runs: a hard session on Saturday (sometimes Friday or Sunday), easy runs Tuesday and Thursday,
    // with about one run in eight skipped, so the schedule is not perfectly regular
    const shift = Math.floor(d / 7) % 3 === 1 ? -1 : Math.floor(d / 7) % 5 === 2 ? 1 : 0;
    const hardDow = (6 + shift + 7) % 7;
    const skip = r() < 0.12;
    if (!skip && (dow === hardDow || dow === 2 || dow === 4)) {
      const isHard = dow === hardDow;
      if (isHard) hard.add(d);
      const lift = o.sport === 'lift';
      const start = dayStart + 7 * 3600_000;
      const rated = o.ratings === 'all' || (o.ratings === 'some' && runIdx % 2 === 0);
      runIdx++;
      if (!lift && o.speed) {
        // second-by-second run with speed: easy runs follow `structures`, hard runs hold a hard main set
        let p: Plan1s;
        let st: SynthStructure = 'steady';
        if (isHard) {
          const v: number[] = [], h: number[] = [];
          const he = o.hardEffort ?? { minutes: 25, hr: 172 };
          for (let s = 0; s < 40 * 60; s++) {
            const main = s >= 600 && s < 600 + he.minutes * 60;
            v.push((main ? 11.5 : easyKmh) + 0.15 * gauss());
            h.push((main ? he.hr : 132) + 2 * gauss());
          }
          p = { v, h, bouts: [] };
        } else {
          const list = o.structures ?? ['steady'];
          st = list[easyIdx++ % list.length];
          if (o.easyLongDays?.includes(d)) st = 'steady';
          if (st === 'int4x4walk3') hard.add(d);
          p = easyPlan(st, d);
        }
        if (o.loadResponse) addTrimp(d, trimpOf(p.h.filter((_, i) => i % 5 === 0), 5));
        emitSpeedRun(start, p, d, rated, isHard || st === 'int4x4walk3' ? 8 : 3);
      } else {
        const mins = isHard ? (lift ? 55 : 40) : lift ? 45 : 35;
        const hr: number[] = [];
        const he = o.hardEffort;
        for (let s = 0; s < mins * 60; s += 5) {
          const main = he ? isHard && s >= 600 && s < 600 + he.minutes * 60 : isHard && s > 600 && s < 2100;
          const h = lift
            ? Math.round((isHard ? 128 : 112) + 12 * Math.sin(s / 40) + 3 * gauss())
            : Math.round((main ? (he ? he.hr : 172) : 132) + 3 * gauss() + (!he && isHard && s > 2000 && s < 2100 ? 14 : 0));
          hr.push(h);
          out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(start + s * 1000)}" endDate="${stamp(start + s * 1000)}" value="${h}"/>`);
        }
        const avg = hr.reduce((a, b) => a + b, 0) / hr.length;
        if (o.loadResponse) addTrimp(d, trimpOf(hr, 5));
        out.push(
          `<Workout workoutActivityType="HKWorkoutActivityType${lift ? 'TraditionalStrengthTraining' : 'Running'}" duration="${mins}" durationUnit="min" ${W} startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}">`,
          `<MetadataEntry key="HKIndoorWorkout" value="0"/>`,
          `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" average="${avg.toFixed(1)}" minimum="${Math.min(...hr)}" maximum="${Math.max(...hr)}" unit="count/min"/>`,
          ...(lift ? [] : [`<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" sum="${(mins / 6.5).toFixed(2)}" unit="km"/>`]),
          `</Workout>`,
        );
        if (lift && o.ratings !== 'none') out.push(`<Record type="HKQuantityTypeIdentifierWorkoutEffortScore" ${W} unit="appleEffortScore" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" value="${o.liftEfforts === 'spread' ? 3 + Math.floor(r() * 7) : isHard ? 8 : 4}"/>`);
        else if (rated) out.push(`<Record type="HKQuantityTypeIdentifierWorkoutEffortScore" ${W} unit="appleEffortScore" startDate="${stamp(start)}" endDate="${stamp(start + mins * 60000)}" value="${isHard ? 8 : 3}"/>`);
      }
    }
    // optional extra sessions: rides, HIIT, a race (each only when its option is set)
    if (o.cycling && (dow === 1 || dow === 3)) {
      const start = dayStart + 17 * 3600_000;
      const plan: [number, number, number][] = dow === 1 ? [[45 * 60, 150, 125]] : [[8 * 60, 120, 120], ...Array.from({ length: 5 }, (_, i) => [[240, 220, 165], ...(i < 4 ? [[180, 90, 130]] : [])]).flat() as [number, number, number][], [8 * 60, 120, 122]];
      const L = plan.reduce((x, p) => x + p[0], 0);
      const hs: number[] = [];
      let sec = 0;
      for (const [n, w, h] of plan) {
        for (let i = 0; i < n; i++, sec++) {
          if (sec % 5 === 0) {
            const hh = Math.round(h + 2 * gauss());
            hs.push(hh);
            out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(start + sec * 1000)}" endDate="${stamp(start + sec * 1000)}" value="${hh}"/>`);
          }
          if (o.cycling.power && sec % 2 === 0) out.push(`<Record type="HKQuantityTypeIdentifierCyclingPower" ${W} unit="W" startDate="${stamp(start + sec * 1000)}" endDate="${stamp(start + sec * 1000)}" value="${Math.round(w + 6 * gauss())}"/>`);
        }
      }
      const end = start + L * 1000;
      out.push(
        `<Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="${(L / 60).toFixed(2)}" durationUnit="min" ${W} startDate="${stamp(start)}" endDate="${stamp(end)}">`,
        `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(start)}" endDate="${stamp(end)}" average="${(hs.reduce((a, b) => a + b, 0) / hs.length).toFixed(1)}" minimum="${Math.min(...hs)}" maximum="${Math.max(...hs)}" unit="count/min"/>`,
        `<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" startDate="${stamp(start)}" endDate="${stamp(end)}" sum="${((L / 3600) * 25).toFixed(2)}" unit="km"/>`,
        `</Workout>`,
      );
    }
    if (o.hiit && dow === 5) {
      const start = dayStart + 18 * 3600_000, L = 30 * 60;
      const hs: number[] = [];
      for (let sec = 0; sec < L; sec += 5) {
        const cyc = sec % 420; // 7-minute cycles: 3 min rising, 1 min at the peak, 3 min falling
        const h = sec < 120 ? o.hiit.trough : cyc < 180 ? o.hiit.trough + ((o.hiit.peak - o.hiit.trough) * cyc) / 180 : cyc < 240 ? o.hiit.peak : o.hiit.peak - ((o.hiit.peak - o.hiit.trough) * (cyc - 240)) / 180;
        const hh = Math.round(h + gauss());
        hs.push(hh);
        out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(start + sec * 1000)}" endDate="${stamp(start + sec * 1000)}" value="${hh}"/>`);
      }
      out.push(
        `<Workout workoutActivityType="HKWorkoutActivityTypeHighIntensityIntervalTraining" duration="30" durationUnit="min" ${W} startDate="${stamp(start)}" endDate="${stamp(start + L * 1000)}">`,
        `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${stamp(start)}" endDate="${stamp(start + L * 1000)}" average="${(hs.reduce((a, b) => a + b, 0) / hs.length).toFixed(1)}" minimum="${Math.min(...hs)}" maximum="${Math.max(...hs)}" unit="count/min"/>`,
        `</Workout>`,
      );
    }
    if (o.race && o.race.day === d) {
      const L = Math.round((o.race.km / o.race.kmh) * 3600);
      const v = Array.from({ length: L }, () => o.race!.kmh + 0.1 * gauss());
      const h = Array.from({ length: L }, (_, i) => o.race!.hr - (i < 120 ? 15 * (1 - i / 120) : 0) + gauss());
      const start = dayStart + 19 * 3600_000;
      const before = out.length;
      emitSpeedRun(start, { v, h, bouts: [] }, d, false, 9);
      // the race distance exactly as the watch would report it
      for (let i = before; i < out.length; i++) out[i] = out[i].replace(/(DistanceWalkingRunning"[^>]*sum=")[\d.]+/, `$1${o.race.km.toFixed(2)}`);
    }
    // the night that ends on the morning of day d+1
    const sleepStart = dayStart + 23 * 3600_000, sleepEnd = sleepStart + 7.5 * 3600_000;
    const after = (k: number) => hard.has(d + 1 - k);
    const lr = o.loadResponse;
    const factor = !lr ? 0 : lr.changeDay !== undefined && d >= lr.changeDay ? (lr.after ?? lr.perTrimp) : lr.halves ? lr.halves[d < days / 2 ? 0 : 1] : lr.perTrimp;
    const bumpHr = (after(1) ? b1 : 0) + (after(2) ? b2 : 0) + factor * (dayTrimp.get(d) ?? 0);
    const bumpResp = after(1) ? respBump : 0;
    const nightHr = 55 + 1.5 * gauss();
    const nightResp = 15 + 0.3 * gauss();
    // menstrual cycle: day of cycle of the wake day (d + 1); luteal = the last 14 days before the next period
    const mc = o.menstrual;
    const cycDay = mc ? (d + 1) % mc.cycleDays : -1;
    const luteal = !!mc && cycDay >= mc.cycleDays - 14;
    if (mc && cycDay >= 0 && cycDay < 5) out.push(`<Record type="HKCategoryTypeIdentifierMenstrualFlow" ${W} startDate="${stamp(dayStart + 864e5 + 8 * 3600_000)}" endDate="${stamp(dayStart + 864e5 + 8 * 3600_000)}" value="HKCategoryValueMenstrualFlowMedium"/>`);
    const ill = !!o.illnessLastNights && d >= days - 2;
    const extraHr = (luteal ? mc!.lutealHr : 0) + (ill ? o.illnessLastNights!.hr : 0);
    const extraTemp = (luteal ? mc!.lutealTempC : 0) + (ill ? o.illnessLastNights!.temp : 0);
    if (o.ring) {
      // the ring records every night: sleep, heart rate every 5 minutes, breathing rate
      out.push(`<Record type="HKCategoryTypeIdentifierSleepAnalysis" ${RING} startDate="${stamp(sleepStart)}" endDate="${stamp(sleepEnd)}" value="HKCategoryValueSleepAnalysisAsleepCore"/>`);
      for (let t = sleepStart + 300_000; t < sleepEnd; t += 300_000) out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${RING} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${Math.round(nightHr + 2 + bumpHr + 2 * gauss())}"/>`);
      for (let t = sleepStart + 1800_000; t < sleepEnd; t += 1800_000) out.push(`<Record type="HKQuantityTypeIdentifierRespiratoryRate" ${RING} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${(nightResp + bumpResp + 0.2 * gauss()).toFixed(1)}"/>`);
      if (!o.ring.watchToo || d % 3 === 2) continue;
    }
    if (o.gapDays && d >= o.gapDays[0] && d <= o.gapDays[1]) continue;
    out.push(
      `<Record type="HKCategoryTypeIdentifierSleepAnalysis" ${W} startDate="${stamp(sleepStart)}" endDate="${stamp(sleepEnd)}" value="HKCategoryValueSleepAnalysisAsleepCore">`,
      `<MetadataEntry key="HKTimeZone" value="Africa/Lagos"/>`,
      `</Record>`,
    );
    for (let t = sleepStart + 300_000; t < sleepEnd; t += 300_000) {
      out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${Math.round(nightHr + bumpHr + extraHr + 2 * gauss())}"/>`);
    }
    for (let t = sleepStart + 1800_000; t < sleepEnd; t += 1800_000) {
      out.push(`<Record type="HKQuantityTypeIdentifierRespiratoryRate" ${W} unit="count/min" startDate="${stamp(t)}" endDate="${stamp(t)}" value="${(nightResp + bumpResp + 0.2 * gauss()).toFixed(1)}"/>`);
    }
    out.push(`<Record type="HKQuantityTypeIdentifierAppleSleepingWristTemperature" ${W} unit="degC" startDate="${stamp(sleepStart)}" endDate="${stamp(sleepEnd)}" value="${(35 + extraTemp + 0.15 * gauss()).toFixed(2)}"/>`);
    out.push(`<Record type="HKQuantityTypeIdentifierRestingHeartRate" ${W} unit="count/min" startDate="${stamp(dayStart + 864e5)}" endDate="${stamp(dayStart + 864e5 + 3600_000)}" value="${Math.round(60 + 3 * gauss())}"/>`);
  }
  if (o.walks) {
    const runDays = new Set<number>();
    for (const l of out) {
      const m = /<Workout workoutActivityType="HKWorkoutActivityType\w+"[^>]*startDate="(\d{4})-(\d\d)-(\d\d) (\d\d)/.exec(l);
      if (m && Number(m[4]) < 9) runDays.add(Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(2026, 0, 1)) / 864e5));
    }
    for (let d = 0; d < days; d++) {
      const dayStart = t0 + d * 864e5;
      const hrs: number[] = [];
      for (const [hour, rise] of [
        [9, runDays.has(d) ? o.walks.postRunRise : 0],
        [19, (o.walks.afterHard ?? []).reduce((acc, x, k) => acc + (hard.has(d - k) ? x : 0), 0)],
      ] as const) {
        const st = dayStart + hour * 3600_000;
        const level = 95 + rise + 1.5 * gauss();
        for (let m = 0; m < 12; m++) out.push(`<Record type="HKQuantityTypeIdentifierStepCount" ${W} unit="count" startDate="${stamp(st + m * 60_000)}" endDate="${stamp(st + (m + 1) * 60_000)}" value="110"/>`);
        for (let t = 15_000; t < 12 * 60_000; t += 15_000) {
          const h = Math.round(level + 2 * gauss());
          hrs.push(h);
          out.push(`<Record type="HKQuantityTypeIdentifierHeartRate" ${W} unit="count/min" startDate="${stamp(st + t)}" endDate="${stamp(st + t)}" value="${h}"/>`);
        }
      }
      out.push(`<Record type="HKQuantityTypeIdentifierWalkingHeartRateAverage" ${W} unit="count/min" startDate="${stamp(dayStart + 3600_000)}" endDate="${stamp(dayStart + 23 * 3600_000)}" value="${(hrs.reduce((x, y) => x + y, 0) / hrs.length).toFixed(1)}"/>`);
    }
  }
  out.push('</HealthData>');
  if (o.deviceChangeDay !== undefined) {
    // a new watch from that day: every record and workout from then on carries the new hardware string
    const from = stamp(t0 + o.deviceChangeDay * 864e5).slice(0, 10);
    for (let i = 0; i < out.length; i++) {
      const m = /startDate="(\d{4}-\d\d-\d\d)/.exec(out[i]);
      if (m && m[1] >= from) out[i] = out[i].replace('hardware:Watch7,1', 'hardware:Watch9,1');
    }
  }
  return out.join('\n');
}
