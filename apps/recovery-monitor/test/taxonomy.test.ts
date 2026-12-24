// The session label (sport / structure / intensity / duration) and like-for-like comparison.
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig as c } from '../src/engine/config';
import { peersOf } from '../src/engine/compare';
import { hrOscillations, labelText, type SessionLabel } from '../src/engine/taxonomy';
import { quantile } from '../src/engine/stats';
import type { Analysis, Session } from '../src/engine/types';
import { synthExport, type SynthOptions } from './synth';

async function run(o: SynthOptions): Promise<Analysis> {
  const bytes = new TextEncoder().encode(synthExport(o));
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}
const me = { dob: '1988-03-01', sex: 'male' as const };
const all = (a: Analysis) => [...(a.earlierSessions ?? []), ...a.sessions];

describe('labels for runs', async () => {
  const a = await run({ speed: true, steps: true, structures: ['steady', 'rw4:1', 'rw9:1', 'int4x4walk3'], me, days: 240 });
  const runs = all(a).filter((s) => s.group === 'run' && s.label);
  it('labels easy run–walks by pattern and the 4 × 4 session as intervals', () => {
    const rw4 = runs.filter((s) => s.label!.pattern === 'run-walk 4:1');
    const rw9 = runs.filter((s) => s.label!.pattern === 'run-walk 9:1');
    expect(rw4.length).toBeGreaterThan(10);
    expect(rw9.length).toBeGreaterThan(10);
    for (const s of [...rw4, ...rw9]) expect(s.label!.text).toMatch(/^Run \/ Run–walk (4|9):1 \/ Easy \/ /);
    const ints = runs.filter((s) => s.label!.family === 'intervals');
    expect(ints.length).toBeGreaterThan(5);
    for (const s of ints) expect(s.label!.text).toMatch(/^Run \/ Intervals medium \/ Hard \/ /);
  });
  it('never compares across structure families, and 4:1 only with 4:1 at L1 and L2', () => {
    const byId = new Map(all(a).map((s) => [s.id, s]));
    let checked = 0;
    for (const cmp of a.comparisons ?? []) {
      const t = byId.get(cmp.sessionId)!;
      for (const id of cmp.peerIds) {
        const p = byId.get(id)!;
        expect(p.label!.family).toBe(t.label!.family);
        expect(p.group).toBe(t.group);
        if (t.label!.pattern === 'run-walk 4:1' && (cmp.level === 'L1' || cmp.level === 'L2')) expect(p.label!.pattern).toBe('run-walk 4:1');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('comparison levels', () => {
  const ses = (id: number, day: number, pattern: string, min = 40): Session =>
    ({ id, day, group: 'run', groupMin: min, cls: 'easy', label: { sport: 'run', family: 'run-walk', pattern, intensity: 'easy', intensityBasis: 'hr', domainMin: { easy: min, moderate: 0, hard: 0 }, duration: 'normal', typMin: min, text: '' } as SessionLabel }) as unknown as Session;
  it('falls back to the run–walk family when there are too few runs of the same pattern', () => {
    const target = ses(10, 1000, 'run-walk 9:1', 60);
    const pool = [ses(1, 990, 'run-walk 9:1', 60), ses(2, 991, 'run-walk 9:1', 60), ses(3, 992, 'run-walk 4:1'), ses(4, 993, 'run-walk 4:1'), ses(5, 994, 'run-walk 12:1'), target];
    const r = peersOf(target, pool, c);
    expect(r.level).toBe('L3');
    expect(r.levelText).toBe('same kind of session, any pattern or intensity, last 12 months');
    expect(r.peers.length).toBe(5);
  });
  it('says so when there is nothing comparable', () => {
    const target = ses(10, 1000, 'run-walk 9:1', 60);
    const r = peersOf(target, [ses(1, 990, 'run-walk 9:1', 60), ses(2, 991, 'run-walk 9:1', 60), target], c);
    expect(r.level).toBe('none');
    expect(r.levelText).toBe('no comparable sessions yet');
  });
});

describe('duration against your usual runs (round 2: the sport, not the structure family)', async () => {
  it('does not call a 50-minute steady run long when your run–walks are routinely 60 minutes', async () => {
    const a = await run({ speed: true, structures: ['steady', 'rw9:1'], easyLongDays: [150, 152, 157, 159], me, days: 170 });
    const fifty = all(a).filter((s) => s.label?.family === 'steady' && s.groupMin >= 49 && s.groupMin < 51);
    expect(fifty.length).toBeGreaterThan(0);
    for (const s of fifty) expect(s.label!.duration).not.toBe('long');
  });
  it('still calls a run of 75 minutes or more long', async () => {
    const a = await run({ speed: true, structures: ['steady', 'rw9:1'], me, days: 120 });
    for (const s of all(a).filter((x) => x.group === 'run' && x.label && x.groupMin >= c.classify.longAbsMin)) expect(s.label!.duration).toBe('long');
  });
});

describe('strength and other sessions', async () => {
  it('labels strength by sRPE against your own sessions, never by heart rate', async () => {
    const a = await run({ sport: 'lift', liftEfforts: 'spread', ratings: 'all', seed: 5, days: 150 });
    const st = all(a).filter((s) => s.group === 'strength' && s.label);
    expect(st.length).toBeGreaterThan(30);
    for (const s of st) expect(s.label!.intensityBasis).toBe('srpe-relative');
    let checked = 0;
    for (const s of st) {
      const prior = st.filter((p) => p.day < s.day && p.day >= s.day - c.taxonomy.srpeDays).map((p) => p.label!.srpe!);
      if (prior.length < c.taxonomy.srpeMinRated) continue;
      const hi = quantile(prior, c.taxonomy.srpePct[1]);
      expect(s.label!.intensity === 'hard').toBe(s.label!.srpe! >= hi);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
    expect(st.filter((s) => s.label!.intensity === 'hard').length).toBeGreaterThan(3);
    expect(st[st.length - 1].label!.text).toMatch(/^Strength \/ Traditional strength \/ sRPE (low|mid|high) \/ —$/);
  });
  it('calls unrated strength unrated', async () => {
    const a = await run({ sport: 'lift', ratings: 'none', seed: 5, days: 60 });
    const st = all(a).filter((s) => s.group === 'strength' && s.label);
    expect(st.length).toBeGreaterThan(10);
    for (const s of st) expect(s.label!.intensity).toBe('unrated');
  });
  it('finds intervals in the heart rate of a HIIT session', async () => {
    expect(hrOscillations([130, 150, 160, 140, 130, 161, 139, 162, 140, 163], 147, 15)).toBe(4);
    const a = await run({ hiit: { peak: 160, trough: 135 }, me, days: 120 });
    const h = all(a).filter((s) => s.group === 'intervals' && s.label);
    expect(h.length).toBeGreaterThan(10);
    for (const s of h) expect(s.label!.pattern).toBe('intervals (HR)');
  });
});

describe('cycling and races', async () => {
  it('cannot tell the structure of a ride without power', async () => {
    const a = await run({ cycling: {}, me, days: 120 });
    const rides = all(a).filter((s) => s.group === 'cycle' && s.label);
    expect(rides.length).toBeGreaterThan(20);
    for (const s of rides) expect(s.label!.family).toBe('unknown');
  });
  it('finds intervals in power', async () => {
    const a = await run({ cycling: { power: true }, me, days: 120 });
    expect(Number.isFinite(a.anchors!.latest.ftp.value)).toBe(true);
    const rides = all(a).filter((s) => s.group === 'cycle' && s.label && s.day > Math.max(...all(a).map((x) => x.day)) - 60);
    const wed = rides.filter((s) => s.groupMin > 46);
    expect(wed.length).toBeGreaterThan(3);
    for (const s of wed) expect(s.label!.family).toBe('intervals');
    for (const s of rides.filter((x) => x.groupMin <= 46)) expect(s.label!.family).toBe('steady');
  });
  it('recognises a 5 km race', async () => {
    const a = await run({ speed: true, me, days: 120, race: { day: 110, km: 5.0, kmh: 13.5, hr: 172 } });
    const r = all(a).find((s) => s.label?.family === 'race');
    expect(r).toBeTruthy();
    expect(r!.label!.pattern).toBe('5 km');
    expect(labelText(r!.label!)).toMatch(/^Run \/ Race 5 km \//);
  });
});
