// The activity rules: which activities count toward recovery, one load definition, and the fixes from the
// independent review of load and classification (Dec 2026).
import { describe, expect, it } from 'vitest';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { distKmOf } from '../src/engine/parse/exportParser';
import { loadSeries } from '../src/engine/performance';
import { trainingLoad } from '../src/engine/sessions';
import { recoveryWindow } from '../src/engine/status';
import { dayToIso } from '../src/engine/time';
import type { Analysis, Session } from '../src/engine/types';
import { synthExport } from './synth';

async function run(xml: string): Promise<Analysis> {
  const bytes = new TextEncoder().encode(xml);
  async function* chunks() {
    yield bytes;
  }
  return analyze(await parseExport(chunks(), { totalBytes: bytes.length, isZip: false }));
}
const W = 'sourceName="Test’s Apple Watch" device="&lt;&lt;HKDevice: 0x0&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,1, software:11.0&gt;"';
/** A 60-minute ride rated effort 8 (so it is hard) that changes nothing in the body, `offset` days from every hard run. */
function withRides(xml: string, offset: number): string {
  const dates = [...xml.matchAll(/HKWorkoutActivityTypeRunning" duration="40"[^>]*startDate="(\d{4}-\d\d-\d\d) 07:00:00/g)].map((m) => m[1]);
  const add = dates.flatMap((d) => {
    const x = new Date(Date.parse(d + 'T00:00:00Z') + offset * 864e5).toISOString().slice(0, 10);
    const st = `${x} 17:00:00 +0100`, en = `${x} 18:00:00 +0100`;
    return [
      `<Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="60" durationUnit="min" ${W} startDate="${st}" endDate="${en}">`,
      `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${st}" endDate="${en}" average="125" minimum="90" maximum="150" unit="count/min"/>`,
      `</Workout>`,
      `<Record type="HKQuantityTypeIdentifierWorkoutEffortScore" ${W} unit="appleEffortScore" startDate="${st}" endDate="${en}" value="8"/>`,
    ];
  });
  return xml.replace('</HealthData>', add.join('\n') + '\n</HealthData>');
}
const cycle = (a: Analysis) => a.groupTests!.find((g) => g.group === 'cycle')!;
/** what the screens show (the group tests) must match what the sessions use */
function consistent(a: Analysis) {
  for (const t of a.groupTests ?? []) for (const s of a.sessions.filter((x) => x.group === t.group && x.cls !== 'other')) expect(s.counts).toBe(t.counts);
}

describe('which activities count toward recovery', () => {
  it('does not credit an activity with the main activity’s effect when it sits next to hard runs', async () => {
    for (const offset of [0, -1]) {
      const a = await run(withRides(synthExport({ seed: 7, days: 300 }), offset));
      expect(a.primaryGroup).toBe('run');
      expect(cycle(a).counts).toBe(false);
      expect(cycle(a).clean).toBe(0);
      consistent(a);
    }
  });
  it('still adds an activity whose own hard sessions move the markers', async () => {
    let i = 0;
    const xml = synthExport({ seed: 11, days: 300 }).replace(/HKWorkoutActivityTypeRunning" duration="40"/g, (m) => (i++ % 2 ? m.replace('Running', 'Cycling') : m));
    const a = await run(xml);
    expect(cycle(a).counts).toBe(true);
    expect(cycle(a).reason).toMatch(/move night_hr/);
    consistent(a);
  });
  it('rejects an activity that does nothing, away from other training', async () => {
    const a = await run(withRides(synthExport({ seed: 13, days: 300 }), 3));
    expect(cycle(a).counts).toBe(false);
    expect(cycle(a).clean).toBeGreaterThanOrEqual(8);
    consistent(a);
  });
  it('counts every activity, with research-default easy days, when no marker is dependable', async () => {
    const a = await run(withRides(synthExport({ seed: 11, hrBump: [0, 0], respBump: 0 }), 3));
    expect(a.evaluation.some((e) => e.tier === 'dependable')).toBe(false);
    expect(cycle(a).counts).toBe(true);
    expect(cycle(a).reason).toMatch(/no marker is dependable/);
    for (const g of a.recoveryGaps) expect(g.source).toBe('research default');
    consistent(a);
  });
});

describe('training load', () => {
  const part = (type: string, trimp: number) => ({ type, min: 30, km: NaN, hrAvg: NaN, hrMax: NaN, movingKmh: NaN, fastMin: 0, effort: NaN, trimp, hrHist: [] });
  const sess = (day: number, parts: ReturnType<typeof part>[], cls = 'easy') => ({ day, cls, group: 'run', trimp: parts.reduce((x, p) => x + p.trimp, 0), parts }) as unknown as Session;
  it('leaves yoga and stretching out and keeps easy walks', () => {
    expect(trainingLoad(sess(0, [part('Running', 50), part('Yoga', 10), part('Cooldown', 5)]))).toBe(50);
    expect(trainingLoad(sess(0, [part('Walking', 12)], 'other'))).toBe(12);
  });
  it('runs to the last day, so rest days lower the 7-day load', () => {
    const ss = Array.from({ length: 40 }, (_, d) => sess(1000 + d, [part('Running', 40)]));
    const series = loadSeries(ss, 1000 + 39 + 3);
    expect(series.at(-1)!.day).toBe(dayToIso(1042));
    expect(series.at(-1)!.acute).toBe(160); // 4 of the last 7 days trained
    expect(series.at(-4)!.acute).toBe(280);
  });
});

describe('review fixes', () => {
  it('reads pool distances in yards and feet, and refuses unknown units', () => {
    expect(distKmOf({ sum: '1500', unit: 'yd' })).toBeCloseTo(1.3716, 4);
    expect(distKmOf({ sum: '1000', unit: 'ft' })).toBeCloseTo(0.3048, 4);
    expect(distKmOf({ sum: '2', unit: 'mi' })).toBeCloseTo(3.2187, 4);
    expect(distKmOf({ sum: '800', unit: 'm' })).toBeCloseTo(0.8, 6);
    expect(distKmOf({ sum: '5', unit: 'km' })).toBe(5);
    expect(Number.isNaN(distKmOf({ sum: '5', unit: 'furlong' }))).toBe(true);
  });
  it('lets an earlier hard+long session outlast a later long one', () => {
    const gaps = [
      { cls: 'hard+long', easyDays: 3, source: 'research default', detail: '' },
      { cls: 'long', easyDays: 1, source: 'research default', detail: '' },
    ];
    const w = recoveryWindow(new Map([[100, 'hard+long'], [101, 'long']]), gaps, 101);
    expect(w.earliestHard).toBe(dayToIso(104));
    expect(w.lastDemanding).toEqual({ date: dayToIso(100), cls: 'hard+long' });
  });
  it('gives track and field sessions their minutes, so they can be training', async () => {
    let i = 0;
    const xml = synthExport({ seed: 7 }).replace(/HKWorkoutActivityTypeRunning"/g, (m) => (i++ % 5 === 0 ? m.replace('Running', 'TrackAndField') : m));
    const a = await run(xml);
    const tf = a.sessions.filter((s) => s.types.length === 1 && s.types[0] === 'TrackAndField');
    expect(tf.length).toBeGreaterThan(5);
    for (const s of tf) {
      expect(s.groupMin).toBeGreaterThan(0);
      expect(s.cls).not.toBe('other');
    }
  });
  it('counts runs and hard runs per week from runs only, hard+long included', async () => {
    const a = await run(withRides(synthExport({ seed: 7, days: 200 }), 3));
    const wk = a.weekly.find((w) => Number(w.hardLong) > 0) ?? a.weekly.find((w) => Number(w.hard) > 0)!;
    const ws = dayFromIsoLocal(String(wk.week));
    const inWeek = a.sessions.filter((s) => s.day >= ws && s.day < ws + 7 && s.cls !== 'other');
    expect(Number(wk.runs)).toBe(inWeek.filter((s) => s.group === 'run').length);
    expect(Number(wk.hard)).toBe(inWeek.filter((s) => s.group === 'run' && (s.cls === 'hard' || s.cls === 'hard+long')).length);
  });
});
const dayFromIsoLocal = (iso: string) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);

describe('an export without a watch', () => {
  it('analyses workouts alone instead of failing, and makes no readiness call', async () => {
    // keep only the workouts: drop every heart-rate, breathing, sleep, temperature and resting-HR record
    const types = 'HKQuantityTypeIdentifier(?:HeartRate|RespiratoryRate|RestingHeartRate|AppleSleepingWristTemperature|HeartRateVariabilitySDNN)|HKCategoryTypeIdentifierSleepAnalysis';
    const xml = synthExport({ seed: 3 })
      .replace(new RegExp(`<Record type="(?:${types})"[^>]*/>`, 'g'), '')
      .replace(new RegExp(`<Record type="(?:${types})"[^>]*>[\\s\\S]*?</Record>`, 'g'), '')
      .replace(/<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate"[^>]*\/>/g, '');
    const a = await run(xml);
    expect(a.sessions.length).toBeGreaterThan(10);
    expect(a.evaluation.some((e) => e.tier === 'dependable')).toBe(false);
    expect((a.status as { recommendation: { level: string } }).recommendation.level).toBe('none');
  });
});

describe('plan spacing warnings', () => {
  it('does not check a key session already done against itself, and still flags one planned too soon', async () => {
    const { trackPlan, validatePlan } = await import('../src/engine/plan');
    const day = 20000; // the export's last day, with a hard session on it
    const iso = (d: number) => dayToIso(d);
    const s = { id: 1, day, date: iso(day), cls: 'hard', counts: true, group: 'run', types: ['Running'], totalMin: 50, runMin: 50, runKm: 8,
      parts: [{ type: 'Running', min: 50, km: 8, hrAvg: 160, hrMax: 185, movingKmh: 12, fastMin: 10, effort: 7, trimp: 90, hrHist: [] }] } as unknown as Session;
    const gaps = [{ cls: 'hard', easyDays: 2, source: 'your data', detail: '' }];
    const status = { asOfDay: day, recovery: recoveryWindow(new Map([[day, 'hard']]), gaps as never, day) } as never;
    const plan = validatePlan({ name: 'p', days: [
      { date: iso(day), kind: 'key', activity: 'run', title: 'Today’s key' },
      { date: iso(day + 1), kind: 'rest', title: 'Rest' },
      { date: iso(day + 2), kind: 'easy', activity: 'run', title: 'Easy' },
      { date: iso(day + 3), kind: 'key', activity: 'run', title: 'After rest and easy' },
    ] });
    const r = trackPlan(plan, [s], gaps as never, status, iso(day));
    expect(r.todayItems.find((t) => t.kind === 'key')!.warnings).toEqual([]);
    expect(r.upcoming.find((t) => t.title === 'After rest and easy')!.warnings).toEqual([]); // a rest day and an easy day make the 2
    const soon = validatePlan({ name: 'p', days: [{ date: iso(day), kind: 'key', activity: 'run', title: 'Today’s key' }, { date: iso(day + 2), kind: 'key', activity: 'run', title: 'Too soon' }] });
    const w = trackPlan(soon, [s], gaps as never, status, iso(day)).upcoming[0].warnings;
    expect(w.length).toBe(2);
    expect(w[0]).toMatch(/only 1 easy day/);
    // a key day already in the data is history even when it was not hard: it is not checked against the plan
    const easyKey = { ...s, id: 2, day: day - 1, date: iso(day - 1), cls: 'easy' } as unknown as Session;
    const past = validatePlan({ name: 'p', days: [{ date: iso(day - 1), kind: 'key', activity: 'run', title: 'Yesterday' }, { date: iso(day), kind: 'key', activity: 'run', title: 'Today’s key' }] });
    const pr = trackPlan(past, [easyKey, s], gaps as never, status, iso(day));
    expect([...pr.past, ...pr.todayItems].flatMap((t) => t.warnings)).toEqual([]);
    // data two days old: the plan stands in for the missing days, so a key planned in them still binds today's
    const stale = { asOfDay: day - 2, recovery: recoveryWindow(new Map(), gaps as never, day - 2) } as never;
    const gap = validatePlan({ name: 'p', days: [{ date: iso(day - 1), kind: 'key', activity: 'run', title: 'Yesterday' }, { date: iso(day), kind: 'key', activity: 'run', title: 'Today’s key' }] });
    const st = trackPlan(gap, [], gaps as never, stale, iso(day));
    expect(st.todayItems[0].warnings[0]).toMatch(/only 0 easy day/);
  });
});
