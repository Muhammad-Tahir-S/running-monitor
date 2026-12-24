import { describe, expect, it } from 'vitest';
import { bestWindow, detectRunWalk, fastestOver, fit } from '../src/engine/performance';
import { defaultConfig } from '../src/engine/config';
import type { RawWorkout, WorkoutStep } from '../src/engine/types';

const step = (t: number, min: number, kmh: number, hr: number, hrMin = hr - 10): WorkoutStep => ({ t, t2: t + min * 60, durationMin: min, distKm: (kmh * min) / 60, hrAvg: hr, hrMin, speedKmh: kmh, powerW: NaN });
const workout = (steps: WorkoutStep[]): RawWorkout => ({
  id: 1, type: 'Running', src: 0, t: steps[0].t, t2: steps[steps.length - 1].t2, off: 0, durationMin: (steps[steps.length - 1].t2 - steps[0].t) / 60,
  hrAvg: NaN, hrMin: NaN, hrMax: NaN, distKm: NaN, tempC: NaN, humidity: NaN, indoor: NaN, tz: null, route: null,
  kcal: NaN, elevM: NaN, powerW: NaN, speedKmh: NaN, gctMs: NaN, voCm: NaN, strideM: NaN, steps,
});

describe('run–walk detection', () => {
  it('finds a 4–1 pattern from the watch steps, whatever the durations', () => {
    const steps: WorkoutStep[] = [];
    let t = 0;
    for (let i = 0; i < 5; i++) {
      steps.push(step(t, 4, 8, 145));
      t += 240;
      steps.push(step(t, 1, 5, 125, 112));
      t += 60;
    }
    const rw = detectRunWalk(workout(steps), defaultConfig)!;
    expect(rw.kind).toBe('4–1');
    expect(rw.pairs).toBe(5);
    expect(rw.hrDrop).toBeCloseTo(33, 5);
    expect(rw.runPaceSecKm).toBeCloseTo(450, 5);
  });
  it('ignores a steady run split into laps', () => {
    const steps = [0, 1, 2, 3, 4, 5].map((i) => step(i * 300, 5, 9, 140));
    expect(detectRunWalk(workout(steps), defaultConfig)).toBeNull();
  });
});

describe('efforts and windows', () => {
  it('times the fastest 400 m inside a run, with the partial last second', () => {
    const v = new Float64Array(300).fill(10); // 10 km/h
    for (let i = 100; i < 200; i++) v[i] = 18; // 100 s at 18 km/h = 500 m
    expect(fastestOver(v, 400, 8)).toBeCloseTo(80, 5);
  });
  it('does not let a record span a walk', () => {
    const v = new Float64Array(200).fill(15);
    for (let i = 95; i < 105; i++) v[i] = 5; // a walk in the middle
    expect(fastestOver(v, 400, 8)).toBe(Infinity); // 95 s at 15 km/h is only 396 m
  });
  it('counts stops as zero speed in a time window', () => {
    const v = new Float64Array(120).fill(12);
    for (let i = 0; i < 30; i++) v[i] = NaN;
    expect(bestWindow(v, 60, true)).toBeCloseTo(12, 5);
    expect(bestWindow(v, 120, true, 0.5)).toBeCloseTo(9, 5);
  });
});

describe('fatigue curve', () => {
  it('recovers a known exponent', () => {
    const pts: [number, number][] = [1, 5, 10, 20, 60].map((m) => [m, 10 * (m / 60) ** -0.1]);
    const f = fit(pts)!;
    expect(f.index).toBeCloseTo(-0.1, 6);
    expect(f.hourValue).toBeCloseTo(10, 6);
    expect(f.fadePct).toBeCloseTo((1 - 2 ** -0.1) * 100, 6);
  });
});

describe('run–walk from detected bouts', async () => {
  const { runWalkFromBouts } = await import('../src/engine/performance');
  const { detectStructure } = await import('../src/engine/structure');
  const { rollingMedian } = await import('../src/engine/runseries');
  it('fills the run–walk card from the structure, so it works without watch steps', () => {
    const v: number[] = [], h: number[] = [];
    for (let k = 0; k < 8; k++) {
      for (let i = 0; i < 240; i++) (v.push(8), h.push(145));
      for (let i = 0; i < 60; i++) (v.push(5), h.push(125 - Math.min(13, i / 3)));
    }
    const L = v.length, sp = Float64Array.from(v);
    const rs = { workoutId: 1, t0: 0, L, speed: sp, speedSource: 'samples' as const, hr: Float64Array.from(h), hrDense: true, power: new Float64Array(L).fill(NaN), smooth: rollingMedian(sp, 15, 5) };
    const st = detectStructure(rs, workout([step(0, L / 60, 7.4, 141)]), 6.5, (b) => b.hr < 152, defaultConfig);
    expect(st.family).toBe('run-walk');
    expect(st.pattern).toBe('run-walk 4:1');
    const rw = runWalkFromBouts(st, 0.5)!;
    expect(rw.kind).toBe('4–1');
    expect(rw.runPaceSecKm).toBeCloseTo(450, 0);
    expect(rw.hrDrop).toBeGreaterThan(30);
  });
});

describe('round 3: the partial second of a record window', () => {
  it('does not subtract a whole stretch when the window ends in a near-stop', () => {
    const v = new Float64Array(60).fill(15.5);
    v[25] = 1.2; // a near-stop right after 25 s at 15.5 km/h (≈ 107.6 m)
    for (let i = 26; i < 60; i++) v[i] = 1.2;
    expect(fastestOver(v, 100, 1)).toBeGreaterThan(100 / (15.5 / 3.6) - 0.01); // ≈ 23.2 s, not 11.5
  });
});
