// The whole pipeline: RawData (+ optional plan) -> Analysis. Pure and deterministic:
// the same export, config and plan always give byte-identical JSON.
import { configHash, defaultConfig, ENGINE_VERSION, SCHEMA_VERSION, validateConfig, type Config } from './config';
import type { Analysis, MarkerEval, RawData, Session, Trajectory } from './types';
import { dedupeWorkouts, homeTimezone, travelDays } from './clean';
import { assembleSessions, classifySessions, extHr, runGps, trainingLoad, watchHr, DEMANDING, type Refs } from './sessions';
import { buildNights, dailyValues, extNightValues } from './nights';
import { buildCycles, flowDays, phaseTempRef } from './cycle';
import { capabilities } from './degrade';
import { easyRunAnalysis } from './easyrun';
import { EXT_BASES, MARKERS, OVERNIGHT_SOURCE_IDS, appleWalkingDef, extDef, markerById } from './markers';
import { exclusionWorkouts, walkingHr } from './walking';
import { MarkerEvaluator, eventsByDay, excludesZeroDir, qualifyEasyRun, qualifyMarker, type Panel } from './evaluate';
import { detectBreaks } from './breaks';
import { dayGroups, recoveryGaps as recoveryGaps_ } from './recovery';
import { computeStatus, ILLNESS_MARKERS, type RecoveryGap } from './status';
import { trackPlan, validatePlan, type Plan } from './plan';
import { dayToIso, isoToDay, monthKey, weekStart } from './time';
import { hashString, mean, median, quantile } from './stats';
import { dataAvailable } from './available';
import { analyzePerformance, loadSeries } from './performance';
import { buildRunSeries, cadenceSplitsInTime, sorted } from './runseries';
import { cleanEffortSeries } from './artefacts';
import { bestCyclingPower, bestEfforts, buildAnchors, prevMonthEnd, slimCheckpoints, walkRunSplit } from './anchors';
import { speedDomain } from './zones';
import { labelSessions } from './taxonomy';
import { compareSession, type Comparison } from './compare';
import { buildPowerSeries } from './runseries';
import { dayLoads as buildDayLoads, effectiveBand, isHighBand, sessionLoads, type Band, type DayLoad } from './load';
import { detectStructure, type Structure } from './structure';
import { localDay } from './time';

/** The latest value of a record type (any source), NaN if none. */
function latestValue(raw: RawData, type: string): number {
  const s = raw.records[type];
  if (!s) return NaN;
  let t = -Infinity, v = NaN;
  for (let i = 0; i < s.t.length; i++) if (Number.isFinite(s.v[i]) && s.t[i] >= t) [t, v] = [s.t[i], s.v[i]];
  return v;
}

function roundDeep<T>(x: T, d = 4): T {
  const f = 10 ** d;
  const r = (v: unknown): unknown => {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * f) / f : null;
    if (Array.isArray(v)) return v.map(r);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[k] = r(val);
      return o;
    }
    return v;
  };
  return r(x) as T;
}

/** Reports how far the analysis has got (0..1). For display only: it never changes the result. */
export type StepReport = (done: number, label: string) => void;

/** Corrections and ratings the person made in the app (METHOD §10). They change the result, so they are hashed. */
export interface UserInputs {
  // `at` (when set) and `v` (a version counter) are for syncing only; the engine strips them
  profile?: { dob?: string; sex?: 'male' | 'female'; at?: string; v?: number }; // overrides the export, source 'you'
  efforts?: { start: string; effort: number; at?: string; v?: number }[]; // workout start (ISO) → 1–10; fills unrated workouts only
  races?: { day: string; km?: number }[]; // from journal race entries
}

/** The inputs as the engine sees them: sync times (`at`) removed, an empty profile dropped. Only these are hashed. */
export function engineInputs(inputs?: UserInputs): UserInputs | undefined {
  if (!inputs) return undefined;
  const out: UserInputs = {};
  const p = inputs.profile;
  if (p && (p.dob || p.sex)) out.profile = { ...(p.dob ? { dob: p.dob } : {}), ...(p.sex ? { sex: p.sex } : {}) };
  if (inputs.efforts?.length) out.efforts = inputs.efforts.map((e) => ({ start: e.start, effort: e.effort }));
  if (inputs.races?.length) out.races = inputs.races;
  return out;
}

/** Canonical JSON (keys sorted) so the same inputs always hash the same. */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object') return `{${Object.keys(x as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(x ?? null);
}
export const inputsHash = (inputs?: UserInputs) => hashString(canonical(engineInputs(inputs) ?? {})).toString(16);

/** A journal race tag marks the day's longest run, or the run closest to the tagged distance, not every run of the
 * day (a warm-up run is not a race; review M11). */
export function raceSessionIds(sessions: Pick<Session, 'id' | 'day' | 'group' | 'groupKm' | 'start'>[], races: { day: string; km?: number }[]): Set<number> {
  const out = new Set<number>();
  for (const r of races) {
    const runs = sessions.filter((s) => s.day === isoToDay(r.day) && s.group === 'run');
    const pick = [...runs].sort((p, q) => (r.km ? Math.abs(p.groupKm - r.km) - Math.abs(q.groupKm - r.km) : q.groupKm - p.groupKm) || p.start - q.start)[0];
    if (pick) out.add(pick.id);
  }
  return out;
}

export function analyze(raw: RawData, config: Config = defaultConfig, planInput?: unknown, onStep?: StepReport, inputsIn?: UserInputs): Analysis {
  const c = config;
  const inputs = engineInputs(inputsIn);
  validateConfig(c);
  // corrections from the app win over the export's profile
  const me = { dob: inputs?.profile?.dob ?? raw.me?.dob ?? null, sex: inputs?.profile?.sex ?? raw.me?.sex ?? null };
  const meSource = { dob: inputs?.profile?.dob ? 'you' : 'export', sex: inputs?.profile?.sex ? 'you' : 'export' } as const;
  onStep?.(0, 'Cleaning workouts');
  // 1. cleaning
  const homeTz = homeTimezone(raw);
  const travel = travelDays(raw, homeTz);
  const { kept, removed } = dedupeWorkouts(raw);
  const workoutsById = new Map(kept.map((w) => [w.id, w]));
  // 2. nights (they need only heart rate), sessions without classification, per-second run series
  onStep?.(0.05, 'Building sessions');
  const hr = watchHr(raw);
  const gps = runGps(raw, kept);
  const nights = buildNights(raw, hr, c);
  const sessions = assembleSessions(raw, kept, hr, gps, c, inputs?.efforts);
  const series = buildRunSeries(raw, kept, hr, gps, c);
  // your walk/run cadence split replaces the fixed 140 spm for each run, learned only from the runs before it (round 5,
  // I6: point in time); walking minutes keep their own fixed band
  const cadSplit = cadenceSplitsInTime(series, c);
  const runDays = new Map(kept.filter((w) => w.type === 'Running').map((w) => [w.id, localDay(w.t, w.off)]));
  // speed and power for efforts, with artefacts (sensor spikes) removed (review B1, round 3 C1)
  const speedSamples = sorted(raw.records.RunningSpeed);
  const powerSamples = sorted(raw.records.RunningPower);
  const artefactSummary = cleanEffortSeries(series, runDays, speedSamples.t, speedSamples.v, gps, c, powerSamples.t, powerSamples.v);
  const sessionOfWorkout = new Map<number, Session>();
  for (const s of sessions) for (const id of s.workoutIds) sessionOfWorkout.set(id, s);
  // 3. personal anchors at each month end, and the run structures that need them (METHOD §2)
  onStep?.(0.12, 'Learning your anchors');
  const allDays = [...sessions.map((s) => s.day), ...nights.map((n) => n.day)];
  const dataFirst = allDays.length ? Math.min(...allDays) : 0;
  const dataLast = allDays.length ? Math.max(...allDays) : 0;
  // prelim structures use the split as of the end of the previous month (point-in-time, review I1)
  const splitAt = new Map<number, number>();
  const monthSplit = (day: number) => {
    const end = Math.max(prevMonthEnd(day), dataFirst - 1);
    if (!splitAt.has(end)) splitAt.set(end, walkRunSplit(series, runDays, end, c).value);
    return splitAt.get(end)!;
  };
  const prelim = new Map<number, Structure>();
  for (const [id, rs] of series) prelim.set(id, detectStructure(rs, workoutsById.get(id)!, monthSplit(runDays.get(id)!), () => true, c));
  const bestRun = bestEfforts(series, runDays, sessionOfWorkout, c);
  const bestPower = bestCyclingPower(raw, kept, sessionOfWorkout, hr, c);
  const rhrDaily = [...dailyValues(raw, 'RestingHeartRate')].map(([day, v]) => ({ day, v }));
  const nightLow = nights.filter((n) => Number.isFinite(n.values.night_hr_low ?? NaN)).map((n) => ({ day: n.day, v: n.values.night_hr_low }));
  const { timeline: anchors, structures } = buildAnchors(
    { sessions, workoutsById, me, meSource, rhr: rhrDaily, nightLow, series, runDays, prelim, best: bestRun, bestPower, firstDay: dataFirst, lastDay: dataLast },
    (at) => {
      const out = new Map<number, Structure>();
      for (const [id, rs] of series) {
        const day = runDays.get(id)!;
        const A = at(day);
        const ses = sessionOfWorkout.get(id);
        // a work bout is easy below your easy ceiling; without heart rate, in your easy speed domain; without speed,
        // when the session was rated easy (4 or less)
        const workIsEasy = (b: { hr: number; kmh: number }) => {
          if (Number.isFinite(b.hr)) return b.hr < A.easyCeiling.run.value;
          const d = speedDomain(b.kmh, A, c);
          if (d) return d === 'easy';
          if (ses && Number.isFinite(ses.effort)) return ses.effort <= c.structure.workEasyEffortMax;
          return true;
        };
        out.set(id, detectStructure(rs, workoutsById.get(id)!, A.walkRunSplit.value, workIsEasy, c));
      }
      return out;
    },
    c,
  );
  classifySessions(sessions, workoutsById, hr, anchors.at, (id, kmh) => {
    const rs = series.get(id);
    if (!rs) return 0;
    let n = 0;
    for (const v of rs.smooth) if (v >= kmh) n++;
    return n;
  }, c);
  // cycling structure from power (work at or above cyclePowerFrac × threshold power); no power or no FTP: unknown
  const powerSeries = buildPowerSeries(raw, kept, hr, c);
  const cycleStructures = new Map<number, Structure>();
  for (const [id, ps] of powerSeries) {
    const day = localDay(workoutsById.get(id)!.t, workoutsById.get(id)!.off);
    const A = anchors.at(day);
    const ftp = A.ftp.value;
    if (!Number.isFinite(ftp)) continue;
    const workIsEasy = (b: { hr: number; kmh: number }) => (Number.isFinite(b.hr) ? b.hr < A.easyCeiling.cycle.value : b.kmh < c.zones.speedEasyFrac * ftp);
    cycleStructures.set(id, detectStructure(ps, workoutsById.get(id)!, c.taxonomy.cyclePowerFrac * ftp, workIsEasy, c, c.performance.powerMin));
  }
  // 3b. the session label: sport / structure / intensity / duration; the legacy class is derived from it
  const races = raceSessionIds(sessions, inputs?.races ?? []);
  labelSessions(sessions, { workoutsById, structures, cycleStructures, series: new Map([...series, ...powerSeries]), hr, anchorsAt: anchors.at, races, c });
  // 3c. session loads (TRIMP, or sRPE × your factor) on one scale
  sessionLoads(sessions, c);
  const latestA = anchors.latest;
  const refs: Refs = {
    hrMax: latestA.hrMax.value,
    hrRest: latestA.hrRest.value,
    fastKmh: c.zones.speedHardFrac * latestA.cs.value,
    homeTz,
    hrMaxNote: latestA.hrMax.detail,
  };
  // 4. markers per day
  onStep?.(0.2, 'Reading nights and markers');
  const panel: Panel = new Map();
  const put = (d: number, k: string, v: number) => {
    if (!Number.isFinite(v)) return;
    (panel.get(d) || panel.set(d, {}).get(d)!)[k] = v;
  };
  for (const n of nights) for (const [k, v] of Object.entries(n.values)) put(n.day, k, v);
  // other devices' overnight values, as separate markers on nights without the watch's own value
  const ext = extNightValues(raw, extHr(raw), nights, c);
  for (const [d, vals] of ext.values) for (const [k, v] of Object.entries(vals)) put(d, k, v);
  // walking heart rate from the watch's walking minutes, outside the 7 hours after workouts (walking.ts, round 3 R1)
  // a workout starts the 7-hour exclusion by its session's own load against that day's P33 cut of your training days'
  // total load (walkingHr.minLoadFracP33), whatever its type (round 5, I5): an easy run does, yoga or a short stretch not
  const sDays = sessions.map((s) => s.day);
  const cutOf = new Map(sDays.length ? buildDayLoads(sessions, Math.min(...sDays), Math.max(...sDays), (s) => s.group !== 'recovery', c).map((x) => [x.day, x.cut.p33]) : []);
  const loadWorkout = exclusionWorkouts(sessions, (d) => cutOf.get(d) ?? NaN, c);
  const walk = walkingHr(raw, kept, dailyValues(raw, 'WalkingHeartRateAverage'), c, (w) => loadWorkout.has(w.id));
  const markerList = [...MARKERS.map((m) => (m.id === 'walking_hr' && walk.source === 'apple-daily' ? appleWalkingDef(m) : m)), ...EXT_BASES.filter((b) => [...ext.values.values()].some((v) => Number.isFinite(v[`${b}_ext`] ?? NaN))).map((b) => extDef(markerById(b), ext.source))];
  const defOf = (id: string) => markerList.find((m) => m.id === id) ?? markerById(id);
  for (const [d, v] of dailyValues(raw, 'RestingHeartRate')) put(d, 'apple_rhr', v);
  for (const [d, v] of walk.values) put(d, 'walking_hr', v);
  // analysis span: from the first day with watch-derived marker data to the last day with any data
  // Without a watch there may be no marker data at all: the span then comes from the workouts alone, and every
  // recovery marker reports "not enough data". An export with neither cannot be analysed.
  const panelDays = [...panel.keys()];
  const sessionDays = sessions.map((s) => s.day);
  if (!panelDays.length && !sessionDays.length) throw new Error('This export has no workouts and no watch data (heart rate, sleep), so there is nothing to analyse.');
  const firstDay = panelDays.length ? Math.min(...panelDays) : Math.min(...sessionDays);
  const lastDay = Math.max(...panelDays, ...sessionDays);
  const preSpan = sessions.filter((s) => s.day < firstDay).length;
  // sessions before the first night of marker data are kept for performance and volume history, not for recovery
  const earlierSessions = sessions.filter((s) => s.day < firstDay);
  sessions.splice(0, sessions.length, ...sessions.filter((s) => s.day >= firstDay));
  // 4. exclusions: travel and probable illness (+/- padding)
  const excluded = new Set<number>();
  const pad = (s: Set<number>, d: number, p: number) => {
    for (let k = -p; k <= p; k++) s.add(d + k);
  };
  for (const d of travel) pad(excluded, d, c.exclusions.travelPadDays);
  const devVsPrior = (d: number, m: string) => {
    const v = panel.get(d)?.[m];
    if (v === undefined) return NaN;
    const prev: number[] = [];
    for (let x = d - 28; x < d; x++) {
      const p = panel.get(x)?.[m];
      if (p !== undefined) prev.push(p);
    }
    return prev.length >= 7 ? v - median(prev) : NaN;
  };
  const robustSd = (m: string) => {
    const devs: number[] = [];
    for (let d = firstDay; d <= lastDay; d++) {
      const x = devVsPrior(d, m);
      if (Number.isFinite(x)) devs.push(x);
    }
    const med = median(devs);
    return 1.4826 * median(devs.map((x) => Math.abs(x - med)));
  };
  const others = ILLNESS_MARKERS.map((m) => ({ m, s: robustSd(m) })).filter((o) => o.s > 0);
  const illnessNights: string[] = [];
  // with menstrual-cycle data, wrist temperature is compared with the same cycle phase (METHOD §4a)
  const cycles = buildCycles(flowDays(raw), lastDay, c);
  const rawTemp = (d: number) => panel.get(d)?.wrist_temp ?? NaN;
  const tempDev = (d: number) => {
    const v = rawTemp(d);
    if (!Number.isFinite(v)) return NaN;
    const ref = cycles?.valid ? phaseTempRef(cycles, rawTemp, d, c) : null;
    return ref ? v - ref.value : devVsPrior(d, 'wrist_temp');
  };
  for (let d = firstDay; d <= lastDay; d++) {
    const t = tempDev(d);
    if (!(t >= c.exclusions.illnessTempC)) continue;
    const hit = others.filter((o) => devVsPrior(d, o.m) >= c.exclusions.illnessOtherSd * o.s).map((o) => o.m);
    if (hit.length) {
      illnessNights.push(`${dayToIso(d)} (wrist temp +${t.toFixed(2)} °C; ${hit.join(', ')} up)`);
      pad(excluded, d, c.exclusions.illnessPadDays);
    }
  }
  for (const s of sessions) s.excluded = excluded.has(s.day);
  // 5–7. evaluate markers, responses and recovery days (METHOD §6–§8). Which activity groups count as recovery load
  // is itself decided from the data: the main activity (most minutes) always counts; another group counts once its
  // own high-load days (≥ groupShare of the day's load, no other counted group's high-load day within groupCleanDays)
  // move a dependable marker. Passes repeat until no group is added (at most maxGroupPasses).
  const span = lastDay - firstDay + 1;
  const training = sessions.filter((s) => s.cls !== 'other');
  const minutesBy = new Map<string, number>();
  for (const s of training) minutesBy.set(s.group, (minutesBy.get(s.group) || 0) + s.groupMin);
  const primaryGroup = [...minutesBy].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? 'run';
  const counted = new Set<string>([primaryGroup]);
  const allForLoad = [...earlierSessions, ...sessions];
  const asOfDay = lastDay;
  // breaks: responses are re-learned from the latest one
  const breaks = detectBreaks(raw, panel, anchors, firstDay, lastDay, c);
  const breakDay = breaks.filter((x) => x.day <= asOfDay).reduce((m, x) => Math.max(m, x.day), -Infinity);
  // bands of the total load (for testing which groups count) and of the counted load (for everything else)
  const totalDays = buildDayLoads(allForLoad, firstDay, lastDay, (s) => s.group !== 'recovery', c);
  const totalBands = new Map(totalDays.map((x) => [x.day, effectiveBand(x)]));
  // the busy cut of each day; NaN while there are too few earlier training days for a percentile
  const totalCut = new Map(totalDays.map((x) => [x.day, x.band === 'unknown' ? NaN : x.cut[c.qualify.groupBusyCut]]));
  const groupLoad = new Map<number, Map<string, number>>();
  for (const s of allForLoad) {
    const l = s.load?.load ?? 0;
    if (!(l > 0) || s.group === 'recovery') continue;
    const m = groupLoad.get(s.day) ?? new Map<string, number>();
    m.set(s.group, (m.get(s.group) ?? 0) + l);
    groupLoad.set(s.day, m);
  }
  let dayLoadList: DayLoad[] = [];
  let bandMap = new Map<number, Band>();
  const loadUnits = new Map<number, number>();
  const rebuildLoads = () => {
    dayLoadList = buildDayLoads(allForLoad, firstDay, lastDay, (s) => counted.has(s.group) && s.group !== 'recovery', c);
    bandMap = new Map(dayLoadList.map((x) => [x.day, effectiveBand(x)]));
    // load in units of your high-load cut: one constant cut (the 67th percentile of all your counted training days),
    // so the same physiological load has the same size in every period (a moving 90-day cut weakened the response)
    loadUnits.clear();
    const p67 = quantile(dayLoadList.filter((x) => x.countedLoad > 0).map((x) => x.countedLoad), c.load.bandPct.high);
    if (p67 > 0) for (const x of dayLoadList) if (x.countedLoad > 0) loadUnits.set(x.day, x.countedLoad / p67);
  };
  /** days since the last high or very-high load day, strictly before `day` */
  const daysSinceHigh = (day: number) => {
    for (let k = 1; k <= day - firstDay; k++) if (isHighBand(bandMap.get(day - k))) return k;
    return Infinity;
  };
  const runPass = () => {
    for (const s of sessions) s.counts = counted.has(s.group);
    rebuildLoads();
    const er = easyRunAnalysis(sessions, workoutsById, series, structures, excluded, c, (s) => (s.label ? s.label.intensity === 'easy' : s.cls === 'easy'), daysSinceHigh);
    for (const r of er.readings) put(r.day, 'easy_hr', r.resid);
    const ev = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands: bandMap, loadUnits, breakDay, asOf: asOfDay, c });
    const evaluation: MarkerEval[] = [];
    const trajectories: Trajectory[] = [];
    const dl: Analysis['dl'] = [];
    let mi = 0;
    for (const def of markerList) {
      onStep?.(0.3 + (0.5 * mi++) / markerList.length, `Testing ${def.label ?? def.id}`);
      let nValues = 0, firstVal = lastDay;
      for (let d = firstDay; d <= lastDay; d++)
        if (Number.isFinite(panel.get(d)?.[def.id] ?? NaN)) {
          if (!nValues) firstVal = d;
          nValues++;
        }
      if (def.kind === 'run') {
        const runDays = new Set(sessions.filter((s) => s.cls !== 'other' && s.group === 'run').map((s) => s.day)).size;
        evaluation.push(qualifyEasyRun(def, er, runDays ? er.runs / runDays : 0, c));
        continue;
      }
      const traj = ev.trajectories(def);
      trajectories.push(...traj);
      const full = ev.dl(def, firstDay, lastDay);
      if (full) dl.push(...full.coefs);
      evaluation.push(qualifyMarker(ev, def, nValues / (lastDay - firstVal + 1), nValues, traj));
    }
    const groupOfDay = dayGroups(allForLoad, (g) => counted.has(g) && g !== 'recovery');
    const recoveryGaps = recoveryGaps_(ev, evaluation, defOf, dayLoadList, groupOfDay, counted, primaryGroup, breakDay, asOfDay, c);
    return { er, ev, evaluation, trajectories, dl, recoveryGaps, groupOfDay };
  };
  let pass = runPass();
  const groupTests: NonNullable<Analysis['groupTests']> = [];
  const why = new Map<string, string>();
  const totalGroupOfDay = dayGroups(allForLoad, (g) => g !== 'recovery');
  const highOf = (g: string) => [...totalBands].filter(([d, b]) => isHighBand(b) && totalGroupOfDay.get(d)?.group === g && totalGroupOfDay.get(d)!.share >= c.qualify.groupShare).map(([d]) => d).sort((x, y) => x - y);
  const testGroups = () => {
    groupTests.length = 0;
    let added = false;
    for (const g of [...minutesBy.keys()].sort()) {
      const days = highOf(g);
      // days on which the other counted groups' load alone reaches the mid-load cut: their effects overlap g's nights 1–2
      const busy = new Set<number>();
      for (const [d, m] of groupLoad) {
        let other = 0;
        for (const [gg, l] of m) if (gg !== g && counted.has(gg)) other += l;
        const cut = totalCut.get(d);
        // before there are enough training days for a cut, any load from another counted group counts as busy
        if (other > 0 && (cut === undefined || !Number.isFinite(cut) || other >= cut)) busy.add(d);
      }
      const w = c.evaluation.groupCleanDays;
      const cleanDays = days.filter((d) => !Array.from({ length: 2 * w + 1 }, (_, i) => i - w).some((k) => busy.has(d + k)));
      const responses = pass.evaluation
        .filter((e) => e.tier === 'dependable' && markerById(e.id).kind !== 'run')
        .map((e) => {
          const r = pass.ev.pooledResponse(markerById(e.id), g === primaryGroup ? days : cleanDays, `group:${g}`);
          const sdAll = pass.ev.noise(markerById(e.id), 'all').sd;
          return { marker: e.id, ...r, std: sdAll > 0 ? r.mean / sdAll : NaN };
        });
      if (g === primaryGroup) {
        groupTests.push({ group: g, sessions: days.length, clean: days.length, counts: true, reason: 'your main activity', responses });
        continue;
      }
      const moves = responses.filter((r) => {
        const dir = markerById(r.marker).dir;
        return r.n >= c.qualify.minHighPerHalf && excludesZeroDir(r.lo, r.hi, dir) && r.std * dir >= c.qualify.minStdEffect;
      });
      if (moves.length && !counted.has(g)) {
        counted.add(g);
        why.set(g, `its high-load days move ${moves.map((m) => m.marker).join(', ')}`);
        added = true;
      }
      groupTests.push({
        group: g,
        sessions: days.length,
        clean: cleanDays.length,
        counts: counted.has(g),
        reason: counted.has(g) ? (why.get(g) ?? '') : cleanDays.length < c.qualify.minHighPerHalf ? `only ${cleanDays.length} high-load days away from your other training so far` : 'its high-load days do not move your dependable markers',
        responses,
      });
    }
    return added;
  };
  // once added, a group stays counted for this analysis; the reported tests always match the sessions' flags
  for (let i = 0; i < c.evaluation.maxGroupPasses && testGroups(); i++) pass = runPass();
  // With no dependable marker nothing can be measured, so no activity can earn its place by evidence: every training
  // activity then counts, and recovery uses the research-default easy days.
  const noEvidence = !pass.evaluation.some((e) => e.tier === 'dependable');
  if (noEvidence) {
    let changed = false;
    for (const g of minutesBy.keys())
      if (!counted.has(g) && g !== 'recovery') {
        counted.add(g);
        changed = true;
      }
    if (changed) pass = runPass();
    for (const t of groupTests)
      if (!t.counts) {
        t.counts = true;
        t.reason = 'no marker is dependable yet, so every activity counts, with research-default easy days';
      }
  }
  for (const s of sessions) s.counts = counted.has(s.group);
  for (const t of groupTests) t.counts = counted.has(t.group);
  const { er, ev, evaluation, trajectories, dl, recoveryGaps, groupOfDay } = pass;
  for (const s of allForLoad) s.dayBand = bandMap.get(s.day);
  // 8. status and plan
  const status = computeStatus(ev, evaluation, sessions, er, recoveryGaps, asOfDay, c, {
    bands: bandMap,
    groupOfDay,
    primaryGroup,
    defOf,
    tempRef: cycles?.valid ? (d) => phaseTempRef(cycles, rawTemp, d, c) : undefined,
    rawValue: (d, m) => panel.get(d)?.[m] ?? NaN,
  });
  let planRes: Analysis['plan'] = null;
  if (planInput) planRes = trackPlan(validatePlan(planInput), sessions, recoveryGaps, status) as unknown as Analysis['plan'];
  // 9. weekly and monthly summaries
  const events = eventsByDay(sessions);
  const weeks = new Map<number, Session[]>();
  for (let w = weekStart(firstDay); w <= lastDay; w += 7) weeks.set(w, []);
  for (const s of sessions) weeks.get(weekStart(s.day))?.push(s);
  const nightAvg = (a: number, b: number, m: string) => {
    const xs: number[] = [];
    for (let d = a; d < b; d++) {
      const v = panel.get(d)?.[m];
      if (v !== undefined) xs.push(v);
    }
    return mean(xs);
  };
  const weekly = [...weeks.entries()].map(([w, ss]) => {
    const runs = ss.filter((s) => s.cls !== 'other' && s.group === 'run');
    const dense = ss.filter((s) => s.hrMode === 'dense' && s.cls !== 'other');
    return {
      week: dayToIso(w),
      runMin: runs.reduce((a, s) => a + s.runMin, 0),
      runKm: runs.reduce((a, s) => a + s.runKm, 0),
      runs: runs.length,
      hard: runs.filter((s) => s.cls === 'hard' || s.cls === 'hard+long').length,
      hardLong: runs.filter((s) => s.cls === 'hard+long').length,
      long: runs.filter((s) => s.cls === 'long').length,
      easy: runs.filter((s) => s.cls === 'easy').length,
      trimp: ss.reduce((a, s) => a + trainingLoad(s), 0),
      minAboveEasy: dense.length ? dense.reduce((a, s) => a + (s.minAbove.easyCeil || 0), 0) : NaN,
      nightHr: nightAvg(w, w + 7, 'night_hr'),
      nightResp: nightAvg(w, w + 7, 'night_resp'),
    };
  });
  const months = new Map<string, { days: number; ss: Session[]; first: number; last: number }>();
  for (let d = firstDay; d <= lastDay; d++) {
    const m = monthKey(d);
    const o = months.get(m) || months.set(m, { days: 0, ss: [], first: d, last: d }).get(m)!;
    o.days++;
    o.last = d;
  }
  for (const s of sessions) months.get(monthKey(s.day))?.ss.push(s);
  const fsi = new Map(er.fixedSpeedIndex.map((x) => [x.month, x.hr]));
  const monthly = [...months.entries()].map(([m, o]) => ({
    month: m,
    runMinPerWeek: (o.ss.filter((s) => s.cls !== 'other').reduce((a, s) => a + s.runMin, 0) / o.days) * 7,
    trimpPerWeek: (o.ss.reduce((a, s) => a + trainingLoad(s), 0) / o.days) * 7,
    hardSessions: o.ss.filter((s) => s.cls === 'hard' || s.cls === 'hard+long').length,
    nightHr: nightAvg(o.first, o.last + 1, 'night_hr'),
    nightResp: nightAvg(o.first, o.last + 1, 'night_resp'),
    lnRmssd: nightAvg(o.first, o.last + 1, 'night_lnrmssd'),
    appleRhr: nightAvg(o.first, o.last + 1, 'apple_rhr'),
    easyHrAtRefSpeed: fsi.get(m) ?? NaN,
  }));
  // 10. audit
  const runWorkouts = kept.filter((w) => w.type === 'Running');
  const hrModeByMonth: Record<string, { dense: number; averaged: number; none: number }> = {};
  for (const s of sessions.filter((x) => x.cls !== 'other')) {
    const m = monthKey(s.day);
    const o = (hrModeByMonth[m] ||= { dense: 0, averaged: 0, none: 0 });
    o[s.hrMode]++;
  }
  const denseMonths = Object.entries(hrModeByMonth).filter(([, o]) => o.dense > 0 && o.dense >= o.averaged).map(([m]) => m).sort();
  const removedBySource: Record<string, number> = {};
  for (const r of removed) removedBySource[r.source] = (removedBySource[r.source] || 0) + 1;
  const totals: Record<string, number> = {};
  for (const [t, by] of Object.entries(raw.audit.recordCountsByTypeMonth)) totals[t] = Object.values(by).reduce((a, b) => a + b, 0);
  const softwareByMonth: Record<string, string> = {};
  for (const [m, by] of Object.entries(raw.audit.devicesByMonth)) softwareByMonth[m] = Object.entries(by).sort((a, b) => b[1] - a[1])[0][0];
  const nightsUsable = nights.filter((n) => Number.isFinite(n.values.night_hr ?? NaN)).length;
  const audit = {
    exportDate: raw.audit.exportDate,
    parseSeconds: raw.audit.parseSeconds,
    xmlMB: raw.audit.xmlBytes / 1e6,
    span: { first: dayToIso(firstDay), last: dayToIso(lastDay), days: span },
    sources: raw.sources,
    recordTotals: totals,
    workouts: { total: raw.workouts.length, kept: kept.length, duplicatesRemoved: removed.length, removedBySource, running: runWorkouts.length, runningWithRoute: runWorkouts.filter((w) => w.route && raw.routes[w.route]).length },
    routes: { filesSeen: raw.audit.routeFiles, parsed: raw.audit.routeFilesParsed },
    sessions: { beforeSpan: preSpan, total: sessions.length, running: sessions.filter((s) => s.cls !== 'other' && s.group === 'run').length, training: sessions.filter((s) => s.cls !== 'other').length, byGroup: Object.fromEntries([...new Set(sessions.filter((s) => s.cls !== 'other').map((s) => s.group))].sort().map((g) => [g, sessions.filter((s) => s.cls !== 'other' && s.group === g).length])), byClass: Object.fromEntries(['hard', 'hard+long', 'long', 'easy', 'nodata', 'other'].map((k) => [k, sessions.filter((s) => s.cls === k).length])) },
    nights: { total: nights.length, withSleepingHr: nightsUsable },
    hrModeByMonth,
    denseHrSince: denseMonths.length ? denseMonths[0] : null,
    watchSoftwareByMonth: softwareByMonth,
    homeTimezone: homeTz,
    travelDays: [...travel].sort((a, b) => a - b).map(dayToIso),
    illnessNights,
    excludedDays: excluded.size,
  };
  // 11. plain-language conclusions, each tied to the numbers that support it
  const conclusions: Analysis['conclusions'] = [];
  const fmt = (x: number, d = 1) => (x >= 0 ? '+' : '') + x.toFixed(d);
  const dep = evaluation.filter((e) => e.tier === 'dependable');
  const sup = evaluation.filter((e) => e.tier === 'supporting');
  const noisy = evaluation.filter((e) => e.tier === 'too-noisy');
  conclusions.push({ id: 'dependable', text: dep.length ? `Markers you can depend on: ${dep.map((e) => e.label).join(', ')}.` : 'No marker met the dependable rule yet.', evidence: 'evaluation[].tier' });
  if (sup.length) conclusions.push({ id: 'supporting', text: `Supporting markers (a weaker or one-method response): ${sup.map((e) => e.label).join(', ')}.`, evidence: 'evaluation[].tier' });
  if (noisy.length) conclusions.push({ id: 'noisy', text: `Too noisy or unresponsive for decisions: ${noisy.map((e) => e.label).join(', ')}.`, evidence: 'evaluation[].tier' });
  for (const e of dep) {
    const def = markerById(e.id);
    const k1 = e.hardK1, k2 = e.hardK2;
    if (def.kind === 'run') {
      conclusions.push({ id: `resp-${e.id}`, text: `${e.label}: ${k2 ? `${fmt(k2.mean)} bpm (95% CI ${fmt(k2.lo)} to ${fmt(k2.hi)}, ${k2.n} runs) two days after a demanding session` : ''}; run-to-run noise ${e.noiseSd.toFixed(1)} bpm.`, evidence: 'easyRun.bins' });
      continue;
    }
    conclusions.push({
      id: `resp-${e.id}`,
      text: `${e.label}: ${k1 ? `${fmt(k1.mean, def.decimals)} ${e.unit} the night after hard sessions (95% CI ${fmt(k1.lo, def.decimals)} to ${fmt(k1.hi, def.decimals)}, n = ${k1.n})` : ''}${k2 ? `, ${fmt(k2.mean, def.decimals)} on night 2` : ''}; normal night-to-night noise ${e.noiseSd.toFixed(def.decimals)} ${e.unit}; back in range: ${e.timeToBaseline.high ?? e.timeToBaseline.hard ?? "–"}.`,
      evidence: `trajectories[marker=${e.id}]`,
    });
  }
  for (const t of groupTests.filter((x) => x.group !== primaryGroup && x.sessions > 0))
    conclusions.push({ id: `group-${t.group}`, text: `${t.group[0].toUpperCase() + t.group.slice(1)} sessions ${t.counts ? 'count' : 'do not count'} toward recovery load: ${t.reason} (${t.sessions} hard or long sessions).`, evidence: 'groupTests' });
  for (const g of recoveryGaps) conclusions.push({ id: `gap-${g.cls}`, text: `After a ${g.cls} session: ${g.easyDays} easy day(s) before the next hard one (${g.source}: ${g.detail}).`, evidence: 'recoveryGaps' });
  if (audit.denseHrSince) conclusions.push({ id: 'hr-mode', text: `Workout heart rate is stored as dense samples from ${audit.denseHrSince}; before that, mostly as interval averages, so minutes-in-zone exist only from then.`, evidence: 'audit.hrModeByMonth' });
  if (removed.length) conclusions.push({ id: 'dupes', text: `${removed.length} duplicate workouts from other apps were removed (${Object.entries(removedBySource).map(([k, v]) => `${k}: ${v}`).join(', ')}).`, evidence: 'audit.workouts' });
  const q = (a: number, b: number) => weekly.filter((w) => w.week >= dayToIso(a) && w.week < dayToIso(b));
  const firstQ = q(firstDay, firstDay + 91), lastQ = q(lastDay - 91, lastDay + 1);
  if (firstQ.length >= 8 && lastQ.length >= 8) {
    const t0 = mean(firstQ.map((w) => w.trimp)), t1 = mean(lastQ.map((w) => w.trimp));
    const h0 = mean(firstQ.map((w) => w.nightHr)), h1 = mean(lastQ.map((w) => w.nightHr));
    conclusions.push({ id: 'capacity', text: `Weekly training load went from ${t0.toFixed(0)} to ${t1.toFixed(0)} TRIMP (first vs last 13 weeks) while average sleeping heart rate went from ${h0.toFixed(1)} to ${h1.toFixed(1)} bpm.`, evidence: 'weekly' });
  }
  // 12. daily table for charts
  const daily: Analysis['daily'] = [];
  for (let d = firstDay; d <= lastDay; d++) {
    const row: Analysis['daily'][number] = { day: dayToIso(d) };
    const p = panel.get(d) || {};
    for (const m of markerList) row[m.id] = p[m.id] ?? null;
    row.cls = events.get(d) ?? null;
    row.band = bandMap.get(d) ?? null;
    if (cycles?.valid) row.cyclePhase = cycles.phaseOf(d);
    row.runMin = sessions.filter((s) => s.day === d && s.cls !== 'other').reduce((a, s) => a + s.runMin, 0);
    row.excluded = excluded.has(d) ? 1 : 0;
    daily.push(row);
  }
  let nightsWithData = 0;
  for (let d = firstDay; d <= lastDay; d++) if (OVERNIGHT_SOURCE_IDS.some((id) => Number.isFinite(panel.get(d)?.[id] ?? NaN))) nightsWithData++;
  const available = dataAvailable(raw, kept);
  const caps = capabilities({ raw, sessions, evals: evaluation, nights: nightsWithData, primaryGroup, ext: ext.source && markerList.some((m) => m.id.endsWith('_ext')) ? [ext.source] : [], menstrual: !!cycles?.valid, available, c });
  onStep?.(0.85, 'Analysing runs');
  const allSessions = [...earlierSessions, ...sessions];
  const performance = analyzePerformance(raw, kept, allSessions, series, structures, refs, anchors.at, anchors.latest, c, artefactSummary);
  // like-for-like comparisons for every training session of the last 365 days (never across structure families)
  const perfByWorkout = new Map(performance.runs.map((r) => [r.workoutId, r]));
  const betaOf = (family: string) => [...er.readings].reverse().find((r) => r.family === family)?.beta ?? NaN;
  const comparisons: Comparison[] = allSessions.filter((s) => s.label && s.cls !== 'other' && s.day > lastDay - c.compare.l3Days).map((s) => compareSession(s, allSessions, perfByWorkout, c, betaOf));
  const lastRun = performance.runs[performance.runs.length - 1];
  performance.latest = lastRun ? comparisons.find((x) => x.sessionId === lastRun.sessionId) ?? null : null;
  const out: Analysis = {
    schemaVersion: SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    configHash: configHash(config),
    inputFingerprint: raw.fingerprint,
    ...(raw.fingerprintNoSteps ? { inputFingerprintNoSteps: raw.fingerprintNoSteps } : {}),
    inputsHash: inputsHash(inputs),
    generatedFor: { firstDay: dayToIso(firstDay), lastDay: dayToIso(lastDay), asOf: dayToIso(asOfDay) },
    config: c,
    audit,
    refs: { hrMax: refs.hrMax, hrMaxNote: refs.hrMaxNote, hrRest: refs.hrRest, fastKmh: refs.fastKmh, homeTz: refs.homeTz ?? '', typicalRunMinLast: quantile(sessions.filter((s) => s.cls !== 'other').slice(-1).map((s) => s.typMin), 0.5) },
    anchors: { latest: anchors.latest, changes: anchors.changes, checkpoints: slimCheckpoints(anchors) },
    profile: { bodyMassKg: latestValue(raw, 'BodyMass'), vo2max: latestValue(raw, 'VO2Max') },
    sessions,
    earlierSessions,
    available,
    capabilities: caps,
    load: loadSeries([...earlierSessions, ...sessions], lastDay, c, bandMap),
    dayLoads: dayLoadList,
    performance,
    comparisons,
    markers: markerList,
    cadenceSplit: { value: cadSplit.value, source: cadSplit.source, walkPeak: cadSplit.walkPeak, runPeak: cadSplit.runPeak },
    walkingHr: { source: walk.source, sampleDays: walk.sampleDays, excludedMinutes: walk.excludedMinutes, insideMinutes: walk.insideMinutes, backgroundMinutes: walk.backgroundMinutes, workoutMinutes: walk.workoutMinutes, postSessionDays: walk.postSessionDays, excludeH: c.walkingHr.postWorkoutExcludeH, cadenceSlope: walk.cadenceSlope, refSpm: walk.refSpm, hourOffsets: walk.hourOffsets, loadSessions: loadWorkout.size },
    extSources: ext.source ? { [ext.source]: markerList.filter((m) => m.id.endsWith('_ext')).map((m) => m.id) } : {},
    daily,
    evaluation,
    trajectories,
    dl,
    easyRun: { ...er },
    recoveryGaps,
    breaks,
    primaryGroup,
    groupTests,
    status: status as unknown as Record<string, unknown>,
    weekly,
    monthly,
    plan: planRes,
    conclusions,
  };
  // deterministic serialisation-friendly output (parse time is not part of the result)
  (out.audit as Record<string, unknown>).parseSeconds = null;
  onStep?.(1, 'Finishing');
  return roundDeep(out);
}
