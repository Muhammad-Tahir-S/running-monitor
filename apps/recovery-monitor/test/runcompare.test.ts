// Round 2, C1: Performance › Compare (pure functions).
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { compareRun, defaultLevel, runPeers } from '../src/engine/runcompare';
import type { RunPerf } from '../src/engine/performance';

let wid = 0;
const run = (date: string, o: { family?: string; pattern?: string | null; intensity?: string; min?: number; pace?: number; hr?: number }): RunPerf =>
  ({
    workoutId: ++wid, sessionId: wid, date, start: Date.parse(date + 'T07:00:00Z') / 1000 + wid, time: '07:00', cls: 'easy', durationMin: o.min ?? 40,
    paceSecKm: o.pace ?? 600, runPaceSecKm: o.pace ?? 600, hrAvg: o.hr ?? 135, runHr: o.hr ?? 135, efSpeed: 1.2, efPower: 0.8, decSpeed: 2, powerW: 110, strideM: 0.8, gctMs: 280, voCm: 8,
    structure: { family: o.family ?? 'steady', pattern: o.pattern ?? null, hrDrop: NaN },
    label: { sport: 'run', family: o.family ?? 'steady', pattern: o.pattern ?? null, intensity: o.intensity ?? 'easy', duration: 'normal', text: '' },
  }) as unknown as RunPerf;

describe('C1: compare a run with runs like it', () => {
  const runs = [
    run('2026-06-01', { min: 40, pace: 640, hr: 140 }),
    run('2026-07-01', { min: 42, pace: 630, hr: 138 }),
    run('2026-08-01', { min: 45, pace: 620, hr: 137 }),
    run('2026-09-01', { min: 80, pace: 650, hr: 139 }), // steady easy, much longer
    run('2026-09-10', { family: 'run-walk', pattern: 'run-walk 4:1', min: 40 }),
    run('2026-10-01', { min: 40, intensity: 'moderate', pace: 560 }),
    run('2026-11-01', { min: 41, pace: 610, hr: 134 }),
  ];
  const target = run('2026-12-01', { min: 40, pace: 600, hr: 133 });
  const all = [...runs, target];
  it('uses the engine levels: similar length, any length, any pattern', () => {
    expect(runPeers(target, all, 'L1', 365, c).map((r) => r.date)).toEqual(['2026-06-01', '2026-07-01', '2026-08-01', '2026-11-01']);
    expect(runPeers(target, all, 'L2', 365, c).length).toBe(5); // + the 80-minute run
    expect(runPeers(target, all, 'L3', 365, c).length).toBe(6); // + the moderate run, never the run–walk
    expect(defaultLevel(target, all, c)).toBe('L1');
  });
  it('narrows with the window and never uses later runs', () => {
    expect(runPeers(target, all, 'L1', 90, c).map((r) => r.date)).toEqual(['2026-11-01']);
    expect(runPeers(runs[1], all, 'L1', 365, c).map((r) => r.date)).toEqual(['2026-06-01']);
  });
  it('gives the median, the percentile and a series with the run marked', () => {
    const res = compareRun(target, all, 'L1', 365, c);
    const pace = res.metrics.find((m) => m.key === 'pace')!;
    expect(pace.n).toBe(4);
    expect(pace.peerMedian).toBe(625);
    expect(pace.percentile).toBe(0); // the fastest: no peer has a lower pace
    expect(pace.betterThanPct).toBe(100);
    expect(pace.series.filter((x) => x.target)).toHaveLength(1);
    expect(pace.series.map((x) => x.date)).toEqual([...pace.series.map((x) => x.date)].sort());
    const hr = res.metrics.find((m) => m.key === 'hr')!;
    expect(hr.betterThanPct).toBeNull(); // round 3, M7: heart rate has no better direction across paces
    expect(res.metrics.find((m) => m.key === 'cadence')!.betterThanPct).toBeNull();
    expect(res.metrics.some((m) => m.key === 'hrDrop')).toBe(false); // continuous run: no recoveries
  });
  it('is deterministic', () => {
    expect(JSON.stringify(compareRun(target, all, 'L2', 180, c))).toBe(JSON.stringify(compareRun(target, all, 'L2', 180, c)));
  });
});

describe('round 3, M7: Compare tab details', async () => {
  const { COMPARE_METRICS, defaultLevel, searchRuns } = await import('../src/engine/runcompare');
  const { defaultConfig: c } = await import('../src/engine/config');
  it('heart rate has no better direction (peers run at other paces)', () => {
    expect(COMPARE_METRICS.find((m) => m.key === 'hr')!.higherIsBetter).toBeNull();
  });
  it('the default level counts peers in the chosen window', () => {
    // a target with 6 L1 peers between 100 and 300 days before it, none in the last 90 days
    const mk = (i: number, day: number) => ({ workoutId: i, start: day * 86400, date: new Date(day * 864e5).toISOString().slice(0, 10), durationMin: 40, distKm: 6, label: { family: 'steady', pattern: undefined, intensity: 'easy' }, structure: { family: 'steady' }, cls: 'easy' }) as never;
    const runs = [...[0, 1, 2, 3, 4, 5].map((k) => mk(k + 1, 20000 + k * 30)), mk(99, 20400)];
    const target = runs[runs.length - 1];
    const short = c.compare.l1Days < 365 ? c.compare.l1Days : 90;
    expect(defaultLevel(target, runs, c, 365)).toBe('L1');
    expect(defaultLevel(target, runs, c, Math.min(short, 90))).not.toBe('L1');
  });
  it('the run picker reaches every run, by search', () => {
    const runs = Array.from({ length: 300 }, (_, i) => ({ workoutId: i, start: i * 86400, date: new Date(i * 864e5).toISOString().slice(0, 10), distKm: i === 3 ? 21.1 : 5 }));
    expect(searchRuns(runs, '', () => '')).toHaveLength(300);
    expect(searchRuns(runs, '21.1 km', () => '').map((r) => r.workoutId)).toEqual([3]);
    expect(searchRuns(runs, '1970-01-02', () => '').map((r) => r.workoutId)).toEqual([1]);
  });
});
