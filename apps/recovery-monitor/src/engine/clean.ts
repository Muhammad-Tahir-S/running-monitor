import type { RawData, RawWorkout } from './types';
import { localDay } from './time';

/** Most frequent non-null timezone across workouts and sleep records. */
export function homeTimezone(raw: RawData): string | null {
  const c = new Map<string, number>();
  for (const w of raw.workouts) if (w.tz) c.set(w.tz, (c.get(w.tz) || 0) + 1);
  for (const tz of raw.sleep.tz) if (tz) c.set(tz, (c.get(tz) || 0) + 1);
  let best: string | null = null, n = 0;
  for (const [k, v] of [...c.entries()].sort()) if (v > n) [best, n] = [k, v];
  return best;
}

/** Local days spent away from the home timezone (from workout and sleep metadata). */
export function travelDays(raw: RawData, home: string | null): Set<number> {
  const s = new Set<number>();
  if (!home) return s;
  raw.workouts.forEach((w) => {
    if (w.tz && w.tz !== home) s.add(localDay(w.t, w.off));
  });
  raw.sleep.tz.forEach((tz, i) => {
    if (tz && tz !== home) s.add(localDay(raw.sleep.t2[i], raw.sleep.off[i]));
  });
  return s;
}

/** Remove workouts duplicated by a second app. When two workouts overlap by at least half of the
 *  shorter one, a watch-recorded workout wins over a non-watch one; otherwise the one with
 *  heart rate and a route wins, then the earlier id. */
export function dedupeWorkouts(raw: RawData): { kept: RawWorkout[]; removed: { id: number; type: string; source: string; duplicateOf: number }[] } {
  const ws = [...raw.workouts].sort((a, b) => a.t - b.t || a.id - b.id);
  const isWatch = (w: RawWorkout) => raw.sources[w.src]?.isWatch ?? false;
  const score = (w: RawWorkout) => (isWatch(w) ? 4 : 0) + (Number.isFinite(w.hrAvg) ? 2 : 0) + (w.route ? 1 : 0);
  const removed = new Map<number, number>();
  for (let i = 0; i < ws.length; i++) {
    for (let j = i + 1; j < ws.length && ws[j].t < ws[i].t2; j++) {
      const a = ws[i], b = ws[j];
      if (removed.has(a.id) || removed.has(b.id)) continue;
      const ov = Math.min(a.t2, b.t2) - Math.max(a.t, b.t);
      const shorter = Math.min(a.t2 - a.t, b.t2 - b.t);
      if (shorter <= 0 || ov < 0.5 * shorter) continue;
      if (isWatch(a) && isWatch(b)) continue; // two watch workouts: keep both
      const loser = score(a) > score(b) || (score(a) === score(b) && a.id < b.id) ? b : a;
      removed.set(loser.id, loser === a ? b.id : a.id);
    }
  }
  return {
    kept: ws.filter((w) => !removed.has(w.id)),
    removed: [...removed.entries()].map(([id, dup]) => {
      const w = raw.workouts[id];
      return { id, type: w.type, source: raw.sources[w.src]?.name ?? '?', duplicateOf: dup };
    }),
  };
}
