// Round 2, B3: label cases found on a real export, on hand-built sessions (no XML).
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { labelSessions, type LabelContext } from '../src/engine/taxonomy';
import { splitFromSpeeds } from '../src/engine/anchors';
import type { Structure } from '../src/engine/structure';
import type { Session } from '../src/engine/types';

const A = { easyCeiling: { run: { value: 145 }, cycle: { value: 140 }, other: { value: 145 } }, lthr: { run: { value: 163 }, cycle: { value: 158 }, other: { value: 163 } }, cs: { value: 9.6 }, ftp: { value: NaN } } as never;
const st = (family: Structure['family'], pattern: string | null = null): Structure => ({ family, pattern, workMin: NaN, recMin: NaN, reps: 1, bouts: [], cv30: 0.03, trendPct: 0, source: 'speed', splitKmh: 4.4 });
/** an easy run session of `min` minutes, all heart rate below the easy ceiling unless `hard` minutes at 165 */
function ses(id: number, day: number, min: number, wids: { id: number; min: number; hard?: number }[]): Session {
  const parts = wids.map((w) => {
    const hist = new Array(80).fill(0);
    hist[0] = 100;
    hist[1 + 130 - 100] = (w.min - (w.hard ?? 0)) * 60;
    if (w.hard) hist[1 + 165 - 100] = w.hard * 60;
    return { type: 'Running', min: w.min, km: w.min / 10, hrAvg: 130, hrMax: 150, movingKmh: NaN, fastMin: 0, effort: NaN, trimp: 0, hrHist: hist, dense: true };
  });
  const hardMin = wids.reduce((a, w) => a + (w.hard ?? 0), 0);
  return {
    id, day, date: '', start: day * 86400, off: 0, startHour: 7, group: 'run', types: ['Running'], workoutIds: wids.map((w) => w.id), mainWorkoutId: [...wids].sort((a, b) => b.min - a.min)[0].id,
    parts, groupMin: min, groupKm: min / 10, cls: hardMin ? 'hard' : 'easy', effort: NaN, mainHrAvg: 130,
    crit: { atThreshold: hardMin >= 10, nearThreshold: false, effort: false, effortContradicted: false, longByTime: false, longByDist: false, longAbs: false },
  } as unknown as Session;
}
function ctx(structures: Map<number, Structure>): LabelContext {
  return { workoutsById: new Map([...structures.keys()].map((id) => [id, { id, type: 'Running', t: 0, t2: 1, durationMin: 1 } as never])), structures, cycleStructures: new Map(), series: new Map(), hr: { t: new Float64Array(0), v: new Float64Array(0), span: new Float64Array(0) } as never, anchorsAt: () => A, c };
}

describe('B3: duration and per-workout labels', () => {
  it('a 46-minute run is not long for someone whose runs are routinely 40–60 minutes', () => {
    const structures = new Map<number, Structure>();
    const sessions: Session[] = [];
    let id = 1;
    // six short progressive runs (30 min) and ten steady runs of 40–60 min, then a 46-minute progressive run
    for (let i = 0; i < 16; i++) {
      const prog = i % 3 === 0 && i < 18;
      const min = prog ? 30 : 40 + (i % 5) * 5;
      structures.set(id, st(prog ? 'progressive' : 'steady'));
      sessions.push(ses(id, 100 + 3 * i, min, [{ id, min }]));
      id++;
    }
    structures.set(id, st('progressive'));
    sessions.push(ses(id, 160, 46, [{ id, min: 46 }]));
    labelSessions(sessions, ctx(structures));
    const last = sessions[sessions.length - 1];
    expect(last.label!.duration).not.toBe('long');
    expect(last.label!.intensity).toBe('easy');
  });
  it('a 21-minute easy run–walk warm-up in a session with hard intervals gets its own easy label', () => {
    const structures = new Map<number, Structure>([
      [1, st('run-walk', 'run-walk 4:1')],
      [2, st('intervals', 'intervals short')],
    ]);
    const s = ses(1, 200, 35, [{ id: 1, min: 21 }, { id: 2, min: 14, hard: 12 }]);
    labelSessions([s], ctx(structures));
    expect(s.label!.intensity).toBe('hard'); // the session (its load) stays hard
    expect(s.partLabels![1].intensity).toBe('easy');
    expect(s.partLabels![1].pattern).toBe('run-walk 4:1');
    expect(s.partLabels![2].intensity).toBe('hard');
  });
});

describe('B3: the walk/run split of a slow jogger who also runs faster', () => {
  it('puts the split below the jog, not between the jog and the faster running', () => {
    // a jog peak at 5.9 km/h (most time), a faster-running peak at 7.6 km/h, walking only as a shoulder near 4.3
    const speeds: number[] = [];
    const add = (kmh: number, n: number) => {
      for (let i = 0; i < n; i++) speeds.push(kmh + ((i % 21) - 10) * 0.03);
    };
    add(4.3, 1800);
    add(5.9, 9000);
    add(7.6, 4500);
    const v = splitFromSpeeds(speeds, c, 'test');
    expect(v.value).toBeLessThan(5.5);
  });
});

describe('B3: sparse speed samples', () => {
  it('a run with one speed sample every 5 minutes uses its GPS route', async () => {
    const { buildRunSeries } = await import('../src/engine/runseries');
    const L = 108 * 60;
    const t: number[] = [], v: number[] = [];
    for (let s = 0; s < L; s += 300) {
      t.push(1000 + s);
      v.push(5.6);
    }
    const raw = { records: { RunningSpeed: { t, v }, RunningPower: { t: [], v: [] } } } as never;
    const w = { id: 7, type: 'Running', t: 1000, t2: 1000 + L, durationMin: L / 60, steps: [] } as never;
    const gps = new Map([[7, { workoutId: 7, t0: 1000, speed: new Float64Array(L).fill(5.6 / 3.6), distKm: 10 }]]);
    const hr = { t: new Float64Array(0), v: new Float64Array(0), span: new Float64Array(0) } as never;
    const rs = buildRunSeries(raw, [w], hr, gps as never, c).get(7)!;
    expect(rs.speedSource).toBe('gps');
    expect(rs.speed.filter(Number.isFinite).length).toBeGreaterThan(0.9 * L);
  });
});
