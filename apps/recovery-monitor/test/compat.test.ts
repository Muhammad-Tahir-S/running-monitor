// Older saved analyses keep loading: missing new fields stay missing, and the analysis is marked legacy.
import { describe, expect, it } from 'vitest';
import { upgradeAnalysis, isLegacy } from '../src/app/compat';
import { ENGINE_VERSION, SCHEMA_VERSION } from '../src/engine/config';
import type { Analysis } from '../src/engine/types';

/** a minimal schema-1 shaped analysis, built by hand (no real data) */
const v1 = (): Analysis =>
  ({
    schemaVersion: 1,
    engineVersion: '0.4.0',
    configHash: 'x',
    inputFingerprint: 'y',
    generatedFor: { firstDay: '2026-01-01', lastDay: '2026-03-01', asOf: '2026-03-01' },
    config: {},
    audit: {},
    refs: { hrMax: 190, hrRest: 60 },
    sessions: [],
    markers: [],
    daily: [],
    evaluation: [],
    trajectories: [],
    dl: [],
    easyRun: { residualByRun: [{ sessionId: 1, day: 20500, resid: 1, daysSince: 3, kmh: 9 }], bins: [], noiseSd: 2 },
    recoveryGaps: [{ cls: 'hard', easyDays: 2, source: 'research default', detail: '' }],
    status: { recommendation: { level: 'green', text: 'Clear', reasons: [] }, flags: [], recovery: { lastDemanding: { date: '2026-02-27', cls: 'hard' } } },
    weekly: [],
    monthly: [],
    plan: null,
    conclusions: [],
  }) as unknown as Analysis;

describe('upgradeAnalysis', () => {
  it('marks an older analysis as legacy and leaves new fields missing', () => {
    const a = upgradeAnalysis(v1());
    expect(isLegacy(a)).toBe(true);
    expect(a.legacy).toEqual({ schema: 1, engine: '0.4.0' });
    expect((a.easyRun as { readings?: unknown }).readings).toBeUndefined();
    expect((a.status as { recommendation: { confidence?: string } }).recommendation.confidence).toBeUndefined();
    expect((a.easyRun as { residualByRun: unknown[] }).residualByRun.length).toBe(1);
  });
  it('leaves a current analysis untouched', () => {
    const cur = { ...v1(), schemaVersion: SCHEMA_VERSION, engineVersion: ENGINE_VERSION } as Analysis;
    expect(upgradeAnalysis(cur)).toBe(cur);
    expect(isLegacy(cur)).toBe(false);
  });
});

describe('upgradeAnalysis: class-based recovery gaps', () => {
  it('maps old class rows to load bands of the main activity', () => {
    const a = upgradeAnalysis(v1());
    expect(a.recoveryGaps[0]).toMatchObject({ key: 'high·run', band: 'high', group: 'run', easyDays: 2, cls: 'hard', source: 'research default' });
    expect((a.status as { recovery: { lastDemanding: { band: string } } }).recovery.lastDemanding.band).toBe('high');
  });
});
