// Round 4 review (C1, C2, I1, I2, I3, M1): a measured return to range needs every later morning shown back; a marker
// still raised at kMax is not measured; never fewer easy days than the mornings shown raised; t-based bounds.
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/engine/config';
// these tests give each marker's margin directly (stand-in evaluators with noise-free days), so the margin is the
// given SWC, not the regression's residual SD (round 6, I1; recovery6.test.ts covers that)
const c = { ...defaultConfig, recovery: { ...defaultConfig.recovery, marginFrom: 'noise' as const } };
import { morningState, recoveryGaps } from '../src/engine/recovery';
import { tInv } from '../src/engine/stats';
import type { DayLoad } from '../src/engine/load';
import { eventEvaluator } from './recsim';

const noise = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
};
type Mk = { id: string; swc: number; dev: (k: number, i: number) => number };
function run(markers: Mk[], nEvents: number, band: 'mid' | 'high' | 'very-high' = 'high') {
  const events = Array.from({ length: nEvents }, (_, i) => 1000 + 7 * i);
  const bandM = new Map(events.map((d) => [d, band]));
  void bandM;
  const byId = new Map(markers.map((m) => [m.id, m]));
  const ev = eventEvaluator(events, (id, k, i) => byId.get(id)!.dev(k, i));
  const days: DayLoad[] = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band, pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
  const evals = markers.map((m) => ({ id: m.id, tier: 'dependable', swc: m.swc, halfLifeUsed: 1e9 }));
  const gaps = recoveryGaps(ev as never, evals as never, (id) => ({ id, kind: 'nightly', dir: 1 }) as never, days, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c);
  return gaps.find((x) => x.key === `${band}·run`)!;
}

describe('round 4: recovery days', () => {
  it('C1: back on morning 1 but morning 2 too few or unclear is not measured; the default stands', () => {
    // review case C: morning 2 has a large rise on 4 events only
    const g = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => (k === 2 ? (i < 4 ? 6 : NaN) : 0.3 * noise(i, k)) }], 30);
    expect(g.measured).toBe(false);
    expect(g.easyDays).toBe(c.recovery.defaultEasyDays.high);
    expect(g.source).toBe('research default');
    expect(g.detail).toMatch(/morning 2/);
  });
  it('C1: a delayed rise on night 2 after hard days with mid days after them keeps the default (realistic)', () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const events = Array.from({ length: 60 }, (_, i) => 1000 + 3 * i);
    const band = new Map<number, string>(events.map((d) => [d, 'high']));
    events.forEach((d, i) => {
      if (i % 10 !== 0) band.set(d + 1, 'mid');
    });
    const truth = [0, 0.4, 3.0, 1.5, 0];
    // each day: noise plus the planted response to every high-load day of the previous 4 days
    const val = new Map<number, number>();
    for (let d = 1000; d <= 1000 + 3 * 60 + 5; d++) {
      let v = 3 * gauss();
      for (let k = 1; k <= 4; k++) if (band.get(d - k) === 'high') v += truth[k];
      val.set(d, v);
    }
    const ev = { devDay: (t: number) => val.get(t) ?? NaN, ctx: { excluded: new Set<number>(), firstDay: 1000 } };
    const days = [...band].map(([d, b]) => ({ day: d, load: 100, countedLoad: 100, band: b, pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
    const g = recoveryGaps(ev as never, [{ id: 'night_hr', tier: 'dependable', swc: 1.5, halfLifeUsed: 1e9 }] as never, (id) => ({ id, kind: 'nightly', dir: 1 }) as never, days as never, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c).find((x) => x.key === 'high·run')!;
    expect(g.measured).toBe(false);
    expect(g.easyDays).toBeGreaterThanOrEqual(2);
  });
  it('C1: no rise at all and every morning to kMax back is measured, from the weakest morning', () => {
    const g = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => 0.3 * noise(i, k) }], 30);
    expect(g.measured).toBe(true);
    expect(g.personal).toBe(0);
    expect(g.easyDays).toBeGreaterThanOrEqual(c.recovery.minEasyDays);
  });
  it('C2: raised on every morning to kMax is not measured: at least kMax days, never "back in range"', () => {
    const g = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => 4 + 0.5 * noise(i, k) }], 10);
    expect(g.measured).toBe(false);
    expect(g.personal).toBe(c.evaluation.kMax);
    expect(g.easyDays).toBe(Math.min(c.recovery.maxEasyDays, c.evaluation.kMax));
    expect(g.detail).not.toMatch(/^Back/);
    expect(g.detail).toMatch(new RegExp(`night_hr still raised on morning ${c.evaluation.kMax}`)); // round 5: names the marker
  });
  it('I1: raised 3 mornings and back on the 4th never gives fewer than 3 days (more evidence, never fewer days)', () => {
    const b = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => (k <= 3 ? 4 : 0) + 0.5 * noise(i, k) }], 8, 'mid');
    const b2 = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => (k <= 3 ? 4 : 1.0) + 3 * noise(i, k) * (k === 4 ? 1 : 0.17) }], 8, 'mid');
    expect(b.measured).toBe(true);
    expect(b.easyDays).toBeGreaterThanOrEqual(3);
    expect(b2.easyDays).toBeGreaterThanOrEqual(3);
    expect(b.easyDays).toBeGreaterThanOrEqual(b2.easyDays);
  });
  it('I2: another dependable marker unclear with a large mean keeps the result not measured', () => {
    const g = run([
      { id: 'night_hr', swc: 1.3, dev: (k, i) => (k === 1 ? 4 : 0) + 0.5 * noise(i, k) },
      { id: 'night_lnrmssd', swc: 0.05, dev: (k, i) => (k >= 2 && k <= 3 ? 0.2 + 1.5 * noise(i, k + 5) : 0.01 * noise(i, k)) },
    ], 30);
    expect(g.measured).toBe(false);
    expect(g.easyDays).toBeGreaterThanOrEqual(c.recovery.defaultEasyDays.high);
  });
  it('M1: when the raised mornings set the value the detail names them, not the default', () => {
    const g = run([{ id: 'night_hr', swc: 1.3, dev: (k, i) => (k <= 2 ? 4 + 0.5 * noise(i, k) : i >= 5 ? NaN : 0) }], 12, 'mid');
    expect(g.easyDays).toBe(2);
    expect(g.detail).toMatch(/Raised for 2 mornings/);
    expect(g.detail).not.toMatch(/default 1/);
    expect(g.source).toBe('at least'); // round 5: never "blend" when not measured
  });
  it('I3: the back bound is t-based with the small-sample variance (n = 8 is unclear, not back)', () => {
    const xs = [0.9, -0.6, 1.4, -0.2, 0.3, 1.1, -0.9, 0.6];
    const n = xs.length, m = xs.reduce((a, b) => a + b, 0) / n;
    const se = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1)) / Math.sqrt(n);
    expect(tInv(0.95, 7)).toBeCloseTo(1.895, 3);
    expect(tInv(0.975, 1e6)).toBeCloseTo(1.96, 2);
    expect(morningState(m, se, 8, 0.8, c)).toBe('unclear');
    // the same events through the estimator
    const g = run([{ id: 'night_hr', swc: 0.8, dev: (k, i) => (k === 1 ? xs[i] : 0) }], 8);
    expect(g.mornings!.find((x) => x.k === 1)!.state).toBe('unclear');
  });
  it('I3: a marker with no bad direction is never used', () => {
    const events = [1000, 1007, 1014];
    const ev = { devDay: () => 0, ctx: { excluded: new Set<number>() } };
    const days = events.map((d) => ({ day: d, load: 100, countedLoad: 100, band: 'high', pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
    const g = recoveryGaps(ev as never, [{ id: 'x', tier: 'dependable', swc: 1, halfLifeUsed: 1e9 }] as never, (id) => ({ id, kind: 'nightly', dir: 0 }) as never, days as never, new Map(events.map((d) => [d, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, 2000, c).find((x) => x.key === 'high·run')!;
    expect(g.personal).toBeNull();
  });
});
