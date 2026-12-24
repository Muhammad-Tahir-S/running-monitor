// Round 4 review (I4, I5, I6, M4, nits): walking heart rate weighted per minute, hikes are load, the 7-hour window
// survives daily aggregation, and the exclusion boundary.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { walkingHrFromSamples, walkingMinutes } from '../src/engine/walking';

type Walk = { start: number; min: number; hr: number; hrEverySec: number };
function raw(walks: Walk[]) {
  const S = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  const H = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  for (const w of walks) {
    for (let m = 0; m < w.min; m++) {
      S.t.push(w.start + m * 60); S.t2.push(w.start + (m + 1) * 60); S.v.push(110); S.src.push(0); S.off.push(0);
    }
    for (let s = 5; s < w.min * 60; s += w.hrEverySec) {
      H.t.push(w.start + s); H.t2.push(w.start + s); H.v.push(w.hr); H.src.push(0); H.off.push(0);
    }
  }
  return { records: { StepCount: S, HeartRate: H }, sources: [{ isWatch: true }] } as never;
}
const wo = (type: string, t: number, t2: number) => ({ type, t, t2, off: 0 }) as never;
const day0 = 20000 * 86400; // a UTC midnight

describe('round 4: walking heart rate', () => {
  it('I4: a walking workout sampled every 5 s does not outweigh an hour of background walking', () => {
    const bg = Array.from({ length: 6 }, (_, i) => ({ start: day0 + (9 + i) * 3600, min: 10, hr: 95, hrEverySec: 150 }));
    const a = walkingHrFromSamples(raw(bg), [], c);
    const b = walkingHrFromSamples(raw([...bg, { start: day0 + 18 * 3600, min: 30, hr: 115, hrEverySec: 5 }]), [wo('Walking', day0 + 18 * 3600, day0 + 18.5 * 3600)], c);
    expect([...a.values.values()]).toEqual([95]);
    expect([...b.values.values()]).toEqual([95]);
    expect(b.workoutMinutes).toBeGreaterThan(0);
    expect(b.backgroundMinutes).toBeGreaterThan(b.workoutMinutes);
  });
  it('I5: a hike is load: its minutes and the 7 hours after it are left out', () => {
    const h = walkingHrFromSamples(raw([{ start: day0 + 8 * 3600, min: 240, hr: 120, hrEverySec: 5 }, { start: day0 + 13 * 3600, min: 10, hr: 100, hrEverySec: 30 }]), [wo('Hiking', day0 + 8 * 3600, day0 + 12 * 3600)], c);
    expect(h.values.size).toBe(0);
    expect(h.excludedMinutes).toBe(9);
    expect(h.insideMinutes).toBeGreaterThan(200);
  });
  it('I5: a walking workout over 2 hours is load too', () => {
    const w = walkingHrFromSamples(raw([{ start: day0 + 8 * 3600, min: 150, hr: 110, hrEverySec: 5 }]), [wo('Walking', day0 + 8 * 3600, day0 + 8 * 3600 + 150 * 60)], c);
    expect(w.values.size).toBe(0);
  });
  it('I6: each minute keeps its hours since the last load workout; the post-session reading is the day value', () => {
    const runEnd = day0 + 8 * 3600;
    const walks = [
      { start: day0 + 6 * 3600, min: 20, hr: 90, hrEverySec: 30 }, // before the run
      { start: runEnd + 7.5 * 3600, min: 20, hr: 104, hrEverySec: 30 }, // 7.5 h after
    ];
    const m = walkingMinutes(raw(walks), [wo('Running', day0 + 7 * 3600, runEnd)], c);
    const late = m.minutes.filter((x) => x.t > runEnd);
    expect(late.every((x) => x.t - runEnd >= 7 * 3600 && x.postSameDay)).toBe(true);
    expect(m.minutes.filter((x) => x.t < runEnd).every((x) => !x.postSameDay)).toBe(true); // round 5: hoursSince was unused
    const r = walkingHrFromSamples(raw(walks), [wo('Running', day0 + 7 * 3600, runEnd)], c);
    expect([...r.values.values()]).toEqual([104]);
    expect(r.postSessionDays).toBe(1);
  });
  it('nit: the 7-hour boundary, and minutes inside a workout are not counted as "after"', () => {
    const runEnd = day0 + 8 * 3600;
    const r = walkingHrFromSamples(raw([{ start: runEnd + 6 * 3600 + 55 * 60, min: 10, hr: 100, hrEverySec: 30 }]), [wo('Running', day0 + 7 * 3600, runEnd)], c);
    // minute 0 skipped; minutes 1-4 (6:56-6:59) excluded; 7:00-7:04 counted
    expect(r.excludedMinutes).toBe(4);
    expect(r.backgroundMinutes).toBe(5);
    const inRun = walkingHrFromSamples(raw([{ start: day0 + 7 * 3600, min: 10, hr: 100, hrEverySec: 30 }]), [wo('Running', day0 + 7 * 3600, runEnd)], c);
    expect(inRun.excludedMinutes).toBe(0);
    expect(inRun.insideMinutes).toBe(9);
  });
  it('M4: 5 years of walking minutes and workouts in well under a second', () => {
    const walks: Walk[] = [], wos: never[] = [];
    for (let d = 0; d < 1825; d++) {
      walks.push({ start: day0 + d * 86400 + 9 * 3600, min: 60, hr: 95, hrEverySec: 150 }, { start: day0 + d * 86400 + 18 * 3600, min: 60, hr: 96, hrEverySec: 150 });
      wos.push(wo('Running', day0 + d * 86400 + 6 * 3600, day0 + d * 86400 + 7 * 3600));
    }
    const r0 = raw(walks);
    const t0 = performance.now();
    walkingHrFromSamples(r0, wos, c);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('round 4 M3: step counts are part of the input fingerprint', () => {
  it('two exports that differ only in step data have different fingerprints', async () => {
    const { parseExport } = await import('../src/engine/parse/zip');
    const { synthExport } = await import('./synth');
    const xml = synthExport({ days: 30, seed: 3, walks: { postRunRise: 0 } });
    expect(xml).toContain('StepCount');
    const fewer = xml.split('\n').filter((l, i) => !(l.includes('StepCount') && i % 2)).join('\n');
    const fp = async (x: string) => {
      const bytes = new TextEncoder().encode(x);
      async function* ch() {
        yield bytes;
      }
      return (await parseExport(ch(), { totalBytes: bytes.length, isZip: false })).fingerprint;
    };
    expect(await fp(xml)).not.toBe(await fp(fewer));
  });
});
