// Round 5 review (C1, I1, minor): recovery days from a distributed-lag regression over all days, so people who train
// on most days get personal estimates; honest labels; the raised span is a floor in every branch.
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/engine/config';
// these tests give each marker's margin directly (stand-in evaluators with noise-free days), so the margin is the
// given SWC, not the regression's residual SD (round 6, I1; recovery6.test.ts covers that)
const c = { ...defaultConfig, recovery: { ...defaultConfig.recovery, marginFrom: 'noise' as const } };
import { recoveryGaps } from '../src/engine/recovery';
import { eventEvaluator, REVIEW_TRUTH, SCHEDULES, simulate, trueDays } from './recsim';

const LONG = { high: [1.2, 1.0, 0.8, 0], mid: [0.8, 0.7, 0, 0], 'very-high': [1.5, 1.2, 1.0, 0.2] };

describe('round 5: recovery days from a distributed-lag regression', () => {
  for (const [name, tpl] of Object.entries(SCHEDULES)) {
    const weeks = name === '3/wk' ? 104 : 52;
    it(`C1 ${name}: personal estimates appear and recover the planted response length`, () => {
      let measured = 0, rows = 0;
      for (const seed of [101, 202, 303])
        for (const truth of [REVIEW_TRUTH, LONG]) {
          for (const g of simulate({ template: tpl, weeks, truth, seed })) {
            rows++;
            if (!g.measured) continue;
            measured++;
            // a measured row recovers the true length, and is labelled your data
            expect(g.personal, `${name} ${g.band}`).toBe(trueDays(truth[g.band], 0.5));
            expect(g.source).toBe('your data');
          }
        }
      // the review found 0 of 30 rows measured; personal estimates now appear at every schedule (rates in the notes)
      expect(measured, name).toBeGreaterThanOrEqual(3);
    });
    it(`C1 ${name}: with no planted response, fewer days than the default only with proven equivalence`, () => {
      let shorter = 0;
      for (const seed of [101, 202, 303, 404])
        for (const g of simulate({ template: tpl, weeks, truth: {}, seed })) {
          if (g.easyDays < g.defaultDays) {
            shorter++;
            expect(g.measured).toBe(true);
            expect(g.mornings!.filter((m) => m.state !== 'back').every((m) => m.state === 'raised')).toBe(true);
          }
          if (!g.measured) expect(g.easyDays).toBeGreaterThanOrEqual(g.defaultDays);
        }
      expect(shorter).toBeGreaterThan(0);
    });
  }
  it('C1: a week that repeats exactly cannot separate one day from the next: defaults, and the detail says why', () => {
    const g = simulate({ template: SCHEDULES['6/wk'], weeks: 52, truth: REVIEW_TRUTH, seed: 101, shuffle: false });
    for (const x of g) {
      expect(x.measured).toBe(false);
      expect(x.easyDays).toBe(x.defaultDays);
      expect(x.source).toBe('research default');
      expect(x.detail).toMatch(/repeat too regularly/);
    }
  });
  it('C1: never "blend" and never "your data" for an unmeasured row', () => {
    for (const truth of [REVIEW_TRUTH, LONG, {}])
      for (const g of simulate({ template: SCHEDULES['4/wk'], weeks: 52, truth, seed: 7 })) {
        expect(g.source).not.toBe('blend');
        if (!g.measured) expect(g.source).not.toBe('your data');
        if (g.source === 'at least') expect(g.easyDays).toBeGreaterThan(g.defaultDays);
      }
  });
  it('I1: a daily marker with day 1 mostly empty and days 2–3 raised gives 3 days, consistently (review sim2)', () => {
    const events = Array.from({ length: 30 }, (_, i) => 1000 + 7 * i);
    const ev = eventEvaluator(events, (_, k, i) => (k === 1 ? (i < 3 ? 0 : NaN) : k === 2 || k === 3 ? 5 + ((i * 7) % 5) * 0.2 : 0.01 * ((i % 3) - 1)));
    const days = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band: 'mid', pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
    const g = recoveryGaps(ev as never, [{ id: 'walking_hr', tier: 'dependable', swc: 1, halfLifeUsed: 1e9 }] as never, (id) => ({ id, label: 'Walking HR', kind: 'daily', dir: 1 }) as never, days as never, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c).find((x) => x.key === 'mid·run')!;
    expect(g.personal).toBe(3);
    expect(g.easyDays).toBeGreaterThanOrEqual(3);
    if (g.measured) expect(g.detail).not.toMatch(/too few/);
    else expect(g.source).toBe('at least');
  });
  it('I1: whatever the branch, never fewer days than the mornings shown raised', () => {
    for (const seed of [1, 2, 3, 4, 5])
      for (const g of simulate({ template: SCHEDULES['4/wk'], weeks: 30, truth: LONG, seed })) expect(g.easyDays).toBeGreaterThanOrEqual(Math.min(c.recovery.maxEasyDays, g.personal ?? 0));
  });
  it('minor: the detail names the marker and the morning that blocks a measured result', () => {
    const events = Array.from({ length: 30 }, (_, i) => 1000 + 7 * i);
    const ev = eventEvaluator(events, (id, k, i) => (id === 'night_hr' ? (k === 1 ? 4 : 0) + 0.3 * Math.sin(i * 7 + k) : k === 3 ? 0.4 + 2 * Math.sin(i * 3.1) : 0.01 * Math.sin(i + k)));
    const days = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band: 'high', pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
    const labels: Record<string, string> = { night_hr: 'Sleeping HR', night_resp: 'Breathing rate' };
    const g = recoveryGaps(ev as never, [{ id: 'night_hr', tier: 'dependable', swc: 1.3, halfLifeUsed: 1e9 }, { id: 'night_resp', tier: 'dependable', swc: 0.3, halfLifeUsed: 1e9 }] as never, (id) => ({ id, label: labels[id], kind: 'nightly', dir: 1 }) as never, days as never, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c).find((x) => x.key === 'high·run')!;
    expect(g.measured).toBe(false);
    expect(g.detail).toMatch(/Breathing rate \w+ on morning 3/);
  });
});
