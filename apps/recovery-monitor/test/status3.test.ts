// Round 3, M6: the expected response to load in the status readings.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { MarkerEvaluator } from '../src/engine/evaluate';
import { computeStatus, expectedFromLags } from '../src/engine/status';
import { effectiveBand } from '../src/engine/load';
import { defaultConfig as c } from '../src/engine/config';
import { isoToDay } from '../src/engine/time';
import { quantile } from '../src/engine/stats';
import type { Analysis } from '../src/engine/types';
import { synthExport } from './synth';

describe('M6: the expected response cannot flip sign', () => {
  it('a single negative lag is clamped to zero, not subtracted', () => {
    const lags = [
      { lag: 1, est: -5 },
      { lag: 2, est: 1 },
    ];
    expect(expectedFromLags(lags, 1, () => 1, 10)).toBe(1);
    expect(expectedFromLags(lags.map((x) => ({ ...x, est: -x.est })), -1, () => 1, 10)).toBe(-1);
    expect(expectedFromLags(lags, 0, () => 1, 10)).toBe(0);
  });
});

describe('M6: the 14-day readings use only responses fitted before each night', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 300, hrBump: [4, 2], respBump: 0.6, seed: 5 }));
  async function* chunks() {
    yield bytes;
  }
  const a: Analysis = analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
  const firstDay = isoToDay(a.daily[0].day), lastDay = isoToDay(a.daily.at(-1)!.day);
  const panel = new Map<number, Record<string, number>>();
  const excluded = new Set<number>();
  for (const r of a.daily) {
    const d = isoToDay(r.day);
    if (r.excluded) excluded.add(d);
    const o: Record<string, number> = {};
    for (const m of a.markers) if (typeof r[m.id] === 'number') o[m.id] = r[m.id] as number;
    panel.set(d, o);
  }
  const bands = new Map((a.dayLoads ?? []).map((x) => [x.day, effectiveBand(x)]));
  const p67 = quantile((a.dayLoads ?? []).filter((x) => x.countedLoad > 0).map((x) => x.countedLoad), c.load.bandPct.high);
  const loadUnits = new Map((a.dayLoads ?? []).filter((x) => x.countedLoad > 0).map((x) => [x.day, x.countedLoad / p67]));
  const groupOfDay = new Map([...bands].map(([d]) => [d, { group: 'run', share: 1 }]));
  const ev = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands, loadUnits, breakDay: -Infinity, asOf: lastDay, c });
  const statusWith = (evals: Analysis['evaluation']) => computeStatus(ev, evals, a.sessions, a.easyRun as never, a.recoveryGaps, lastDay, c, { bands, groupOfDay, primaryGroup: 'run' });
  it('past readings do not depend on a response fitted with later nights', () => {
    const base = statusWith(a.evaluation);
    // the evaluation's own (all-data) response, as later nights would change it
    const tampered = a.evaluation.map((e) => (e.response?.lags ? { ...e, response: { ...e.response, lags: e.response.lags.map((l) => ({ ...l, est: l.est * 10 })) } } : e));
    const other = statusWith(tampered);
    const f0 = base.flags.find((f) => f.marker === 'night_hr' && f.recent?.length)!;
    const f1 = other.flags.find((f) => f.marker === 'night_hr')!;
    expect(f0).toBeDefined();
    expect(f1.recent).toEqual(f0.recent);
    expect(f0.recent!.some((r) => Number.isFinite(r.z))).toBe(true);
  });
  it('round 4 M2: nor on the all-data sign of the response or its "changing" flag', () => {
    const base = statusWith(a.evaluation);
    const tampered = a.evaluation.map((e) => (e.response ? { ...e, changing: !e.changing, response: { ...e.response, beta12: -e.response.beta12 } } : e));
    const other = statusWith(tampered as never);
    const f0 = base.flags.find((f) => f.marker === 'night_hr' && f.recent?.length)!;
    const f1 = other.flags.find((f) => f.marker === 'night_hr')!;
    expect(f1.recent).toEqual(f0.recent);
  });
});
