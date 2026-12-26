// Round 2, B1 (rewritten in round 3, C1, C2, I1): records must not come from sensor glitches. The watch's own running-speed samples once jumped from
// walking to 28.7, 31.1, 35.2, 34.0, 23.1 and 16.2 km/h over ~15 s and back, which made a 12.0 s "100 m record".
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig as c } from '../src/engine/config';
import { cleanEffortSeries, fastestWindow, flagSamples, type Evidence } from '../src/engine/artefacts';
import { pickRecords } from '../src/engine/performance';
import type { RunSeries } from '../src/engine/runseries';
import type { Analysis } from '../src/engine/types';
import { synthExport } from './synth';

const SPIKE = [28.7, 31.1, 35.2, 34.0, 23.1, 16.2];

async function runXml(xml: string): Promise<Analysis> {
  const bytes = new TextEncoder().encode(xml);
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}

/** Puts the spike into the walk of the last run–walk: six samples ~2.5 s apart replace six walking samples. */
function withSpike(xml: string): { xml: string; day: string } {
  const lines = xml.split('\n');
  const idx = lines.map((l, i) => (l.includes('RunningSpeed') ? i : -1)).filter((i) => i >= 0);
  const val = (i: number) => Number(/value="([\d.]+)"/.exec(lines[i])![1]);
  for (let k = idx.length - 40; k > 0; k--) {
    const run = idx.slice(k, k + 8);
    if (run.length === 8 && run.every((i) => val(i) < 5.5) && run[7] - run[0] === 7) {
      SPIKE.forEach((v, j) => (lines[run[j + 1]] = lines[run[j + 1]].replace(/value="[\d.]+"/, `value="${v}"`)));
      return { xml: lines.join('\n'), day: /startDate="(\d{4}-\d{2}-\d{2})/.exec(lines[run[0]])![1] };
    }
  }
  throw new Error('no walk found');
}

describe('B1: artefact rejection', async () => {
  const base = synthExport({ days: 120, speed: true, structures: ['rw4:1', 'steady'], seed: 6 });
  const { xml, day } = withSpike(base);
  const a = await runXml(xml);
  const clean = await runXml(base);
  const rec = (x: Analysis, m: number) => x.performance!.records.find((r) => r.meters === m);

  it('the spike does not set the 100, 200 or 400 m record', () => {
    for (const m of [100, 200, 400]) {
      expect(rec(a, m), `${m} m`).toBeDefined();
      expect(rec(a, m)!.date === day && rec(a, m)!.sec < rec(clean, m)!.sec - 0.01, `${m} m`).toBe(false);
      expect((m / rec(a, m)!.sec) * 3.6, `${m} m`).toBeLessThan(20);
    }
  });
  it('the spike does not set the peak speed, and is counted', () => {
    expect(a.performance!.peakSpeed!.kmh).toBeLessThan(20);
    expect(a.performance!.artefacts!.seconds).toBeGreaterThanOrEqual(12);
    expect(a.performance!.artefacts!.runs).toBeGreaterThanOrEqual(1);
    expect(clean.performance!.artefacts!.seconds).toBe(0);
  });
  it('leaves a clean export\'s records as they were', () => {
    for (const r of clean.performance!.records) expect(Number.isFinite(r.sec)).toBe(true);
    expect(clean.performance!.records.length).toBeGreaterThanOrEqual(5);
  });
});


// ---- round 3: corroboration instead of fixed ceilings ----

/** A run on a 1-s grid from per-second speed, with optional per-second power, cadence (spm) and heart rate. */
function mkRun(id: number, t0: number, v: number[], o: { power?: (number | null)[]; cadence?: number[]; hr?: number[] } = {}): RunSeries {
  const L = v.length;
  return {
    workoutId: id, t0, L, speed: Float64Array.from(v), speedSource: 'gps', hrDense: true, smooth: Float64Array.from(v),
    hr: o.hr ? Float64Array.from(o.hr) : new Float64Array(L).fill(NaN),
    power: o.power ? Float64Array.from(o.power.map((x) => x ?? NaN)) : new Float64Array(L).fill(NaN),
    cadence: o.cadence ? Float64Array.from(o.cadence) : new Float64Array(0),
  };
}
/** Raw power samples (epoch s, W) from the runs' per-second power. */
function powerOf(runs: RunSeries[]): { t: Float64Array; v: Float64Array } {
  const t: number[] = [], v: number[] = [];
  for (const r of [...runs].sort((a, b) => a.t0 - b.t0)) for (let i = 0; i < r.L; i++) if (Number.isFinite(r.power[i])) (t.push(r.t0 + i), v.push(r.power[i]));
  return { t: Float64Array.from(t), v: Float64Array.from(v) };
}
const clean = (runs: RunSeries[], days: number[], gps: Map<number, unknown> = new Map()) => {
  const series = new Map(runs.map((r) => [r.workoutId, r]));
  const rd = new Map(runs.map((r, i) => [r.workoutId, days[i]]));
  const pw = powerOf(runs);
  return cleanEffortSeries(series, rd, new Float64Array(0), new Float64Array(0), gps as never, c, pw.t, pw.v);
};
const easy = () => Array.from({ length: 2400 }, (_, i) => 9.5 + 0.5 * Math.sin(i / 60));
const reps = (kmh: number, sec: number, n: number, recKmh = 9, recSec = 120) => {
  const s: number[] = [];
  for (let i = 0; i < 600; i++) s.push(9.5);
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < sec; i++) s.push(kmh);
    for (let i = 0; i < recSec; i++) s.push(recKmh);
  }
  return s;
};
const fin = (x: Float64Array, above: number) => [...x].filter((y) => y > above).length;

describe('C1: the soft prior never locks in', () => {
  it('keeps the first fast session after only easy runs (6 × 80 s at 18 km/h, no other sensor)', () => {
    const runs = [0, 1, 2, 3].map((k) => mkRun(k + 1, k * 1e5, easy()));
    for (const k of [10, 11, 12]) runs.push(mkRun(k, k * 1e5, reps(18, 80, 6)));
    const sum = clean(runs, [100, 102, 104, 106, 120, 125, 130]);
    for (const r of runs.slice(4)) expect(fin(r.effortSpeed!, 17)).toBe(480);
    expect(sum.seconds).toBe(0);
  });
  it('lets an improving athlete\'s best rise: power-backed strides above the floor are kept and raise the prior', () => {
    const runs: RunSeries[] = [];
    const days: number[] = [];
    [27, 28, 30, 31, 33].forEach((kmh, k) => {
      const v = reps(kmh, 12, 4, 9, 90);
      runs.push(mkRun(k + 1, k * 1e5, v, { power: v.map((x) => 19 * x) }));
      days.push(100 + 7 * k);
    });
    clean(runs, days);
    for (const [k, kmh] of [27, 28, 30, 31, 33].entries()) expect(fin(runs[k].effortSpeed!, kmh - 0.5), `${kmh}`).toBe(48);
    expect(runs[4].artefacts!.priorKmh).toBeGreaterThan(c.performance.artefact.priorFloorKmh);
    expect(runs[4].artefacts!.priorSource).toBe('personal');
    expect(runs[4].artefacts!.corroboratedSec).toBeGreaterThan(0);
  });
});

describe('C1/I1: the 10 Nov spike against real strides', () => {
  // the watch's own samples ~2.5 s apart; power as the watch wrote it (none on the four fastest samples)
  const T = Array.from({ length: 40 }, (_, i) => i * 2.5);
  const spike = () => {
    const v = T.map(() => 3.5), p: (number | null)[] = T.map(() => 58);
    [28.7, 31.1, 35.2, 34.0, 23.1, 16.2].forEach((x, j) => (v[12 + j] = x));
    [null, null, null, null, 443, 313].forEach((x, j) => (p[12 + j] = x));
    return { v, p };
  };
  const ev = (o: Partial<Evidence>): Evidence => ({ ...o });
  it('rejects the spike where its power is missing, keeps the power-backed slowdown, and counts the reason', () => {
    const { v, p } = spike();
    const f = flagSamples(T, v, 26, ev({ power: p.map((x) => x ?? NaN), wPerKmh: 19.3, hasPower: true }), c);
    expect(f.why.slice(12, 16)).toEqual(['power', 'power', 'power', 'power']);
    expect(f.why.slice(16, 18)).toEqual([null, null]);
    expect(f.why.filter(Boolean)).toHaveLength(4);
  });
  it('is caught even with a prior far above it (no fixed ceiling is needed)', () => {
    const { v, p } = spike();
    const f = flagSamples(T, v, 40, ev({ power: p.map((x) => x ?? NaN), wPerKmh: 19.3, hasPower: true }), c);
    expect(f.why.slice(12, 16).every((w) => w === 'power')).toBe(true);
  });
  it('keeps a real power-backed stride at 24–26 km/h in the same run', () => {
    const v = T.map(() => 3.5), p = T.map(() => 58);
    [25.0, 26.1, 25.3, 24.9, 24.7, 20.3].forEach((x, j) => ((v[12 + j] = x), (p[12 + j] = Math.round(x * 19.2))));
    expect(flagSamples(T, v, 26, ev({ power: p, wPerKmh: 19.3, hasPower: true }), c).why.every((w) => w === null)).toBe(true);
  });
  const t1 = Array.from({ length: 120 }, (_, i) => i);
  const hrRise = (a: number) => t1.map((i) => (i < a ? 120 : Math.min(165, 120 + (i - a) * 2)));
  it('keeps 10–20 s strides at 18–25 km/h from a jog (1-s samples), with heart rate as the only other sensor', () => {
    for (const kmh of [18, 22, 25])
      for (const len of [10, 15, 20]) {
        const v = t1.map((i) => (i >= 40 && i < 40 + len ? kmh : 9));
        expect(flagSamples(t1, v, 26, ev({ hr: Float64Array.from(hrRise(40)) }), c).why.every((w) => w === null), `${kmh} km/h ${len} s`).toBe(true);
      }
  });
  it('keeps a 200 m rep at 24 km/h from a standing start, and a 400 m rep, with no other sensor', () => {
    const v = t1.map((i) => (i >= 40 && i < 70 ? 24 : 4));
    expect(flagSamples(t1, v, 26, ev({}), c).why.every((w) => w === null)).toBe(true);
    const t2 = Array.from({ length: 200 }, (_, i) => i);
    const v2 = t2.map((i) => (i >= 40 && i < 112 ? 20 : 4));
    expect(flagSamples(t2, v2, 26, ev({}), c).why.every((w) => w === null)).toBe(true);
  });
  it('rejects a ramped glitch during a walk when the steps say walking, or the heart rate does not move', () => {
    const v = T.map(() => 4);
    [9, 15, 21, 25, 25, 24, 20, 14, 8].forEach((x, j) => (v[10 + j] = x));
    const walkCad = new Float64Array(110).fill(110);
    const fc = flagSamples(T, v, 26, ev({ cadence: walkCad }), c);
    expect(fc.why.slice(11, 17).every((w) => w === 'cadence')).toBe(true);
    const flatHr = new Float64Array(110).fill(98);
    const fh = flagSamples(T, v, 26, ev({ hr: flatHr }), c);
    expect(fh.why.slice(11, 17).every((w) => w === 'hr')).toBe(true);
    // the same burst with running cadence is a stride
    expect(flagSamples(T, v, 26, ev({ cadence: new Float64Array(110).fill(185) }), c).why.every((w) => w === null)).toBe(true);
  });
  it('checks the first samples and the samples after a gap', () => {
    const t = Array.from({ length: 60 }, (_, i) => i);
    const v = t.map((i) => (i < 3 ? 25 : 10));
    expect(flagSamples(t, v, 26, ev({}), c).why.slice(0, 3)).toEqual(['uncorroborated', 'uncorroborated', 'uncorroborated']);
    expect(flagSamples(t, v, 26, ev({ power: v.map((x, i) => (i < 3 ? NaN : 19 * x)), wPerKmh: 19, hasPower: true }), c).why.slice(0, 3)).toEqual(['power', 'power', 'power']);
    const tg = [...Array.from({ length: 20 }, (_, i) => i), ...Array.from({ length: 20 }, (_, i) => 80 + i)];
    const vg = tg.map((_, i) => (i === 20 ? 30 : 10));
    expect(flagSamples(tg, vg, 26, ev({}), c).why[20]).toBe('uncorroborated');
  });
  it('rejects what the GPS route contradicts, unless the power backs it', () => {
    const t = Array.from({ length: 30 }, (_, i) => i * 2.5);
    const v = t.map((_, i) => (i === 12 ? 19 : 10));
    const gps = new Float64Array(80).fill(10);
    const f = flagSamples(t, v, 30, ev({ gpsKmh: gps }), c);
    expect(f.why[12]).toBe('gps');
    expect(f.why.filter((w) => w !== null)).toHaveLength(1);
    expect(flagSamples(t, v, 30, ev({ gpsKmh: gps, power: v.map((x) => 19 * x), wPerKmh: 19, hasPower: true }), c).why[12]).toBeNull();
  });
});

describe('C2: no cross-distance deletion', () => {
  it('keeps the 100, 200 and 400 m records of an interval session with walking recoveries', () => {
    // warm-up at 10.5 km/h, 8 × 400 m at 20 km/h with 90 s walks, cool-down
    const s: number[] = [];
    for (let i = 0; i < 720; i++) s.push(10.5);
    for (let r = 0; r < 8; r++) {
      for (let i = 0; i < 72; i++) s.push(20);
      for (let i = 0; i < 90; i++) s.push(4);
    }
    for (let i = 0; i < 600; i++) s.push(10);
    const run = mkRun(1, 0, s);
    clean([run], [100]);
    const bestSec: Record<string, number> = {};
    for (const m of c.performance.recordMeters) {
      const w = fastestWindow(run.effortSpeed!, m, m >= c.performance.sustainedFromM ? 7 : 1);
      if (Number.isFinite(w.sec)) bestSec[m] = w.sec;
    }
    expect(bestSec[800]).toBeGreaterThan(200); // the 800 m best is warm-up plus one rep (≈ 13.7 km/h)
    const recs = pickRecords([{ bestSec, date: '2026-01-01', workoutId: 1, distKm: 7, durationMin: 50 }], c);
    for (const m of [100, 200, 400]) expect((m / recs.find((r) => r.meters === m)!.sec) * 3.6, `${m} m`).toBeGreaterThan(19.5);
  });
  it('keeps a single hard 400 m rep inside an easy run, and flags a record no sensor could confirm', () => {
    const recs = pickRecords(
      [
        { bestSec: { 100: 18, 200: 36, 400: 72, 800: 230 }, bestUnverified: { 100: true }, date: '2026-01-02', workoutId: 2, distKm: 5, durationMin: 30 },
        { bestSec: { 200: 65, 400: 131, 800: 262 }, date: '2026-01-01', workoutId: 1, distKm: 5, durationMin: 30 },
      ],
      c,
    );
    expect(recs.find((r) => r.meters === 400)!.sec).toBe(72);
    expect(recs.find((r) => r.meters === 100)!.unverified).toBe(true);
    expect(recs.find((r) => r.meters === 200)!.unverified).toBeUndefined();
  });
});

describe('round 4 M7: unverified seconds', () => {
  it('a verified record beats a faster unverified one', () => {
    const recs = pickRecords(
      [
        { bestSec: { 100: 18 }, bestUnverified: { 100: true }, date: '2026-01-02', workoutId: 2, distKm: 5, durationMin: 30 },
        { bestSec: { 100: 33 }, date: '2026-01-01', workoutId: 1, distKm: 5, durationMin: 30 },
      ],
      c,
    );
    expect(recs.find((r) => r.meters === 100)).toMatchObject({ sec: 33, workoutId: 1 });
  });
  it('an unverified burst does not raise the next runs\' prior (round 5: unless repeated in repeatRuns runs)', () => {
    // no sensor at all: a sustained 28 km/h stretch (above the prior) is kept as unverified, in each of the first runs
    const runs = Array.from({ length: 8 }, (_, i) => mkRun(i + 1, i * 86400, i < c.performance.artefact.repeatRuns - 1 ? [...easy().slice(0, 600), ...Array(60).fill(28), ...easy().slice(0, 600)] : easy()));
    clean(runs, runs.map((_, i) => 100 + i));
    expect(runs[0].artefacts!.unverifiedSec).toBeGreaterThan(0);
    for (const r of runs.slice(4)) expect(r.artefacts!.priorKmh).toBeLessThan(28);
  });
});

describe('round 5 I7: a faster unverified effort is never hidden for good', () => {
  it('Records show it beside the confirmed record, flagged', () => {
    const recs = pickRecords(
      [
        { bestSec: { 100: 18 }, bestUnverified: { 100: true }, date: '2026-01-02', workoutId: 2, distKm: 5, durationMin: 30 },
        { bestSec: { 100: 33, 200: 70 }, bestUnconfirmedSec: { 200: 52 }, date: '2026-01-01', workoutId: 1, distKm: 5, durationMin: 30 },
      ],
      c,
    );
    expect(recs.find((r) => r.meters === 100)).toMatchObject({ sec: 33, workoutId: 1, unconfirmed: { sec: 18, workoutId: 2 } });
    expect(recs.find((r) => r.meters === 200)).toMatchObject({ sec: 70, unconfirmed: { sec: 52, workoutId: 1 } });
  });
  it('the same faster speed in repeatRuns separate runs raises the prior (a clear rule), so it stops being suspect', () => {
    const n = c.performance.artefact.repeatRuns;
    const burst = () => [...easy().slice(0, 600), ...Array(60).fill(28), ...easy().slice(0, 600)];
    const runs = Array.from({ length: n + 2 }, (_, i) => mkRun(i + 1, i * 86400, i < n ? burst() : burst()));
    // round 6, M4: each burst on a different route (1 km apart)
    clean(runs, runs.map((_, i) => 100 + i), routes(runs, (i) => 0.01 * i));
    expect(runs[n - 1].artefacts!.priorKmh).toBeLessThan(28); // only n − 1 runs before it
    expect(runs[n].artefacts!.priorKmh).toBeGreaterThan(28); // n runs reached it: confirmed by repetition
    expect(runs[n].artefacts!.unverifiedSec).toBe(0);
  });
});

/** A straight route per run (north from latitude 51 + offset(i), 2.8 m/s), as a GPS map for cleanEffortSeries. */
function routes(runs: RunSeries[], offset: (i: number) => number) {
  return new Map(
    runs.map((r, i) => {
      const t = Float64Array.from({ length: r.L }, (_, s) => r.t0 + s);
      const lat = Float64Array.from({ length: r.L }, (_, s) => 51 + offset(i) + (s * 2.8) / 111320);
      return [r.workoutId, { workoutId: r.workoutId, t0: r.t0, speed: new Float64Array(0), distKm: 0, route: { t, lat, lon: new Float64Array(r.L).fill(0) } }] as const;
    }),
  );
}

describe('round 6 M4: repetition confirms a speed only when the runs agree and were in different places', () => {
  const n = c.performance.artefact.repeatRuns;
  const burst = (kmh: number) => [...easy().slice(0, 600), ...Array(60).fill(kmh), ...easy().slice(0, 600)];
  it('a spike that recurs at the same spot of the same route does not raise the prior', () => {
    const runs = Array.from({ length: n + 2 }, (_, i) => mkRun(i + 1, i * 86400, burst(28)));
    clean(runs, runs.map((_, i) => 100 + i), routes(runs, () => 0));
    expect(runs[n].artefacts!.priorKmh).toBeLessThan(28);
    expect(runs[n + 1].artefacts!.unverifiedSec).toBeGreaterThan(0);
  });
  it('runs without a route cannot confirm one another', () => {
    const runs = Array.from({ length: n + 2 }, (_, i) => mkRun(i + 1, i * 86400, burst(28)));
    clean(runs, runs.map((_, i) => 100 + i));
    expect(runs[n].artefacts!.priorKmh).toBeLessThan(28);
  });
  it('speeds that do not agree (35, 30, 28 km/h) do not confirm the lowest of them', () => {
    const runs = [35, 30, 28, 9.5, 9.5].map((v, i) => mkRun(i + 1, i * 86400, v > 10 ? burst(v) : easy()));
    clean(runs, runs.map((_, i) => 100 + i), routes(runs, (i) => 0.01 * i));
    expect(runs[n].artefacts!.priorKmh).toBeLessThan(28);
  });
});
