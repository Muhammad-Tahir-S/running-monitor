// Menstrual-cycle awareness (METHOD §4a): phases from recorded flow, used only for the illness screen's temperature
// reference and as chart context. Baselines are not adjusted.
import type { Config } from './config';
import type { RawData } from './types';
import { localDay } from './time';
import { median } from './stats';

export type CyclePhase = 'menses' | 'follicular' | 'luteal' | 'unknown';

export interface CycleInfo {
  starts: number[]; // period start days
  medianLen: number;
  valid: boolean; // at least minCycles complete cycles in the last 180 days
  phaseOf(day: number): CyclePhase;
  /** the start day of the cycle containing `day` (−Infinity before the first) */
  cycleStart(day: number): number;
}

/** Flow days: every MenstrualFlow value except none and unspecified. */
export function flowDays(raw: RawData): Set<number> {
  const s = raw.records.MenstrualFlow;
  const out = new Set<number>();
  if (!s?.cat) return out;
  for (let i = 0; i < s.t.length; i++) {
    const v = (s.cat[i] ?? '').toLowerCase();
    if (v === 'none' || v === 'unspecified' || !v) continue;
    out.add(localDay(s.t[i], s.off[i]));
  }
  return out;
}

export function buildCycles(flow: Set<number>, lastDay: number, c: Config): CycleInfo | null {
  const k = c.cycle;
  const days = [...flow].sort((a, b) => a - b);
  if (!days.length) return null;
  const starts: number[] = [];
  for (const d of days) if (!days.some((x) => x < d && x >= d - k.minGapDays)) starts.push(d);
  const lens = starts.slice(1).map((s, i) => s - starts[i]);
  const medianLen = lens.length ? median(lens) : NaN;
  const complete = starts.slice(1).map((s, i) => ({ from: starts[i], to: s - 1 })).filter((x) => x.to > lastDay - 180);
  const valid = complete.filter((x) => x.to - x.from + 1 >= k.minLen && x.to - x.from + 1 <= k.maxLen).length >= k.minCycles;
  const cycleStart = (day: number) => {
    let s = -Infinity;
    for (const x of starts) if (x <= day) s = x;
    return s;
  };
  const phaseOf = (day: number): CyclePhase => {
    if (!valid) return 'unknown';
    if (flow.has(day)) return 'menses';
    const i = starts.findIndex((x) => x > day);
    const from = cycleStart(day);
    if (!Number.isFinite(from)) return 'unknown';
    // the next start: recorded, or for the open last cycle projected from the median length
    const projected = i < 0;
    const next = !projected ? starts[i] : Number.isFinite(medianLen) ? from + Math.round(medianLen) : NaN;
    if (!Number.isFinite(next)) return 'unknown';
    // past the projected start with no period logged (late, or logging stopped): the phase is not known (review I7)
    if (projected && day >= next + k.lateGraceDays) return 'unknown';
    const len = next - from;
    if (len < k.minLen || len > k.maxLen) return 'unknown';
    return day >= next - k.lutealDays ? 'luteal' : 'follicular';
  };
  return { starts, medianLen, valid, phaseOf, cycleStart };
}

/** Wrist-temperature reference for a night: the median of nights of the same phase in the previous refCycles cycles
 * (at least 5 nights), else null (the caller falls back to the 28-night median). */
export function phaseTempRef(cy: CycleInfo, temp: (day: number) => number, day: number, c: Config): { value: number; label: string } | null {
  const phase = cy.phaseOf(day);
  if (phase === 'unknown') return null;
  const s0 = cy.cycleStart(day);
  const prior = cy.starts.filter((x) => x < s0);
  const from = prior.length >= c.cycle.refCycles ? prior[prior.length - c.cycle.refCycles] : prior.length ? prior[0] : s0;
  const xs: number[] = [];
  for (let d = from; d < day; d++) if (cy.phaseOf(d) === phase && Number.isFinite(temp(d))) xs.push(temp(d));
  if (xs.length < 5) return null;
  return { value: median(xs), label: `median of your earlier ${phase === 'luteal' ? 'luteal' : phase === 'menses' ? 'period' : 'follicular'} nights` };
}
