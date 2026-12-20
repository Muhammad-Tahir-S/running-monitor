// Training-plan tracking: what was planned vs what the export shows, and spacing checks for
// upcoming key sessions against this person's recovery gaps.
import type { Session } from './types';
import type { RecoveryGap, Status } from './status';
import { dayToIso, isoToDay } from './time';
import { eventsByDay } from './evaluate';
import { DEMANDING } from './sessions';

export type PlanKind = 'key' | 'trial' | 'long' | 'easy' | 'rest' | 'cross' | 'strength';

export interface PlanDay {
  date: string;
  kind: PlanKind;
  title: string;
  detail?: string;
  minutes?: number;
}

export interface Plan {
  name: string;
  links?: { label: string; url: string }[];
  days: PlanDay[];
}

export interface PlanResult {
  name: string;
  links: { label: string; url: string }[];
  past: (PlanDay & { status: string; actual: string })[];
  upcoming: (PlanDay & { warnings: string[] })[];
  adherence: { planned: number; done: number; share: number };
}

export function validatePlan(p: unknown): Plan {
  const o = p as Plan;
  if (!o || typeof o !== 'object' || !Array.isArray(o.days)) throw new Error('plan must be an object with a "days" array');
  const kinds: PlanKind[] = ['key', 'trial', 'long', 'easy', 'rest', 'cross', 'strength'];
  for (const d of o.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error(`bad date in plan: ${d.date}`);
    if (!kinds.includes(d.kind)) throw new Error(`bad kind "${d.kind}" on ${d.date}; use one of ${kinds.join(', ')}`);
  }
  return { name: o.name || 'Plan', links: o.links || [], days: [...o.days].sort((a, b) => a.date.localeCompare(b.date)) };
}

export function trackPlan(plan: Plan, sessions: Session[], gaps: RecoveryGap[], status: Status): PlanResult {
  const asOf = status.asOfDay;
  const runsByDay = new Map<number, Session[]>();
  for (const s of sessions) if (s.cls !== 'other') (runsByDay.get(s.day) || runsByDay.set(s.day, []).get(s.day)!).push(s);
  const describe = (ss: Session[] | undefined) => (ss && ss.length ? ss.map((s) => `${s.cls} run ${Math.round(s.runMin)} min`).join(', ') : 'no run');
  const hardOn = (d: number) => (runsByDay.get(d) || []).some((s) => s.cls === 'hard' || s.cls === 'hard+long');
  const past: PlanResult['past'] = [];
  let planned = 0, done = 0;
  for (const p of plan.days) {
    const d = isoToDay(p.date);
    if (d > asOf) continue;
    const ss = runsByDay.get(d);
    const anyRun = !!ss && ss.length > 0;
    let st: string;
    if (p.kind === 'key' || p.kind === 'trial') st = hardOn(d) ? 'done' : hardOn(d - 1) || hardOn(d + 1) ? 'moved a day' : anyRun ? 'done easier than planned' : 'missed';
    else if (p.kind === 'long') {
      const longest = Math.max(0, ...(ss || []).map((s) => s.runMin));
      st = (ss || []).some((s) => s.cls === 'long' || s.cls === 'hard+long') || (p.minutes && longest >= 0.85 * p.minutes) ? 'done' : anyRun ? 'shorter than planned' : 'missed';
    } else if (p.kind === 'easy') st = anyRun ? (hardOn(d) ? 'harder than planned' : 'done') : 'missed';
    else st = anyRun ? 'ran instead' : 'done';
    if (p.kind !== 'rest') planned++;
    if (p.kind !== 'rest' && st === 'done') done++;
    past.push({ ...p, status: st, actual: describe(ss) });
  }
  // upcoming: spacing of key sessions
  const events = eventsByDay(sessions);
  const gapOf = (cls: string) => gaps.find((g) => g.cls === cls)?.easyDays ?? 2;
  let prev: { day: number; cls: string; label: string } | null = null;
  const lastDem = [...events.entries()].filter(([d, c]) => d <= asOf && (DEMANDING as string[]).includes(c)).sort((a, b) => b[0] - a[0])[0];
  if (lastDem) prev = { day: lastDem[0], cls: lastDem[1], label: `your ${lastDem[1]} session on ${dayToIso(lastDem[0])}` };
  const upcoming: PlanResult['upcoming'] = [];
  for (const p of plan.days) {
    const d = isoToDay(p.date);
    if (d <= asOf || d > asOf + 21) continue;
    const warnings: string[] = [];
    if (p.kind === 'key' || p.kind === 'trial') {
      if (prev) {
        const easyBetween = d - prev.day - 1;
        const need = gapOf(prev.cls);
        if (easyBetween < need) warnings.push(`only ${easyBetween} easy day(s) after ${prev.label}; your data suggests ${need}`);
      }
      if (status.recovery.earliestHard && d < isoToDay(status.recovery.earliestHard)) warnings.push(`before your earliest hard date (${status.recovery.earliestHard})`);
      prev = { day: d, cls: 'hard', label: `the planned ${p.title} on ${p.date}` };
    } else if (p.kind === 'long') {
      if (prev && d - prev.day - 1 < 1) warnings.push(`long run the day after ${prev.label}`);
    }
    upcoming.push({ ...p, warnings });
  }
  return { name: plan.name, links: plan.links || [], past, upcoming, adherence: { planned, done, share: planned ? done / planned : NaN } };
}
