// Personal recovery days per load band and activity (METHOD §8). Each dependable marker's daily deviation from its
// baseline is modelled as the sum of responses to the mid-or-harder days of the previous kMax days, per band and
// activity (a distributed-lag regression over all days, round 5 C1), so training on most days no longer leaves too few
// "clean" events. The response on morning k is raised (beyond the SWC, CI above zero) or back (one-sided upper bound
// below the SWC). Recovery days = the last raised morning; it counts as measured only when every dependable marker is
// back on every later morning up to kMax, and is then shrunk towards the research default (or the estimate from before
// the latest break) with weight shrinkPriorN, never below the raised mornings. Otherwise the default stands, or the
// raised span when that is longer: missing evidence never shortens recovery.
import type { Config } from './config';
import type { MarkerDef, MarkerEval } from './types';
import type { MarkerEvaluator } from './evaluate';
import { kishN, tInv, wls } from './stats';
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
  /** your data: measured from an effective n of yoursMinNEff (where the data outweighs the prior), shrunk towards the
   * prior; blend: measured from fewer, never below the prior (round 6, M1); at least: the mornings shown raised,
   * longer than the prior but never shown back; research default: the default; pre-break: the estimate from before
   * the latest break (round 6, M3) */
  source: 'your data' | 'at least' | 'blend' | 'research default' | 'pre-break';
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
  mean: number; // the response on morning k (regression coefficient), in the marker's bad direction (+ = raised for HR)
  lo: number;
  hi: number;
  nEff: number; // effective number of such days with a value on morning k
  n: number;
  swc: number;
  state: 'raised' | 'back' | 'unclear' | 'too-few';
  se?: number;
  df?: number;
}

/** A morning's state: raised (beyond the SWC, two-sided ciLevel CI above zero), back (its one-sided backLevel upper
 * bound below the SWC: within the normal range), unclear (neither), or too few events (effective n below
 * responseMinEffN). Student-t quantiles with df (default nEff − 1; the regression passes its own). Exported for tests. */
export function morningState(mean: number, se: number, nEff: number, swc: number, c: Config, df = nEff - 1): Morning['state'] {
  if (!Number.isFinite(mean) || !Number.isFinite(se) || nEff < c.recency.responseMinEffN) return 'too-few';
  const { tc, tb } = tQuantiles(df, c);
  if (mean > swc && mean - tc * se > 0) return 'raised';
  if (mean + tb * se < swc) return 'back';
  return 'unclear';
}

const tQuantiles = (df: number, c: Config) => {
  const d = Math.max(1, df);
  return { tc: tInv(1 - (1 - c.recovery.ciLevel) / 2, d), tb: tInv(c.recovery.backLevel, d) };
};

/** What the recovery fit needs from the evaluator: each day's deviation from its own baseline (devDay), and the days
 * whose values are left out. */
export type RecoveryEvaluator = Pick<MarkerEvaluator, 'devDay'> & Partial<Pick<MarkerEvaluator, 'value'>> & { ctx: { excluded: Set<number>; firstDay?: number } };

/** The fitted responses of one marker: per column (band·activity) and morning k, the coefficient and its bound. */
interface DlFit {
  ok: boolean;
  why?: string;
  coef: Map<string, Morning>; // `${col}|${k}`
  /** the margin the mornings were judged against: marginSdFrac × the regression's weighted residual SD × swcMult
   * (round 6, I1), or the marker's noise SWC when the fit failed */
  swc: number;
}

/**
 * Distributed-lag (finite impulse response) regression of one marker over all days (round 5, C1):
 *
 *   dev_t = α + Σ_col Σ_j β_{col,j} · 1[col(t − j)] + ε_t,   j = 1..kMax (daily markers also j = 0, the day itself)
 *
 * dev_t is the day's deviation from its own baseline (in the marker's bad direction), col(d) the band·activity column of
 * day d (none for low-load and rest days, so α is the level on days with no mid-or-harder day in the previous kMax
 * days). Overlapping sessions are separated by the model instead of being thrown away. Weighted least squares with
 * the recency weights, Newey–West (HAC) errors with lag recovery.hacLag over the days in time order, the HC1
 * small-sample factor n_eff / (n_eff − p) and Student-t bounds with df = min(n_eff of the column's days − 1,
 * n_eff of all days − p). A coefficient with fewer than responseMinEffN effective days is "too few". When the design
 * cannot separate the columns (a perfectly repeating week), rare columns are pooled first; if it still cannot, the fit
 * gives up and every row keeps its default.
 */
export function fitRecovery(ev: RecoveryEvaluator, def: MarkerDef, noiseSwc: number, colOf: (d: number) => string | null, rare: (col: string) => string, from: number, to: number, weight: (t: number) => number, c: Config): DlFit {
  const kMax = c.evaluation.kMax;
  const lags = def.kind === 'daily' ? Array.from({ length: kMax + 1 }, (_, j) => j) : Array.from({ length: kMax }, (_, j) => j + 1);
  const buildRows = (dev: (t: number) => number) => {
    const out: { t: number; y: number; w: number }[] = [];
    for (let t = from; t <= to; t++) {
      if (ev.ctx.excluded.has(t)) continue;
      const v = dev(t);
      const w = weight(t);
      if (Number.isFinite(v) && w > 0) out.push({ t, y: v * def.dir, w });
    }
    return out;
  };
  let rows = buildRows((t) => ev.devDay(t, def));
  const empty: DlFit = { ok: false, why: 'too few days', coef: new Map(), swc: noiseSwc };
  if (rows.length < 20) return empty;
  // the columns each row's lagged days fall into; rare columns pooled (attempt 1: per band; attempt 2: one pool)
  const attempt = (pool: (col: string) => string) => {
    const colsAt = (t: number, j: number) => {
      const k = colOf(t - j);
      return k === null ? null : pool(k);
    };
    const cols = new Set<string>();
    for (const r of rows) for (const j of lags) {
      const k = colsAt(r.t, j);
      if (k !== null) cols.add(k);
    }
    const names = [...cols].sort();
    const idx = new Map<string, number>();
    names.forEach((n, i) => lags.forEach((j, li) => idx.set(`${n}|${j}`, 1 + i * lags.length + li)));
    const p = 1 + names.length * lags.length;
    const X = rows.map((r) => {
      const x = new Array(p).fill(0);
      x[0] = 1;
      for (const j of lags) {
        const k = colsAt(r.t, j);
        if (k !== null) x[idx.get(`${k}|${j}`)!] = 1;
      }
      return x;
    });
    return { names, idx, p, X };
  };
  const tryFit = (pool: (col: string) => string) => {
    const a = attempt(pool);
    // a column-lag with no day at all cannot be estimated: such a design is singular, so drop those columns
    const used = a.X[0].map((_, j) => j === 0 || a.X.some((x) => x[j] !== 0));
    const keep = used.map((u, j) => (u ? j : -1)).filter((j) => j >= 0);
    const Xk = a.X.map((x) => keep.map((j) => x[j]));
    const fit = wls(Xk, rows.map((r) => r.y), rows.map((r) => r.w), c.recovery.hacLag);
    return { a, keep, fit, pool };
  };
  const fitAll = () => {
    let res = tryFit(rare);
    if (!res.fit.ok) res = tryFit((col) => (rare(col) === col ? col : 'other'));
    return res;
  };
  let res = fitAll();
  if (!res.fit.ok) return { ok: false, why: 'your training days repeat too regularly to separate one from the next', coef: new Map(), swc: noiseSwc };
  // backfitting (round 6, I1): the rolling baseline still carries the responses it cannot leave out (nights 3+ after a
  // high day, every night after a mid day), which pulls the later mornings' responses towards zero when you train on
  // most days. So the fitted responses are taken off the raw values, the baseline is rebuilt from what is left (the
  // same 10-day exponentially weighted mean, now over every day) and the model is fitted again, backfitIters times
  if (ev.value) {
    const rc = c.recency;
    for (let it = 0; it < c.recovery.backfitIters; it++) {
      const { a, keep, fit, pool } = res;
      const beta = new Map(keep.map((j, i) => [j, fit.beta[i]]));
      const fitted = new Map<number, number>();
      // the modelled response on every day that can enter a baseline or a row (in raw units: × dir)
      for (let t = from - rc.baselineLookbackDays; t <= to; t++) {
        let f = 0;
        for (const j of lags) {
          const k = colOf(t - j);
          if (k === null) continue;
          const ix = a.idx.get(`${pool(k)}|${j}`);
          if (ix !== undefined) f += beta.get(ix) ?? 0;
        }
        fitted.set(t, f * def.dir);
      }
      const adj = (t: number) => {
        const v = ev.value!(t, def.id);
        return Number.isFinite(v) ? v - (fitted.get(t) ?? 0) : NaN;
      };
      const base = (t: number) => {
        let sv = 0, swt = 0, n = 0;
        for (let d = t - rc.baselineLookbackDays; d < t; d++) {
          const v = adj(d);
          if (!Number.isFinite(v)) continue;
          const w = 0.5 ** ((t - d) / rc.baselineHalfLifeDays);
          sv += w * v;
          swt += w;
          n++;
        }
        return n >= rc.baselineMinNights ? sv / swt : NaN;
      };
      const next = buildRows((t) => {
        const v = ev.value!(t, def.id), b = base(t);
        return Number.isFinite(v) && Number.isFinite(b) ? v - b : NaN;
      });
      if (next.length < 20) break;
      const prevRows = rows;
      rows = next;
      const r2 = fitAll();
      if (!r2.fit.ok) {
        rows = prevRows;
        break;
      }
      res = r2;
    }
  }
  const { a, keep, fit } = res;
  const W = rows.map((r) => r.w);
  const nEffRows = kishN(W);
  const p = keep.length;
  if (!(nEffRows > p + 1)) return empty;
  const hc1 = nEffRows / (nEffRows - p);
  // the margin (round 6, I1): from the regression's own residuals, which have the modelled responses taken out, so
  // training more often cannot widen it (the noise SWC comes from "clean" nights that still carry mid-load responses).
  // Weighted residual variance Σ w e² / Σ w (the residuals are on the √w-scaled rows), with the small-sample factor
  const sw = W.reduce((x, y) => x + y, 0);
  const rss = fit.resid.reduce((x, e) => x + e * e, 0);
  const residSd = Math.sqrt((rss / sw) * hc1);
  const swc = c.recovery.marginFrom === 'residual' && Number.isFinite(residSd) && residSd > 0 ? c.recovery.marginSdFrac * residSd * c.recovery.swcMult : noiseSwc;
  const pos = new Map(keep.map((j, i) => [j, i]));
  const coef = new Map<string, Morning>();
  for (const name of a.names)
    for (const j of lags) {
      if (j === 0) continue;
      const col = a.idx.get(`${name}|${j}`)!;
      const i = pos.get(col);
      const ws = rows.map((_, r) => (a.X[r][col] ? W[r] : 0)).filter((w) => w > 0);
      const nEff = kishN(ws);
      const n = ws.length;
      const est = i === undefined ? NaN : fit.beta[i];
      const se = i === undefined ? NaN : Math.sqrt(Math.max(0, fit.V[i][i] * hc1));
      const df = Math.max(1, Math.min(nEff - 1, nEffRows - p));
      const q = tQuantiles(df, c).tc;
      coef.set(`${name}|${j}`, { marker: def.id, k: j, mean: est, lo: est - q * se, hi: est + q * se, nEff, n, swc, se, df, state: morningState(est, se, nEff, swc, c, df) });
    }
  return { ok: true, coef, swc };
}

interface Est {
  personal: number | null;
  measured: boolean;
  /** the weakest morning that decides (the smallest effective n among the mornings that must be back) */
  nEff: number;
  n: number;
  /** the best-sampled morning over the markers and mornings: whether there is enough data to say anything */
  bestNEff: number;
  bestN: number;
  /** the first morning that keeps recovery from being measured (not back), if any */
  blocking?: Morning;
  mornings: Morning[];
  why?: string;
}

/**
 * One row's estimate from the markers' fits. personal = the last morning raised on any marker (0 if none). Recovery is
 * measured only when every dependable marker is back on every morning after its own last raised one, up to kMax (an
 * equivalence bound within the SWC); a later morning that is unclear or has too few days could still carry a delayed
 * response, and a marker still raised on morning kMax was never shown back.
 */
function estimateRow(col: string, fits: { def: MarkerDef; fit: DlFit; swc: number }[], c: Config): Est {
  const kMax = c.evaluation.kMax;
  if (!fits.length) return { personal: null, measured: false, nEff: 0, n: 0, bestNEff: 0, bestN: 0, mornings: [] };
  const mornings: Morning[] = [];
  for (const { def, fit, swc } of fits)
    for (let k = 1; k <= kMax; k++) mornings.push(fit.coef.get(`${col}|${k}`) ?? { marker: def.id, k, mean: NaN, lo: NaN, hi: NaN, nEff: 0, n: 0, swc, state: 'too-few' });
  const at = (id: string, k: number) => mornings.find((x) => x.marker === id && x.k === k)!;
  const lastRaised = new Map<string, number>(fits.map(({ def }) => [def.id, 0]));
  for (const x of mornings) if (x.state === 'raised') lastRaised.set(x.marker, Math.max(lastRaised.get(x.marker)!, x.k));
  const personal = Math.max(0, ...lastRaised.values());
  const deciding: Morning[] = [];
  for (const [id, L] of lastRaised) {
    if (L >= kMax) deciding.push(at(id, kMax));
    else for (let k = L + 1; k <= kMax; k++) deciding.push(at(id, k));
  }
  const blocking = deciding.filter((x) => x.state !== 'back').sort((a, b) => a.k - b.k || a.marker.localeCompare(b.marker))[0];
  const measured = deciding.length > 0 && !blocking;
  const weakest = deciding.reduce((a, b) => (b.nEff < a.nEff ? b : a), deciding[0]);
  const best = mornings.reduce((a, b) => (b.nEff > a.nEff ? b : a), mornings[0]);
  const fin = (x: number) => (Number.isFinite(x) ? x : 0);
  const why = blocking ? fits.find((f) => f.def.id === blocking.marker && !f.fit.ok)?.fit.why : undefined;
  return { personal, measured, nEff: fin(weakest.nEff), n: weakest.n, bestNEff: fin(best.nEff), bestN: best.n, blocking, mornings, why };
}

export function recoveryGaps(
  ev: RecoveryEvaluator,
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
  const q = c.qualify, r = c.recency, kMax = c.evaluation.kMax;
  // a marker with no bad direction (dir 0) cannot be raised or back on one side: never used here (round 4, I3)
  const markers = evals.filter((e) => e.tier === 'dependable' && defs(e.id).kind !== 'run' && defs(e.id).dir !== 0).map((e) => ({ def: defs(e.id), e }));
  const H = (m: MarkerEval) => m.halfLifeUsed ?? r.responseHalfLifeDays;
  const out: RecoveryGap[] = [];
  const bandOf = new Map(days.map((d) => [d.day, effectiveBand(d)]));
  const groups = [...new Set([primaryGroup, ...counted])].sort((a, b) => (a === primaryGroup ? -1 : b === primaryGroup ? 1 : a.localeCompare(b)));
  // each mid-or-harder day's column: its band and the activity that supplies at least groupShare of its load; other
  // such days (mixed, uncounted activities, left-out days) are their band's "other" column, so their response is
  // modelled too and not read into anyone else's
  const colOf = (d: number): string | null => {
    const b = bandOf.get(d);
    if (b !== 'mid' && b !== 'high' && b !== 'very-high') return null;
    const g = groupOfDay.get(d);
    if (ev.ctx.excluded.has(d) || !g || g.share < q.groupShare || !groups.includes(g.group)) return `${b}·other`;
    return `${b}·${g.group}`;
  };
  // columns with fewer than responseMinEffN days are pooled into their band's "other" column
  const counts = new Map<string, number>();
  for (const d of days) {
    const k = colOf(d.day);
    if (k !== null && d.day <= asOf) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const rare = (col: string) => ((counts.get(col) ?? 0) < r.responseMinEffN ? `${col.split('·')[0]}·other` : col);
  const firstDay = Number.isFinite(ev.ctx.firstDay) ? ev.ctx.firstDay! : Math.min(...days.map((d) => d.day), asOf);
  // the noise SWC is only the fallback when a fit fails; the margin is each fit's own (round 6, I1)
  const swcOf = (m: MarkerEval) => m.swc * c.recovery.swcMult;
  const withSwc = (def: MarkerDef, fit: DlFit) => ({ def, fit, swc: fit.swc });
  const fitsPost = markers.map(({ def, e }) => withSwc(def, fitRecovery(ev, def, swcOf(e), colOf, rare, Math.max(firstDay, Number.isFinite(breakDay) ? breakDay : firstDay), asOf, (t) => 0.5 ** ((asOf - t) / H(e)), c)));
  const fitsPre = Number.isFinite(breakDay) && breakDay > firstDay ? markers.map(({ def, e }) => withSwc(def, fitRecovery(ev, def, swcOf(e), colOf, rare, firstDay, breakDay - 1, (t) => 0.5 ** ((breakDay - t) / H(e)), c))) : [];
  const cap = (x: number) => Math.min(c.recovery.maxEasyDays, Math.max(c.recovery.minEasyDays, x));
  const label = (id: string) => defs(id)?.label ?? id;
  const morningName = (id: string, k: number) => `${defs(id)?.kind === 'daily' ? 'day' : 'morning'} ${k}`;
  const mornings = (n: number) => `${n} ${n === 1 ? 'morning' : 'mornings'}`;
  for (const band of ['mid', 'high', 'very-high'] as const) {
    for (const g of groups) {
      const col = `${band}·${g}`;
      const all = days.filter((d) => d.day <= asOf && colOf(d.day) === col).map((d) => d.day);
      if (!all.length && g !== primaryGroup) continue;
      const def0 = (g === 'strength' ? c.recovery.strengthEasyDays : c.recovery.defaultEasyDays)[band];
      const fitCol = rare(col);
      // before the latest break: its own estimate, used only as the prior
      let prior = def0, priorKind: RecoveryGap['prior'] = 'research';
      if (fitsPre.length && all.some((d) => d < breakDay)) {
        const p = estimateRow(fitCol, fitsPre, c);
        if (p.personal !== null && p.bestNEff >= r.responseMinEffN && (p.measured || p.personal > 0)) {
          prior = p.measured ? cap(Math.max(p.personal, recoveryDays(p.nEff, p.personal, def0, def0, c).easyDays)) : cap(Math.max(def0, p.personal));
          priorKind = 'pre-break';
        }
      }
      // a pooled column is shared with other days: never a personal estimate for this row
      const est: Est = fitCol === col ? estimateRow(col, fitsPost, c) : { ...estimateRow('__none__', fitsPost, c), personal: markers.length ? 0 : null };
      const fallback = `${priorKind === 'pre-break' ? 'pre-break estimate' : 'default'} ${prior}`;
      const priorSource: RecoveryGap['source'] = priorKind === 'pre-break' ? 'pre-break' : 'research default';
      let res: { easyDays: number; source: RecoveryGap['source'] };
      let detail: string;
      const nYours = all.filter((d) => d >= breakDay).length;
      if (est.personal === null) {
        res = { easyDays: prior, source: priorSource };
        detail = `No dependable marker: ${fallback}${g === 'strength' ? ' (48 h spacing)' : ''}`;
      } else if (fitCol !== col) {
        res = { easyDays: prior, source: priorSource };
        detail = `${plural(nYours, 'day')} of this kind, too few to separate: ${fallback}`;
      } else if (!est.measured) {
        // not shown back on every later morning: the default stands, or the last raised morning when that is longer
        // (a lower bound, named as such). Never fewer days on missing evidence (round 5, I1).
        const b = est.blocking;
        const why = b && est.why ? `${label(b.marker)}: ${est.why}` : (b ? `${label(b.marker)} ${b.state === 'raised' ? 'still raised' : b.state === 'too-few' ? 'too few days' : 'unclear'} on ${morningName(b.marker, b.k)}` : 'no evidence');
        if (est.personal > prior) {
          res = { easyDays: cap(est.personal), source: 'at least' };
          detail = `Raised for ${mornings(est.personal)}; ${why}: at least ${res.easyDays}`;
        } else {
          res = { easyDays: prior, source: priorSource };
          detail = `${est.personal ? `Raised for ${mornings(est.personal)}; ` : ''}${why}: ${fallback}`;
        }
      } else {
        // measured: shrunk towards the prior, but never below the mornings shown raised. A measured 0 (every morning
        // back on every marker) shrinks towards the prior and is floored at minEasyDays.
        // Below an effective n of yoursMinNEff the prior (weight shrinkPriorN) is not outweighed: a blend that can
        // lengthen recovery but never cut below the prior (round 6, M1)
        const head = `${est.personal ? `Raised for ${mornings(est.personal)}, then back` : 'Back from the first morning'} to morning ${kMax} on every marker (weakest: effective ${est.nEff.toFixed(0)} days)`;
        if (est.nEff >= c.recovery.yoursMinNEff) {
          const shrunk = recoveryDays(est.nEff, est.personal, def0, prior, c);
          res = { easyDays: cap(Math.max(est.personal, shrunk.easyDays)), source: 'your data' };
          detail = `${head}, weighed against the ${fallback}`;
        } else {
          res = { easyDays: cap(Math.max(est.personal, prior)), source: 'blend' };
          detail = `${head}, fewer than ${c.recovery.yoursMinNEff}: not below the ${fallback}`;
        }
      }
      out.push({ key: col, band, group: g, easyDays: res.easyDays, personal: est.personal, measured: est.measured, mornings: est.mornings, defaultDays: def0, nEff: est.measured ? est.nEff : est.bestNEff, nEvents: nYours, prior: priorKind, source: res.source, detail, ...(g === primaryGroup ? { cls: LEGACY_CLS[band] } : {}) });
    }
  }
  return out;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Easy days after a band day of a group: its own row, else the band's row for the main group, else the default. */
export function easyDaysFor(gaps: RecoveryGap[], band: string, group: string, primaryGroup: string, c: Config): number {
  return gaps.find((x) => x.key === `${band}·${group}`)?.easyDays ?? gaps.find((x) => x.key === `${band}·${primaryGroup}`)?.easyDays ?? c.recovery.defaultEasyDays[band] ?? 2;
}
