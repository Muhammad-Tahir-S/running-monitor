// Round 2: regression tests for the code review's critical and important findings. Each test failed before its fix.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze, type UserInputs } from '../src/engine/analyze';
import type { Analysis } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function run(o: SynthOptions, inputs?: UserInputs): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }), undefined, undefined, undefined, inputs);
}
const rec = (a: Analysis) => (a.status as { recommendation: { level: string; text: string; reasons: string[] } }).recommendation;

describe('C1: a ring or strap is an overnight source', () => {
  it('gives a readiness call from dependable ring markers and is not "no-watch"', async () => {
    const a = await run({ ring: {}, days: 300, hrBump: [5, 3], respBump: 1.0, seed: 3 });
    expect(a.evaluation.filter((e) => e.id.endsWith('_ext') && e.tier === 'dependable').length).toBeGreaterThan(0);
    expect(a.capabilities!.mode).not.toBe('no-watch');
    expect(a.capabilities!.nights).toBeGreaterThan(200);
    expect(rec(a).text).not.toMatch(/overnight data/);
    expect(['green', 'amber', 'red']).toContain(rec(a).level);
  });
});

describe('C2: personal recovery days are not confounded by later training', () => {
  for (const seed of [1, 4])
    it(`a night-1-only response gives mid ≤ high and at most 1 day (seed ${seed})`, async () => {
      const a = await run({ days: 400, hrBump: [5, 0], respBump: 0, seed });
      const g = (k: string) => a.recoveryGaps.find((x) => x.key === k)!;
      expect(g('high·run').personal).toBe(1);
      expect(g('mid·run').personal!).toBeLessThanOrEqual(g('high·run').personal!);
      expect(g('mid·run').easyDays).toBeLessThanOrEqual(g('high·run').easyDays);
      expect(g('mid·run').easyDays).toBe(1);
    });
});

describe('I1: anchors are point-in-time', () => {
  it('every session uses anchors dated strictly before it', async () => {
    const a = await run({ days: 150, seed: 2, hardEffort: { minutes: 25, hr: 172 } });
    const all = [...(a.earlierSessions ?? []), ...a.sessions].filter((s) => s.anchorsAsOf);
    expect(all.length).toBeGreaterThan(40);
    for (const s of all) expect(s.anchorsAsOf! < s.date).toBe(true);
  });
  it('a maximal effort late in the data does not change any earlier session', async () => {
    const o: SynthOptions = { days: 150, seed: 2, speed: true };
    const a = await run(o);
    const b = await run({ ...o, race: { day: 146, km: 10, kmh: 15.5, hr: 188 } });
    const raceDate = b.sessions.find((s) => s.label?.sport === 'run' && s.label.family === 'race')?.date ?? b.sessions[b.sessions.length - 4].date;
    const key = (x: Analysis) => [...(x.earlierSessions ?? []), ...x.sessions].filter((s) => s.date < raceDate).map((s) => `${s.date}|${s.cls}|${s.label?.text}|${s.trimp.toFixed(2)}`);
    expect(key(a).length).toBeGreaterThan(50);
    expect(key(b)).toEqual(key(a));
  });
});

describe('I2: the TRIMP-per-sRPE fallback uses only earlier sessions', () => {
  it('ignores sessions after the day', async () => {
    const { sessionFactor } = await import('../src/engine/load');
    const { defaultConfig: c } = await import('../src/engine/config');
    const rated = [{ day: 10, ratio: 0.2 }, { day: 20, ratio: 0.2 }, { day: 30, ratio: 0.2 }, ...Array.from({ length: 20 }, (_, i) => ({ day: 200 + i, ratio: 0.6 }))];
    expect(sessionFactor(rated, 100, c).value).toBe(0.2);
    expect(sessionFactor(rated.slice(3), 100, c).source).toBe('config-fallback');
  });
});

describe('I7: the cycle phase does not stay luteal after logging stops', () => {
  it('is unknown after the projected next period', async () => {
    const { buildCycles } = await import('../src/engine/cycle');
    const { defaultConfig: c } = await import('../src/engine/config');
    const flow = new Set<number>();
    for (let s = 0; s <= 140; s += 28) for (let k = 0; k < 5; k++) flow.add(s + k);
    const cy = buildCycles(flow, 160, c)!;
    expect(cy.valid).toBe(true);
    expect(cy.phaseOf(160)).toBe('luteal'); // 20 days into a 28-day cycle
    expect(cy.phaseOf(168)).toBe('unknown'); // the projected start has passed with no flow
    expect(cy.phaseOf(200)).toBe('unknown');
    expect(cy.phaseOf(230)).toBe('unknown');
  });
});
