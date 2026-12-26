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
