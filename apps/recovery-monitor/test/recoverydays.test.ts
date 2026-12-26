// Round 3, R2: recovery days. "Not detected" is not "recovered after 0 mornings": without a measured return to the
// normal range the research default stands.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig } from '../src/engine/config';
// these tests give each marker's margin directly (stand-in evaluators with noise-free days), so the margin is the
// given SWC, not the regression's residual SD (round 6, I1; recovery6.test.ts covers that)
const c = { ...defaultConfig, recovery: { ...defaultConfig.recovery, marginFrom: 'noise' as const } };
import { morningState, recoveryGaps } from '../src/engine/recovery';
import type { DayLoad } from '../src/engine/load';
import { synthExport } from './synth';
import { eventEvaluator } from './recsim';

/** A stand-in evaluator: high-load days every 7 days, the marker's deviation on morning k from `dev`. */
function fakeRun(dev: (event: number, k: number, i: number) => number, nEvents: number) {
  const events = Array.from({ length: nEvents }, (_, i) => 1000 + 7 * i);
  const ev = eventEvaluator(events, (_, k, i) => dev(events[i], k, i));
  const days: DayLoad[] = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band: 'high', pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
  const evals = [{ id: 'night_hr', tier: 'dependable', swc: 1.3, halfLifeUsed: 1e9 }];
  const gaps = recoveryGaps(ev as never, evals as never, (id) => ({ id, kind: 'nightly', dir: 1 }) as never, days, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c);
  return gaps.find((g) => g.key === 'high·run')!;
}
// deterministic noise in [-1, 1]
const noise = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
};

describe('R2: recovery days', () => {
  it('a response that is not detected (and not shown back in range) keeps the default, never fewer days', () => {
    // 10 events, a small real rise and a lot of noise: nothing is "raised", nothing is "back"
    const g = fakeRun((_, k, i) => (k === 1 ? 0.6 : 0.2) + 3 * noise(i, k), 10);
    expect(g.measured).toBe(false);
    expect(g.personal).toBe(0);
    expect(g.easyDays).toBeGreaterThanOrEqual(c.recovery.defaultEasyDays.high);
    expect(g.source).toBe('research default');
  });
  it('a marker raised for 2 mornings and back on the third gives 2+ easy days', () => {
    const g = fakeRun((_, k, i) => (k === 1 ? 4 : k === 2 ? 3 : 0) + 0.5 * noise(i, k), 30);
    expect(g.personal).toBe(2);
    expect(g.measured).toBe(true);
    expect(g.easyDays).toBeGreaterThanOrEqual(2);
  });
  it('a marker raised for 2 mornings whose end is not shown gives at least 2 days', () => {
    const g = fakeRun((_, k, i) => (k === 1 ? 4 : k === 2 ? 3 : 0.8) + 3 * noise(i, k + 3), 12);
    expect(g.personal).toBeGreaterThanOrEqual(2);
    expect(g.easyDays).toBeGreaterThanOrEqual(2);
  });
  it('the morning states: raised, back (an equivalence test), unclear, too few', () => {
    expect(morningState(2, 0.3, 20, 1.3, c)).toBe('raised');
    expect(morningState(0.1, 0.3, 20, 1.3, c)).toBe('back');
    expect(morningState(1.0, 0.3, 20, 1.3, c)).toBe('unclear'); // a real rise below the SWC
    expect(morningState(0.1, 0.9, 20, 1.3, c)).toBe('unclear'); // too uncertain to call it back
    expect(morningState(3, 0.3, 4, 1.3, c)).toBe('too-few');
  });
  it('end to end: sleeping heart rate raised on 2 nights after hard runs gives 2+ easy days', async () => {
    const bytes = new TextEncoder().encode(synthExport({ days: 400, hrBump: [5, 3], respBump: 0, seed: 7 }));
    async function* chunks() {
      yield bytes;
    }
    const a = analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
    for (const key of ['high·run', 'very-high·run']) {
      const g = a.recoveryGaps.find((x) => x.key === key);
      if (!g) continue;
      expect(g.easyDays, key).toBeGreaterThanOrEqual(2);
    }
    expect(a.recoveryGaps.find((x) => x.key === 'high·run')!.personal).toBeGreaterThanOrEqual(2);
  });
});
