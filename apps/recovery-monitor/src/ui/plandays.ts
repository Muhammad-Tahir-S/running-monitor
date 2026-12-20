// Merges the plan file with the engine's tracking so each plan day carries what is known about it.
import type { Plan, PlanResult } from '../engine/plan';
import type { Tone } from './kit';

export interface PlanRow {
  date: string;
  kind: string;
  title: string;
  detail?: string;
  minutes?: number;
  status?: string;
  actual?: string;
  warnings: string[];
}

export function planRows(plan: PlanResult | null, raw: Plan | null): PlanRow[] {
  if (!plan) return [];
  const past = new Map(plan.past.map((p) => [p.date + '|' + p.title, p]));
  const up = new Map(plan.upcoming.map((p) => [p.date + '|' + p.title, p]));
  const base = raw ? raw.days : [...plan.past, ...plan.upcoming];
  return base
    .map((d) => {
      const k = d.date + '|' + d.title;
      const p = past.get(k), u = up.get(k);
      return { date: d.date, kind: d.kind, title: d.title, detail: d.detail, minutes: d.minutes, status: p?.status, actual: p?.actual, warnings: u?.warnings ?? [] };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export const KIND_LABEL: Record<string, string> = { key: 'Key', trial: 'Trial', long: 'Long', easy: 'Easy', rest: 'Rest', cross: 'Cross', strength: 'Strength' };
export const KIND_SHORT: Record<string, string> = { key: 'Key', trial: 'Trial', long: 'Long', easy: 'Easy', rest: 'Rest', cross: 'Cross', strength: 'Str' };
/** Plan kinds share the session-class colours: key and trial are hard, long is long, the rest are neutral. */
export const kindCls = (k: string) => (k === 'key' || k === 'trial' ? 'hard' : k === 'long' ? 'long' : 'other');

export function statusChip(r: PlanRow, asOf: string, today: string): { tone: Tone; icon?: 'check' | 'x' | 'repeat'; label: string } | null {
  if (r.date > asOf) return r.date <= today && r.kind !== 'rest' ? { tone: 'pending', label: 'No data yet' } : null;
  const noRunKind = r.kind === 'rest' || r.kind === 'cross' || r.kind === 'strength';
  switch (r.status) {
    case 'done':
      return noRunKind ? { tone: 'good', icon: 'check', label: 'No run, as planned' } : { tone: 'good', icon: 'check', label: 'Done' };
    case 'moved a day':
      return { tone: 'neutral', icon: 'repeat', label: 'Moved a day' };
    case 'done easier than planned':
      return { tone: 'warn', label: 'Easier than planned' };
    case 'shorter than planned':
      return { tone: 'warn', label: 'Shorter' };
    case 'harder than planned':
      return { tone: 'warn', label: 'Harder' };
    case 'missed':
      return { tone: 'crit', icon: 'x', label: 'Missed' };
    case 'ran instead':
      return { tone: 'neutral', label: 'Ran instead of resting' };
    default:
      return r.status ? { tone: 'neutral', label: r.status.charAt(0).toUpperCase() + r.status.slice(1) } : null;
  }
}

/** Splits a plan day's detail at its first " — " into the prescription and the coaching cue. */
export function splitDetail(detail?: string): { rx: string; cue: string } {
  if (!detail) return { rx: '', cue: '' };
  const i = detail.indexOf(' — ');
  return i < 0 ? { rx: detail, cue: '' } : { rx: detail.slice(0, i), cue: detail.slice(i + 3) };
}

/** "hard run 48 min" → "Hard run, 48 min"; "no run" → "No run". */
export function actualText(s?: string): string {
  if (!s) return '';
  return s
    .split(', ')
    .map((x) => x.replace(/^(hard\+long|hard|long|easy|run-nodata) run (\d+) min$/, (_m, c: string, n: string) => `${c === 'run-nodata' ? 'run without HR' : c.replace('+', ' + ')} run, ${n} min`))
    .join(' · ')
    .replace(/^./, (c) => c.toUpperCase());
}
