import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { synthExport } from './synth';
import { bootstrapMeanCI, ols, quantile, rng } from '../src/engine/stats';

async function run(xml: string) {
  const bytes = new TextEncoder().encode(xml);
  async function* chunks() {
    for (let i = 0; i < bytes.length; i += 1 << 16) yield bytes.subarray(i, i + (1 << 16));
  }
  const raw = await parseExport(chunks(), { totalBytes: bytes.length, isZip: false });
  return analyze(raw);
}
const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

describe('stats', () => {
  it('quantile matches type 7', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.9)).toBeCloseTo(3.7);
  });
  it('ols recovers a known line', () => {
    const X = [0, 1, 2, 3, 4].map((x) => [1, x]);
    const f = ols(X, [1, 3, 5, 7, 9]);
    expect(f.beta[0]).toBeCloseTo(1);
    expect(f.beta[1]).toBeCloseTo(2);
  });
  it('bootstrap and rng are seeded', () => {
    expect(rng(1)()).toBe(rng(1)());
    const xs = [1, 2, 3, 4, 5, 6, 7, 8];
    expect(bootstrapMeanCI(xs, 500, 42)).toEqual(bootstrapMeanCI(xs, 500, 42));
  });
});

describe('engine on a synthetic runner with planted effects', async () => {
  const xml = synthExport();
  const a = await run(xml);
  const tier = (id: string) => a.evaluation.find((e) => e.id === id)!.tier;

  it('is deterministic: same input, byte-identical output', async () => {
    const b = await run(xml);
    expect(sha(b)).toBe(sha(a));
  });
  it('classifies the Saturday sessions as hard and the others as easy', () => {
    const c = a.audit.sessions as { byClass: Record<string, number> };
    expect(c.byClass.hard).toBeGreaterThan(20);
    expect(c.byClass.easy).toBeGreaterThan(40);
  });
  it('finds the planted sleeping-HR and breathing-rate responses', () => {
    expect(tier('night_hr')).toBe('dependable');
    expect(tier('night_resp')).toBe('dependable');
    const k1 = a.trajectories.find((t) => t.marker === 'night_hr' && t.cls === 'hard' && t.k === 1)!;
    expect(k1.lo).toBeLessThan(3);
    expect(k1.hi).toBeGreaterThan(3);
  });
  it('does not promote pure-noise markers', () => {
    expect(['too-noisy', 'insufficient']).toContain(tier('wrist_temp'));
    expect(['too-noisy', 'insufficient']).toContain(tier('apple_rhr'));
  });
  it('derives 2 easy days after hard sessions from the planted night-2 effect', () => {
    expect(a.recoveryGaps.find((g) => g.cls === 'hard')).toMatchObject({ easyDays: 2, source: 'your data' });
  });
});

describe('engine on a runner with no response', async () => {
  const a = await run(synthExport({ seed: 11, hrBump: [0, 0], respBump: 0 }));
  it('calls nothing dependable', () => {
    expect(a.evaluation.filter((e) => e.tier === 'dependable').map((e) => e.id)).toEqual([]);
  });
  it('falls back to research defaults for the recovery gap', () => {
    expect(a.recoveryGaps.find((g) => g.cls === 'hard')!.easyDays).toBeGreaterThanOrEqual(1);
  });
});
