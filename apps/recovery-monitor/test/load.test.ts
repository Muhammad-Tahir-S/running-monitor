// Continuous load: sex-specific TRIMP, sRPE on the TRIMP scale, personal load bands, fitness and fatigue.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { trimpRateWith, trainingLoad } from '../src/engine/sessions';
import { dayLoads, ewma, sessionFactor, sessionLoads } from '../src/engine/load';
import { walkIsTraining } from '../src/engine/taxonomy';
import type { Session } from '../src/engine/types';

const part = (type: string, min: number, effort = NaN, trimp = NaN) => ({ type, min, km: NaN, hrAvg: NaN, hrMax: NaN, movingKmh: NaN, fastMin: 0, effort, trimp, hrHist: [] });
const ses = (id: number, day: number, group: string, parts: ReturnType<typeof part>[], hrMode: Session['hrMode'] = 'dense', cls = 'easy') =>
  ({ id, day, group, parts, hrMode, cls, trimp: parts.reduce((x, p) => x + (Number.isFinite(p.trimp) ? p.trimp : 0), 0), effort: NaN }) as unknown as Session;

describe('TRIMP coefficients', () => {
  it('uses the female and male Banister coefficients, and a neutral one in between', () => {
    const x = (170 - 55) / (190 - 55);
    const f = trimpRateWith(170, 55, 190, c.trimp.female), m = trimpRateWith(170, 55, 190, c.trimp.male), u = trimpRateWith(170, 55, 190, c.trimp.unknown);
    expect(f / m).toBeCloseTo((0.86 * Math.exp(1.67 * x)) / (0.64 * Math.exp(1.92 * x)), 10);
    expect(u).toBeGreaterThan(Math.min(f, m));
    expect(u).toBeLessThan(Math.max(f, m));
  });
});

describe('the TRIMP-per-sRPE factor', () => {
  const rated = (n: number) => Array.from({ length: n }, (_, i) => ({ day: 100 + i, ratio: 0.25 }));
  it('is the median over recent rated endurance sessions', () => {
    const f = sessionFactor(rated(12), 120, c);
    expect(f.value).toBe(0.25);
    expect(['high', 'medium']).toContain(f.confidence);
  });
  it('falls back to the whole export, then to the default', () => {
    expect(sessionFactor(rated(5), 120, c)).toMatchObject({ value: 0.25, confidence: 'low' });
    expect(sessionFactor([], 120, c)).toMatchObject({ value: 0.2, confidence: 'default' });
  });
});

describe('session load', () => {
  // twelve rated runs with TRIMP 0.25 × sRPE, then the sessions under test
  const runs = Array.from({ length: 12 }, (_, i) => ses(i, 100 + i, 'run', [part('Running', 40, 5, 50)]));
  it('converts strength effort × minutes to the TRIMP scale, with effort 5 when unrated', () => {
    const lift = ses(20, 130, 'strength', [part('TraditionalStrengthTraining', 60, 8, 10)]);
    const unrated = ses(21, 131, 'strength', [part('TraditionalStrengthTraining', 60, NaN, 10)]);
    sessionLoads([...runs, lift, unrated], c);
    expect(lift.load).toMatchObject({ load: 120, basis: 'srpe', effortAssumed: false });
    expect(unrated.load!.load).toBeCloseTo(75, 10);
    expect(unrated.load!.effortAssumed).toBe(true);
    expect(trainingLoad(lift)).toBe(120);
  });
  it('takes the larger of TRIMP and sRPE for rated HIIT', () => {
    const hiit = ses(22, 132, 'intervals', [part('HighIntensityIntervalTraining', 30, 7, 40)]);
    sessionLoads([...runs, hiit], c);
    expect(hiit.load!.load).toBeCloseTo(52.5, 10);
    expect(hiit.load!.basis).toBe('max(trimp,srpe)');
  });
  it('counts walks in the totals, and as training only with 20+ moderate minutes', () => {
    expect(walkIsTraining({ moderate: 25, hard: 0 }, c)).toBe(true);
    expect(walkIsTraining({ moderate: 10, hard: 0 }, c)).toBe(false);
    const walk = ses(23, 133, 'walk', [part('Walking', 60, NaN, 12)], 'dense', 'other');
    sessionLoads([walk], c);
    expect(trainingLoad(walk)).toBe(12);
  });
});

describe('personal load bands', () => {
  const prior = Array.from({ length: 30 }, (_, i) => ses(i, 1000 + i, 'run', [part('Running', 30, NaN, i + 1)]));
  for (const s of prior) s.load = { trimp: s.trimp, srpe: NaN, effortUsed: NaN, effortAssumed: false, factor: { value: 0.2, source: '', detail: '', window: '', n: 0, confidence: 'default' }, load: s.trimp, basis: 'trimp' };
  const bandFor = (load: number) => {
    const today = ses(99, 1030, 'run', [part('Running', 30, NaN, load)]);
    today.load = { ...prior[0].load!, load, trimp: load };
    return dayLoads([...prior, ...(load > 0 ? [today] : [])], 1030, 1030, () => true, c)[0];
  };
  it('places today among your own training days', () => {
    const h = bandFor(25);
    expect(h.band).toBe('high');
    expect(h.pct).toBeCloseTo(25 / 30, 6);
    expect(bandFor(29).band).toBe('very-high');
    expect(bandFor(5).band).toBe('low');
    expect(bandFor(0).band).toBe('rest');
  });
});

describe('fitness and fatigue', () => {
  it('settles at a constant load', () => {
    const f = ewma(new Array(300).fill(100), c.load.fitnessTau);
    expect(Math.abs(f[f.length - 1] - 100) / 100).toBeLessThan(0.01);
  });
});
