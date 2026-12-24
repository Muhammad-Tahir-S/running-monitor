// Current status: deterministic flags from the markers this person can depend on,
// the recovery window after the last demanding session, and the volume gate.
import type { Config } from './config';
import type { Flag, MarkerEval, Session, Tier } from './types';
import { MarkerEvaluator } from './evaluate';
import { DEGRADE_NOTES } from './degrade';
import { isHighBand, type Band } from './load';
import { easyDaysFor, LEGACY_CLS, type RecoveryGap } from './recovery';
import { markerById as markerOf, OVERNIGHT_SOURCE_IDS } from './markers';
import type { EasyRunResult } from './easyrun';
import { dayToIso, fmtDayW, isoToDay, weekStart } from './time';
import { mean, median } from './stats';
import { DEMANDING } from './sessions';

export type { RecoveryGap } from './recovery';

export interface Status {
  asOf: string;
  asOfDay: number;
  flags: Flag[];
  illness: { flag: boolean; detail: string };
  /** the binding recovery window: the high or very-high load day whose easy days end last */
  recovery: { lastDemanding: { date: string; cls: string; band?: string; group?: string; label?: string } | null; easyDaysNeeded: number; earliestHard: string | null; daysUntil: number };
  /** 'none': no dependable marker has a recent reading, so the markers can't make a readiness call. */
  recommendation: { level: 'green' | 'amber' | 'red' | 'none'; text: string; reasons: string[]; confidence?: string; used?: { marker: string; z: number }[] };
  volumeGate: { ok: boolean; detail: string[] };
}

/** How much history each flag carries for charts. Display only: no rule reads it, so it is not part of the config hash. */
const RECENT = { days: 14, runDays: 42, runs: 8 };

/**
 * Possible illness (METHOD §9): the latest night's wrist temperature at least illnessTempC above its reference (the
 * 28-night median, or with cycle tracking the same cycle phase) and sleeping HR or breathing rate at z ≥ illnessZ,
 * whatever their tier. Pure: exported for tests.
 */
export function illnessScreen(tempDev: number, zs: { marker: string; label: string; z: number }[], c: Config, ref = '28-night median'): { flag: boolean; detail: string } {
  const up = zs.filter((x) => ILLNESS_MARKERS.includes(x.marker) && x.z >= c.status.illnessZ);
  if (Number.isFinite(tempDev) && tempDev >= c.exclusions.illnessTempC && up.length) return { flag: true, detail: `wrist temperature +${tempDev.toFixed(2)} °C over its ${ref}, with ${up.map((o) => o.label.toLowerCase()).join(' and ')} also up` };
  return { flag: false, detail: Number.isFinite(tempDev) ? `wrist temperature ${tempDev >= 0 ? '+' : ''}${tempDev.toFixed(2)} °C vs its ${ref}` : 'no sign of illness in the latest night' };
}

/** The corroborating markers of the illness screen, live and retrospective alike (review M1): sleeping HR and breathing
 * rate, from the watch or another overnight device. */
export const ILLNESS_MARKERS = ['night_hr', 'night_resp', 'night_hr_ext', 'night_resp_ext'];

/** Σ over lags of est × load(d − lag), each lag's estimate clamped to the marker's expected direction (dir 0: none). */
export function expectedFromLags(lags: { lag: number; est: number }[] | null | undefined, dir: number, loadOf: (day: number) => number, d: number): number {
  if (!lags?.length || !dir) return 0;
  let x = 0;
  for (const { lag, est } of lags) x += (est * dir > 0 ? est : 0) * loadOf(d - lag);
  return x;
}

export interface StatusExtras {
  bands: Map<number, Band>;
  groupOfDay: Map<number, { group: string; share: number }>;
  primaryGroup: string;
  /** wrist-temperature reference for a night (same cycle phase); default: the median of the prior 28 nights */
  tempRef?: (day: number) => { value: number; label: string } | null;
  /** marker definitions, including other devices' `_ext` markers */
  defOf?: (id: string) => ReturnType<typeof markerOf>;
  /** values before exclusions: the illness screen must see nights the cleaning step left out as possible illness */
  rawValue?: (day: number, marker: string) => number;
}

export function computeStatus(ev: MarkerEvaluator, evals: MarkerEval[], sessions: Session[], er: EasyRunResult, gaps: RecoveryGap[], asOfDay: number, c: Config, x: StatusExtras): Status {
  const s = c.status;
  const markerById = x.defOf ?? markerOf;
  const q = c.qualify;
  const flags: Flag[] = [];
  const overnight: DecisionInput['overnight'] = [];
  const usable = evals.filter((e) => e.tier === 'dependable' || e.tier === 'supporting');
  const levelOf = (z: number, amber: number, red: number): Flag['level'] => (!Number.isFinite(z) ? 'na' : z >= red ? 'red' : z >= amber ? 'amber' : 'green');
  /** The part of a night's deviation your load explains: Σ β_lag × load units of the day `lag` days before. The β are
   * your recency-weighted learned response, fitted only on nights before the reading's window (review round 3, M6: no
   * look-ahead, so a past reading does not change as later nights arrive), used only when the marker's response is in
   * the expected direction, and each lag clamped to that direction (one negative lag cannot make "expected" add to z). */
  const respCache = new Map<string, { lag: number; est: number }[] | null>();
  const lagsBefore = (def: ReturnType<typeof markerById>, e: MarkerEval | undefined, end: number) => {
    // whether a response is subtracted, and with which half-life, is decided from the nights before the window only
    // (round 4, M2): the causal fit's own sign, and the standard half-life (the all-data "changing" flag looks ahead)
    if (!e?.response) return null;
    const to = end - s.windowNights; // the last night before the window
    const k = `${def.id}|${to}`;
    if (!respCache.has(k)) {
      const r = c.recency;
      const H = r.responseHalfLifeDays;
      const from = ev.ctx.breakDay <= to ? Math.max(ev.ctx.firstDay, ev.ctx.breakDay) : ev.ctx.firstDay;
      const fit = ev.dl(def, from, to, (d) => 0.5 ** ((to - d) / H));
      respCache.set(k, fit && fit.beta12 * def.dir > 0 ? fit.coefs.filter((x) => Number.isInteger(x.lag)).map((x) => ({ lag: x.lag, est: x.est })) : null);
    }
    return respCache.get(k)!;
  };
  const expectedOn = (d: number, def: ReturnType<typeof markerById>, lags: { lag: number; est: number }[] | null) => expectedFromLags(lags, def.dir, (day) => ev.ctx.loadUnits.get(day) ?? 0, d);
  /** The reading as it would have been on `end`: the window's mean against the baseline before it, minus what your
   * recent load explains, in units of the 3-night SD of the normal range as of `end` (causal). */
  const readingOn = (end: number, def: ReturnType<typeof markerById>, e?: MarkerEval) => {
    const vals: number[] = [], exp: number[] = [];
    const lags = lagsBefore(def, e, end);
    for (let d = end - s.windowNights + 1; d <= end; d++) {
      const v = ev.value(d, def.id);
      if (Number.isFinite(v)) {
        vals.push(v);
        exp.push(expectedOn(d, def, lags));
      }
    }
    const base = ev.baseline(end - s.windowNights + 1, def);
    const sd3 = ev.noise(def, end).sd3;
    if (vals.length < s.minNightsInWindow || !Number.isFinite(base) || !(sd3 > 0)) return null;
    const dev = mean(vals) - base;
    const expected = mean(exp);
    const resid = dev - expected;
    return { dev, expected, z: (def.dir === 0 ? Math.abs(resid) : resid * def.dir) / sd3, n: vals.length };
  };
  const nightsOf = (id: string) => {
    let n = 0;
    for (let d = ev.ctx.firstDay; d <= asOfDay; d++) if (Number.isFinite(ev.value(d, id))) n++;
    return n;
  };
  // unvalidated overnight markers with enough nights can raise amber (never red)
  const unvalidated = evals.filter((e) => e.tier === 'insufficient' && markerById(e.id).kind !== 'run' && markerById(e.id).dir !== 0 && nightsOf(e.id) >= q.unvalidatedMinNights);
  const clusterOf = markerClusters(ev, [...usable, ...unvalidated].map((e) => markerById(e.id)).filter((d) => d && d.kind !== 'run'), asOfDay, c);
  for (const e of [...usable, ...unvalidated]) {
    const def = markerById(e.id);
    if (def.kind === 'run') continue;
    const recent: NonNullable<Flag['recent']> = [];
    for (let d = asOfDay - RECENT.days + 1; d <= asOfDay; d++) {
      const r = readingOn(d, def, e);
      if (r) recent.push({ day: dayToIso(d), value: r.dev, z: r.z });
    }
    const now = readingOn(asOfDay, def, e);
    // "repeated": the previous window that shares no night with this one (review I3)
    const prev = readingOn(asOfDay - s.windowNights, def, e);
    overnight.push({ marker: e.id, label: e.label, tier: e.tier, z: now ? now.z : NaN, zPrev: prev ? prev.z : NaN, detail: '', cluster: clusterOf.get(e.id) ?? e.id });
    if (!now) {
      flags.push({ marker: e.id, label: e.label, tier: e.tier, value: NaN, unit: e.unit, z: NaN, level: 'na', detail: `fewer than ${s.minNightsInWindow} recent values` });
      continue;
    }
    const { dev, z, n, expected } = now;
    const sd3 = ev.noise(def, asOfDay).sd3;
    const fx = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(def.decimals)}`;
    const expNote = Math.abs(expected) >= 0.05 * sd3 ? `, of which ${fx(expected)} is your usual response to your recent load` : '';
    flags.push({
      marker: e.id,
      label: e.label,
      tier: e.tier,
      value: dev,
      expected,
      cluster: clusterOf.get(e.id) ?? e.id,
      unit: e.unit,
      z,
      level: e.tier === 'insufficient' ? (z >= q.unvalidatedZ ? 'amber' : 'green') : levelOf(z, s.amberZ, s.redZ),
      recent,
      detail: `last ${n} ${def.kind === 'daily' ? 'days' : 'nights'} average ${fx(dev)} ${e.unit} vs your recent baseline${expNote}; ${s.amberZ} × its 3-night noise (${(s.amberZ * sd3).toFixed(def.decimals)}) beyond that is the alert line${e.tier === 'insufficient' ? ' (unvalidated marker)' : ''}`,
    });
  }
  const easy = usable.find((e) => e.id === 'easy_hr');
  let run: DecisionInput['run'] = null;
  if (easy) {
    const reads = er.readings ?? [];
    const last = [...reads].reverse().find((r) => r.day <= asOfDay && r.day > asOfDay - s.runLookbackDays);
    const recent = reads
      .filter((r) => r.day <= asOfDay && r.day > asOfDay - RECENT.runDays)
      .slice(-RECENT.runs)
      .map((r) => ({ day: dayToIso(r.day), value: r.resid, z: r.z }));
    if (last) {
      const z = last.z;
      const detail = `easy run on ${dayToIso(last.day)} was ${last.resid >= 0 ? '+' : ''}${last.resid.toFixed(1)} bpm against your ${last.nRef} earlier ${last.family} runs at its speed${last.noTemp ? '' : ' and temperature'} (${last.daysSince === Infinity ? '—' : last.daysSince} days after a high-load day)`;
      run = { z, detail, tier: easy.tier };
      flags.push({ marker: 'easy_hr', label: easy.label, tier: easy.tier, value: last.resid, unit: 'bpm', z, level: Number.isFinite(z) ? (z >= s.runAmberZ ? 'amber' : 'green') : 'na', recent, detail });
    } else flags.push({ marker: 'easy_hr', label: easy.label, tier: easy.tier, value: NaN, unit: 'bpm', z: NaN, level: 'na', detail: `no easy run with a like-for-like reading in the last ${s.runLookbackDays} days` });
  }
  // illness screen: sleeping HR and breathing rate z from their current noise and baseline, whatever their tier. It
  // reads the values before exclusions: the cleaning step leaves possible-illness nights out of baselines, and the
  // screen must still see them.
  const raw = x.rawValue ?? ((d: number, m: string) => ev.value(d, m));
  const lastTempDay = [0, 1, 2].map((k) => asOfDay - k).find((d) => Number.isFinite(raw(d, 'wrist_temp')));
  let tempDev = NaN, ref = '28-night median';
  if (lastTempDay !== undefined) {
    const custom = x.tempRef?.(lastTempDay) ?? null;
    if (custom) {
      tempDev = raw(lastTempDay, 'wrist_temp') - custom.value;
      ref = custom.label;
    } else {
      const prev: number[] = [];
      for (let d = lastTempDay - 28; d < lastTempDay; d++) {
        const v = ev.value(d, 'wrist_temp');
        if (Number.isFinite(v)) prev.push(v);
      }
      if (prev.length >= 7) tempDev = raw(lastTempDay, 'wrist_temp') - median(prev);
    }
  }
  const rawReading = (def: ReturnType<typeof markerById>) => {
    const vals: number[] = [];
    for (let d = asOfDay - s.windowNights + 1; d <= asOfDay; d++) if (Number.isFinite(raw(d, def.id))) vals.push(raw(d, def.id));
    const base = ev.baseline(asOfDay - s.windowNights + 1, def);
    const sd3 = ev.noise(def, asOfDay).sd3;
    if (vals.length < s.minNightsInWindow || !Number.isFinite(base) || !(sd3 > 0)) return NaN;
    return ((mean(vals) - base) * def.dir) / sd3;
  };
  const illZ = ILLNESS_MARKERS.map((id) => ({ marker: id, label: markerById(id).label, z: rawReading(markerById(id)) })).filter((x) => Number.isFinite(x.z));
  const illness = illnessScreen(tempDev, illZ, c, ref);
  // recovery window from the load bands
  const recovery = recoveryWindowBands(x.bands, x.groupOfDay, gaps, x.primaryGroup, asOfDay, sessions, c);
  // recommendation: the decision table (decideStatus), first match wins
  for (const o of overnight) o.detail = flags.find((f) => f.marker === o.marker)?.detail ?? '';
  const oos = Object.fromEntries(evals.map((e) => [e.id, e.oosR2 ?? NaN]));
  let nights = 0;
  for (let d = ev.ctx.firstDay; d <= asOfDay; d++) if (OVERNIGHT_SOURCE_IDS.some((id) => Number.isFinite(ev.ctx.panel.get(d)?.[id] ?? NaN))) nights++;
  const decision = decideStatus({ illness, overnight, run, recovery, c, oos, nights });
  const runFlag = flags.find((f) => f.marker === 'easy_hr');
  if (runFlag && runFlag.level === 'amber') {
    runFlag.corroborated = decision.runCorroborated;
    if (!decision.runCorroborated) runFlag.detail += '; noted, not acted on: no overnight marker is up';
  }
  const { runCorroborated: _rc, ...rec } = decision;
  void _rc;

  // volume gate: the last two complete weeks
  const thisWeek = weekStart(asOfDay);
  const detail: string[] = [];
  let ok = !illness.flag;
  const gateMarkers = usable.filter((x) => x.tier === 'dependable' && x.kind !== 'run');
  if (!gateMarkers.length) {
    ok = false;
    detail.push('no dependable overnight marker to gate on');
  }
  for (const e of gateMarkers) {
    const def = markerById(e.id);
    for (const w of [thisWeek - 14, thisWeek - 7]) {
      const vals: number[] = [];
      for (let d = w; d < w + 7; d++) {
        const v = ev.value(d, e.id);
        if (Number.isFinite(v)) vals.push(v);
      }
      const base = ev.baseline(w, def);
      if (vals.length < 4 || !Number.isFinite(base)) {
        detail.push(`${e.label}, week of ${dayToIso(w)}: not enough data`);
        ok = false;
        continue;
      }
      const dev = mean(vals) - base;
      const over = (def.dir === 0 ? Math.abs(dev) : dev * def.dir) > e.swc;
      if (over) ok = false;
      detail.push(`${e.label}, week of ${dayToIso(w)}: ${dev >= 0 ? '+' : ''}${dev.toFixed(def.decimals)} ${e.unit} (${over ? 'above' : 'within'} ±${e.swc.toFixed(def.decimals)})`);
    }
  }
  return { asOf: dayToIso(asOfDay), asOfDay, flags, illness, recovery, recommendation: rec, volumeGate: { ok, detail } };
}

/** Markers whose deviations on clean nights (the noise window as of asOf, else all history) correlate at
 * status.clusterR or more share a cluster (single linkage), so near-duplicates such as sleeping HR and lowest sleeping
 * HR count as one vote. Deterministic: cluster ids are the first marker id of each cluster in the given order. */
export function markerClusters(ev: MarkerEvaluator, defs: ReturnType<typeof markerOf>[], asOfDay: number, c: Config): Map<string, string> {
  const r = c.recency;
  const devOf = (def: ReturnType<typeof markerOf>, from: number) => {
    const m = new Map<number, number>();
    for (let d = from; d <= asOfDay; d++) {
      const v = ev.value(d, def.id);
      if (!Number.isFinite(v) || !ev.clean(d, def)) continue;
      const b = ev.baseline(d, def);
      if (Number.isFinite(b)) m.set(d, v - b);
    }
    return m;
  };
  const devs = defs.map((d) => {
    const w = devOf(d, asOfDay - r.noiseWindowDays + 1);
    return w.size >= r.noiseMinCleanNights ? w : devOf(d, ev.ctx.firstDay);
  });
  const parent = defs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < defs.length; i++)
    for (let j = i + 1; j < defs.length; j++) {
      const xs: number[] = [], ys: number[] = [];
      for (const [d, x] of devs[i]) {
        const y = devs[j].get(d);
        if (y !== undefined) {
          xs.push(x);
          ys.push(y);
        }
      }
      if (xs.length < r.noiseMinCleanNights) continue;
      const mx = mean(xs), my = mean(ys);
      let sxy = 0, sxx = 0, syy = 0;
      for (let k = 0; k < xs.length; k++) {
        sxy += (xs[k] - mx) * (ys[k] - my);
        sxx += (xs[k] - mx) ** 2;
        syy += (ys[k] - my) ** 2;
      }
      const corr = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
      if (corr * Math.sign(defs[i].dir * defs[j].dir || 1) >= c.status.clusterR) parent[find(j)] = find(i);
    }
  const out = new Map<string, string>();
  defs.forEach((d, i) => out.set(d.id, defs[find(i)].id));
  return out;
}

export interface DecisionInput {
  illness: { flag: boolean; detail: string };
  /** dependable and supporting overnight (nightly and daily) markers: today's z and yesterday's */
  overnight: { marker: string; label: string; tier: Tier; z: number; zPrev: number; detail: string; cluster?: string }[];
  /** the latest easy-run reading within runLookbackDays */
  run: { z: number; detail: string; tier: Tier } | null;
  recovery: Status['recovery'];
  c: Config;
  /** out-of-sample R² per marker, for the confidence line */
  oos?: Record<string, number>;
  /** nights with overnight data in the export: none → no watch; fewer than degrade.newUserNights → building baseline */
  nights?: number;
}

const NUDGE = 'Your markers explain little of night-to-night variation; treat this as a nudge.';

/** The decision table (METHOD §8), first match wins: illness → red → amber → no call → green. A run-level reading can
 * raise amber, and only with an overnight marker agreeing; it can never make the day red. Pure: tested on plain objects. */
export function decideStatus(x: DecisionInput): Status['recommendation'] & { confidence: string; used: { marker: string; z: number }[]; runCorroborated: boolean } {
  const s = x.c.status;
  const dep = x.overnight.filter((o) => o.tier === 'dependable' && Number.isFinite(o.z));
  const line = (o: DecisionInput['overnight'][number]) => `${o.label}: ${o.detail || `z ${o.z.toFixed(2)}`}`;
  const used = [...x.overnight.filter((o) => (o.tier === 'dependable' || o.tier === 'supporting') && Number.isFinite(o.z)).map((o) => ({ marker: o.marker, z: o.z })), ...(x.run && Number.isFinite(x.run.z) ? [{ marker: 'easy_hr', z: x.run.z }] : [])];
  const runUp = !!x.run && x.run.z >= s.runAmberZ;
  const corroborators = x.overnight.filter((o) => (o.tier === 'dependable' || o.tier === 'supporting') && o.z >= s.runCorroborateZ);
  const runCorroborated = runUp && corroborators.length > 0;
  const r2s = used.map((u) => x.oos?.[u.marker] ?? NaN).filter(Number.isFinite);
  const best = r2s.length ? Math.max(...r2s) : NaN;
  const confidence = Number.isFinite(best) && best >= s.confidence.lowR2 ? `Your markers follow your training load moderately well (up to ${Math.round(best * 100)}% of night-to-night variation in later data).` : NUDGE;
  const base = { confidence, used, runCorroborated };
  const watch = x.overnight.filter((o) => o.tier === 'supporting' && o.z >= s.amberZ).map((o) => `Watch (supporting marker) — ${line(o)}`);
  const runNote = runUp && !runCorroborated && x.run ? [`Easy-run heart rate (noted, not acted on: no overnight marker is up) — ${x.run.detail}`] : [];
  const done = (r: Status['recommendation']) => ({ ...r, reasons: [...r.reasons, ...watch, ...runNote], ...base });
  if (x.nights !== undefined && x.nights === 0) return done({ level: 'none', text: 'No readiness call: readiness needs overnight data (a watch, ring or strap worn to sleep).', reasons: [DEGRADE_NOTES['no-watch']({ c: x.c, ext: [] })] });
  if (x.nights !== undefined && x.nights < x.c.degrade.newUserNights) return done({ level: 'none', text: 'Building baseline: no readiness call yet.', reasons: [`${x.nights} nights of overnight data so far. ${DEGRADE_NOTES['new-user']({ c: x.c, ext: [] })}`] });
  if (x.illness.flag) return done({ level: 'red', text: 'Possible illness: no hard training until you have two normal nights.', reasons: [x.illness.detail] });
  // markers that move together (night_hr and night_hr_low) are one vote (review I3)
  const votes = (xs: DecisionInput['overnight']) => new Set(xs.map((o) => o.cluster ?? o.marker)).size;
  const reds = dep.filter((o) => o.z >= s.redZ);
  const repeated = reds.filter((o) => o.zPrev >= s.redZ);
  if (votes(reds) >= 2 || repeated.length) return done({ level: 'red', text: 'Make today easy and move the next hard session back a day.', reasons: (votes(reds) >= 2 ? reds : repeated).map(line) });
  const ambers = dep.filter((o) => o.z >= s.amberZ);
  const r = x.recovery;
  if (r.daysUntil > 0)
    return done({
      level: 'amber',
      text: `Easy training only; the next hard session can be on ${fmtDayW(isoToDay(r.earliestHard!))}.`,
      reasons: [`${r.lastDemanding!.band ? `${r.lastDemanding!.band === 'very-high' ? 'very high' : r.lastDemanding!.band}-load ${r.lastDemanding!.group ?? ''} day` : `${r.lastDemanding!.cls} session`} on ${r.lastDemanding!.date}: ${r.easyDaysNeeded} easy day(s) before the next hard one`, ...ambers.map(line)],
    });
  if (votes(ambers) >= 2) return done({ level: 'amber', text: 'Keep today easy; if a hard session is planned, shorten it or move it a day.', reasons: ambers.map(line) });
  if (ambers.length >= 1) return done({ level: 'amber', text: 'One marker is up: train as planned but keep hard work controlled, and recheck tomorrow.', reasons: ambers.map(line) });
  const unval = x.overnight.filter((o) => o.tier === 'insufficient' && o.z >= x.c.qualify.unvalidatedZ && o.zPrev >= x.c.qualify.unvalidatedZ);
  if (unval.length)
    return done({ level: 'amber', text: 'An unvalidated marker is well up in two separate readings: train as planned but keep hard work controlled, and recheck tomorrow.', reasons: unval.map((o) => `${line(o)} (unvalidated marker: it has not yet been shown to track your training, so it can raise caution but never more)`) });
  if (runCorroborated && x.run)
    return done({ level: 'amber', text: 'Your easy-run heart rate is up and an overnight marker agrees: train as planned but keep hard work controlled, and recheck tomorrow.', reasons: [`Easy-run heart rate: ${x.run.detail}`, ...corroborators.map(line)] });
  const depAll = x.overnight.filter((o) => o.tier === 'dependable');
  if (!dep.length)
    return done({
      level: 'none',
      text: 'No readiness call: no dependable marker has a recent reading. Go by how you feel.',
      reasons: [
        depAll.length
          ? `no reading from ${depAll.map((o) => o.label.toLowerCase()).join(' or ')} in the last ${s.windowNights} nights`
          : 'no marker is dependable yet: none moves consistently enough after your hard sessions to judge recovery by',
      ],
    });
  return done({ level: 'green', text: 'Clear for planned training.', reasons: ['all dependable markers are within your normal range'] });
}

/** The recovery window (legacy classes): every demanding session up to `asOfDay` sets its own earliest hard day
 * (its day + its easy days + 1), and the latest of those binds. Kept for older analyses and tests. */
export function recoveryWindow(events: Map<number, string>, gaps: { cls?: string; easyDays: number }[], asOfDay: number): Status['recovery'] {
  const need = (cls: string) => gaps.find((x) => x.cls === cls)?.easyDays ?? 1;
  const binding = [...events.entries()]
    .filter(([d, cls]) => d <= asOfDay && (DEMANDING as string[]).includes(cls))
    .map(([d, cls]) => ({ d, cls, earliest: d + need(cls) + 1 }))
    .sort((a, b) => b.earliest - a.earliest || b.d - a.d)[0];
  if (!binding) return { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 };
  return { lastDemanding: { date: dayToIso(binding.d), cls: binding.cls }, easyDaysNeeded: need(binding.cls), earliestHard: dayToIso(binding.earliest), daysUntil: binding.earliest - asOfDay };
}

/** The recovery window from load bands (METHOD §8): each high or very-high day up to asOf sets an earliest hard day =
 * its day + the easy days of its band and activity + 1; the latest binds. Mid days set no window. */
export function recoveryWindowBands(bands: Map<number, Band>, groupOfDay: Map<number, { group: string; share: number }>, gaps: RecoveryGap[], primaryGroup: string, asOfDay: number, sessions: Session[], c: Config): Status['recovery'] {
  let best: { d: number; band: string; group: string; need: number; earliest: number } | null = null;
  for (const [d, b] of bands) {
    if (d > asOfDay || !isHighBand(b)) continue;
    const group = groupOfDay.get(d)?.group ?? primaryGroup;
    const need = easyDaysFor(gaps, b, group, primaryGroup, c);
    const earliest = d + need + 1;
    if (!best || earliest > best.earliest || (earliest === best.earliest && d > best.d)) best = { d, band: b, group, need, earliest };
  }
  if (!best) return { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 };
  const main = sessions.filter((s) => s.day === best!.d && s.group === best!.group).sort((a, b) => (b.load?.load ?? 0) - (a.load?.load ?? 0))[0];
  return {
    lastDemanding: { date: dayToIso(best.d), cls: LEGACY_CLS[best.band] ?? 'hard', band: best.band, group: best.group, label: main?.label?.text },
    easyDaysNeeded: best.need,
    earliestHard: dayToIso(best.earliest),
    daysUntil: best.earliest - asOfDay,
  };
}

