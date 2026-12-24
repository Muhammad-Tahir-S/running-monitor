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
    expect(hr.betterThanPct).toBe(100);
    expect(res.metrics.find((m) => m.key === 'cadence')!.betterThanPct).toBeNull();
    expect(res.metrics.some((m) => m.key === 'hrDrop')).toBe(false); // continuous run: no recoveries
  });
  it('is deterministic', () => {
    expect(JSON.stringify(compareRun(target, all, 'L2', 180, c))).toBe(JSON.stringify(compareRun(target, all, 'L2', 180, c)));
  });
});
