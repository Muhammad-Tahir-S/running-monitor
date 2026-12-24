// Personal anchors on hand-built candidates (no XML).
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { anchorChanges, csFit, csFrom, hrMaxFrom, hrRestFrom, lthrFrom, peakCandidate, type BestEffort, type LthrCandidate } from '../src/engine/anchors';

const E = 20000; // an arbitrary day number
const peaks = (vs: number[], day = E - 10) => vs.map((v) => ({ day, v }));

describe('HRmax', () => {
  it('takes the 2nd-highest validated peak when it is plausible for the age', () => {
    const v = hrMaxFrom(peaks([231, 186, 185, 184]), 38, E, c);
    expect(c.anchors.tanakaA - c.anchors.tanakaB * 38).toBeCloseTo(181.4, 6);
    expect(v.value).toBe(186);
    expect(v.confidence).toBe('high');
  });
  it('drops a second spike far above the age prior', () => {
    const v = hrMaxFrom(peaks([231, 229, 186]), 38, E, c);
    expect(v.value).toBe(186);
    expect(v.flags).toContain('possible-artefact');
  });
  it('uses the age prior for someone who never goes hard', () => {
    const v = hrMaxFrom(peaks([133, 131]), 60, E, c);
    expect(v.value).toBeCloseTo(166, 6);
    expect(v.confidence).toBe('low');
    expect(v.detail).toMatch(/estimated from age/);
    // their easy rides (117 bpm) are not hard: below 0.95 × the fallback LTHR
    const l = lthrFrom([], [], v.value, E, c);
    expect(117).toBeLessThan(c.classify.hardNearLtFrac * l.value);
    expect(c.classify.hardNearLtFrac * l.value).toBeCloseTo(0.95 * 0.88 * 166, 6);
  });
  it('falls back to 190 with no date of birth and no peaks', () => {
    const v = hrMaxFrom([], NaN, E, c);
    expect(v.value).toBe(190);
    expect(v.confidence).toBe('default');
  });
  it('rejects a workout maximum far above the workout average', () => {
    expect(Number.isNaN(peakCandidate([{ watch: true, dense: false, hr30Max: NaN, hrMax: 200, hrAvg: 120 }], c))).toBe(true);
    expect(peakCandidate([{ watch: true, dense: false, hr30Max: NaN, hrMax: 180, hrAvg: 150 }], c)).toBe(180);
    expect(Number.isNaN(peakCandidate([{ watch: false, dense: false, hr30Max: NaN, hrMax: 180, hrAvg: 150 }], c))).toBe(true);
  });
  it('ignores peaks older than 24 months', () => {
    const v = hrMaxFrom([...peaks([205, 204], E - 800), ...peaks([186, 185, 184])], 38, E, c);
    expect(v.value).toBe(185);
  });
});

describe('resting HR', () => {
  it("uses Apple's resting HR over 60 days", () => {
    const v = hrRestFrom(Array.from({ length: 60 }, (_, i) => ({ day: E - i, v: 66 })), [], E, c);
    expect(v.value).toBe(66);
    expect(v.confidence).toBe('high');
  });
  it('falls back to the sleeping floor + 4', () => {
    const v = hrRestFrom([], Array.from({ length: 30 }, (_, i) => ({ day: E - i, v: 58 })), E, c);
    expect(v.value).toBe(62);
    expect(v.confidence).toBe('low');
  });
});

describe('LTHR', () => {
  const effort = (p: Partial<LthrCandidate>): LthrCandidate => ({ day: E - 20, min: 30, hr20Best: NaN, last20: NaN, mean: 160, effort: NaN, continuous: true, dense: true, ...p });
  it('takes the last 20 minutes of a hard 30-minute effort', () => {
    const v = lthrFrom([effort({ effort: 8, last20: 165 })], [], 190, E, c);
    expect(v.value).toBe(165);
    expect(v.confidence).toBe('medium');
  });
  it('is confident when two efforts agree', () => {
    const v = lthrFrom([effort({ effort: 8, last20: 165 }), effort({ day: E - 40, effort: 8, last20: 163 })], [], 190, E, c);
    expect(v.value).toBe(165);
    expect(v.confidence).toBe('high');
  });
  it('falls back to 0.88 × HRmax with only easy efforts', () => {
    const v = lthrFrom([effort({ min: 25, hr20Best: 0.75 * 190, mean: 0.74 * 190 })], [], 190, E, c);
    expect(v.value).toBeCloseTo(0.88 * 190, 6);
    expect(v.confidence).toBe('low');
  });
  it('flags anchors that disagree with your ratings', () => {
    const rated = [146, 148, 150, 150, 152, 150].map((hr, i) => ({ day: E - i - 1, effort: 3, hr }));
    const v = lthrFrom([effort({ effort: 8, last20: 160 })], rated, 190, E, c);
    expect(v.value).toBe(160);
    expect(v.flags).toContain('anchors-disagree-with-ratings');
    expect(v.confidence).toBe('low');
  });
});

describe('critical speed', () => {
  const pts = (cs: number, d: number) => [3, 6, 12].map((min) => ({ min, kmh: ((cs / 3.6) * min * 60 + d) / (min * 60) * 3.6 }));
  it('recovers CS and D′ from best 3, 6 and 12 minutes', () => {
    const f = csFit(pts(12, 200))!;
    expect(Math.abs(f.cs - 12)).toBeLessThan(0.05);
    expect(Math.abs(f.dPrime - 200)).toBeLessThan(5);
  });
  it('falls back to the speed at LTHR when D′ comes out negative', () => {
    const best: BestEffort[] = pts(12, -150).map((p) => ({ workoutId: 1, day: E - 5, min: p.min, value: p.kmh, hr: 170, effort: 8 }));
    const steady = Array.from({ length: 8 }, (_, i) => ({ day: E - 10 - i, kmh: 9 + 0.2 * i, hr: 130 + 5 * (0.2 * i) }));
    const v = csFrom(best, steady, 160, E, c);
    expect(v.source).toBe('speed-at-lthr');
    expect(v.value).toBeCloseTo(9 + 30 / 5, 4);
    expect(v.confidence).toBe('low');
  });
});

describe('anchor changes', () => {
  it('dates a change between checkpoints', () => {
    const cp = (asOf: string, lthrRun: number) => ({ asOf, hrMax: 190, hrRest: 60, lthrRun, lthrCycle: NaN, cs: NaN });
    const ch = anchorChanges([cp('2026-08-31', 158), cp('2026-09-30', 158), cp('2026-10-31', 166)], c);
    expect(ch).toEqual([{ anchor: 'LTHR (run)', from: 158, to: 166, date: '2026-10-31' }]);
  });
});
