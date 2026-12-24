// Round 2, B1: records must not come from sensor glitches. The watch's own running-speed samples once jumped from
// walking to 28.7, 31.1, 35.2, 34.0, 23.1 and 16.2 km/h over ~15 s and back, which made a 12.0 s "100 m record".
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig as c } from '../src/engine/config';
import { consistentRecords, flagSamples } from '../src/engine/artefacts';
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

describe('B1: the checks one by one', () => {
  const t = Array.from({ length: 30 }, (_, i) => i * 2.5);
  const walk = t.map(() => 3.5);
  it('rejects the spike by acceleration and ceiling, and its tail as an excursion', () => {
    const v = [...walk];
    SPIKE.forEach((x, j) => (v[10 + j] = x));
    const why = flagSamples(t, v, 22, null, c);
    expect(why.slice(10, 16).every((w) => w !== null)).toBe(true);
    expect(why.filter((w) => w !== null)).toHaveLength(6);
  });
  it('keeps a real change of pace that holds', () => {
    const v = t.map((_, i) => (i < 10 ? 4 : 12 + 0.1 * (i % 3)));
    expect(flagSamples(t, v, 22, null, c).every((w) => w === null)).toBe(true);
  });
  it('rejects what the GPS route contradicts', () => {
    const v = t.map((_, i) => (i === 12 ? 19 : 10));
    const gps = new Float64Array(80).fill(10);
    expect(flagSamples(t, v, 30, gps, c)[12]).toBe('gps');
    expect(flagSamples(t, v, 30, gps, c).filter((w) => w !== null)).toHaveLength(1);
  });
  it('keeps records consistent across distances', () => {
    const r = (meters: number, sec: number) => ({ meters, sec });
    const cands = new Map([
      [100, [r(100, 12), r(100, 20)]],
      [200, [r(200, 45)]],
      [400, [r(400, 95)]],
    ]);
    const { chosen, dropped } = consistentRecords(cands, c.performance!.artefact.consistencyRatio);
    expect(chosen.get(100)!.sec).toBe(20); // 12 s implies 30 km/h against 16 km/h over 200 m
    expect(dropped).toBe(1);
  });
});
