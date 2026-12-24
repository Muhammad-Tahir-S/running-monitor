// Recovery-days simulations (round 5, C1): a weekly schedule of load bands, a planted response per band and morning,
// independent noise (SD 1) per marker, analysed by recoveryGaps through a stand-in evaluator that gives each day's
// deviation directly. Used by recovery5.test.ts and by the round's simulation report.
import { defaultConfig, type Config } from '../src/engine/config';
import { recoveryGaps, type RecoveryGap } from '../src/engine/recovery';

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
