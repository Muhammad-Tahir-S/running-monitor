// Marker qualification on continuous load: all history plus a time split (METHOD §6), on planted load responses.
import { effectiveBand } from '../src/engine/load';
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { decideStatus } from '../src/engine/status';
import { defaultConfig as c } from '../src/engine/config';
import type { Analysis } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function run(o: SynthOptions): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}
const quiet = { hrBump: [0, 0] as [number, number], respBump: 0 };
const ev = (a: Analysis, id: string) => a.evaluation.find((e) => e.id === id)!;

describe('qualification', async () => {
  it('calls a marker that follows load in both halves dependable', async () => {
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.03 }, days: 360 });
    const e = ev(a, 'night_hr');
    expect(e.tier).toBe('dependable');
    expect(e.halves!.early.contrast).toBeGreaterThanOrEqual(0.15);
    expect(e.halves!.late.contrast).toBeGreaterThanOrEqual(0.15);
    expect(e.response!.beta12).toBeGreaterThan(0);
    expect(e.response!.lo).toBeGreaterThan(0);
  });
  it('calls a response only in the earlier half supporting', async () => {
    // 540 days: with ~22 high-load days per half (360 days) the later half's contrast has an SE of about 0.3 SD
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.03, halves: [0.03, 0] }, days: 540 });
    expect(ev(a, 'night_hr').tier).toBe('supporting');
  });
  it('calls a response that turns the wrong way not usable', async () => {
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.03, halves: [0.03, -0.03] }, days: 360 });
    const e = ev(a, 'night_hr');
    expect(e.tier).toBe('too-noisy');
    expect(e.reasons[0]).toMatch(/wrong way in your later data/);
  });
  for (const seed of [11, 12, 13])
    it(`does not promote pure noise (seed ${seed})`, async () => {
      const a = await run({ ...quiet, seed, days: 360 });
      expect(ev(a, 'night_hr').tier).not.toBe('dependable');
      expect(ev(a, 'night_resp').tier).not.toBe('dependable');
    });
  it('leaves a marker unvalidated with too few high-load days in a half, and lets it raise amber at most', async () => {
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.03 }, days: 100 });
    const e = ev(a, 'night_hr');
    expect(e.tier).toBe('insufficient');
    expect(Math.min(e.halves!.early.n, e.halves!.late.n)).toBeLessThan(c.qualify.minHighPerHalf);
    const d = decideStatus({ illness: { flag: false, detail: '' }, overnight: [{ marker: 'night_hr', label: 'Sleeping HR', tier: 'insufficient', z: 3, zPrev: 3, detail: '' }], run: null, recovery: { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 }, c, nights: 100 });
    expect(d.level).toBe('amber');
    expect(d.reasons[0]).toMatch(/unvalidated marker/);
  });
});

describe('recency: change check and breaks', async () => {
  it('fires the change check when the response doubles in the last six months', async () => {
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.02, changeDay: 360, after: 0.07 }, days: 540 });
    const e = ev(a, 'night_hr');
    expect(['dependable', 'supporting']).toContain(e.tier);
    expect(e.changing).toBe(true);
    expect(e.halfLifeUsed).toBe(c.recency.responseFastHalfLifeDays);
  });
  it('does not fire for a change in the last few days only', async () => {
    const a = await run({ ...quiet, loadResponse: { perTrimp: 0.02, changeDay: 535, after: 0.07 }, days: 540 });
    expect(ev(a, 'night_hr').changing).toBe(false);
    expect(ev(a, 'night_hr').halfLifeUsed).toBe(c.recency.responseHalfLifeDays);
  });
  it('re-learns responses after a new watch, with the earlier estimate as the prior', async () => {
    const a = await run({ loadResponse: { perTrimp: 0.03 }, deviceChangeDay: 200, days: 380 });
    expect(a.breaks!.filter((b) => b.kind === 'device').length).toBe(1);
    const b = a.breaks!.find((x) => x.kind === 'device')!;
    expect(b.day - Math.round(Date.parse(a.generatedFor.firstDay + 'T00:00:00Z') / 864e5)).toBeGreaterThanOrEqual(199);
    const g = a.recoveryGaps.find((x) => x.key === 'high·run')!;
    expect(g.prior).toBe('pre-break');
    // the personal estimate itself uses only days from the break on
    const highDays = (a.dayLoads ?? []).filter((x) => effectiveBand(x) === 'high').map((x) => x.day);
    const post = highDays.filter((d) => d >= b.day).length;
    expect(g.nEvents).toBeGreaterThan(0);
    expect(g.nEvents).toBeLessThanOrEqual(post);
    expect(post).toBeLessThan(highDays.length);
  });
  it('finds a gap of more than 8 weeks in overnight data', async () => {
    const a = await run({ gapDays: [100, 170], days: 260 });
    const gap = a.breaks!.filter((b) => b.kind === 'gap');
    expect(gap.length).toBe(1);
  });
});
