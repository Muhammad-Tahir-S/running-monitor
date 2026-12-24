// Round 2, B2: run metrics are over running seconds; walk breaks inside a run do not feed its pace, heart rate,
// power, efficiency or decoupling. Moving time and running time are reported separately.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { synthExport } from './synth';

describe('B2: run metrics over running seconds', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 60, speed: true, structures: ['rw4:1'], seed: 3 }));
  async function* chunks() {
    yield bytes;
  }
  const a = analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
  const rw = a.performance!.runs.filter((r) => r.structure.family === 'run-walk');
  it('reports moving time and running time separately', () => {
    expect(rw.length).toBeGreaterThan(5);
    for (const r of rw) {
      expect(r.runningMin!).toBeGreaterThan(0);
      expect(r.runningMin!).toBeLessThan(r.movingMin - 2); // the walks are moving but not running
      expect(r.movingPaceSecKm!).toBeGreaterThan(r.paceSecKm + 10);
    }
  });
  it('heart rate and pace are the running values, not diluted by the walks', () => {
    for (const r of rw) {
      expect(Math.abs(r.hrAvg - r.runHr)).toBeLessThan(2.5);
      expect(Math.abs(r.paceSecKm - r.runPaceSecKm)).toBeLessThan(12);
    }
  });
});
