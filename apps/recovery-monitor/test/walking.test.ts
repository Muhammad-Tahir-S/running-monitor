// Round 3, R1: walking heart rate from the watch's walking minutes, leaving out walks within 7 hours after a workout.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig as c } from '../src/engine/config';
import type { Analysis } from '../src/engine/types';
import { synthExport } from './synth';

async function runXml(xml: string): Promise<Analysis> {
  const bytes = new TextEncoder().encode(xml);
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}

describe('R1: walking heart rate', async () => {
  // the 09:00 walk on run days is 15 bpm higher (2 hours after the run); the 19:00 walk is not
  const xml = synthExport({ days: 120, walks: { postRunRise: 15 }, seed: 4 });
  const a = await runXml(xml);
  const runDays = new Set(a.sessions.filter((s) => s.group === 'run').map((s) => s.day));
  const isoDay = (iso: string) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);
  const vals = (pred: (d: number) => boolean) => a.daily.filter((r) => typeof r.walking_hr === 'number' && pred(isoDay(r.day))).map((r) => r.walking_hr as number);
  const mean = (xs: number[]) => xs.reduce((x, y) => x + y, 0) / xs.length;
  it('comes from the samples, and leaves out walks within 7 hours after a workout', () => {
    expect(a.walkingHr?.source).toBe('samples');
    expect(a.walkingHr!.excludedMinutes).toBeGreaterThan(0);
    expect(c.walkingHr.postWorkoutExcludeH).toBe(7);
    const onRunDays = vals((d) => runDays.has(d)), otherDays = vals((d) => !runDays.has(d));
    expect(onRunDays.length).toBeGreaterThan(20);
    expect(Math.abs(mean(onRunDays) - mean(otherDays))).toBeLessThan(1.5); // Apple's daily value would be ~7.5 higher
  });
  it('counts a walk 7+ hours after a session: a raised evening walk shows', async () => {
    const b = await runXml(synthExport({ days: 120, walks: { postRunRise: 15, afterHard: [10] }, seed: 4 }));
    const hard = new Set(b.sessions.filter((s) => s.group === 'run' && (s.label?.intensity === 'hard' || s.cls === 'hard')).map((s) => s.day));
    const v = (pred: (d: number) => boolean) => b.daily.filter((r) => typeof r.walking_hr === 'number' && pred(isoDay(r.day))).map((r) => r.walking_hr as number);
    expect(hard.size).toBeGreaterThan(5);
    expect(mean(v((d) => hard.has(d))) - mean(v((d) => !hard.has(d) && !runDays.has(d)))).toBeGreaterThan(3);
  });
  it('falls back to Apple\'s daily value, labelled as such, without walking samples', async () => {
    const noSteps = xml.split('\n').filter((l) => !l.includes('StepCount')).join('\n');
    const b = await runXml(noSteps);
    expect(b.walkingHr?.source).toBe('apple-daily');
    expect(b.markers.find((m) => m.id === 'walking_hr')!.label).toMatch(/Apple/);
    expect(a.markers.find((m) => m.id === 'walking_hr')!.label).not.toMatch(/Apple/);
    // Apple's value includes the raised morning walks
    const appleRun = b.daily.filter((r) => typeof r.walking_hr === 'number' && runDays.has(isoDay(r.day))).map((r) => r.walking_hr as number);
    expect(mean(appleRun) - mean(vals((d) => runDays.has(d)))).toBeGreaterThan(4);
  });
});
