// Personal recovery days per load band and activity (METHOD §8): the last morning a dependable marker stays raised after
// such days, weighted towards recent events and shrunk towards the research default (or the estimate from before the
// latest break) with weight shrinkPriorN, never below the mornings shown raised. Recovery counts as measured only when
// every dependable marker is shown back within the normal range (one-sided upper bound below the smallest worthwhile
// change) on every morning after its last raised one, up to kMax (round 3 R2, round 4 C1, C2, I2). A response that
// was not detected is not a recovery time of zero: without that evidence the research default stands, raised to the
// last raised morning when that is longer.
import type { Config } from './config';
import type { MarkerDef, MarkerEval } from './types';
import type { MarkerEvaluator } from './evaluate';
import { kishN, tInv, weightedMean } from './stats';
import { effectiveBand, type DayLoad } from './load';

export interface RecoveryGap {
  key: string; // `${band}·${group}`, e.g. 'high·run'
  band: 'mid' | 'high' | 'very-high';
  group: string;
  easyDays: number;
  personal: number | null; // last morning k with a dependable marker raised (0 if none); null if not estimable
  /** recovery was measured: every morning after each marker's last raised one, up to kMax, is shown back in range */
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
  /** the weakest morning that decides (the smallest effective n among the mornings that must be back) */
  nEff: number;
  n: number;
  /** the best-sampled first morning over the markers: whether there is enough data to say anything */
  firstNEff: number;
  firstN: number;
  /** the first morning that keeps recovery from being measured (not back), if any */
  blocking?: Morning;
  mornings: Morning[];
}

/** A morning's state: raised (beyond the SWC, two-sided ciLevel CI above zero), back (its one-sided backLevel upper
 * bound below the SWC: within the normal range), unclear (neither), or too few events (effective n below
 * responseMinEffN). Student-t quantiles with df = nEff − 1 (round 4, I3). Exported for tests. */
export function morningState(mean: number, se: number, nEff: number, swc: number, c: Config): Morning['state'] {
  if (!Number.isFinite(mean) || !Number.isFinite(se) || nEff < c.recency.responseMinEffN) return 'too-few';
  const { tc, tb } = tQuantiles(nEff, c);
  if (mean > swc && mean - tc * se > 0) return 'raised';
  if (mean + tb * se < swc) return 'back';
  return 'unclear';
}

const tQuantiles = (nEff: number, c: Config) => {
  const df = Math.max(1, nEff - 1);
  return { tc: tInv(1 - (1 - c.recovery.ciLevel) / 2, df), tb: tInv(c.recovery.backLevel, df) };
};

/**
 * Weighted personal estimate from a set of event days (review C2, round 3 R2, round 4 C1, C2, I1, I2). For each
 * dependable marker and each morning k (1..kMax) after the event, only events with no other mid, high or very-high day
 * between the event and that morning are used, so the next session's response is not read as slow recovery. Morning k
 * is night k for nightly markers and day k for daily ones. Each morning is raised, back, unclear or too few
 * (morningState). personal = the last raised morning over all markers (0 if none). Recovery is measured only when
 * every dependable marker, raised or not, is back on every morning after its own last raised one, up to kMax: a later
 * morning that is unclear or has too few events could still carry a delayed response, and a marker still raised on
 * morning kMax was never shown back. nEff is the smallest effective n among those mornings.
 */
function estimate(ev: MarkerEvaluator, events: number[], markers: { def: MarkerDef; e: MarkerEval }[], weightOf: (e: number, m: MarkerEval) => number, swcOf: (m: MarkerEval) => number, c: Config): Est {
  if (!markers.length) return { personal: null, measured: false, nEff: 0, n: 0, firstNEff: 0, firstN: 0, mornings: [] };
  const kMax = c.evaluation.kMax;
  const busy = (d: number) => {
    const b = ev.band(d);
    return b === 'mid' || b === 'high' || b === 'very-high';
  };
  const mornings: Morning[] = [];
  for (const { def, e } of markers) {
    const daily = def.kind === 'daily';
    const dir = def.dir;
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
      // the weighted standard error with the small-sample correction n / (n − 1) (equal weights: s / √n)
      const n = xs.length;
      const se = n > 1 ? Math.sqrt((xs.reduce((a, x, i) => a + ws[i] * ws[i] * (x - m) ** 2, 0) * n) / (n - 1)) / sw : NaN;
      const swc = swcOf(e) * c.recovery.swcMult;
      const { tc } = tQuantiles(nEff, c);
      mornings.push({ marker: def.id, k, mean: m, lo: m - tc * se, hi: m + tc * se, nEff, n, swc, state: morningState(m, se, nEff, swc, c) });
    }
  }
  const at = (id: string, k: number) => mornings.find((x) => x.marker === id && x.k === k)!;
  const lastRaised = new Map<string, number>(markers.map(({ def }) => [def.id, 0]));
  for (const x of mornings) if (x.state === 'raised') lastRaised.set(x.marker, Math.max(lastRaised.get(x.marker)!, x.k));
  const personal = Math.max(0, ...lastRaised.values());
  // the mornings that decide: every morning after each marker's own last raised one, up to kMax; a marker raised on
  // kMax decides with that (raised, so not back) morning
  const deciding: Morning[] = [];
  for (const [id, L] of lastRaised) {
    if (L >= kMax) deciding.push(at(id, kMax));
    else for (let k = L + 1; k <= kMax; k++) deciding.push(at(id, k));
  }
  const blocking = deciding.filter((x) => x.state !== 'back').sort((a, b) => a.k - b.k || a.marker.localeCompare(b.marker))[0];
  const measured = deciding.length > 0 && !blocking;
  const weakest = deciding.reduce((a, b) => (b.nEff < a.nEff ? b : a), deciding[0]);
  const first = markers.map(({ def }) => at(def.id, 1)).reduce((a, b) => (b.nEff > a.nEff ? b : a));
  const fin = (x: number) => (Number.isFinite(x) ? x : 0);
  return { personal, measured, nEff: fin(weakest.nEff), n: weakest.n, firstNEff: fin(first.nEff), firstN: first.n, blocking, mornings };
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
  // a marker with no bad direction (dir 0) cannot be raised or back on one side: never used here (round 4, I3)
  const markers = evals.filter((e) => e.tier === 'dependable' && defs(e.id).kind !== 'run' && defs(e.id).dir !== 0).map((e) => ({ def: defs(e.id), e }));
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
        if (p.personal !== null && p.firstNEff >= r.responseMinEffN && (p.measured || p.personal > 0)) {
          const cap = (x: number) => Math.min(c.recovery.maxEasyDays, Math.max(c.recovery.minEasyDays, x));
          prior = p.measured ? cap(Math.max(p.personal, recoveryDays(p.nEff, p.personal, def0, def0, c).easyDays)) : cap(Math.max(def0, p.personal));
          priorKind = 'pre-break';
        }
      }
      const est = estimate(ev, post, markers, (d, m) => 0.5 ** ((asOf - d) / H(m)), (m) => m.swc, c);
      const fallback = `${priorKind === 'pre-break' ? 'pre-break estimate' : 'default'} ${prior}`;
      const cap = (x: number) => Math.min(c.recovery.maxEasyDays, Math.max(c.recovery.minEasyDays, x));
      const mornings = (n: number) => `${n} ${n === 1 ? 'morning' : 'mornings'}`;
      let res: { easyDays: number; source: RecoveryGap['source'] };
      let detail: string;
      if (est.personal === null) {
        res = { easyDays: prior, source: 'research default' };
        detail = `No dependable marker: ${fallback}${g === 'strength' ? ' (48 h spacing)' : ''}`;
      } else if (est.firstNEff < r.responseMinEffN) {
        res = { easyDays: prior, source: 'research default' };
        detail = `${est.firstN} events (effective ${est.firstNEff.toFixed(1)}), too few: ${fallback}`;
      } else if (!est.measured) {
        // not shown back on every later morning: no recovery time can be read from your data; the default stands, or
        // the last raised morning when that is longer (a lower bound, named as such)
        const b = est.blocking!;
        const why = b.state === 'raised' ? `still raised on morning ${b.k}` : `morning ${b.k} ${b.state === 'too-few' ? 'has too few events' : 'unclear'}`;
        if (est.personal > 0 && est.personal >= prior) {
          res = { easyDays: cap(est.personal), source: 'blend' };
          detail = `Raised for ${mornings(est.personal)}, not shown back within ${c.evaluation.kMax} (${why}): at least ${res.easyDays}`;
        } else {
          res = { easyDays: prior, source: 'research default' };
          detail = `${est.personal ? `Raised for ${mornings(est.personal)}; n` : 'N'}ot shown back within ${c.evaluation.kMax} mornings (${why}): ${fallback}`;
        }
      } else {
        // measured: shrunk towards the prior, but never below the mornings shown raised (round 4, I1). A measured
        // 0 (every morning back on every marker) shrinks towards the prior and is floored at minEasyDays.
        const shrunk = recoveryDays(est.nEff, est.personal, def0, prior, c);
        res = { easyDays: cap(Math.max(est.personal, shrunk.easyDays)), source: shrunk.source };
        detail = `Back ${est.personal ? `after ${mornings(est.personal)}` : 'from the first morning'} on every marker to morning ${c.evaluation.kMax} (weakest morning: ${est.n} events, effective ${est.nEff.toFixed(1)}), blended with the ${fallback}`;
      }
      out.push({ key: `${band}·${g}`, band, group: g, easyDays: res.easyDays, personal: est.personal, measured: est.measured, mornings: est.mornings, defaultDays: def0, nEff: est.measured ? est.nEff : est.firstNEff, nEvents: est.measured ? est.n : est.firstN, prior: priorKind, source: res.source, detail, ...(g === primaryGroup ? { cls: LEGACY_CLS[band] } : {}) });
    }
  }
  return out;
}

/** Easy days after a band day of a group: its own row, else the band's row for the main group, else the default. */
export function easyDaysFor(gaps: RecoveryGap[], band: string, group: string, primaryGroup: string, c: Config): number {
  return gaps.find((x) => x.key === `${band}·${group}`)?.easyDays ?? gaps.find((x) => x.key === `${band}·${primaryGroup}`)?.easyDays ?? c.recovery.defaultEasyDays[band] ?? 2;
}
