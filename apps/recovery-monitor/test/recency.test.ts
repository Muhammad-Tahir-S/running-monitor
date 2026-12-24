// Baselines, the normal range, weighting and the shrinkage arithmetic, on hand-built data.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c, validateConfig } from '../src/engine/config';
import { MarkerEvaluator, type Panel } from '../src/engine/evaluate';
import { recoveryDays } from '../src/engine/recovery';
import { kishN, rng, weightedMean } from '../src/engine/stats';
import { markerById } from '../src/engine/markers';
import type { Band } from '../src/engine/load';

const night = markerById('night_hr');
function evaluator(values: Map<number, number>, high: number[] = [], firstDay = 0, lastDay = 300) {
  const panel: Panel = new Map([...values].map(([d, v]) => [d, { night_hr: v }]));
  const bands = new Map<number, Band>(high.map((d) => [d, 'high']));
  return new MarkerEvaluator({ panel, excluded: new Set(), firstDay, lastDay, bands, loadUnits: new Map(), breakDay: -Infinity, asOf: lastDay, c });
}

describe('baseline', () => {
  it('leaves out nights 1–2 after a high-load day', () => {
    const v = new Map(Array.from({ length: 30 }, (_, d) => [d, 50] as [number, number]));
    v.set(22, 60);
    expect(evaluator(v, [20]).baseline(25, night)).toBe(50);
  });
  it('is the 10-day half-life weighted mean of prior nights', () => {
    const v = new Map(Array.from({ length: 60 }, (_, d) => [d, d >= 50 ? 60 : 50] as [number, number]));
    const b = evaluator(v).baseline(60, night);
    let s = 0, sw = 0;
    for (let d = 60 - c.recency.baselineLookbackDays; d < 60; d++) {
      if (d < 0) continue;
      const w = 0.5 ** ((60 - d) / c.recency.baselineHalfLifeDays);
      s += w * (d >= 50 ? 60 : 50);
      sw += w;
    }
    expect(Math.abs(b - s / sw)).toBeLessThan(0.1);
    expect(b).toBeGreaterThan(55);
    expect(b).toBeLessThan(60);
  });
  it('needs 5 nights', () => {
    const v = new Map([[1, 50], [2, 50], [3, 50], [4, 50]] as [number, number][]);
    expect(Number.isNaN(evaluator(v).baseline(5, night))).toBe(true);
  });
});

describe('normal range', () => {
  const r = rng(3);
  const gauss = () => {
    let u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  };
  it('uses the last 90 days of clean nights', () => {
    const v = new Map<number, number>();
    for (let d = 0; d < 200; d++) v.set(d, 50 + (d >= 110 ? 1 : 3) * gauss());
    const n = evaluator(v, [], 0, 199).noise(night, 199);
    expect(n.scope).toBe('window');
    expect(Math.abs(n.sd - 1)).toBeLessThan(0.2);
  });
  it('falls back to all history with fewer than 20 clean nights', () => {
    const v = new Map<number, number>();
    for (let d = 0; d < 200; d++) if (d < 100 || d >= 185) v.set(d, 50 + gauss());
    const n = evaluator(v, [], 0, 199).noise(night, 199);
    expect(n.scope).toBe('all-history');
  });
});

describe('weights and shrinkage', () => {
  it('weights old events with a 365-day half-life and counts the effective n', () => {
    expect(0.5 ** (400 / c.recency.responseHalfLifeDays)).toBeCloseTo(0.468, 3);
    expect(weightedMean([2, 4], [1, 3])).toBeCloseTo(3.5, 10);
    const w = [1, 0.5, 0.25];
    expect(kishN(w)).toBeCloseTo((1.75 * 1.75) / (1 + 0.25 + 0.0625), 10);
  });
  it('blends your estimate with the default', () => {
    expect(recoveryDays(10, 3, 2, 2, c)).toEqual({ easyDays: 3, source: 'blend' });
    expect(recoveryDays(5, 3, 2, 2, c)).toEqual({ easyDays: 2, source: 'research default' });
    expect(recoveryDays(40, 1, 3, 3, c)).toEqual({ easyDays: 1, source: 'your data' });
    expect(recoveryDays(20, 0, 2, 2, c)).toEqual({ easyDays: 1, source: 'blend' });
  });
});

describe('config', () => {
  it('keeps every recency window at its R4 value', () => {
    expect(c.recency.baselineHalfLifeDays).toBe(10);
    expect(c.recency.baselineMinNights).toBe(5);
    expect(c.recency.noiseWindowDays).toBe(90);
    expect(c.recency.noiseMinCleanNights).toBe(20);
    expect(c.recency.responseHalfLifeDays).toBe(365);
    expect(c.recency.responseMinHalfLifeDays).toBe(180);
    expect(c.recency.responseFastHalfLifeDays).toBe(120);
    expect(c.recency.responseMinEffN).toBe(8);
    expect(c.recency.reset.gapDays).toBe(56);
    expect(c.anchors.hrMaxDays).toBe(730);
    expect(c.anchors.restDays).toBe(60);
    expect([c.anchors.thresholdDays, c.anchors.thresholdFallbackDays]).toEqual([180, 365]);
    expect([c.anchors.easyDays, c.anchors.easyFallbackDays]).toEqual([90, 180]);
    expect([c.easyRun.refDays, c.easyRun.refFallbackDays]).toEqual([90, 180]);
    expect(c.classify.typicalWindowDays).toBe(90);
    expect(c.load.bandDays).toBe(90);
    expect([c.load.factorDays, c.load.factorMinSessions]).toEqual([180, 10]);
  });
  it('refuses a response half-life below its floor', () => {
    expect(() => validateConfig(c)).not.toThrow();
    expect(() => validateConfig({ ...c, recency: { ...c.recency, responseHalfLifeDays: 90 } })).toThrow();
  });
});
