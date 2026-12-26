// Round 6 review (I1): the recovery margin comes from the regression's own residual SD, so training more often cannot
// widen it; and the real pipeline (raw values through MarkerEvaluator's baseline, the noise SWC and the walking-HR code)
// never reports fewer days than the planted response with "your data".
import { describe, expect, it } from 'vitest';
import { simulateReal, SCHEDULES_REAL, TRUTHS_REAL, trueDays } from './recsim';

const TRUE_MARGIN = 0.5; // 0.5 × the planted noise SD of 1

describe('round 6 I1: the recovery margin and the production path', () => {
  it("reviewer repro: high [1.5, 1.2, 0.7, 0] at 6 days a week is 3 days, never 2 from 'your data' (the inflated margin called morning 3 back)", () => {
    // these seeds gave 'your data' 2 (or a 2-day default) with the noise SWC as the margin
    for (const [seed, walk] of [[31676, true], [39595, false], [95028, false]] as const) {
      const { gaps } = simulateReal({ template: SCHEDULES_REAL['6/wk'], weeks: 104, truth: TRUTHS_REAL.review, seed, walk, halfLife: 1e9 });
      const high = gaps.find((g) => g.band === 'high')!;
      expect(high.easyDays).toBeGreaterThanOrEqual(3);
    }
  });
  it('the margin does not grow with training: within 15% of the null margin at 6 days a week with big responses', () => {
    const marg = (tn: string, sched: keyof typeof SCHEDULES_REAL) => {
      const xs: number[] = [];
      for (const seed of [11, 22, 33]) xs.push(...Object.values(simulateReal({ template: SCHEDULES_REAL[sched], weeks: 104, truth: TRUTHS_REAL[tn], seed, walk: false }).margins));
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    const nul = marg('null', '3/wk'), big = marg('big', '6/wk');
    expect(big / nul).toBeLessThan(1.15);
    expect(nul).toBeGreaterThan(0.45);
    expect(nul).toBeLessThan(0.6);
  }, 120000);
  it('3, 4 and 6 days a week, planted responses and nulls, with and without walking HR, AR 0 and 0.5: never fewer days than the truth from your data', () => {
    const bad: string[] = [];
    let yours = 0;
    for (const [sn, tpl] of Object.entries(SCHEDULES_REAL))
      for (const [tn, truth] of Object.entries(TRUTHS_REAL))
        for (const ar of [0, 0.5])
          for (const seed of ar ? [5, 6] : [1, 2, 3, 4])
            for (const walk of [false, true]) {
              const { gaps } = simulateReal({ template: tpl, weeks: 104, truth, seed: seed * 7919, walk, ar });
              for (const g of gaps) {
                const td = trueDays(truth[g.band], TRUE_MARGIN);
                if (g.source === 'your data') yours++;
                if ((g.source === 'your data' || g.source === 'blend') && g.easyDays < td) bad.push(`${sn} ${tn} ar${ar} seed${seed} walk=${walk} ${g.band}: ${g.easyDays} < ${td}`);
              }
            }
    expect(bad).toEqual([]);
    expect(yours).toBeGreaterThan(50); // the test is not passing by never measuring
  }, 300000);
});

import { defaultConfig } from '../src/engine/config';
import { recoveryGaps } from '../src/engine/recovery';
import { eventEvaluator } from './recsim';

const cN = { ...defaultConfig, recovery: { ...defaultConfig.recovery, marginFrom: 'noise' as const } };
const noise = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
};
function gap(events: number[], dev: (k: number, i: number) => number, breakDay = -Infinity) {
  const ev = eventEvaluator(events, (_id, k, i) => dev(k, i));
  const days = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band: 'high', pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
  return recoveryGaps(ev as never, [{ id: 'night_hr', tier: 'dependable', swc: 1.3, halfLifeUsed: 1e9 }] as never, (id) => ({ id, label: 'Sleeping HR', kind: 'nightly', dir: 1 }) as never, days as never, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', breakDay, 2000, cN).find((x) => x.key === 'high·run')!;
}

describe('round 6 M1, M3: labels that say how much of the result is yours', () => {
  it('M1: a measured 0 from 12 events is a blend that stays at the default, not "your data" 1 day', () => {
    const g = gap(Array.from({ length: 12 }, (_, i) => 1000 + 7 * i), (k, i) => 0.1 * noise(i, k));
    expect(g.measured).toBe(true);
    expect(g.nEff).toBeLessThan(defaultConfig.recovery.yoursMinNEff);
    expect(g.source).toBe('blend');
    expect(g.easyDays).toBe(defaultConfig.recovery.defaultEasyDays.high);
  });
  it('M1: from an effective n of 30 the data outweighs the prior: "your data", and a measured 0 may shorten', () => {
    const g = gap(Array.from({ length: 45 }, (_, i) => 1000 + 7 * i), (k, i) => 0.1 * noise(i, k));
    expect(g.measured).toBe(true);
    expect(g.nEff).toBeGreaterThanOrEqual(defaultConfig.recovery.yoursMinNEff);
    expect(g.source).toBe('your data');
    expect(g.easyDays).toBe(1);
  });
  it('M1: a blend still lengthens recovery when the mornings say so', () => {
    const g = gap(Array.from({ length: 12 }, (_, i) => 1000 + 7 * i), (k, i) => (k <= 3 ? 4 : 0) + 0.1 * noise(i, k));
    expect(g.source).toBe('blend');
    expect(g.easyDays).toBe(3);
  });
  it('M3: the estimate from before a break is labelled pre-break, not research default', () => {
    const pre = Array.from({ length: 30 }, (_, i) => 1000 + 7 * i);
    const post = [1300, 1307, 1314];
    const g = gap([...pre, ...post], (k, i) => (k <= 3 ? 4 : 0) + 0.1 * noise(i, k), 1290);
    expect(g.prior).toBe('pre-break');
    expect(g.source).toBe('pre-break');
    expect(g.easyDays).toBe(3);
    expect(g.detail).toMatch(/pre-break estimate 3/);
  });
});
