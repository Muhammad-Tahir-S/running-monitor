// Round 2, B2: run metrics are over running seconds; walk breaks inside a run do not feed its pace, heart rate,
// power, efficiency or decoupling. Moving time and running time are reported separately.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { synthExport } from './synth';
import type { Analysis } from '../src/engine/types';

describe('B2: run metrics over running seconds', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 60, speed: true, structures: ['rw4:1'], seed: 3 }));
  async function* chunks() {
    yield bytes;
  }
  const a = analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
  const rw = a.performance!.runs.filter((r) => r.structure.family === 'run-walk');
  it('reports moving time and running time separately', () => {
    expect(rw.length).toBeGreaterThan(5);
    for (const r of rw) {
      expect(r.runningMin!).toBeGreaterThan(0);
      expect(r.runningMin!).toBeLessThan(r.movingMin - 2); // the walks are moving but not running
      expect(r.movingPaceSecKm!).toBeGreaterThan(r.paceSecKm + 10);
    }
  });
  it('heart rate and pace are the running values, not diluted by the walks', () => {
    for (const r of rw) {
      expect(Math.abs(r.hrAvg - r.runHr)).toBeLessThan(2.5);
      expect(Math.abs(r.paceSecKm - r.runPaceSecKm)).toBeLessThan(12);
    }
  });
});

// Round 3, I3: running seconds by cadence where the watch counted steps; heart-rate lag after walks; cadence from the
// same seconds as speed.
describe('I3: running seconds by cadence, heart-rate lag, cadence', async () => {
  const { runningMask, hrLagMask } = await import('../src/engine/runseries');
  const { defaultConfig: c } = await import('../src/engine/config');
  const { COMPARE_METRICS } = await import('../src/engine/runcompare');
  const mk = (v: number[], cad?: number[]) => ({ workoutId: 1, t0: 0, L: v.length, speed: Float64Array.from(v), speedSource: 'samples' as const, hr: new Float64Array(v.length).fill(140), hrDense: true, power: new Float64Array(v.length).fill(NaN), smooth: Float64Array.from(v), cadence: cad ? Float64Array.from(cad) : new Float64Array(0) });
  it('counts a slow uphill stretch as running when the cadence says so; speed only without steps', () => {
    const v = Array.from({ length: 600 }, (_, i) => (i >= 200 && i < 320 ? 5.6 : 9));
    const withSteps = runningMask(mk(v, v.map(() => 165)), 6.5, 1, c);
    expect(withSteps.reduce((a, b) => a + b, 0)).toBe(600);
    const noSteps = runningMask(mk(v), 6.5, 1, c);
    expect(noSteps.reduce((a, b) => a + b, 0)).toBe(480);
    // and a real walk with walking cadence is still a walk
    const walk = runningMask(mk(v, v.map((x) => (x < 6 ? 105 : 165))), 6.5, 1, c);
    expect(walk.reduce((a, b) => a + b, 0)).toBeLessThan(500);
  });
  it('leaves out the first hrLagSec of running after each walk', () => {
    const run = new Uint8Array(600);
    for (let i = 0; i < 600; i++) run[i] = i % 300 < 240 ? 1 : 0; // 4 min run, 1 min walk
    const lag = hrLagMask(run, c);
    expect(lag[300 + c.performance.hrLagSec - 1]).toBe(0);
    expect(lag[300 + c.performance.hrLagSec]).toBe(1);
    expect(lag[10]).toBe(0); // round 4 M6: the run's start lags too
    expect(lag[c.performance.hrLagSec]).toBe(1);
  });
  const run = async (o: Record<string, unknown>) => {
    const bytes = new TextEncoder().encode(synthExport({ days: 60, speed: true, seed: 3, ...o }));
    async function* chunks() {
      yield bytes;
    }
    return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
  };
  it('hilly steady runs keep their climbs in pace (cadence), and cadence comes from the running seconds', async () => {
    const hilly = await run({ structures: ['steady'], hills: true, cadence: true });
    const flat = await run({ structures: ['steady'], hills: true });
    const pick = (a: Analysis) => a.performance!.runs.filter((r) => r.durationMin > 30 && r.durationMin < 40);
    for (const r of pick(hilly)) {
      expect(r.runningBy).toBe('cadence');
      expect(r.cadenceSpm!).toBeCloseTo(165, 0);
      expect(r.runningMin!).toBeGreaterThan(r.movingMin - 0.5); // the climbs are running
      expect(COMPARE_METRICS.find((m) => m.key === 'cadence')!.get(r)).toBeCloseTo(165, 0);
    }
    // without steps, speed decides and the climbs drop out: pace looks faster than it was
    const p = (a: Analysis) => pick(a).map((r) => r.paceSecKm).sort((x, y) => x - y)[0];
    expect(p(flat)).toBeLessThan(p(hilly) - 10);
  });
  it('run–walk heart rate for efficiency is the settled value, not the lagging start of each run bout', async () => {
    const { meanWhere } = await import('../src/engine/runseries');
    const run = new Uint8Array(1500), hr = new Float64Array(1500);
    for (let i = 0; i < 1500; i++) {
      const k = i % 300;
      run[i] = k < 240 ? 1 : 0;
      hr[i] = k < 240 ? 150 - Math.max(0, 25 - k) : 130; // heart rate climbs back over ~25 s after each walk
    }
    const plain = meanWhere(hr, (i) => run[i] === 1);
    const lag = hrLagMask(run, c);
    const settled = meanWhere(hr, (i) => lag[i] === 1);
    expect(plain).toBeLessThan(149);
    expect(settled).toBeGreaterThan(149.5);
  });
});

describe('I3: step counts are read, and (round 4 M3) are part of the input fingerprint', () => {
  it('keeps the watch step counts, and the fingerprint changes with them', async () => {
    const parse = async (xml: string) => {
      const bytes = new TextEncoder().encode(xml);
      async function* chunks() {
        yield bytes;
      }
      return parseExport(chunks(), { totalBytes: bytes.length, isZip: false });
    };
    const a = await parse(synthExport({ days: 20, speed: true, seed: 2 }));
    const b = await parse(synthExport({ days: 20, speed: true, seed: 2, cadence: true }));
    expect(b.records.StepCount.t.length).toBeGreaterThan(100);
    expect(b.fingerprint).not.toBe(a.fingerprint);
  });
});

describe('round 4: cadence split and the heart-rate lag at the start', async () => {
  const { cadenceSplit, hrLagMask } = await import('../src/engine/runseries');
  const { defaultConfig } = await import('../src/engine/config');
  const series = (spms: [number, number][]) => {
    const cad: number[] = [];
    for (const [spm, sec] of spms) for (let i = 0; i < sec; i++) cad.push(spm + ((i % 5) - 2));
    const L = cad.length;
    return new Map([[1, { L, cadence: Float64Array.from(cad), speed: new Float64Array(L).fill(7) } as never]]);
  };
  it('M5: a run-walker who runs at 134 spm and walks at 108 gets a split between them, not 140', () => {
    const s = cadenceSplit(series([[134, 1800], [108, 900], [134, 1800], [108, 900]]), defaultConfig);
    expect(s.source).toBe('yours');
    expect(s.value).toBeGreaterThan(110);
    expect(s.value).toBeLessThan(134);
  });
  it('M5: with no walking peak the split is never raised above the default', () => {
    expect(cadenceSplit(series([[165, 3600]]), defaultConfig).value).toBe(defaultConfig.performance.runCadenceSpm);
    expect(cadenceSplit(series([[138, 3600]]), defaultConfig).value).toBeLessThan(defaultConfig.performance.runCadenceSpm);
  });
  it('M5: without enough cadence the default stands', () => {
    expect(cadenceSplit(series([[170, 100]]), defaultConfig)).toMatchObject({ value: defaultConfig.performance.runCadenceSpm, source: 'default' });
  });
  it('M6: the first hrLagSec of the run are left out too', () => {
    const run = new Uint8Array(200).fill(1);
    const m = hrLagMask(run, defaultConfig);
    expect([...m.slice(0, defaultConfig.performance.hrLagSec)].every((x) => x === 0)).toBe(true);
    expect(m[defaultConfig.performance.hrLagSec]).toBe(1);
  });
});
