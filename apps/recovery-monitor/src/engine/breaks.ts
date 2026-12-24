// Known breaks in the data (METHOD §7, review R3): a new watch, a long gap in overnight data, or a large change in the
// anchors that scale load. Responses to load are re-learned from the latest break; older data becomes only the prior.
import type { Config } from './config';
import type { RawData } from './types';
import type { Panel } from './evaluate';
import type { AnchorTimeline } from './anchors';
import { dayToIso, isoToDay } from './time';

export interface Break {
  day: number;
  kind: 'device' | 'gap' | 'anchor';
  detail: string;
}

export function detectBreaks(raw: RawData, panel: Panel, anchors: AnchorTimeline | null, firstDay: number, lastDay: number, c: Config): Break[] {
  const r = c.recency.reset;
  const out: Break[] = [];
  // device: the most-used watch hardware changes between consecutive months with data
  if (r.onDeviceChange) {
    const months = Object.keys(raw.audit.devicesByMonth).sort();
    let prev: string | null = null;
    for (const m of months) {
      const byHw = new Map<string, number>();
      for (const [k, n] of Object.entries(raw.audit.devicesByMonth[m])) {
        const hw = k.split(' ')[0];
        byHw.set(hw, (byHw.get(hw) ?? 0) + n);
      }
      const top = [...byHw].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
      if (!top) continue;
      const day = isoToDay(`${m}-01`);
      if (prev && top !== prev && day > firstDay && day <= lastDay) out.push({ day, kind: 'device', detail: `your watch changed (${prev} → ${top}) in ${m}` });
      prev = top;
    }
  }
  // gap: more than gapDays days without sleeping HR or breathing rate
  let lastSeen = -Infinity;
  for (let d = firstDay; d <= lastDay; d++) {
    const p = panel.get(d);
    if (p && (Number.isFinite(p.night_hr ?? NaN) || Number.isFinite(p.night_resp ?? NaN))) {
      if (Number.isFinite(lastSeen) && d - lastSeen - 1 > r.gapDays) out.push({ day: d, kind: 'gap', detail: `no overnight data for ${d - lastSeen - 1} days before ${dayToIso(d)}` });
      lastSeen = d;
    }
  }
  // anchor: resting or max HR moved by more than anchorChangeFrac between consecutive checkpoints, both at least
  // medium, and the move still holds anchorChangeConfirm checkpoints later (a one-month wobble from seasonal or fitness
  // drift is not a break; review M7). The break is dated when the move is confirmed (point-in-time).
  if (anchors) {
    const ok = (x: string) => x === 'high' || x === 'medium';
    const cps = anchors.checkpoints;
    const n = r.anchorChangeConfirm;
    for (let i = 1; i + n < cps.length; i++) {
      const day = isoToDay(cps[i + n].asOf);
      if (day <= firstDay || day > lastDay) continue;
      const pick = (A: (typeof cps)[number]) => [['resting HR', A.hrRest], ['max HR', A.hrMax]] as const;
      for (let m = 0; m < 2; m++) {
        const [name, a] = pick(cps[i - 1])[m];
        const seq = Array.from({ length: n + 1 }, (_, j) => pick(cps[i + j])[m][1]);
        if (!ok(a.confidence) || !Number.isFinite(a.value) || seq.some((b) => !ok(b.confidence) || !Number.isFinite(b.value))) continue;
        const moved = (b: { value: number }) => Math.abs(b.value - a.value) > r.anchorChangeFrac * a.value;
        const sameWay = seq.every((b) => Math.sign(b.value - a.value) === Math.sign(seq[0].value - a.value));
        if (seq.every(moved) && sameWay) out.push({ day, kind: 'anchor', detail: `${name} moved from ${Math.round(a.value)} to ${Math.round(seq[0].value)} bpm by ${cps[i].asOf}, and stayed there to ${cps[i + n].asOf}` });
      }
    }
  }
  return out.sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind));
}
