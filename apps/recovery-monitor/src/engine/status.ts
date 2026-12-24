// Current status: deterministic flags from the markers this person can depend on,
// the recovery window after the last demanding session, and the volume gate.
import type { Config } from './config';
import type { Flag, MarkerEval, Session, Tier } from './types';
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
  recommendation: { level: 'green' | 'amber' | 'red' | 'none'; text: string; reasons: string[]; confidence?: string; used?: { marker: string; z: number }[] };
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
  const overnight: DecisionInput['overnight'] = [];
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
    const prev = readingOn(asOfDay - 1, def, e.sd3);
    overnight.push({ marker: e.id, label: e.label, tier: e.tier, z: now ? now.z : NaN, zPrev: prev ? prev.z : NaN, detail: '' });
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
      const detail = `easy run on ${dayToIso(last.day)} was ${last.resid >= 0 ? '+' : ''}${last.resid.toFixed(1)} bpm against your ${last.nRef} earlier ${last.family} runs at its speed${last.noTemp ? '' : ' and temperature'} (${last.daysSince === Infinity ? '—' : last.daysSince} days after a demanding session)`;
      run = { z, detail, tier: easy.tier };
      flags.push({ marker: 'easy_hr', label: easy.label, tier: easy.tier, value: last.resid, unit: 'bpm', z, level: Number.isFinite(z) ? (z >= s.runAmberZ ? 'amber' : 'green') : 'na', recent, detail });
    } else flags.push({ marker: 'easy_hr', label: easy.label, tier: easy.tier, value: NaN, unit: 'bpm', z: NaN, level: 'na', detail: `no easy run with a like-for-like reading in the last ${s.runLookbackDays} days` });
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
  // recommendation: the decision table (decideStatus), first match wins
  for (const o of overnight) o.detail = flags.find((f) => f.marker === o.marker)?.detail ?? '';
  const decision = decideStatus({ illness, overnight, run, recovery, c });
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

export interface DecisionInput {
  illness: { flag: boolean; detail: string };
  /** dependable and supporting overnight (nightly and daily) markers: today's z and yesterday's */
  overnight: { marker: string; label: string; tier: Tier; z: number; zPrev: number; detail: string }[];
  /** the latest easy-run reading within runLookbackDays */
  run: { z: number; detail: string; tier: Tier } | null;
  recovery: Status['recovery'];
  c: Config;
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
  const base = { confidence: NUDGE, used, runCorroborated };
  const watch = x.overnight.filter((o) => o.tier !== 'dependable' && o.z >= s.amberZ).map((o) => `Watch (supporting marker) — ${line(o)}`);
  const runNote = runUp && !runCorroborated && x.run ? [`Easy-run heart rate (noted, not acted on: no overnight marker is up) — ${x.run.detail}`] : [];
  const done = (r: Status['recommendation']) => ({ ...r, reasons: [...r.reasons, ...watch, ...runNote], ...base });
  if (x.illness.flag) return done({ level: 'red', text: 'Possible illness: no hard training until you have two normal nights.', reasons: [x.illness.detail] });
  const reds = dep.filter((o) => o.z >= s.redZ);
  const repeated = reds.filter((o) => o.zPrev >= s.redZ);
  if (reds.length >= 2 || repeated.length) return done({ level: 'red', text: 'Make today easy and move the next hard session back a day.', reasons: (reds.length >= 2 ? reds : repeated).map(line) });
  const ambers = dep.filter((o) => o.z >= s.amberZ);
  const r = x.recovery;
  if (r.daysUntil > 0)
    return done({
      level: 'amber',
      text: `Easy training only; the next hard session can be on ${fmtDayW(isoToDay(r.earliestHard!))}.`,
      reasons: [`${r.lastDemanding!.cls} session on ${r.lastDemanding!.date}: ${r.easyDaysNeeded} easy day(s) before the next hard one`, ...ambers.map(line)],
    });
  if (ambers.length >= 2) return done({ level: 'amber', text: 'Keep today easy; if a hard session is planned, shorten it or move it a day.', reasons: ambers.map(line) });
  if (ambers.length === 1) return done({ level: 'amber', text: 'One marker is up: train as planned but keep hard work controlled, and recheck tomorrow.', reasons: ambers.map(line) });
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
