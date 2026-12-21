// Current status: deterministic flags from the markers this person can depend on,
// the recovery window after the last demanding session, and the volume gate.
import type { Config } from './config';
import type { Flag, MarkerEval, Session } from './types';
import { MarkerEvaluator, eventsByDay } from './evaluate';
import { markerById } from './markers';
import type { EasyRunResult } from './easyrun';
import { dayToIso, fmtDayW, isoToDay, weekStart } from './time';
import { mean, median } from './stats';
import { DEMANDING } from './sessions';

export interface RecoveryGap {
  cls: string;
  easyDays: number;
  source: string;
  detail: string;
}

export interface Status {
  asOf: string;
  asOfDay: number;
  flags: Flag[];
  illness: { flag: boolean; detail: string };
  recovery: { lastDemanding: { date: string; cls: string } | null; easyDaysNeeded: number; earliestHard: string | null; daysUntil: number };
  /** 'none': no dependable marker has a recent reading, so the markers can't make a readiness call. */
  recommendation: { level: 'green' | 'amber' | 'red' | 'none'; text: string; reasons: string[] };
  volumeGate: { ok: boolean; detail: string[] };
}

/** How much history each flag carries for charts. Display only: no rule reads it, so it is not part of the config hash. */
const RECENT = { days: 14, runDays: 42, runs: 8 };

export function computeStatus(
  ev: MarkerEvaluator,
  evals: MarkerEval[],
  sessions: Session[],
  er: EasyRunResult,
  gaps: RecoveryGap[],
  asOfDay: number,
  c: Config,
): Status {
  const s = c.status;
  const flags: Flag[] = [];
  const usable = evals.filter((e) => e.tier === 'dependable' || e.tier === 'supporting');
  const levelOf = (z: number, amber: number, red: number): Flag['level'] => (!Number.isFinite(z) ? 'na' : z >= red ? 'red' : z >= amber ? 'amber' : 'green');
  /** The flag's reading as it would have been on `end`: the window's mean against the baseline before it. */
  const readingOn = (end: number, def: ReturnType<typeof markerById>, sd3: number) => {
    const vals: number[] = [];
    for (let d = end - s.windowNights + 1; d <= end; d++) {
      const v = ev.value(d, def.id);
      if (Number.isFinite(v)) vals.push(v);
    }
    const base = ev.baseline(end - s.windowNights + 1, def);
    if (vals.length < s.minNightsInWindow || !Number.isFinite(base)) return null;
    const dev = mean(vals) - base;
    return { dev, z: (def.dir === 0 ? Math.abs(dev) : dev * def.dir) / sd3, n: vals.length };
  };
  for (const e of usable) {
    const def = markerById(e.id);
    if (def.kind === 'run') continue;
    const recent: NonNullable<Flag['recent']> = [];
    for (let d = asOfDay - RECENT.days + 1; d <= asOfDay; d++) {
      const r = readingOn(d, def, e.sd3);
      if (r) recent.push({ day: dayToIso(d), value: r.dev, z: r.z });
    }
    const now = readingOn(asOfDay, def, e.sd3);
    if (!now) {
      flags.push({ marker: e.id, label: e.label, tier: e.tier, value: NaN, unit: e.unit, z: NaN, level: 'na', detail: `fewer than ${s.minNightsInWindow} recent values` });
      continue;
    }
    const { dev, z, n } = now;
    flags.push({
      marker: e.id,
      label: e.label,
      tier: e.tier,
      value: dev,
      unit: e.unit,
      z,
      level: levelOf(z, s.amberZ, s.redZ),
      recent,
      detail: `last ${n} ${def.kind === 'daily' ? 'days' : 'nights'} average ${dev >= 0 ? '+' : ''}${dev.toFixed(def.decimals)} ${e.unit} vs your recent baseline; ${s.amberZ} × its 3-night noise (${(s.amberZ * e.sd3).toFixed(def.decimals)}) is the alert line`,
    });
  }
  const easy = usable.find((e) => e.id === 'easy_hr');
  if (easy) {
    const last = [...er.residualByRun].reverse().find((r) => r.day <= asOfDay && r.day > asOfDay - s.runLookbackDays);
    const recent = er.residualByRun
      .filter((r) => r.day <= asOfDay && r.day > asOfDay - RECENT.runDays)
      .slice(-RECENT.runs)
      .map((r) => ({ day: dayToIso(r.day), value: r.resid, z: r.resid / er.noiseSd }));
    if (last) {
      const z = last.resid / er.noiseSd;
      flags.push({
        marker: 'easy_hr', label: easy.label, tier: easy.tier, value: last.resid, unit: 'bpm', z, level: levelOf(z, s.runAmberZ, s.runRedZ), recent,
        detail: `easy run on ${dayToIso(last.day)} was ${last.resid >= 0 ? '+' : ''}${last.resid.toFixed(1)} bpm vs expected at its speed and weather (${last.daysSince === Infinity ? '—' : last.daysSince} days after a demanding session)`,
      });
    } else flags.push({ marker: 'easy_hr', label: easy.label, tier: easy.tier, value: NaN, unit: 'bpm', z: NaN, level: 'na', detail: `no easy run with GPS in the last ${s.runLookbackDays} days` });
  }
  // illness screen
  const tempDef = markerById('wrist_temp');
  let illness = { flag: false, detail: 'no sign of illness in the latest night' };
  const lastTempDay = [0, 1, 2].map((k) => asOfDay - k).find((d) => Number.isFinite(ev.value(d, 'wrist_temp')));
  if (lastTempDay !== undefined) {
    const prev: number[] = [];
    for (let d = lastTempDay - 28; d < lastTempDay; d++) {
      const v = ev.value(d, 'wrist_temp');
      if (Number.isFinite(v)) prev.push(v);
    }
    const dev = ev.value(lastTempDay, 'wrist_temp') - median(prev);
    const other = flags.filter((f) => ['night_hr', 'night_resp', 'apple_rhr', 'night_lnrmssd'].includes(f.marker) && (f.level === 'amber' || f.level === 'red'));
    if (prev.length >= 7 && dev >= c.exclusions.illnessTempC && other.length) {
      illness = { flag: true, detail: `wrist temperature +${dev.toFixed(2)} °C over its 28-night median, with ${other.map((o) => o.label.toLowerCase()).join(' and ')} also up` };
    } else if (prev.length >= 7) illness.detail = `wrist temperature ${dev >= 0 ? '+' : ''}${dev.toFixed(2)} °C vs its 28-night median`;
    void tempDef;
  }
  // recovery window after the last demanding session
  const events = eventsByDay(sessions);
  const recovery = recoveryWindow(events, gaps, asOfDay);
  // recommendation (decision table, first match wins). Only dependable markers change the advice;
  // supporting markers that are out of range are listed as things to watch.
  const dep = flags.filter((f) => f.tier === 'dependable');
  const reds = dep.filter((f) => f.level === 'red'), ambers = dep.filter((f) => f.level === 'amber');
  const watch = flags.filter((f) => f.tier !== 'dependable' && (f.level === 'amber' || f.level === 'red')).map((f) => `Watch (supporting marker) — ${f.label}: ${f.detail}`);
  let rec: Status['recommendation'];
  if (illness.flag) rec = { level: 'red', text: 'Possible illness: no hard training until you have two normal nights.', reasons: [illness.detail] };
  else if (reds.length) rec = { level: 'red', text: 'Make today easy and move the next hard session back a day.', reasons: reds.map((f) => `${f.label}: ${f.detail}`) };
  else if (recovery.daysUntil > 0) rec = { level: 'amber', text: `Easy training only; the next hard session can be on ${fmtDayW(isoToDay(recovery.earliestHard!))}.`, reasons: [`${recovery.lastDemanding!.cls} session on ${recovery.lastDemanding!.date}: your data says ${recovery.easyDaysNeeded} easy day(s) before the next hard one`, ...ambers.map((f) => `${f.label}: ${f.detail}`)] };
  else if (!dep.some((f) => f.level !== 'na'))
    rec = {
      level: 'none',
      text: 'No readiness call: no dependable marker has a recent reading. Go by how you feel.',
      reasons: [
        dep.length
          ? `no reading from ${dep.map((f) => f.label.toLowerCase()).join(' or ')} in the last ${s.windowNights} nights`
          : 'no marker is dependable yet: none moves consistently enough after your hard sessions to judge recovery by',
      ],
    };
  else if (ambers.length >= 2) rec = { level: 'amber', text: 'Keep today easy; if a hard session is planned, shorten it or move it a day.', reasons: ambers.map((f) => `${f.label}: ${f.detail}`) };
  else if (ambers.length === 1) rec = { level: 'amber', text: 'One marker is up: train as planned but keep hard work controlled, and recheck tomorrow.', reasons: ambers.map((f) => `${f.label}: ${f.detail}`) };
  else rec = { level: 'green', text: 'Clear for planned training.', reasons: ['all dependable markers are within your normal range'] };
  rec.reasons.push(...watch);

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

/** The recovery window: every demanding session up to `asOfDay` sets its own earliest hard day (its day + its easy
 * days + 1), and the latest of those binds, so an earlier hard+long session can outlast a later long one. */
export function recoveryWindow(events: Map<number, string>, gaps: RecoveryGap[], asOfDay: number): Status['recovery'] {
  const need = (cls: string) => gaps.find((x) => x.cls === cls)?.easyDays ?? 1;
  const binding = [...events.entries()]
    .filter(([d, cls]) => d <= asOfDay && (DEMANDING as string[]).includes(cls))
    .map(([d, cls]) => ({ d, cls, earliest: d + need(cls) + 1 }))
    .sort((a, b) => b.earliest - a.earliest || b.d - a.d)[0];
  if (!binding) return { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 };
  return { lastDemanding: { date: dayToIso(binding.d), cls: binding.cls }, easyDaysNeeded: need(binding.cls), earliestHard: dayToIso(binding.earliest), daysUntil: binding.earliest - asOfDay };
}
