// Easy-run heart rate, like for like: steady runs against steady runs, each run–walk pattern against its own pattern.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig as c } from '../src/engine/config';
import { scoreUnits, type EasyRunResult, type EasyUnit } from '../src/engine/easyrun';
import { ols } from '../src/engine/stats';
import type { Analysis } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function run(o: SynthOptions): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}
const er = (a: Analysis) => a.easyRun as unknown as EasyRunResult;

describe('easy-run heart rate, like for like', async () => {
  const base: SynthOptions = { speed: true, structures: ['steady', 'rw4:1'], runWalkHrOffset: 6, days: 200 };
  const a = await run(base);
  const reads = er(a).readings;

  it('scores steady runs and 4:1 run–walks, each only against its own kind', () => {
    expect(reads.length).toBeGreaterThan(20);
    expect(new Set(reads.map((r) => r.family))).toEqual(new Set(['steady', 'run-walk 4:1']));
    const units: EasyUnit[] = reads.map((r) => ({ sessionId: r.sessionId, workoutId: r.workoutId, day: r.day, family: r.family, hr: r.hr, kmh: r.kmh, tempC: r.tempC, daysSince: r.daysSince }));
    const { refIds } = scoreUnits(units, c);
    const fam = new Map(units.map((u) => [u.sessionId, u.family]));
    for (const [sid, refs] of refIds) for (const x of refs) expect(fam.get(x)).toBe(fam.get(sid));
    expect(er(a).families.map((f) => f.family).sort()).toEqual(['run-walk 4:1', 'steady']);
  });

  it('reads a normal steady run as normal, where one pooled model would read it as high (the false-red bug)', async () => {
    const steady = reads.filter((r) => r.family === 'steady');
    const last = steady[steady.length - 1];
    expect(Math.abs(last.resid)).toBeLessThan(1.5);
    const flag = (a.status as { flags: { marker: string; level: string }[] }).flags.find((f) => f.marker === 'easy_hr');
    expect(flag?.level ?? 'na').not.toBe('red');
    // test-only: the old approach, one regression of whole-run heart rate on whole-run moving speed over both kinds
    const a8 = await run({ ...base, runWalkHrOffset: 8 });
    // (whole-run moving speed, walks included, as the old approach used)
    const runs = a8.performance!.runs.filter((r) => r.cls === 'easy' && Number.isFinite(r.hrAvg) && r.movingPaceSecKm! > 0);
    const fit = ols(runs.map((r) => [1, 3600 / r.movingPaceSecKm!]), runs.map((r) => r.hrAvg));
    const lastSteady = [...runs].reverse().find((r) => r.structure.family === 'steady')!;
    const pooled = lastSteady.hrAvg - (fit.beta[0] + fit.beta[1] * (3600 / lastSteady.movingPaceSecKm!));
    expect(pooled).toBeGreaterThan(2); // with running-seconds heart rate (round 2) the old model's error is ~2.8 bpm here
  });

  it('absorbs fitness drift without a calendar trend term', async () => {
    const d = er(await run({ ...base, easyDrift: -8 })).readings;
    expect(Math.abs(d[d.length - 1].resid)).toBeLessThan(2);
  });

  it('shows a steady run the day after a hard session that is planted 6 bpm high', async () => {
    const d = er(await run({ ...base, dayAfterHard: true, easyAfterHard: 6 })).readings;
    const next = d.filter((r) => r.family === 'steady' && r.daysSince === 1);
    expect(next.length).toBeGreaterThan(5);
    for (const r of next.slice(-5)) expect(r.z).toBeGreaterThan(1.5);
  });
});
