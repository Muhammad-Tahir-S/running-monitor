// Round 2: regression tests for the code review's critical and important findings. Each test failed before its fix.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze, type UserInputs } from '../src/engine/analyze';
import type { Analysis } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function run(o: SynthOptions, inputs?: UserInputs): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }), undefined, undefined, undefined, inputs);
}
const rec = (a: Analysis) => (a.status as { recommendation: { level: string; text: string; reasons: string[] } }).recommendation;

describe('C1: a ring or strap is an overnight source', () => {
  it('gives a readiness call from dependable ring markers and is not "no-watch"', async () => {
    const a = await run({ ring: {}, days: 300, hrBump: [5, 3], respBump: 1.0, seed: 3 });
    expect(a.evaluation.filter((e) => e.id.endsWith('_ext') && e.tier === 'dependable').length).toBeGreaterThan(0);
    expect(a.capabilities!.mode).not.toBe('no-watch');
    expect(a.capabilities!.nights).toBeGreaterThan(200);
    expect(rec(a).text).not.toMatch(/overnight data/);
    expect(['green', 'amber', 'red']).toContain(rec(a).level);
  });
});

describe('C2: personal recovery days are not confounded by later training', () => {
  for (const seed of [1, 4])
    it(`a night-1-only response gives mid ≤ high and at most 1 day (seed ${seed})`, async () => {
      const a = await run({ days: 400, hrBump: [5, 0], respBump: 0, seed });
      const g = (k: string) => a.recoveryGaps.find((x) => x.key === k)!;
      expect(g('high·run').personal).toBe(1);
      expect(g('mid·run').personal!).toBeLessThanOrEqual(g('high·run').personal!);
      expect(g('mid·run').easyDays).toBeLessThanOrEqual(g('high·run').easyDays);
      expect(g('mid·run').easyDays).toBe(1);
    });
});

describe('I1: anchors are point-in-time', () => {
  it('every session uses anchors dated strictly before it', async () => {
    const a = await run({ days: 150, seed: 2, hardEffort: { minutes: 25, hr: 172 } });
    const all = [...(a.earlierSessions ?? []), ...a.sessions].filter((s) => s.anchorsAsOf);
    expect(all.length).toBeGreaterThan(40);
    for (const s of all) expect(s.anchorsAsOf! < s.date).toBe(true);
  });
  it('a maximal effort late in the data does not change any earlier session', async () => {
    const o: SynthOptions = { days: 150, seed: 2, speed: true };
    const a = await run(o);
    const b = await run({ ...o, race: { day: 146, km: 10, kmh: 15.5, hr: 188 } });
    const raceDate = b.sessions.find((s) => s.label?.sport === 'run' && s.label.family === 'race')?.date ?? b.sessions[b.sessions.length - 4].date;
    const key = (x: Analysis) => [...(x.earlierSessions ?? []), ...x.sessions].filter((s) => s.date < raceDate).map((s) => `${s.date}|${s.cls}|${s.label?.text}|${s.trimp.toFixed(2)}`);
    expect(key(a).length).toBeGreaterThan(50);
    expect(key(b)).toEqual(key(a));
  });
});

describe('I2: the TRIMP-per-sRPE fallback uses only earlier sessions', () => {
  it('ignores sessions after the day', async () => {
    const { sessionFactor } = await import('../src/engine/load');
    const { defaultConfig: c } = await import('../src/engine/config');
    const rated = [{ day: 10, ratio: 0.2 }, { day: 20, ratio: 0.2 }, { day: 30, ratio: 0.2 }, ...Array.from({ length: 20 }, (_, i) => ({ day: 200 + i, ratio: 0.6 }))];
    expect(sessionFactor(rated, 100, c).value).toBe(0.2);
    expect(sessionFactor(rated.slice(3), 100, c).source).toBe('config-fallback');
  });
});

describe('I7: the cycle phase does not stay luteal after logging stops', () => {
  it('is unknown after the projected next period', async () => {
    const { buildCycles } = await import('../src/engine/cycle');
    const { defaultConfig: c } = await import('../src/engine/config');
    const flow = new Set<number>();
    for (let s = 0; s <= 140; s += 28) for (let k = 0; k < 5; k++) flow.add(s + k);
    const cy = buildCycles(flow, 160, c)!;
    expect(cy.valid).toBe(true);
    expect(cy.phaseOf(160)).toBe('luteal'); // 20 days into a 28-day cycle
    expect(cy.phaseOf(168)).toBe('unknown'); // the projected start has passed with no flow
    expect(cy.phaseOf(200)).toBe('unknown');
    expect(cy.phaseOf(230)).toBe('unknown');
  });
});

describe('I3: red is not the normal response to load', async () => {
  const { MarkerEvaluator } = await import('../src/engine/evaluate');
  const { computeStatus, decideStatus } = await import('../src/engine/status');
  const { effectiveBand, isHighBand } = await import('../src/engine/load');
  const { defaultConfig: c } = await import('../src/engine/config');
  const { isoToDay } = await import('../src/engine/time');
  const { quantile } = await import('../src/engine/stats');
  const a = await run({ days: 360, hrBump: [4, 2], respBump: 0.6, seed: 5 });
  const firstDay = isoToDay(a.daily[0].day), lastDay = isoToDay(a.daily.at(-1)!.day);
  const mkPanel = () => {
    const panel = new Map<number, Record<string, number>>();
    const excluded = new Set<number>();
    for (const r of a.daily) {
      const d = isoToDay(r.day);
      if (r.excluded) excluded.add(d);
      const o: Record<string, number> = {};
      for (const m of a.markers) if (typeof r[m.id] === 'number') o[m.id] = r[m.id] as number;
      panel.set(d, o);
    }
    return { panel, excluded };
  };
  const bands = new Map((a.dayLoads ?? []).map((x) => [x.day, effectiveBand(x)]));
  const p67 = quantile((a.dayLoads ?? []).filter((x) => x.countedLoad > 0).map((x) => x.countedLoad), c.load.bandPct.high);
  const loadUnits = new Map((a.dayLoads ?? []).filter((x) => x.countedLoad > 0).map((x) => [x.day, x.countedLoad / p67]));
  const groupOfDay = new Map([...bands].map(([d]) => [d, { group: 'run', share: 1 }]));
  const statusOn = (ev: InstanceType<typeof MarkerEvaluator>, d: number) => computeStatus(ev, a.evaluation, a.sessions, a.easyRun as never, a.recoveryGaps, d, c, { bands, groupOfDay, primaryGroup: 'run' });

  it('does not go red on most mornings after a high-load day', () => {
    const { panel, excluded } = mkPanel();
    const ev = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands, loadUnits, breakDay: -Infinity, asOf: lastDay, c });
    expect(a.evaluation.filter((e) => e.tier === 'dependable').length).toBeGreaterThanOrEqual(2);
    let n = 0, red = 0;
    for (let d = firstDay + 120; d < lastDay; d++) {
      if (!isHighBand(bands.get(d - 1))) continue;
      n++;
      if (statusOn(ev, d).recommendation.level === 'red') red++;
    }
    expect(n).toBeGreaterThanOrEqual(25);
    expect(red / n).toBeLessThanOrEqual(0.1); // was 12 of 30
  });
  it('one outlier night cannot make the "repeated" rule', () => {
    const { panel, excluded } = mkPanel();
    // a clean stretch: the last day with no high-load day in the 6 days before it
    let D = lastDay;
    while ([0, 1, 2, 3, 4, 5, 6].some((k) => isHighBand(bands.get(D - k)))) D--;
    const ev0 = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands, loadUnits, breakDay: -Infinity, asOf: lastDay, c });
    const sd3 = ev0.noise({ ...a.markers.find((m) => m.id === 'night_resp')! }, D).sd3;
    panel.get(D - 1)!.night_resp += 12 * sd3; // one wild night inside both overlapping windows
    const ev = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands, loadUnits, breakDay: -Infinity, asOf: lastDay, c });
    const st = statusOn(ev, D);
    expect(st.flags.find((f) => f.marker === 'night_resp')!.level).toBe('red');
    expect(st.recommendation.level).not.toBe('red');
  });
  it('near-duplicate markers are one vote', () => {
    const o = (marker: string, cluster: string, z: number) => ({ marker, label: marker, tier: 'dependable' as const, z, zPrev: 0, detail: '', cluster });
    const rec = { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 };
    const same = decideStatus({ illness: { flag: false, detail: '' }, overnight: [o('night_hr', 'night_hr', 2.5), o('night_hr_low', 'night_hr', 2.4)], run: null, recovery: rec, c, nights: 300 });
    expect(same.level).toBe('amber');
    const two = decideStatus({ illness: { flag: false, detail: '' }, overnight: [o('night_hr', 'night_hr', 2.5), o('night_resp', 'night_resp', 2.4)], run: null, recovery: rec, c, nights: 300 });
    expect(two.level).toBe('red');
  });
  it('puts sleeping HR and lowest sleeping HR in one cluster', () => {
    const st = a.status as { flags: { marker: string; cluster?: string }[] };
    const cl = (m: string) => st.flags.find((f) => f.marker === m)?.cluster;
    expect(cl('night_hr')).toBeDefined();
    expect(cl('night_hr_low')).toBe(cl('night_hr'));
    expect(cl('night_resp')).not.toBe(cl('night_hr'));
  });
});

describe('I4: the easy-run z is calibrated', () => {
  for (const [label, gap, nRuns] of [['few references (~6)', 14, 20], ['many references (~30)', 3, 80]] as const)
    it(`P(z ≥ amber) on null data is the nominal rate with ${label}`, async () => {
      const { scoreUnits } = await import('../src/engine/easyrun');
      const { defaultConfig: c } = await import('../src/engine/config');
      const { rng } = await import('../src/engine/stats');
      const r = rng(7);
      const gauss = () => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
      const zs: number[] = [];
      for (let rep = 0; rep < 150; rep++) {
        const units = Array.from({ length: nRuns }, (_, i) => {
          const kmh = 8 + 2 * r(), t = 5 + 20 * r();
          return { sessionId: i, workoutId: i, day: i * gap, family: 'steady', hr: 100 + 6 * kmh - 0.2 * t + 3 * gauss(), kmh, tempC: t, daysSince: 5, sec: 1800 };
        });
        for (const x of scoreUnits(units as never, c).readings) zs.push(x.z);
      }
      const p = zs.filter((z) => z >= c.status.runAmberZ).length / zs.length;
      const m = zs.reduce((a, b) => a + b, 0) / zs.length;
      const sdz = Math.sqrt(zs.reduce((a, b) => a + (b - m) ** 2, 0) / (zs.length - 1));
      expect(zs.length).toBeGreaterThan(1000);
      expect(p).toBeGreaterThan(0.045); // nominal 0.067; before: 0.196 (6 refs) and 0.099 (30 refs)
      expect(p).toBeLessThan(0.09);
      expect(sdz).toBeLessThan(1.1);
    });
});

describe('M10: the date of birth stays out of the analysis', () => {
  it('writes the age, not the date', async () => {
    const a = await run({ days: 40, me: { dob: '1988-03-01', sex: 'male' } }, { profile: { dob: '1990-01-02' } });
    expect(a.anchors!.latest.age.value).toBe(36);
    const json = JSON.stringify(a);
    expect(json).not.toContain('1990-01-02');
    expect(json).not.toContain('1988-03-01');
  });
});

describe('M11: a race tag marks one run, not every run that day', () => {
  it('picks the longest run of a tagged day, or the one closest to the tagged distance', async () => {
    const { raceSessionIds } = await import('../src/engine/analyze');
    const { isoToDay } = await import('../src/engine/time');
    const d = isoToDay('2026-05-03');
    const ss = [
      { id: 1, day: d, group: 'run', groupKm: 2.1, start: 1 },
      { id: 2, day: d, group: 'run', groupKm: 10.05, start: 2 },
      { id: 3, day: d, group: 'run', groupKm: 1.5, start: 3 },
      { id: 4, day: d + 1, group: 'run', groupKm: 5, start: 4 },
    ] as never[];
    expect([...raceSessionIds(ss, [{ day: '2026-05-03' }])]).toEqual([2]);
    expect([...raceSessionIds(ss, [{ day: '2026-05-03', km: 2 }])]).toEqual([1]);
    expect([...raceSessionIds(ss, [{ day: '2026-05-05' }])]).toEqual([]);
  });
});
