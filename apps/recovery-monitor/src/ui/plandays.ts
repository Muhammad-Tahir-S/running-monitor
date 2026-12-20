// Joins the plan file with the engine's tracking so each plan day carries what is known about it.
import type { Plan, PlanResult, TrackedDay } from '../engine/plan';
import type { Tone } from './kit';

export type PlanRow = TrackedDay;

export function planRows(plan: PlanResult | null, raw: Plan | null): PlanRow[] {
  if (!plan) return [];
  const tracked = [...plan.past, ...plan.todayItems, ...plan.upcoming];
  const by = new Map(tracked.map((d) => [d.date + '|' + d.title, d]));
  const base = raw ? raw.days : tracked;
  return base
    .map((d) => by.get(d.date + '|' + d.title) ?? { ...d, state: d.date > plan.today ? ('upcoming' as const) : ('awaiting data' as const), actual: '', checks: [], warnings: [] })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export const KIND_LABEL: Record<string, string> = { key: 'Key', trial: 'Trial', long: 'Long', easy: 'Easy', rest: 'Rest', cross: 'Cross', strength: 'Strength' };
export const KIND_SHORT: Record<string, string> = { key: 'Key', trial: 'Trial', long: 'Long', easy: 'Easy', rest: 'Rest', cross: 'Cross', strength: 'Str' };
/** Plan kinds share the session-class colours: key and trial are hard, long is long, the rest are neutral. */
export const kindCls = (k: string) => (k === 'key' || k === 'trial' ? 'hard' : k === 'long' ? 'long' : 'other');

/** The engine's day state as a chip. The engine judges each day against the date passed to it. */
export function statusChip(r: PlanRow, _asOf?: string, _today?: string): { tone: Tone; icon?: 'check' | 'x' | 'repeat'; label: string } | null {
  switch (r.state) {
    case 'done':
      return r.kind === 'rest' ? { tone: 'good', icon: 'check', label: 'Rested, as planned' } : { tone: 'good', icon: 'check', label: 'Done' };
    case 'off target':
      return { tone: 'warn', label: r.kind === 'rest' ? 'Trained on a rest day' : 'Off target' };
    case 'moved a day':
      return { tone: 'neutral', icon: 'repeat', label: 'Moved a day' };
    case 'missed':
      return { tone: 'crit', icon: 'x', label: 'Missed' };
    case 'awaiting data':
      return r.kind === 'rest' ? null : { tone: 'pending', label: 'No data yet' };
    default:
      return null;
  }
}

/** Splits a plan day's detail at its first " — " into the prescription and the coaching cue. */
export function splitDetail(detail?: string): { rx: string; cue: string } {
  if (!detail) return { rx: '', cue: '' };
  const i = detail.indexOf(' — ');
  return i < 0 ? { rx: detail, cue: '' } : { rx: detail.slice(0, i), cue: detail.slice(i + 3) };
}

/** "running 40 min, walking 30 min" → "Running 40 min · walking 30 min". */
export function actualText(s?: string): string {
  if (!s) return '';
  return s.split(', ').join(' · ').replace(/^./, (c) => c.toUpperCase());
}
