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
  // anchor: resting or max HR moved by more than anchorChangeFrac between consecutive checkpoints, both at least medium
  if (anchors) {
    const ok = (x: string) => x === 'high' || x === 'medium';
    const cps = anchors.checkpoints;
    for (let i = 1; i < cps.length; i++) {
      const day = isoToDay(cps[i].asOf);
      if (day <= firstDay || day > lastDay) continue;
      for (const [name, a, b] of [['resting HR', cps[i - 1].hrRest, cps[i].hrRest], ['max HR', cps[i - 1].hrMax, cps[i].hrMax]] as const) {
        if (!ok(a.confidence) || !ok(b.confidence) || !Number.isFinite(a.value) || !Number.isFinite(b.value)) continue;
        if (Math.abs(b.value - a.value) > r.anchorChangeFrac * a.value) out.push({ day, kind: 'anchor', detail: `${name} moved from ${Math.round(a.value)} to ${Math.round(b.value)} bpm by ${cps[i].asOf}` });
      }
    }
  }
  return out.sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind));
}
