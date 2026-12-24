// Personal recovery days per load band and activity (METHOD §8): the last morning a dependable marker stays raised after
// such days, weighted towards recent events and shrunk towards the research default (or the estimate from before the
// latest break) with weight shrinkPriorN. Round 3 (R2): recovery counts as measured only when the morning after the
// last raised one is shown to be back within the normal range (an equivalence test: its whole confidence interval
// below the smallest worthwhile change). A response that was not detected is not a recovery time of zero: without
// that evidence the research default stands, raised to the last raised morning when that is longer.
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
  personal: number | null; // last morning k with a dependable marker raised (0 if none); null if not estimable
  /** recovery was measured: the morning after `personal` is shown back within the normal range on every marker */
  measured?: boolean;
  /** per marker and morning: the weighted mean deviation (in the marker's bad direction), its CI, effective n, the
   * smallest worthwhile change and the state (round 3, R2) */
  mornings?: Morning[];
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

export interface Morning {
  marker: string;
  k: number;
  mean: number; // in the marker's bad direction (+ = raised for HR)
  lo: number;
  hi: number;
  nEff: number;
  n: number;
  swc: number;
  state: 'raised' | 'back' | 'unclear' | 'too-few';
}

interface Est {
  personal: number | null;
  measured: boolean;
  nEff: number;
  n: number;
  mornings: Morning[];
}

/** A morning's state: raised (beyond the SWC, 95% CI above zero), back (its one-sided 95% upper bound below the SWC:
 * within the normal range, an equivalence test), unclear (neither), or too few events (effective n below
 * responseMinEffN). Exported for tests. */
export function morningState(mean: number, se: number, nEff: number, swc: number, c: Config): Morning['state'] {
  if (!Number.isFinite(mean) || nEff < c.recency.responseMinEffN) return 'too-few';
  if (mean > swc && mean - c.recovery.ciZ * se > 0) return 'raised';
  if (mean + c.recovery.backZ * se < swc) return 'back';
  return 'unclear';
}

/**
 * Weighted personal estimate from a set of event days (review C2, round 3 R2). For each dependable marker and each
 * morning k (1..kMax) after the event, only events with no other mid, high or very-high day between the event and that
 * morning are used, so the next session's response is not read as slow recovery. Morning k is night k for nightly
 * markers and day k for daily ones. Each morning is raised, back, unclear or too few (morningState). personal = the
 * last raised morning over all markers (0 if none). It is measured when every marker that rose is back on the morning
 * after its own last raised one (or rose until kMax); with no rise at all, only when every marker with enough events
 * is back on the first morning (a claim of no recovery time needs that evidence). nEff is the smallest effective n
 * among the mornings that decide it.
 */
function estimate(ev: MarkerEvaluator, events: number[], markers: { def: MarkerDef; e: MarkerEval }[], weightOf: (e: number, m: MarkerEval) => number, swcOf: (m: MarkerEval) => number, c: Config): Est {
  if (!markers.length) return { personal: null, measured: false, nEff: 0, n: 0, mornings: [] };
  const kMax = c.evaluation.kMax;
  const busy = (d: number) => {
    const b = ev.band(d);
    return b === 'mid' || b === 'high' || b === 'very-high';
  };
  const mornings: Morning[] = [];
  for (const { def, e } of markers) {
    const daily = def.kind === 'daily';
    const dir = def.dir || 1;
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
        xs.push(v * dir);
        ws.push(weightOf(d, e));
      }
      const m = weightedMean(xs, ws);
      const nEff = kishN(ws);
      const sw = ws.reduce((a, b) => a + b, 0);
      const se = xs.length ? Math.sqrt(xs.reduce((a, x, i) => a + ws[i] * ws[i] * (x - m) ** 2, 0)) / sw : NaN;
      const swc = swcOf(e) * c.recovery.swcMult;
      mornings.push({ marker: def.id, k, mean: m, lo: m - c.recovery.ciZ * se, hi: m + c.recovery.ciZ * se, nEff, n: xs.length, swc, state: morningState(m, se, nEff, swc, c) });
    }
  }
  const at = (id: string, k: number) => mornings.find((x) => x.marker === id && x.k === k)!;
  const lastRaised = new Map<string, number>();
  for (const x of mornings) if (x.state === 'raised') lastRaised.set(x.marker, Math.max(lastRaised.get(x.marker) ?? 0, x.k));
  const personal = Math.max(0, ...lastRaised.values());
  // the mornings that decide whether recovery was measured
  const deciding: Morning[] = [];
  if (personal > 0) for (const [id, L] of lastRaised) deciding.push(L >= kMax ? at(id, kMax) : at(id, L + 1));
  else deciding.push(...markers.map(({ def }) => at(def.id, 1)).filter((x) => x.state !== 'too-few'));
  const measured = deciding.length > 0 && deciding.every((x) => x.state === 'back' || (x.state === 'raised' && x.k === kMax));
  const ref = deciding.length ? deciding : markers.map(({ def }) => at(def.id, 1));
  const nEff = Math.min(...ref.map((x) => x.nEff));
  const n = Math.max(...ref.map((x) => x.n));
  return { personal, measured, nEff: Number.isFinite(nEff) ? nEff : 0, n: Number.isFinite(n) ? n : 0, mornings };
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
        if (p.personal !== null && p.nEff >= r.responseMinEffN && (p.measured || p.personal > 0)) {
          prior = p.measured ? recoveryDays(p.nEff, p.personal, def0, def0, c).easyDays : Math.min(c.recovery.maxEasyDays, Math.max(def0, p.personal));
          priorKind = 'pre-break';
        }
      }
      const est = estimate(ev, post, markers, (d, m) => 0.5 ** ((asOf - d) / H(m)), (m) => m.swc, c);
      const name = band === 'very-high' ? 'very high' : band;
      const mornings = (n: number) => `${n} ${n === 1 ? 'morning' : 'mornings'}`;
      let res: { easyDays: number; source: RecoveryGap['source'] };
      let detail: string;
      if (est.personal === null) {
        res = { easyDays: prior, source: 'research default' };
        detail = `no dependable marker to measure recovery with: the ${priorKind === 'pre-break' ? 'estimate from before your latest break' : 'research default'} of ${prior}${g === 'strength' ? ' (48 h spacing)' : ''}`;
      } else if (est.nEff < r.responseMinEffN) {
        res = { easyDays: Math.min(c.recovery.maxEasyDays, Math.max(prior, est.personal)), source: 'research default' };
        detail = `only ${est.n} ${name}-load ${g} days with data (effective ${est.nEff.toFixed(1)}): the research default of ${prior}`;
      } else if (!est.measured) {
        // not shown back within the normal range: no recovery time can be read from your data; the default stands,
        // or the last raised morning when that is longer (a lower bound)
        res = { easyDays: Math.min(c.recovery.maxEasyDays, Math.max(prior, est.personal)), source: est.personal > 0 ? 'blend' : 'research default' };
        detail = est.personal > 0
          ? `your markers stay raised for ${mornings(est.personal)} after ${name}-load ${g} days, and are not yet shown back in range after that: at least ${res.easyDays}`
          : est.mornings.some((x) => x.state === 'unclear' && x.lo > 0)
            ? `your markers rise a little after ${name}-load ${g} days (less than their smallest worthwhile change), and are not shown back in range: the ${priorKind === 'pre-break' ? 'estimate from before your latest break' : 'research default'} of ${prior}`
            : `your markers show no clear rise after ${name}-load ${g} days, but are not shown back in range either (too few or too varied days): the ${priorKind === 'pre-break' ? 'estimate from before your latest break' : 'research default'} of ${prior}`;
      } else {
        res = recoveryDays(est.nEff, est.personal, def0, prior, c);
        detail = `your markers are back in range ${est.personal ? `after ${mornings(est.personal)}` : 'by the first morning'}, from ${est.n} of your ${name}-load ${g} days (weight ${est.nEff.toFixed(1)}), blended with the ${priorKind === 'pre-break' ? 'estimate from before your latest break' : 'research default'} (weight ${r.shrinkPriorN})`;
      }
      out.push({ key: `${band}·${g}`, band, group: g, easyDays: res.easyDays, personal: est.personal, measured: est.measured, mornings: est.mornings, defaultDays: def0, nEff: est.nEff, nEvents: est.n, prior: priorKind, source: res.source, detail, ...(g === primaryGroup ? { cls: LEGACY_CLS[band] } : {}) });
    }
  }
  return out;
}

/** Easy days after a band day of a group: its own row, else the band's row for the main group, else the default. */
export function easyDaysFor(gaps: RecoveryGap[], band: string, group: string, primaryGroup: string, c: Config): number {
  return gaps.find((x) => x.key === `${band}·${group}`)?.easyDays ?? gaps.find((x) => x.key === `${band}·${primaryGroup}`)?.easyDays ?? c.recovery.defaultEasyDays[band] ?? 2;
}
