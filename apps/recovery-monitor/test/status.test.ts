// The decision table on plain objects: a run-level reading can raise amber, never red.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { decideStatus, type DecisionInput } from '../src/engine/status';
import type { Tier } from '../src/engine/types';

const night = (marker: string, tier: Tier, z: number, zPrev = 0) => ({ marker, label: marker, tier, z, zPrev, detail: '' });
const noRecovery: DecisionInput['recovery'] = { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 };
const input = (p: Partial<DecisionInput>): DecisionInput => ({ illness: { flag: false, detail: '' }, overnight: [], run: null, recovery: noRecovery, c, ...p });
const run = (z: number) => ({ z, detail: 'run', tier: 'dependable' as Tier });

describe('decideStatus', () => {
  it('notes but does not act on an uncorroborated easy-run reading', () => {
    const d = decideStatus(input({ run: run(2.6), overnight: [night('night_resp', 'dependable', 0.3), night('night_hr', 'supporting', 0.5)] }));
    expect(d.level).toBe('green');
    expect(d.runCorroborated).toBe(false);
    expect(d.reasons.join(' ')).toMatch(/noted, not acted on/);
  });
  it('raises amber when an overnight marker agrees with the run', () => {
    const d = decideStatus(input({ run: run(2.6), overnight: [night('night_resp', 'dependable', 0.2), night('night_hr', 'supporting', 0.9)] }));
    expect(d.level).toBe('amber');
    expect(d.runCorroborated).toBe(true);
  });
  it('one dependable marker at red level that did not repeat is amber', () => {
    expect(decideStatus(input({ overnight: [night('night_resp', 'dependable', 2.3, 1.0)] })).level).toBe('amber');
  });
  it('one dependable marker at red level two days running is red', () => {
    expect(decideStatus(input({ overnight: [night('night_resp', 'dependable', 2.3, 2.1)] })).level).toBe('red');
  });
  it('two dependable markers at red level are red', () => {
    expect(decideStatus(input({ overnight: [night('night_resp', 'dependable', 2.1), night('night_hr', 'dependable', 2.0)] })).level).toBe('red');
  });
  it('makes no call from a run reading alone', () => {
    const d = decideStatus(input({ run: run(1.0), overnight: [night('night_resp', 'dependable', NaN)] }));
    expect(d.level).toBe('none');
    expect(decideStatus(input({ run: run(3) })).level).toBe('none');
  });
  it('is amber inside the recovery window even when all is green', () => {
    const d = decideStatus(input({ overnight: [night('night_resp', 'dependable', 0.1)], recovery: { lastDemanding: { date: '2026-12-22', cls: 'hard' }, easyDaysNeeded: 2, earliestHard: '2026-12-25', daysUntil: 1 } }));
    expect(d.level).toBe('amber');
  });
  it('lists the markers used with their z-scores and a confidence line', () => {
    const d = decideStatus(input({ run: run(0.4), overnight: [night('night_resp', 'dependable', 0.3)] }));
    expect(d.used).toEqual([{ marker: 'night_resp', z: 0.3 }, { marker: 'easy_hr', z: 0.4 }]);
    expect(d.confidence).toMatch(/nudge/);
  });
});

describe('illness screen', async () => {
  const { illnessScreen } = await import('../src/engine/status');
  it('needs wrist temperature up together with sleeping HR or breathing rate', () => {
    expect(illnessScreen(0.6, [{ marker: 'night_hr', label: 'Sleeping heart rate', z: 1.3 }], c).flag).toBe(true);
    expect(illnessScreen(0.6, [{ marker: 'apple_rhr', label: 'Apple resting heart rate', z: 2.5 }], c).flag).toBe(false);
    expect(illnessScreen(0.4, [{ marker: 'night_hr', label: 'Sleeping heart rate', z: 2 }], c).flag).toBe(false);
  });
});

describe('plan spacing with load bands', async () => {
  const { trackPlan, validatePlan } = await import('../src/engine/plan');
  const plan = validatePlan({ name: 'p', days: [{ date: '2026-03-11', kind: 'key', title: 'Intervals' }] });
  const base = { asOf: '2026-03-10', asOfDay: Math.round(Date.parse('2026-03-10T00:00:00Z') / 864e5), flags: [], illness: { flag: false, detail: '' }, recommendation: { level: 'green', text: '', reasons: [] }, volumeGate: { ok: true, detail: [] } };
  it('warns about a key session the day after a high-load run (band gaps)', () => {
    const status = { ...base, recovery: { lastDemanding: { date: '2026-03-10', cls: 'hard', band: 'high', group: 'run' }, easyDaysNeeded: 2, earliestHard: null, daysUntil: 0 } };
    const r = trackPlan(plan, [], [{ key: 'high·run', band: 'high', group: 'run', easyDays: 2 }], status as never, '2026-03-10');
    expect(r.upcoming[0].warnings[0]).toMatch(/only 0 easy day\(s\).*suggests 2/);
  });
  it('does the same with older class-based gaps', () => {
    const status = { ...base, recovery: { lastDemanding: null, easyDaysNeeded: 0, earliestHard: null, daysUntil: 0 } };
    const day = base.asOfDay;
    const sessions = [{ id: 1, day, date: '2026-03-10', cls: 'hard', counts: true, group: 'run', parts: [], types: ['Running'] }];
    const r = trackPlan(plan, sessions as never, [{ cls: 'hard', easyDays: 2 }], status as never, '2026-03-10');
    expect(r.upcoming[0].warnings[0]).toMatch(/only 0 easy day\(s\).*suggests 2/);
  });
});
