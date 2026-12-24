// Training-plan tracking: what was planned against what the export shows, checked target by target, and spacing
// checks for upcoming key sessions against this person's recovery gaps.
//
// Deterministic: trackPlan(plan, sessions, gaps, status, today) depends only on its arguments. "Today" is an input,
// never read from a clock here; the app passes the viewer's local date, the CLI passes the export's last day.
import type { Session, SessionPart } from './types';
import type { Status } from './status';
import { dayToIso, isoToDay } from './time';
import { eventsByDay } from './evaluate';
import { DEMANDING } from './sessions';
import { GROUPS, groupOf, isTraining } from './activity';

export type PlanKind = 'key' | 'trial' | 'long' | 'easy' | 'rest' | 'cross' | 'strength';
/** an activity group (see activity.ts), 'any' training, or an exact Apple workout type such as 'TraditionalStrengthTraining' */
export type Activity = string;

/** [low, high]; either side may be null for "no limit". */
export type Range = [number | null, number | null];

export interface PlanTargets {
  minutes?: Range; // total minutes of the matching workouts
  km?: Range; // total distance
  hr?: Range; // average heart rate over the matching workouts
  hrCap?: number; // peak heart rate must stay at or below this
  hrZone?: { range: [number, number]; minShare: number }; // share of time (0–1) with heart rate inside range
  pace?: [string, string]; // per km, "m:ss" fastest to slowest; checked against median moving speed
  speedKmh?: Range; // median moving speed
  fastMinutes?: Range; // minutes in fast bouts (runs with GPS)
  effort?: Range; // Apple workout effort score (1–10); your own rating wins over Apple's estimate
  load?: Range; // training load (TRIMP: minutes weighted by heart rate)
}

export interface PlanDay {
  date: string;
  kind: PlanKind;
  title: string;
  detail?: string;
  minutes?: number;
  activity?: Activity; // defaults: strength → strength, rest → none, others → any training
  targets?: PlanTargets;
}

export interface Plan {
  name: string;
  links?: { label: string; url: string }[];
  days: PlanDay[];
}

export type DayState =
  | 'done' // happened, every checkable target met
  | 'off target' // happened, at least one target missed
  | 'moved a day' // key session done a day early or late
  | 'missed' // the export covers this day and shows nothing matching
  | 'awaiting data' // the day has passed but the latest export ends before it
  | 'today'
  | 'upcoming';

export interface TargetCheck {
  label: string;
  target: string;
  actual: string;
  met: boolean | null; // null: could not be checked (e.g. no heart-rate samples)
}

export interface TrackedDay extends PlanDay {
  state: DayState;
  actual: string;
  checks: TargetCheck[];
  warnings: string[];
}

export interface PlanResult {
  name: string;
  links: { label: string; url: string }[];
  today: string;
  dataTo: string;
  dataAgeDays: number;
  past: TrackedDay[]; // before today, newest last
  todayItems: TrackedDay[];
  upcoming: TrackedDay[]; // after today, next 21 days
  overdue: TrackedDay[]; // past days with state "awaiting data"
  adherence: { planned: number; done: number; offTarget: number; missed: number; share: number };
}

const KINDS: PlanKind[] = ['key', 'trial', 'long', 'easy', 'rest', 'cross', 'strength'];
const TRAINING = (t: string) => isTraining(groupOf(t));
const matches = (act: Activity, type: string) =>
  act === 'any' ? TRAINING(type) : (GROUPS as string[]).includes(act) ? groupOf(type) === act : type === act;

export function paceToKmh(p: string): number {
  const m = /^(\d+):(\d{2})$/.exec(p.trim());
  if (!m) throw new Error(`bad pace "${p}"; use m:ss per km`);
  return 3600 / (parseInt(m[1], 10) * 60 + parseInt(m[2], 10));
}
export function kmhToPace(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '—';
  const s = Math.round(3600 / v);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function defaultActivity(k: PlanKind): Activity | null {
  return k === 'rest' ? null : k === 'strength' ? 'strength' : 'any';
}

function checkRange(r: unknown, where: string) {
  if (!Array.isArray(r) || r.length !== 2 || r.some((x) => x !== null && typeof x !== 'number')) throw new Error(`${where} must be [low, high] (numbers or null)`);
}

export function validatePlan(p: unknown): Plan {
  const o = p as Plan;
  if (!o || typeof o !== 'object' || !Array.isArray(o.days)) throw new Error('plan must be an object with a "days" array');
  for (const d of o.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error(`bad date in plan: ${d.date}`);
    if (!KINDS.includes(d.kind)) throw new Error(`bad kind "${d.kind}" on ${d.date}; use one of ${KINDS.join(', ')}`);
    if (d.activity !== undefined && (typeof d.activity !== 'string' || !/^[A-Za-z]+$/.test(d.activity)))
      throw new Error(`bad activity "${d.activity}" on ${d.date}; use ${GROUPS.join(', ')}, any, or an Apple workout type`);
    const t = d.targets;
    if (t) {
      for (const k of ['minutes', 'km', 'hr', 'speedKmh', 'fastMinutes', 'effort', 'load'] as const) if (t[k] !== undefined) checkRange(t[k], `${d.date} targets.${k}`);
      if (t.pace) t.pace.forEach(paceToKmh);
      if (t.hrZone && !(Array.isArray(t.hrZone.range) && typeof t.hrZone.minShare === 'number')) throw new Error(`${d.date} targets.hrZone needs range [lo, hi] and minShare (0–1)`);
    }
  }
  return { name: o.name || 'Plan', links: o.links || [], days: [...o.days].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)) };
}

const fmt = (x: number, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const rangeText = (r: Range, unit: string, d = 0) =>
  r[0] !== null && r[1] !== null ? `${fmt(r[0], d)}–${fmt(r[1], d)} ${unit}` : r[0] !== null ? `≥ ${fmt(r[0], d)} ${unit}` : r[1] !== null ? `≤ ${fmt(r[1], d)} ${unit}` : 'any';
const inRange = (x: number, r: Range) => (!Number.isFinite(x) ? null : (r[0] === null || x >= r[0]) && (r[1] === null || x <= r[1]));

interface Agg {
  effort: number;
  load: number;
  min: number;
  km: number;
  hrAvg: number;
  hrMax: number;
  movingKmh: number;
  fastMin: number;
  hist: Map<number, number>;
  types: string[];
}
function aggregate(parts: SessionPart[]): Agg {
  const min = parts.reduce((s, p) => s + p.min, 0);
  const kms = parts.map((p) => p.km).filter(Number.isFinite);
  const withHr = parts.filter((p) => Number.isFinite(p.hrAvg));
  const hrW = withHr.reduce((s, p) => s + p.min, 0);
  const mv = parts.filter((p) => Number.isFinite(p.movingKmh));
  const mvW = mv.reduce((s, p) => s + p.min, 0);
  const hist = new Map<number, number>();
  for (const p of parts) for (let i = 1; i < p.hrHist.length; i++) hist.set(p.hrHist[0] + i - 1, (hist.get(p.hrHist[0] + i - 1) || 0) + p.hrHist[i]);
  const effs = parts.map((p) => p.effort).filter((x) => Number.isFinite(x));
  const loads = parts.map((p) => p.trimp).filter((x) => Number.isFinite(x));
  return {
    effort: effs.length ? Math.max(...effs) : NaN,
    load: loads.length ? loads.reduce((a, b) => a + b, 0) : NaN,
    min,
    km: kms.length ? kms.reduce((a, b) => a + b, 0) : NaN,
    hrAvg: hrW > 0 ? withHr.reduce((s, p) => s + p.hrAvg * p.min, 0) / hrW : NaN,
    hrMax: withHr.length ? Math.max(...withHr.map((p) => p.hrMax)) : NaN,
    movingKmh: mvW > 0 ? mv.reduce((s, p) => s + p.movingKmh * p.min, 0) / mvW : NaN,
    fastMin: parts.reduce((s, p) => s + p.fastMin, 0),
    hist,
    types: [...new Set(parts.map((p) => p.type))],
  };
}

function checks(t: PlanTargets | undefined, minutes: number | undefined, g: Agg): TargetCheck[] {
  const out: TargetCheck[] = [];
  const mins: Range | undefined = t?.minutes ?? (minutes ? [Math.round(minutes * 0.85), null] : undefined);
  if (mins) out.push({ label: 'Time', target: rangeText(mins, 'min'), actual: `${fmt(g.min)} min`, met: inRange(g.min, mins) });
  if (!t) return out;
  if (t.km) out.push({ label: 'Distance', target: rangeText(t.km, 'km', 1), actual: `${fmt(g.km, 2)} km`, met: inRange(g.km, t.km) });
  if (t.hr) out.push({ label: 'Average HR', target: rangeText(t.hr, 'bpm'), actual: `${fmt(g.hrAvg)} bpm`, met: inRange(g.hrAvg, t.hr) });
  if (t.hrCap !== undefined) out.push({ label: 'Peak HR', target: `≤ ${t.hrCap} bpm`, actual: `${fmt(g.hrMax)} bpm`, met: Number.isFinite(g.hrMax) ? g.hrMax <= t.hrCap : null });
  if (t.hrZone) {
    const [lo, hi] = t.hrZone.range;
    let tot = 0, inside = 0;
    for (const [bpm, sec] of g.hist) {
      tot += sec;
      if (bpm >= lo && bpm <= hi) inside += sec;
    }
    const share = tot > 0 ? inside / tot : NaN;
    out.push({ label: `Time at ${lo}–${hi} bpm`, target: `≥ ${Math.round(t.hrZone.minShare * 100)}%`, actual: tot > 0 ? `${Math.round(share * 100)}%` : 'no per-second HR', met: tot > 0 ? share >= t.hrZone.minShare : null });
  }
  if (t.pace || t.speedKmh) {
    const r: Range = t.speedKmh ?? [paceToKmh(t.pace![1]), paceToKmh(t.pace![0])];
    const tgt = t.pace ? `${t.pace[0]}–${t.pace[1]} /km (${rangeText(r, 'km/h', 1)})` : `${rangeText(r, 'km/h', 1)} (${r[1] !== null ? kmhToPace(r[1]) : '…'}–${r[0] !== null ? kmhToPace(r[0]) : '…'} /km)`;
    out.push({ label: 'Moving speed', target: tgt, actual: Number.isFinite(g.movingKmh) ? `${fmt(g.movingKmh, 1)} km/h (${kmhToPace(g.movingKmh)} /km)` : 'no GPS', met: inRange(g.movingKmh, r) });
  }
  if (t.effort) out.push({ label: 'Effort', target: rangeText(t.effort, 'of 10'), actual: Number.isFinite(g.effort) ? `${fmt(g.effort)} of 10` : 'no effort score', met: inRange(g.effort, t.effort) });
  if (t.load) out.push({ label: 'Load', target: rangeText(t.load, 'TRIMP'), actual: Number.isFinite(g.load) ? `${fmt(g.load)} TRIMP` : 'no heart rate', met: inRange(g.load, t.load) });
  if (t.fastMinutes) out.push({ label: 'Fast minutes', target: rangeText(t.fastMinutes, 'min', 1), actual: `${fmt(g.fastMin, 1)} min`, met: inRange(g.fastMin, t.fastMinutes) });
  return out;
}

/** A recovery gap in either shape: band·group (schema 3) or session class (older analyses). */
export type AnyGap = { key?: string; band?: string; group?: string; cls?: string; easyDays: number };

const groupForActivity = (act: Activity | null, primary: string) => (!act || act === 'any' ? primary : (GROUPS as string[]).includes(act) ? act : groupOf(act));

export function trackPlan(plan: Plan, sessions: Session[], gaps: AnyGap[], status: Status, today?: string): PlanResult {
  const asOf = status.asOfDay;
  const todayDay = today ? isoToDay(today) : asOf;
  const byDay = new Map<number, Session[]>();
  for (const s of sessions) (byDay.get(s.day) || byDay.set(s.day, []).get(s.day)!).push(s);
  // sessions from analyses made before per-workout parts existed get a coarse stand-in
  const partsOf = (s: Session): SessionPart[] =>
    s.parts ??
    [
      ...(s.runMin > 0 ? [{ type: 'Running', min: s.runMin, km: s.runKm, hrAvg: s.runHrAvg, hrMax: s.runHrMax, movingKmh: s.medMovingKmh, fastMin: s.fastMin, effort: NaN, trimp: NaN, hrHist: [] }] : []),
      ...s.types.filter((t) => t !== 'Running').map((t, _i, arr) => ({ type: t, min: (s.totalMin - s.runMin) / arr.length, km: NaN, hrAvg: NaN, hrMax: NaN, movingKmh: NaN, fastMin: 0, effort: NaN, trimp: NaN, hrHist: [] })),
    ];
  const partsOn = (d: number) => (byDay.get(d) || []).flatMap(partsOf);
  // hard: by the session label (hard, or hard by your rating) or a high-load day; older analyses: by class
  const hardOn = (d: number) =>
    (byDay.get(d) || []).some((s) => (s.label ? s.label.intensity === 'hard' || s.label.intensity === 'hard-rated' || s.dayBand === 'high' || s.dayBand === 'very-high' : s.cls === 'hard' || s.cls === 'hard+long'));
  const describe = (parts: SessionPart[]) =>
    parts.length ? parts.map((p) => `${p.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} ${Math.round(p.min)} min`).join(', ') : 'nothing recorded';

  const tracked: TrackedDay[] = plan.days.map((p) => {
    const d = isoToDay(p.date);
    const act = p.activity ?? defaultActivity(p.kind);
    const all = partsOn(d);
    const matching = act === null ? [] : all.filter((x) => matches(act, x.type));
    const base = { ...p, actual: describe(all), checks: [] as TargetCheck[], warnings: [] as string[] };
    if (d > todayDay) return { ...base, state: 'upcoming' as DayState };
    if (d > asOf) return { ...base, actual: '', state: (d === todayDay ? 'today' : 'awaiting data') as DayState };
    if (p.kind === 'rest') {
      const trained = all.filter((x) => TRAINING(x.type));
      return { ...base, state: (trained.length ? 'off target' : 'done') as DayState, checks: [{ label: 'Rest', target: 'no training', actual: trained.length ? describe(trained) : 'none', met: !trained.length }] };
    }
    if (!matching.length) {
      if ((p.kind === 'key' || p.kind === 'trial') && (hardOn(d - 1) || hardOn(d + 1))) return { ...base, state: 'moved a day' as DayState };
      return { ...base, state: (d === todayDay ? 'today' : 'missed') as DayState };
    }
    const cs = checks(p.targets, p.minutes, aggregate(matching));
    if (p.kind === 'key' || p.kind === 'trial') cs.unshift({ label: 'Hard effort', target: 'classified hard', actual: hardOn(d) ? 'yes' : 'no', met: hardOn(d) });
    if (p.kind === 'long') {
      const isLong = (byDay.get(d) || []).some((s) => s.cls === 'long' || s.cls === 'hard+long');
      const t = cs.find((c) => c.label === 'Time');
      if (t && t.met === false && isLong) t.met = true; // classified long counts
    }
    const state: DayState = cs.some((c) => c.met === false) ? 'off target' : 'done';
    return { ...base, checks: cs, state };
  });

  // spacing of upcoming key sessions (from the later of today and the data's last day)
  const from = Math.max(todayDay, asOf);
  const primary = (gaps.find((g) => g.cls === 'hard' && g.group)?.group ?? sessions.filter((s) => s.cls !== 'other')[0]?.group) ?? 'run';
  // a planned key or trial session is a high-load day of its activity; a planned long run a mid-load day
  const bandFor = (kind: PlanKind) => (kind === 'long' ? 'mid' : 'high');
  const legacyCls = (band: string) => (band === 'very-high' ? 'hard+long' : band === 'mid' ? 'long' : 'hard');
  const gapOf = (band: string, group: string) =>
    gaps.find((g) => g.key === `${band}·${group}`)?.easyDays ?? gaps.find((g) => g.key === `${band}·${primary}`)?.easyDays ?? gaps.find((g) => g.cls === legacyCls(band))?.easyDays ?? 2;
  let prev: { day: number; band: string; group: string; label: string } | null = null;
  const ld = status.recovery.lastDemanding;
  if (ld?.band) prev = { day: isoToDay(ld.date), band: ld.band, group: ld.group ?? primary, label: `your ${ld.band === 'very-high' ? 'very high' : ld.band}-load day on ${ld.date}` };
  else {
    const events = eventsByDay(sessions);
    const lastDem = [...events.entries()].filter(([d, c]) => d <= asOf && (DEMANDING as string[]).includes(c)).sort((a, b) => b[0] - a[0])[0];
    if (lastDem) prev = { day: lastDem[0], band: lastDem[1] === 'hard+long' ? 'very-high' : lastDem[1] === 'long' ? 'mid' : 'high', group: primary, label: `your ${lastDem[1]} session on ${dayToIso(lastDem[0])}` };
  }
  const bind = (x: NonNullable<typeof prev>) => {
    if (!prev || x.day + gapOf(x.band, x.group) >= prev.day + gapOf(prev.band, prev.group)) prev = x;
  };
  for (const t of tracked) {
    const d = isoToDay(t.date);
    if (d < from || d > from + 21) continue;
    if (t.kind === 'key' || t.kind === 'trial') {
      if (prev) {
        const easyBetween = d - prev.day - 1;
        const need = gapOf(prev.band, prev.group);
        if (easyBetween < need) t.warnings.push(`only ${easyBetween} easy day(s) after ${prev.label}; your data suggests ${need}`);
      }
      if (status.recovery.earliestHard && d < isoToDay(status.recovery.earliestHard)) t.warnings.push(`before your earliest hard date (${status.recovery.earliestHard})`);
      bind({ day: d, band: bandFor(t.kind), group: groupForActivity(t.activity ?? defaultActivity(t.kind), primary), label: `the planned ${t.title} on ${t.date}` });
    } else if (t.kind === 'long') {
      if (prev && d - prev.day - 1 < 1) t.warnings.push(`long run the day after ${prev.label}`);
      // a long run sets its own (mid-load) window too; the window that ends later binds (review M12)
      bind({ day: d, band: bandFor(t.kind), group: groupForActivity(t.activity ?? defaultActivity(t.kind), primary), label: `the planned ${t.title} on ${t.date}` });
    }
  }

  const checked = tracked.filter((t) => isoToDay(t.date) <= asOf && t.kind !== 'rest' && isoToDay(t.date) < todayDay);
  const done = checked.filter((t) => t.state === 'done' || t.state === 'moved a day').length;
  return {
    name: plan.name,
    links: plan.links || [],
    today: dayToIso(todayDay),
    dataTo: dayToIso(asOf),
    dataAgeDays: todayDay - asOf,
    past: tracked.filter((t) => isoToDay(t.date) < todayDay),
    todayItems: tracked.filter((t) => isoToDay(t.date) === todayDay),
    upcoming: tracked.filter((t) => isoToDay(t.date) > todayDay && isoToDay(t.date) <= todayDay + 21),
    overdue: tracked.filter((t) => t.state === 'awaiting data'),
    adherence: {
      planned: checked.length,
      done,
      offTarget: checked.filter((t) => t.state === 'off target').length,
      missed: checked.filter((t) => t.state === 'missed').length,
      share: checked.length ? done / checked.length : NaN,
    },
  };
}
