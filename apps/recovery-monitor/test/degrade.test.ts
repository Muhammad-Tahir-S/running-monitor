// Degradation paths, menstrual-cycle awareness and in-app inputs (METHOD §10–§11).
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { parseExport } from '../src/engine/parse/zip';
import { analyze, type UserInputs } from '../src/engine/analyze';
import type { Analysis } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function runXml(xml: string, inputs?: UserInputs): Promise<Analysis> {
  const bytes = new TextEncoder().encode(xml);
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }), undefined, undefined, undefined, inputs);
}
const run = (o: SynthOptions, inputs?: UserInputs) => runXml(synthExport(o), inputs);
const me = { dob: '1988-03-01', sex: 'male' as const };
const rec = (a: Analysis) => (a.status as { recommendation: { level: string; text: string; reasons: string[] } }).recommendation;
const allS = (a: Analysis) => [...(a.earlierSessions ?? []), ...a.sessions];
const iso = (s: string) => Math.round(Date.parse(s + 'T00:00:00Z') / 864e5);

describe('degradation paths', async () => {
  it('builds a baseline first for a new user', async () => {
    const a = await run({ days: 10 });
    expect(a.capabilities!.mode).toBe('new-user');
    expect(rec(a).level).toBe('none');
    expect(rec(a).text).toMatch(/Building baseline/);
    for (const g of a.recoveryGaps) expect(g.source).toBe('research default');
  });
  it('works without a watch: no readiness call, zones from age, load from duration', async () => {
    const a = await run({ noWatch: true, sport: 'lift', ratings: 'none', me, days: 120 });
    expect(a.capabilities!.mode).toBe('no-watch');
    expect(rec(a).level).toBe('none');
    expect(rec(a).reasons[0]).toMatch(/overnight data \(a watch, ring or strap/);
    expect(rec(a).reasons[0]).toMatch(/zones are estimated from your age/);
    expect(a.anchors!.latest.hrMax.source).toBe('tanaka-prior');
    expect(a.anchors!.latest.lthr.run.source).toBe('fallback-hrmax');
    const st = allS(a).filter((s) => s.group === 'strength');
    expect(st.length).toBeGreaterThan(20);
    for (const s of st) expect(s.load!.basis).toBe('duration-default');
  });
  it('labels intensity from averages without per-second heart rate, and says so', async () => {
    const a = await run({ avgOnly: true, me, days: 120 });
    const runs = allS(a).filter((s) => s.group === 'run' && s.label);
    expect(runs.length).toBeGreaterThan(20);
    for (const s of runs) expect(s.label!.intensityBasis).not.toBe('hr');
    expect(a.capabilities!.notes.map((n) => n.id)).toContain('no-dense-hr');
  });
});

describe('other devices', async () => {
  it('reads a ring as separate markers when there is no watch overnight', async () => {
    const a = await run({ ring: {}, days: 120 });
    expect(a.daily.some((d) => typeof d.night_hr_ext === 'number')).toBe(true);
    expect(a.daily.some((d) => typeof d.night_hr === 'number')).toBe(false);
    expect(a.markers.find((m) => m.id === 'night_hr_ext')!.label).toMatch(/from Oura/);
    expect(a.capabilities!.extSources).toEqual(['Oura']);
  });
  it('never mixes ring and watch values on the same night', async () => {
    const a = await run({ ring: { watchToo: true }, days: 120 });
    const watch = a.daily.filter((d) => typeof d.night_hr === 'number').map((d) => d.day);
    const ring = a.daily.filter((d) => typeof d.night_hr_ext === 'number').map((d) => d.day);
    expect(watch.length).toBeGreaterThan(50);
    expect(ring.length).toBeGreaterThan(20);
    expect(watch.filter((d) => ring.includes(d))).toEqual([]);
  });
});

describe('menstrual cycle', async () => {
  const cyc = { cycleDays: 28, lutealTempC: 0.45, lutealHr: 3 };
  const xml = synthExport({ menstrual: cyc, days: 165, seed: 8 });
  it('does not mistake luteal nights for illness', async () => {
    const a = await runXml(xml);
    expect(a.capabilities!.menstrual).toBe(true);
    expect(a.daily.some((d) => d.cyclePhase === 'luteal')).toBe(true);
    // the first cycle has no earlier luteal nights to compare with (the reference falls back to the 28-night median),
    // so the check starts after the first full cycle
    const afterFirst = (a.audit as { illnessNights: string[] }).illnessNights.filter((n) => n.slice(0, 10) >= '2026-01-29');
    expect(afterFirst).toEqual([]);
    expect((a.status as { illness: { flag: boolean } }).illness.flag).toBe(false);
  });
  it('would have without the cycle records', async () => {
    const a = await runXml(xml.replace(/<Record type="HKCategoryTypeIdentifierMenstrualFlow"[^>]*\/>\n?/g, ''));
    expect((a.audit as { illnessNights: string[] }).illnessNights.filter((n) => n.slice(0, 10) >= '2026-01-29').length).toBeGreaterThan(0);
  });
  it('still flags a real illness in the luteal phase', async () => {
    const a = await run({ menstrual: cyc, illnessLastNights: { temp: 0.9, hr: 4 }, days: 165, seed: 8 });
    expect(a.daily[a.daily.length - 1].cyclePhase).toBe('luteal');
    const ill = (a.status as { illness: { flag: boolean; detail: string } }).illness;
    expect(ill.flag).toBe(true);
    expect(ill.detail).toMatch(/luteal/);
  });
});

describe('in-app inputs', async () => {
  const base = await run({ sport: 'lift', ratings: 'none', seed: 5, days: 80 });
  it('applies a corrected sex to the load coefficients, and changes the inputs hash', async () => {
    const a = await run({ sport: 'lift', ratings: 'none', seed: 5, days: 80 }, { profile: { sex: 'female' } });
    expect(a.sessions.find((s) => s.trimpCoef)!.trimpCoef).toBe('female');
    expect(base.sessions.find((s) => s.trimpCoef)!.trimpCoef).toBe('unknown');
    expect(a.inputsHash).not.toBe(base.inputsHash);
    expect(a.anchors!.latest.sex.source).toBe('you');
  });
  it('fills an unrated strength session with an in-app rating', async () => {
    const s = base.sessions.find((x) => x.group === 'strength')!;
    expect(s.load!.effortAssumed).toBe(true);
    const start = new Date(s.start * 1000).toISOString();
    const a = await run({ sport: 'lift', ratings: 'none', seed: 5, days: 80 }, { efforts: [{ start, effort: 8 }] });
    const t = a.sessions.find((x) => x.start === s.start)!;
    expect(t.effort).toBe(8);
    expect(t.effortSource).toBe('app');
    expect(t.load!.effortAssumed).toBe(false);
  });
  it('never overrides a rating made on the watch', async () => {
    const rated = await run({ sport: 'lift', seed: 5, days: 80 });
    const s = rated.sessions.find((x) => x.group === 'strength' && x.effortSource === 'you')!;
    const a = await run({ sport: 'lift', seed: 5, days: 80 }, { efforts: [{ start: new Date(s.start * 1000).toISOString(), effort: 2 }] });
    const t = a.sessions.find((x) => x.start === s.start)!;
    expect(t.effort).toBe(s.effort);
    expect(t.effortSource).toBe('you');
  });
  it('is deterministic with inputs', async () => {
    const inputs: UserInputs = { profile: { dob: '1990-01-02' }, races: [{ day: '2026-02-01' }] };
    const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
    const a = await run({ days: 60 }, inputs), b = await run({ days: 60 }, { races: [{ day: '2026-02-01' }], profile: { dob: '1990-01-02' } });
    expect(sha(a)).toBe(sha(b));
    expect(a.anchors!.latest.age.value).toBe(36);
    void iso;
  });
});
