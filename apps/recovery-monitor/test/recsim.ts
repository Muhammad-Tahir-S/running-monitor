// Recovery-days simulations (round 5, C1): a weekly schedule of load bands, a planted response per band and morning,
// independent noise (SD 1) per marker, analysed by recoveryGaps through a stand-in evaluator that gives each day's
// deviation directly. Used by recovery5.test.ts and by the round's simulation report.
import { defaultConfig, type Config } from '../src/engine/config';
import { recoveryGaps, type RecoveryGap } from '../src/engine/recovery';
import { MarkerEvaluator } from '../src/engine/evaluate';
import { walkingHrFromSamples } from '../src/engine/walking';

export type Truth = Partial<Record<'mid' | 'high' | 'very-high', number[]>>;
export interface SimOpts {
  template: string[]; // 7 bands, one per weekday ('low' = no session)
  weeks: number;
  truth: Truth;
  seed: number;
  /** shuffle the template's days within each week (real weeks are not identical); default true */
  shuffle?: boolean;
  markers?: number; // dependable markers, default 2
  sd?: number;
  swc?: number;
  kind?: 'nightly' | 'daily';
  c?: Config;
}

export function simulate(o: SimOpts): RecoveryGap[] {
  const c = o.c ?? defaultConfig;
  let seed = o.seed;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const band = new Map<number, string>();
  const start = 1000;
  for (let w = 0; w < o.weeks; w++) {
    const t = [...o.template];
    if (o.shuffle !== false)
      for (let i = t.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [t[i], t[j]] = [t[j], t[i]];
      }
    t.forEach((b, i) => band.set(start + 7 * w + i, b));
  }
  const last = start + 7 * o.weeks + 5;
  const nM = o.markers ?? 2, sdv = o.sd ?? 1;
  const vals = Array.from({ length: nM }, () => new Map<number, number>());
  for (let d = start; d <= last; d++)
    for (let m = 0; m < nM; m++) {
      let v = sdv * gauss();
      for (let j = 1; j <= 4; j++) {
        const b = band.get(d - j) as keyof Truth | undefined;
        if (b && o.truth[b]) v += o.truth[b]![j - 1] ?? 0;
      }
      vals[m].set(d, v);
    }
  const ids = Array.from({ length: nM }, (_, m) => `m${m}`);
  const ev = { devDay: (t: number, def: { id: string }) => vals[ids.indexOf(def.id)].get(t) ?? NaN, ctx: { excluded: new Set<number>(), firstDay: start } };
  const days = [...band].filter(([, b]) => b !== 'low').map(([d, b]) => ({ day: d, load: 100, countedLoad: 100, band: b, pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
  const evals = ids.map((id) => ({ id, tier: 'dependable', swc: o.swc ?? 0.5, halfLifeUsed: 1e9 }));
  return recoveryGaps(ev as never, evals as never, (id) => ({ id, label: id, kind: o.kind ?? 'nightly', dir: 1 }) as never, days as never, new Map(days.map((d) => [d.day, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, last, c).filter((g) => g.group === 'run');
}

/** The true recovery days of a planted response: the last morning whose response exceeds the SWC (0 if none). */
export const trueDays = (resp: number[] | undefined, swc: number) => (resp ?? []).reduce((a, v, i) => (v > swc ? i + 1 : a), 0);

export const SCHEDULES = {
  '6/wk': ['high', 'mid', 'mid', 'high', 'mid', 'very-high', 'low'],
  '4/wk': ['high', 'low', 'mid', 'low', 'high', 'low', 'very-high'],
  '3/wk': ['high', 'low', 'low', 'mid', 'low', 'low', 'very-high'],
};
export const REVIEW_TRUTH: Truth = { high: [1.0, 0.3, 0, 0], mid: [0.6, 0, 0, 0], 'very-high': [1.5, 0.8, 0.2, 0] };

/** A stand-in evaluator from per-event deviations: events every `gap` days from day 1000; day e + k (k = 1..kMax)
 * carries dev(id, k, i) of event i, every other day 0 (or noise0(d) when given). */
export function eventEvaluator(events: number[], dev: (id: string, k: number, i: number) => number, noise0: (d: number) => number = () => 0, kMax = 4) {
  const at = new Map<number, { i: number; k: number }>();
  events.forEach((e, i) => {
    for (let k = 1; k <= kMax; k++) at.set(e + k, { i, k });
  });
  return {
    devDay: (t: number, def: { id: string }) => {
      const h = at.get(t);
      return h ? dev(def.id, h.k, h.i) : noise0(t);
    },
    ctx: { excluded: new Set<number>(), firstDay: Math.min(...events) - 7 },
  };
}

/**
 * The production path (round 6, I1): planted responses on RAW marker values (nightly markers at level 50 and, with
 * `walk`, walking heart rate built from simulated watch samples), analysed through the real MarkerEvaluator (rolling
 * baseline, each day's deviation, the noise SWC) and the real walking-HR code (7-hour exclusion, cadence and
 * hour-of-day offsets), then recoveryGaps. Noise SD `sd` per marker and day (AR(1) with coefficient `ar`), so the true
 * margin is 0.5 × sd. The walking-HR marker is a daily marker: the session day's evening walk (12 h after a 07:00 run)
 * carries the morning-1 response too (lag 0), later days carry lags 1..4.
 */
export interface RealOpts extends Omit<SimOpts, 'swc' | 'kind'> {
  ar?: number;
  walk?: boolean;
  halfLife?: number;
}
export function simulateReal(o: RealOpts): { gaps: RecoveryGap[]; noiseSwc: Record<string, number>; margins: Record<string, number> } {
  const c = o.c ?? defaultConfig;
  let seed = o.seed;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const band = new Map<number, string>();
  const start = 20000;
  for (let w = 0; w < o.weeks; w++) {
    const t = [...o.template];
    if (o.shuffle !== false)
      for (let i = t.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [t[i], t[j]] = [t[j], t[i]];
      }
    t.forEach((b, i) => band.set(start + 7 * w + i, b));
  }
  const last = start + 7 * o.weeks + 5;
  const nM = o.markers ?? 2, sdv = o.sd ?? 1, ar = o.ar ?? 0;
  const ids = Array.from({ length: nM }, (_, m) => `m${m}`);
  const resp = (d: number, lags: number[]) => {
    let r = 0;
    for (const j of lags) {
      const b = band.get(d - j) as keyof Truth | undefined;
      if (b && o.truth[b]) r += o.truth[b]![Math.max(0, j - 1)] ?? 0;
    }
    return r;
  };
  const panel = new Map<number, Record<string, number>>();
  const e = ids.map(() => 0);
  let ew = 0;
  // walking samples: a 30-min walk at 06:00 (before the run) and at 19:00, cadence 110, heart rate 90 + noise +
  // response; the morning walk carries lags 1..4, the evening walk lags 0..4
  const S = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  const Hs = { t: [] as number[], t2: [] as number[], v: [] as number[], src: [] as number[], off: [] as number[] };
  const workouts: { id: number; type: string; t: number; t2: number; off: number }[] = [];
  for (let d = start; d <= last; d++) {
    const row: Record<string, number> = {};
    const r = resp(d, [1, 2, 3, 4]);
    ids.forEach((id, m) => {
      e[m] = ar * e[m] + Math.sqrt(1 - ar * ar) * gauss();
      row[id] = 50 + r + sdv * e[m];
    });
    panel.set(d, row);
    if (o.walk) {
      ew = ar * ew + Math.sqrt(1 - ar * ar) * gauss();
      const b = band.get(d);
      if (b && b !== 'low') workouts.push({ id: d, type: 'Running', t: d * 86400 + 7 * 3600, t2: d * 86400 + 7.75 * 3600, off: 0 });
      for (const [h, lags] of [[6, [1, 2, 3, 4]], [19, [0, 1, 2, 3, 4]]] as const) {
        const hr = 90 + sdv * ew + resp(d, [...lags]);
        const t0 = d * 86400 + h * 3600;
        for (let m = 0; m < 30; m++) {
          S.t.push(t0 + m * 60); S.t2.push(t0 + m * 60 + 60); S.v.push(110); S.src.push(0); S.off.push(0);
          for (let s = 5; s < 60; s += 20) { Hs.t.push(t0 + m * 60 + s); Hs.t2.push(t0 + m * 60 + s); Hs.v.push(hr); Hs.src.push(0); Hs.off.push(0); }
        }
      }
    }
  }
  if (o.walk) {
    const w = walkingHrFromSamples({ records: { StepCount: S, HeartRate: Hs }, sources: [{ isWatch: true }] } as never, workouts as never, c, () => true);
    for (const [d, v] of w.values) if (panel.has(d)) panel.get(d)!.walk = v;
    ids.push('walk');
  }
  const bands = new Map<number, string>();
  for (let d = start; d <= last; d++) bands.set(d, band.get(d) && band.get(d) !== 'low' ? band.get(d)! : 'rest');
  const ctx = { panel, excluded: new Set<number>(), firstDay: start, lastDay: last, bands, loadUnits: new Map(), breakDay: -Infinity, asOf: last, c };
  const ev = new MarkerEvaluator(ctx as never);
  const defOf = (id: string) => ({ id, label: id, kind: id === 'walk' ? 'daily' : 'nightly', dir: 1 }) as never;
  const noiseSwc = Object.fromEntries(ids.map((id) => [id, ev.noise(defOf(id), last).swc]));
  const evals = ids.map((id) => ({ id, tier: 'dependable', swc: noiseSwc[id], halfLifeUsed: o.halfLife ?? c.recency.responseHalfLifeDays }));
  const days = [...band].filter(([, b]) => b !== 'low').map(([d, b]) => ({ day: d, load: 100, countedLoad: 100, band: b, pct: 0.8, cut: { p33: 1, p67: 2, p90: 3, n: 50 } }));
  const gaps = recoveryGaps(ev, evals as never, defOf, days as never, new Map(days.map((d) => [d.day, { group: 'run', share: 1 }])), new Set(['run']), 'run', -Infinity, last, c).filter((g) => g.group === 'run');
  const margins: Record<string, number> = {};
  for (const g of gaps) for (const m of g.mornings ?? []) margins[m.marker] = m.swc;
  return { gaps, noiseSwc, margins };
}

/** Schedules at 3, 4 and 6 training days a week (the real-pipeline tests, round 6). */
export const SCHEDULES_REAL = {
  '6/wk': ['high', 'mid', 'mid', 'high', 'mid', 'very-high', 'low'],
  '4/wk': ['high', 'low', 'mid', 'low', 'high', 'low', 'very-high'],
  '3/wk': ['high', 'low', 'low', 'mid', 'low', 'low', 'very-high'],
};
/** Planted responses of known length (true margin 0.5 at SD 1; every morning well clear of it, or the reviewer's case). */
export const TRUTHS_REAL: Record<string, Truth> = {
  null: {},
  long: { mid: [1.0, 0.8, 0, 0], high: [1.5, 1.2, 0.9, 0], 'very-high': [2, 1.6, 1.2, 0.8] },
  review: { mid: [2, 1.2, 0, 0], high: [1.5, 1.2, 0.7, 0], 'very-high': [2, 1.5, 1, 0.7] },
  big: { mid: [2, 1, 0, 0], high: [3, 2, 1, 0], 'very-high': [4, 3, 2, 1] },
};
