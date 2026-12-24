// Every screen renders without throwing, for very different exports and for an analysis saved by an older engine.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { upgradeAnalysis } from '../src/app/compat';
import type { Analysis } from '../src/engine/types';
import { Today } from '../src/ui/today';
import { Markers, Recovery, Trends, MarkerDetail } from '../src/ui/insights';
import { Log } from '../src/ui/training';
import { Activities } from '../src/ui/activities';
import { HowItWorks, YourData } from '../src/ui/data';
import { CompareRuns, Progress, Records, RunView } from '../src/ui/performance';
import { synthExport, type SynthOptions } from './synth';

// the small part of the browser the screens touch while rendering
const g = globalThis as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

async function run(o: SynthOptions): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}

function screens(a: Analysis) {
  const go = () => undefined;
  const today = a.generatedFor.asOf;
  const out: [string, JSX.Element][] = [
    ['Today', <Today a={a} plan={null} raw={null} today={today} go={go} openUpdate={go} />],
    ['Markers', <Markers a={a} go={go} />],
    ['Recovery', <Recovery a={a} />],
    ['Trends', <Trends a={a} />],
    ['Log', <Log a={a} />],
    ['Activities', <Activities a={a} />],
    ['YourData', <YourData a={a} source="test" today={today} openUpdate={go} account={{ kind: 'local' }} />],
    ['HowItWorks', <HowItWorks a={a} />],
    ['RunView', <RunView a={a} go={go} />],
    ['Compare', <CompareRuns a={a} go={go} />],
    ['Progress', <Progress a={a} />],
    ['Records', <Records a={a} go={go} />],
  ];
  for (const e of a.evaluation.slice(0, 4)) out.push([`MarkerDetail ${e.id}`, <MarkerDetail a={a} e={e} />]);
  return out;
}

describe('every screen renders', async () => {
  const cases: [string, SynthOptions][] = [
    ['runner with speed and structures', { speed: true, steps: true, structures: ['steady', 'rw4:1', 'int4x4walk3'], me: { dob: '1988-03-01', sex: 'male' }, days: 120 }],
    ['no watch', { noWatch: true, sport: 'lift', ratings: 'none', days: 80 }],
    ['ring only overnight', { ring: {}, days: 80 }],
    ['menstrual cycle', { menstrual: { cycleDays: 28, lutealTempC: 0.45, lutealHr: 3 }, days: 120 }],
    ['new user', { days: 10 }],
  ];
  for (const [name, o] of cases)
    it(name, async () => {
      const a = upgradeAnalysis(await run(o));
      for (const [screen, el] of screens(a)) expect(() => renderToString(el), screen).not.toThrow();
    });
  it('an analysis saved by engine 0.10.1 (schema 3: no running time, artefacts or per-workout labels)', async () => {
    const cur = await run({ speed: true, structures: ['steady', 'rw4:1'], days: 90 });
    const old = JSON.parse(JSON.stringify(cur)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    old.schemaVersion = 3;
    old.engineVersion = '0.10.1';
    delete old.performance.artefacts;
    for (const r of old.performance.runs) for (const k of ['runningMin', 'movingPaceSecKm', 'artefactSec']) delete r[k];
    for (const s of old.sessions) delete s.partLabels;
    for (const f of old.status.flags) for (const k of ['expected', 'cluster']) delete f[k];
    delete old.config.compare.windowDays;
    const a = upgradeAnalysis(old as Analysis);
    expect(a.legacy).toEqual({ schema: 3, engine: '0.10.1' });
    for (const [screen, el] of screens(a)) expect(() => renderToString(el), screen).not.toThrow();
  });
  it('an analysis saved by engine 0.4.0 (schema 1 shape)', async () => {
    const cur = await run({ days: 120 });
    // strip what schema 1 did not have, and restore its shapes
    const old = JSON.parse(JSON.stringify(cur)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    old.schemaVersion = 1;
    old.engineVersion = '0.4.0';
    for (const k of ['anchors', 'profile', 'dayLoads', 'comparisons', 'breaks', 'capabilities', 'inputsHash', 'extSources']) delete old[k];
    old.recoveryGaps = [{ cls: 'hard', easyDays: 2, source: 'research default', detail: 'x' }];
    old.status.recovery.lastDemanding = old.status.recovery.lastDemanding ? { date: old.status.recovery.lastDemanding.date, cls: 'hard' } : null;
    delete old.status.recommendation.confidence;
    delete old.status.recommendation.used;
    delete old.easyRun.readings;
    delete old.easyRun.families;
    for (const s of old.sessions) {
      delete s.label;
      delete s.load;
      delete s.dayBand;
    }
    for (const t of old.trajectories) if (t.cls === 'high') t.cls = 'hard';
    for (const e of old.evaluation) for (const k of ['response', 'fullHistory', 'halves', 'oosR2', 'noiseScope', 'changing', 'halfLifeUsed']) delete e[k];
    if (old.performance) {
      delete old.performance.zoneEdgesLatest;
      old.performance.zonesPct = [0.6, 0.7, 0.8, 0.9];
      for (const r of old.performance.runs) delete r.label;
    }
    for (const l of old.load ?? []) {
      l.chronic = l.fitness * 7;
      delete l.fitness;
      delete l.fatigue;
    }
    const a = upgradeAnalysis(old as Analysis);
    expect(a.legacy).toEqual({ schema: 1, engine: '0.4.0' });
    for (const [screen, el] of screens(a)) expect(() => renderToString(el), screen).not.toThrow();
  });
});
