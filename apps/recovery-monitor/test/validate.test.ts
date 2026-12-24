// The validator (cli/validate.ts) on synthetic exports: planted effects are recovered and the output holds aggregates
// only (no dates, no per-day values).
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { renderValidation, validate } from '../cli/validate';
import { synthExport, type SynthOptions } from './synth';

async function raw(o: SynthOptions) {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return parseExport(chunks(), { totalBytes: bytes.length, isZip: false });
}
const me = { dob: '1988-03-01', sex: 'male' as const };

describe('validator', async () => {
  const v = validate(await raw({ speed: true, steps: true, structures: ['steady', 'rw4:1', 'rw9:1', 'int4x4walk3'], ratings: 'all', loadResponse: { perTrimp: 0.03 }, hrBump: [0, 0], respBump: 0, me, days: 360 }), undefined, { reps: 200 });
  const check = (id: string) => v.checks.find((x) => x.id === id)!;

  it('finds every synthetic run–walk and interval session from speed alone', () => {
    expect(check('structure').result).toBe('pass');
    expect(check('structure').value).toMatch(/^1\.00 /);
  });
  it('separates rated-hard from rated-easy runs with the heart-rate rule', () => {
    expect(check('hard-rule').result).toBe('pass');
  });
  it('recovers a planted load response out of sample, and all history is not beaten by faster forgetting', () => {
    expect(check('oos-night_hr').result).toBe('pass');
    expect(check('recency').result).toBe('pass');
    const schemes = v.recency.filter((r) => r.marker === 'night_hr').map((r) => r.scheme);
    expect(schemes).toEqual(['all', 'hl365', 'hl180', 'hl120', 'hl60', 'win90']);
  });
  it('reports the change check history for qualified markers', () => {
    expect(v.changeCheck.some((x) => x.marker === 'night_hr')).toBe(true);
    expect(check('change-check').result).not.toBe('warn');
  });
  it('holds no dates and no per-day values', () => {
    const out = JSON.stringify(v) + renderValidation(v);
    expect(out).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(JSON.stringify(v)).not.toMatch(/"(day|date|daily|values|readings)"/);
    expect(v.recency.length).toBeLessThan(40);
  });
  it('is deterministic', async () => {
    const w = validate(await raw({ speed: true, steps: true, structures: ['steady', 'rw4:1', 'rw9:1', 'int4x4walk3'], ratings: 'all', loadResponse: { perTrimp: 0.03 }, hrBump: [0, 0], respBump: 0, me, days: 360 }), undefined, { reps: 200 });
    expect(JSON.stringify(w)).toBe(JSON.stringify(v));
  });
});
