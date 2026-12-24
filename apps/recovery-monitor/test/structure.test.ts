// Structure detection and the personal walk/run split, on hand-built per-second series (no XML).
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { detectStructure, type Bout } from '../src/engine/structure';
import { rollingMedian, type RunSeries } from '../src/engine/runseries';
import { splitFromSpeeds } from '../src/engine/anchors';
import { rng } from '../src/engine/stats';
import type { RawWorkout, WorkoutStep } from '../src/engine/types';

const r = rng(42);
const noise = (sd: number) => (r() + r() + r() - 1.5) * sd * 2; // roughly normal, seeded

function series(speed: number[] | null, hr: number[]): RunSeries {
  const L = hr.length;
  const sp = speed ? Float64Array.from(speed) : new Float64Array(0);
  return { workoutId: 1, t0: 0, L, speed: sp, speedSource: speed ? 'samples' : 'none', hr: Float64Array.from(hr), hrDense: true, power: new Float64Array(L).fill(NaN), smooth: speed ? rollingMedian(sp, c.structure.smoothSec, c.structure.smoothMinValues) : new Float64Array(0) };
}
const workout = (L: number, steps: WorkoutStep[] = []): RawWorkout => ({
  id: 1, type: 'Running', src: 0, t: 0, t2: L, off: 0, durationMin: L / 60, hrAvg: NaN, hrMin: NaN, hrMax: NaN, distKm: NaN, tempC: NaN, humidity: NaN, indoor: NaN, tz: null, route: null,
  kcal: NaN, elevM: NaN, powerW: NaN, speedKmh: NaN, gctMs: NaN, voCm: NaN, strideM: NaN, steps,
});
/** pieces of [seconds, km/h, bpm] */
function build(pieces: [number, number, number][], sd = 0.1) {
  const v: number[] = [], h: number[] = [];
  for (const [sec, kmh, bpm] of pieces)
    for (let i = 0; i < sec; i++) {
      v.push(Math.max(0, kmh + noise(sd)));
      h.push(bpm + noise(1));
    }
  return { v, h };
}
const runWalk = (run: number, walk: number, total: number) => {
  const p: [number, number, number][] = [];
  while (p.reduce((s, x) => s + x[0], 0) < total * 60) p.push([run * 60, 9, 140], [walk * 60, 4.2, 120]);
  return p;
};
const easyBelow = (hrMax: number) => (b: Bout) => b.hr < 0.8 * hrMax;
const detect = (pieces: [number, number, number][], split = 6.5, steps: WorkoutStep[] = [], hrMax = 190) => {
  const { v, h } = build(pieces);
  return detectStructure(series(v, h), workout(v.length, steps), split, easyBelow(hrMax), c);
};

describe('structure detection', () => {
  it('finds a 4:1 run–walk', () => {
    const s = detect(runWalk(4, 1, 40));
    expect(s.family).toBe('run-walk');
    expect(s.pattern).toBe('run-walk 4:1');
    expect(Math.abs(s.reps - 8)).toBeLessThanOrEqual(1);
    expect(s.source).toBe('speed');
  });
  it('tells 9:1 and 12:1 apart', () => {
    expect(detect(runWalk(9, 1, 60)).pattern).toBe('run-walk 9:1');
    expect(detect(runWalk(12, 1, 60)).pattern).toBe('run-walk 12:1');
  });
  it('rounds to the nearest half minute', () => {
    const p: [number, number, number][] = [];
    const lens = [4.4, 4.6, 4.5, 4.4, 4.6, 4.5, 4.5];
    for (const m of lens) p.push([Math.round(m * 60), 9, 140], [60, 4.2, 120]);
    expect(detect(p).pattern).toBe('run-walk 4.5:1');
  });
  it('calls fast reps with walking recoveries intervals, not run–walk', () => {
    const p: [number, number, number][] = [];
    for (let i = 0; i < 4; i++) {
      p.push([240, 11, 172]);
      if (i < 3) p.push([180, 4.5, 130]);
    }
    const s = detect(p);
    expect(s.family).toBe('intervals');
    expect(s.pattern).toBe('intervals medium');
    expect(s.recKind).toBe('walk');
  });
  it('finds a steady run', () => {
    const s = detect([[35 * 60, 9, 140]], 6.5);
    expect(s.family).toBe('steady');
    expect(s.cv30).toBeLessThan(0.1);
  });
  it('finds a progressive run', () => {
    const v: number[] = [], h: number[] = [];
    for (let i = 0; i < 40 * 60; i++) {
      v.push(8 + (2.5 * i) / 2400 + noise(0.1));
      h.push(135 + (10 * i) / 2400);
    }
    const s = detectStructure(series(v, h), workout(v.length), 6.5, easyBelow(190), c);
    expect(s.family).toBe('progressive');
    expect(s.trendPct).toBeGreaterThan(10);
  });
  it('calls alternating speeds with no walking variable', () => {
    const p: [number, number, number][] = [];
    let fast = false;
    while (p.reduce((s, x) => s + x[0], 0) < 35 * 60) {
      p.push([30 + Math.floor(r() * 61), fast ? 11 : 8, 150]);
      fast = !fast;
    }
    expect(detect(p).family).toBe('variable');
  });
  it('says unknown with no speed and no steps', () => {
    const s = detectStructure(series(null, new Array(1800).fill(140)), workout(1800), 6.5, easyBelow(190), c);
    expect(s.family).toBe('unknown');
  });
  it('uses the watch steps when speed is missing', () => {
    const steps: WorkoutStep[] = [];
    let t = 0;
    for (let i = 0; i < 6; i++) {
      steps.push({ t, t2: t + 240, durationMin: 4, distKm: NaN, hrAvg: 140, hrMin: 130, speedKmh: NaN, powerW: NaN });
      t += 240;
      steps.push({ t, t2: t + 60, durationMin: 1, distKm: NaN, hrAvg: 120, hrMin: 112, speedKmh: NaN, powerW: NaN });
      t += 60;
    }
    const s = detectStructure(series(null, new Array(t).fill(135)), workout(t, steps), 6.5, easyBelow(190), c);
    expect(s.family).toBe('run-walk');
    expect(s.pattern).toBe('run-walk 4:1');
    expect(s.source).toBe('steps');
  });
  it('ignores stops at traffic lights inside a steady run', () => {
    const p: [number, number, number][] = [];
    for (let i = 0; i < 5; i++) p.push([7 * 60, 9, 140], [30, 0, 130]);
    const s = detect(p);
    expect(s.family).toBe('steady');
    expect(s.bouts.every((b) => b.kind === 'work')).toBe(true);
  });
  it('finds 4 × 4 min intervals when the jog warm-up and cool-down merge into the first and last rep', () => {
    const s = detect([[8 * 60, 9, 140], [4 * 60, 11, 170], [3 * 60, 4.5, 130], [4 * 60, 11, 172], [3 * 60, 4.5, 130], [4 * 60, 11, 172], [3 * 60, 4.5, 130], [4 * 60, 11, 172], [5 * 60, 9, 145]]);
    expect(s.family).toBe('intervals');
    expect(s.reps).toBe(4);
  });
  it('keeps a long steady jog with a short walk–jog cool-down continuous', () => {
    const s = detect([[33 * 60, 6, 135], [40, 4, 120], [150, 6, 133], [50, 4, 120], [140, 6, 133], [45, 4, 118]], 4.6);
    expect(s.family).not.toBe('run-walk');
  });
});

describe('walk/run split', () => {
  const mix = (parts: [number, number, number][]) => {
    const out: number[] = [];
    for (const [n, mu, sd] of parts) for (let i = 0; i < n; i++) out.push(mu + noise(sd));
    return out;
  };
  it('splits a bimodal walk/run distribution', () => {
    const v = splitFromSpeeds(mix([[2700, 4.2, 0.3], [8100, 9, 0.5]]), c);
    expect(v.value).toBeGreaterThanOrEqual(5.5);
    expect(v.value).toBeLessThanOrEqual(7.5);
    expect(['high', 'medium']).toContain(v.confidence);
    expect(v.source).toBe('speed-histogram');
  });
  it('splits a slow jogger who walks', () => {
    const v = splitFromSpeeds(mix([[3000, 4.0, 0.25], [9000, 5.9, 0.3]]), c);
    expect(v.value).toBeGreaterThanOrEqual(4.6);
    expect(v.value).toBeLessThanOrEqual(5.2);
  });
  it('guards a slow jogger who never walks', () => {
    const v = splitFromSpeeds(mix([[9000, 5.9, 0.3]]), c);
    expect(v.source).toBe('unimodal-guard');
    expect(v.value).toBeCloseTo(4.43, 1);
    expect(v.confidence).toBe('low');
  });
  it('falls back with no data', () => {
    const v = splitFromSpeeds([], c);
    expect(v.value).toBe(6.5);
    expect(v.confidence).toBe('default');
  });
});

describe('B3: tighter structure detection on real-looking runs', () => {
  it('a steady run with a slow start and two short walk breaks is steady, not variable or progressive', () => {
    const s = detect([[300, 8.0, 125], [600, 9, 135], [60, 4.0, 120], [900, 9, 137], [60, 4.0, 122], [960, 9.1, 139]]);
    expect(s.family).toBe('steady');
  });
  it('a run with a fast middle is not progressive (the trend must be monotone)', () => {
    const s = detect([[900, 9, 135], [900, 11.5, 150], [900, 10, 140]]);
    expect(s.family).not.toBe('progressive');
  });
  it('a run that really speeds up is progressive', () => {
    const s = detect([[600, 8.5, 130], [900, 9, 135], [900, 10, 142], [900, 11, 150]]);
    expect(s.family).toBe('progressive');
  });
  it('sparse speed data gives an unknown structure, not "variable"', () => {
    const { v, h } = build([[108 * 60, 6, 140]]);
    const sparse = v.map((x, i) => (i % 300 < 10 ? x : NaN));
    const st = detectStructure(series(sparse, h), workout(v.length), 4.4, easyBelow(190), c);
    expect(st.family).toBe('unknown');
  });
});
