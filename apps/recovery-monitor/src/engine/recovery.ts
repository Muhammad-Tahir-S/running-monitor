// Personal recovery days per load band and activity (METHOD §8): the last night a dependable marker stays out of its
// normal range after such days, weighted towards recent events and shrunk towards the research default (or the
// estimate from before the latest break) with weight shrinkPriorN.
import type { Config } from './config';
import type { MarkerDef, MarkerEval } from './types';
import type { MarkerEvaluator } from './evaluate';
import { kishN, weightedMean } from './stats';
import { effectiveBand, type DayLoad } from './load';

export interface RecoveryGap {
  key: string; // `${band}·${group}`, e.g. 'high·run'
  band: 'mid' | 'high' | 'very-high';
  group: string;
  easyDays: number;
  personal: number | null; // last night k with a dependable marker beyond SWC (0 if none); null if not estimable
  defaultDays: number;
  nEff: number;
  nEvents: number;
  prior: 'research' | 'pre-break';
  source: 'your data' | 'blend' | 'research default';
  detail: string;
  cls?: string; // legacy alias for older screens and saved plans
}

/** The shrinkage arithmetic (exported for tests). */
export function recoveryDays(nEff: number, personal: number | null, defaultDays: number, prior: number, c: Config): { easyDays: number; source: RecoveryGap['source'] } {
  const r = c.recovery, k = c.recency;
  if (personal === null || nEff < k.responseMinEffN) return { easyDays: defaultDays, source: 'research default' };
  const v = Math.round((nEff * personal + k.shrinkPriorN * prior) / (nEff + k.shrinkPriorN));
  return { easyDays: Math.min(r.maxEasyDays, Math.max(r.minEasyDays, v)), source: nEff >= r.yoursMinNEff ? 'your data' : 'blend' };
}

export const LEGACY_CLS: Record<string, string> = { high: 'hard', 'very-high': 'hard+long', mid: 'long' };
export const legacyBand = (cls: string): 'mid' | 'high' | 'very-high' => (cls === 'hard+long' ? 'very-high' : cls === 'long' ? 'mid' : 'high');

/** The group that supplies at least groupShare of a day's counted load (else the largest), per day. */
export function dayGroups(sessions: { day: number; group: string; load?: { load: number } }[], counts: (g: string) => boolean): Map<number, { group: string; share: number }> {
  const by = new Map<number, Map<string, number>>();
  for (const s of sessions) {
    const l = s.load?.load ?? 0;
    if (!(l > 0) || !counts(s.group)) continue;
    const m = by.get(s.day) ?? new Map<string, number>();
    m.set(s.group, (m.get(s.group) ?? 0) + l);
    by.set(s.day, m);
  }
  const out = new Map<number, { group: string; share: number }>();
  for (const [d, m] of by) {
    const tot = [...m.values()].reduce((a, b) => a + b, 0);
    const [g, v] = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    out.set(d, { group: g, share: tot > 0 ? v / tot : 0 });
  }
  return out;
}

interface Est {
  personal: number | null;
  nEff: number;
  n: number;
}

/**
 * Weighted personal estimate from a set of event days (review C2). For each dependable marker and each morning k
 * (1..kMax) after the event, only events with no other mid, high or very-high day between the event and that morning
 * are used, so the next session's response is not read as slow recovery. Morning k is night k for nightly markers and
 * day k for daily ones (the same meaning for both, review M2). A morning counts as "not recovered" when its weighted
 * mean deviation is beyond the marker's SWC and its confidence interval excludes zero, with an effective n of at least
 * responseMinEffN. (Requiring the whole CI beyond the SWC made underpowered estimates systematically short: a real
 * night-2 rise of twice the SWC over 11 events read as "recovered"; the shrinkage already weighs small samples.) personal = the last such morning over all markers (0 if none); nEff is the effective n of the
 * marker that sets it, each marker with its own half-life.
 */
function estimate(ev: MarkerEvaluator, events: number[], markers: { def: MarkerDef; e: MarkerEval }[], weightOf: (e: number, m: MarkerEval) => number, swcOf: (m: MarkerEval) => number, c: Config): Est {
  if (!markers.length) return { personal: null, nEff: 0, n: 0 };
  const kMax = c.evaluation.kMax;
  const busy = (d: number) => {
    const b = ev.band(d);
    return b === 'mid' || b === 'high' || b === 'very-high';
  };
  let personal = 0, nEffOf = 0, nOf = 0, bestN = 0, bestEff = 0;
  for (const { def, e } of markers) {
    const daily = def.kind === 'daily';
    for (let k = 1; k <= kMax; k++) {
      const xs: number[] = [], ws: number[] = [];
      for (const d of events) {
        // training on days (d, d + k − 1] reaches night k; for a daily marker, day k's own training counts too
        const last = daily ? d + k : d + k - 1;
        let clash = false;
        for (let x = d + 1; x <= last && !clash; x++) clash = busy(x);
        if (clash) continue;
        const v = ev.devAt(d, daily ? k + 1 : k, def);
        if (!Number.isFinite(v)) continue;
        xs.push(v);
        ws.push(weightOf(d, e));
      }
      const m = weightedMean(xs, ws);
      const nEff = kishN(ws);
      if (k === 1 && (nEff > bestEff || (nEff === bestEff && xs.length > bestN))) {
        bestEff = nEff;
        bestN = xs.length;
      }
      if (!Number.isFinite(m) || nEff < c.recency.responseMinEffN) continue;
      const sw = ws.reduce((a, b) => a + b, 0);
      const se = Math.sqrt(xs.reduce((a, x, i) => a + ws[i] * ws[i] * (x - m) ** 2, 0)) / sw;
      const lower = m * def.dir - c.recovery.ciZ * se;
      if (m * def.dir > swcOf(e) && lower > 0 && (k > personal || (k === personal && nEff > nEffOf))) {
        personal = k;
        nEffOf = nEff;
        nOf = xs.length;
      }
    }
  }
  return personal > 0 ? { personal, nEff: nEffOf, n: nOf } : { personal: 0, nEff: bestEff, n: bestN };
}

export function recoveryGaps(
  ev: MarkerEvaluator,
  evals: MarkerEval[],
  defs: (id: string) => MarkerDef,
  days: DayLoad[],
  groupOfDay: Map<number, { group: string; share: number }>,
  counted: Set<string>,
  primaryGroup: string,
  breakDay: number,
  asOf: number,
  c: Config,
): RecoveryGap[] {
  const q = c.qualify, r = c.recency;
  const markers = evals.filter((e) => e.tier === 'dependable' && defs(e.id).kind !== 'run').map((e) => ({ def: defs(e.id), e }));
  const H = (m: MarkerEval) => m.halfLifeUsed ?? r.responseHalfLifeDays;
  const out: RecoveryGap[] = [];
  const bandOf = new Map(days.map((d) => [d.day, effectiveBand(d)]));
  const groups = [...new Set([primaryGroup, ...counted])].sort((a, b) => (a === primaryGroup ? -1 : b === primaryGroup ? 1 : a.localeCompare(b)));
  for (const band of ['mid', 'high', 'very-high'] as const) {
    for (const g of groups) {
      const all = days.filter((d) => bandOf.get(d.day) === band && d.day <= asOf && !ev.ctx.excluded.has(d.day) && groupOfDay.get(d.day)?.group === g && groupOfDay.get(d.day)!.share >= q.groupShare).map((d) => d.day);
      if (!all.length && g !== primaryGroup) continue;
      const def0 = (g === 'strength' ? c.recovery.strengthEasyDays : c.recovery.defaultEasyDays)[band];
      const post = all.filter((d) => d >= breakDay), pre = all.filter((d) => d < breakDay);
      // before the latest break: its own estimate, used only as the prior
      let prior = def0, priorKind: RecoveryGap['prior'] = 'research';
      if (pre.length && Number.isFinite(breakDay)) {
        const p = estimate(ev, pre, markers, (d, m) => 0.5 ** ((breakDay - d) / H(m)), (m) => m.swc, c);
        if (p.personal !== null && p.nEff >= r.responseMinEffN) {
          prior = recoveryDays(p.nEff, p.personal, def0, def0, c).easyDays;
          priorKind = 'pre-break';
        }
      }
      const est = estimate(ev, post, markers, (d, m) => 0.5 ** ((asOf - d) / H(m)), (m) => m.swc, c);
      const res = recoveryDays(est.nEff, est.personal, def0, prior, c);
      const name = band === 'very-high' ? 'very high' : band;
      const detail =
        est.personal === null
          ? `no dependable marker to measure recovery with: the research default of ${def0}${g === 'strength' ? ' (48 h spacing)' : ''}`
          : est.nEff < r.responseMinEffN
            ? `only ${est.n} ${name}-load ${g} days with data (effective ${est.nEff.toFixed(1)}): the research default of ${def0}`
            : `based on ${est.n} of your ${name}-load ${g} days (weight ${est.nEff.toFixed(1)}) and the ${priorKind === 'pre-break' ? 'estimate from before your latest break' : 'research default'} (weight ${r.shrinkPriorN})`;
      out.push({ key: `${band}·${g}`, band, group: g, easyDays: res.easyDays, personal: est.personal, defaultDays: def0, nEff: est.nEff, nEvents: est.n, prior: priorKind, source: res.source, detail, ...(g === primaryGroup ? { cls: LEGACY_CLS[band] } : {}) });
    }
  }
  return out;
}

/** Easy days after a band day of a group: its own row, else the band's row for the main group, else the default. */
export function easyDaysFor(gaps: RecoveryGap[], band: string, group: string, primaryGroup: string, c: Config): number {
  return gaps.find((x) => x.key === `${band}·${group}`)?.easyDays ?? gaps.find((x) => x.key === `${band}·${primaryGroup}`)?.easyDays ?? c.recovery.defaultEasyDays[band] ?? 2;
}
