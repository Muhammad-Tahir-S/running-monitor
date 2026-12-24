// Round 4 review (I7): missing power is not contradiction when the run is only partly covered, cadence decides when
// power has no verdict, and a clear cadence contradiction vetoes power.
import { describe, expect, it } from 'vitest';
import { defaultConfig as c } from '../src/engine/config';
import { flagSamples } from '../src/engine/artefacts';

function jog(opts: { coverEvery: number; coverOf: number; cadence: number; fast?: number; powerFast?: number }) {
  const t: number[] = [], v: number[] = [], power: number[] = [];
  for (let s = 0; s < 600; s++) {
    t.push(s);
    const fast = s >= 300 && s < 320;
    const sp = fast ? (opts.fast ?? 22) : 10;
    v.push(sp);
    power.push(s % opts.coverOf < opts.coverEvery ? (fast ? (opts.powerFast ?? sp) : sp) * 12 : NaN);
  }
  return flagSamples(t, v, 26, { power, wPerKmh: 12, hasPower: true, cadence: new Float64Array(600).fill(opts.cadence), hr: new Float64Array(600).fill(150) }, c);
}

describe('round 4: power and cadence evidence', () => {
  it('a real stride with power on half the samples keeps all 20 s (cadence backs it)', () => {
    const f = jog({ coverEvery: 2, coverOf: 4, cadence: 170 });
    expect(f.why.slice(300, 320).filter(Boolean)).toEqual([]);
  });
  it('missing power still contradicts where the watch wrote power on nearly every sample around it', () => {
    // full coverage except the stride itself: the watch left power out of seconds it did not trust
    const t: number[] = [], v: number[] = [], power: number[] = [];
    for (let s = 0; s < 600; s++) {
      t.push(s);
      const fast = s >= 300 && s < 304;
      v.push(fast ? 31 : 10);
      power.push(fast ? NaN : 120);
    }
    const f = flagSamples(t, v, 26, { power, wPerKmh: 12, hasPower: true, cadence: new Float64Array(0), hr: new Float64Array(600).fill(150) }, c);
    expect(f.why.slice(300, 303)).toEqual(['power', 'power', 'power']);
  });
  it('walking cadence vetoes power that "matches" the speed', () => {
    const f = jog({ coverEvery: 4, coverOf: 4, cadence: 110 });
    expect(f.why.slice(300, 320).every((w) => w === 'cadence')).toBe(true);
  });
});
