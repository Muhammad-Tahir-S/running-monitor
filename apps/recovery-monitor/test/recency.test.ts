// Baselines, the normal range, weighting and the shrinkage arithmetic, on hand-built data.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  it('weights recent events more: the reported response moves towards a changed response, faster with a shorter half-life', () => {
    // sleeping HR rises by β × the previous day's load; β is 1 for the first 300 days and 3 after
    const panel: Panel = new Map();
    const loadUnits = new Map<number, number>();
    const r = rng(5);
    for (let d = 0; d < 400; d++) if (d % 3 === 0) loadUnits.set(d, 1 + r());
    for (let d = 0; d < 400; d++) panel.set(d, { night_hr: 50 + (d >= 300 ? 3 : 1) * (loadUnits.get(d - 1) ?? 0) + 0.3 * (r() - 0.5) });
    const ev = new MarkerEvaluator({ panel, excluded: new Set(), firstDay: 0, lastDay: 399, bands: new Map(), loadUnits, breakDay: -Infinity, asOf: 399, c });
    const at = (H: number) => ev.dl(night, 0, 399, (d) => 0.5 ** ((399 - d) / H))!.beta12;
    const flat = ev.dl(night, 0, 399)!.beta12;
    const slow = at(c.recency.responseHalfLifeDays), fast = at(c.recency.responseFastHalfLifeDays);
    expect(flat).toBeGreaterThan(1.2);
    expect(slow).toBeGreaterThan(flat);
    expect(fast).toBeGreaterThan(slow);
    expect(fast).toBeLessThan(3);
    expect(kishN([1, 0.5, 0.25])).toBeCloseTo((1.75 * 1.75) / (1 + 0.25 + 0.0625), 10);
    expect(weightedMean([2, 4], [1, 3])).toBeCloseTo(3.5, 10);
  });
  it('blends your estimate with the default', () => {
    expect(recoveryDays(10, 3, 2, 2, c)).toEqual({ easyDays: 3, source: 'blend' });
    expect(recoveryDays(5, 3, 2, 2, c)).toEqual({ easyDays: 2, source: 'research default' });
    expect(recoveryDays(40, 1, 3, 3, c)).toEqual({ easyDays: 1, source: 'your data' });
    expect(recoveryDays(20, 0, 2, 2, c)).toEqual({ easyDays: 1, source: 'blend' });
  });
});

describe('config', () => {
  it('has no dead keys: every config key is read by the engine, the app or the CLI', () => {
    const src = ['src/engine', 'src/app', 'src/ui', 'cli']
      .flatMap((d) => readdirSync(join(__dirname, '..', d), { recursive: true }).map((f) => join(__dirname, '..', d, String(f))))
      .filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('config.ts'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n') + readFileSync(join(__dirname, '../src/engine/config.ts'), 'utf8').split('export function validateConfig')[1];
    const dead: string[] = [];
    const walk = (o: Record<string, unknown>, path: string, record: boolean) => {
      for (const [k, v] of Object.entries(o)) {
        // keys of lookup tables (by sex, by band, by group) are read by index, not by name
        if (!record && !new RegExp(`\\b${k}\\b`).test(src)) dead.push(`${path}${k}`);
        if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, `${path}${k}.`, ['trimp', 'defaultEasyDays', 'strengthEasyDays', 'longAbsMinByGroup', 'longMinKmByGroup', 'male', 'female', 'unknown'].includes(k));
      }
    };
    walk(c as unknown as Record<string, unknown>, '', false);
    expect(dead).toEqual([]);
  });
  it('refuses a response half-life below its floor', () => {
    expect(() => validateConfig(c)).not.toThrow();
    expect(() => validateConfig({ ...c, recency: { ...c.recency, responseHalfLifeDays: 90 } })).toThrow();
  });
});
