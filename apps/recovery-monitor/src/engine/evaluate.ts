// Marker evaluation: personal noise floors, event-study recovery curves with seeded bootstrap CIs,
// a distributed-lag regression cross-check, time to baseline, reliability tiers and recovery gaps.
import type { Config } from './config';
import type { DlCoef, MarkerDef, MarkerEval, Session, Tier, Trajectory } from './types';
import { bootstrapMeanCI, hashString, mean, ols, sd } from './stats';
import { DEMANDING } from './sessions';
import type { EasyRunResult } from './easyrun';

export type Panel = Map<number, Record<string, number>>;
export const CLASSES = ['hard', 'hard+long', 'long', 'easy'] as const;
const RANK: Record<string, number> = { 'hard+long': 4, hard: 3, long: 2, easy: 1 };

export interface EvalContext {
  panel: Panel;
  sessions: Session[];
  excluded: Set<number>;
  firstDay: number;
  lastDay: number;
  c: Config;
}

/** One event per day: the most demanding session class of that day. */
export function eventsByDay(sessions: Session[]): Map<number, string> {
  const m = new Map<number, string>();
  for (const s of sessions) {
    if (!(s.cls in RANK) || s.counts === false) continue;
    const cur = m.get(s.day);
    if (!cur || RANK[s.cls] > RANK[cur]) m.set(s.day, s.cls);
  }
  return m;
}

function isDemanding(cls: string | undefined) {
  return !!cls && (DEMANDING as string[]).includes(cls);
}

/** activity group of the session that sets each day's class (see eventsByDay) */
export function eventGroups(sessions: Session[]): Map<number, string> {
  const m = new Map<number, [string, string]>();
  for (const s of sessions) {
    if (!(s.cls in RANK) || s.counts === false) continue;
    const cur = m.get(s.day);
    if (!cur || RANK[s.cls] > RANK[cur[0]]) m.set(s.day, [s.cls, s.group]);
  }
  return new Map([...m].map(([d, [, g]]) => [d, g]));
}

export class MarkerEvaluator {
  private events: Map<number, string>;
  private groupsOfDay: Map<number, string>;
  constructor(private ctx: EvalContext) {
    this.events = eventsByDay(ctx.sessions);
    this.groupsOfDay = eventGroups(ctx.sessions);
  }

  value(day: number, m: string): number {
    if (this.ctx.excluded.has(day)) return NaN;
    const v = this.ctx.panel.get(day)?.[m];
    return v === undefined ? NaN : v;
  }

  /** Days recently hit by a demanding session are not used for baselines. */
  affected(day: number, def: MarkerDef): boolean {
    const a = this.ctx.c.evaluation.affectedAfterDays;
    for (let k = def.kind === 'daily' ? 0 : 1; k <= a; k++) if (isDemanding(this.events.get(day - k))) return true;
    return false;
  }

  clean(day: number, def: MarkerDef): boolean {
    const n = this.ctx.c.evaluation.noiseCleanDays;
    for (let k = def.kind === 'daily' ? 0 : 1; k <= n; k++) if (isDemanding(this.events.get(day - k))) return false;
    return true;
  }

  baseline(day: number, def: MarkerDef): number {
    const e = this.ctx.c.evaluation;
    const collect = (span: number) => {
      const xs: number[] = [];
      for (let d = day - span; d < day; d++) {
        if (this.affected(d, def)) continue;
        const v = this.value(d, def.id);
        if (Number.isFinite(v)) xs.push(v);
      }
      return xs;
    };
    let xs = collect(e.baselineDays);
    if (xs.length < e.baselineMinValues) xs = collect(e.baselineExtendDays);
    return xs.length >= 3 ? mean(xs) : NaN;
  }

  noise(def: MarkerDef): { sd: number; sd3: number; n: number; typical: number } {
    const devs = new Map<number, number>();
    const vals: number[] = [];
    for (let d = this.ctx.firstDay; d <= this.ctx.lastDay; d++) {
      const v = this.value(d, def.id);
      if (!Number.isFinite(v)) continue;
      vals.push(v);
      if (!this.clean(d, def)) continue;
      const b = this.baseline(d, def);
      if (Number.isFinite(b)) devs.set(d, v - b);
    }
    const three: number[] = [];
    for (const [d, x] of devs) if (devs.has(d - 1) && devs.has(d - 2)) three.push((x + devs.get(d - 1)! + devs.get(d - 2)!) / 3);
    return { sd: sd([...devs.values()]), sd3: sd(three), n: devs.size, typical: mean(vals) };
  }

  /** each session day's mean deviation over nights (days) 1–2 from its clean baseline, with a 95% bootstrap CI */
  pooledResponse(def: MarkerDef, days: number[], label: string): { mean: number; lo: number; hi: number; n: number } {
    const e = this.ctx.c.evaluation;
    const xs: number[] = [];
    for (const d of [...days].sort((a, b) => a - b)) {
      if (this.ctx.excluded.has(d)) continue;
      const b0 = this.baseline(d, def);
      const v = mean([1, 2].map((j) => this.value(d + j, def.id)).filter(Number.isFinite));
      if (Number.isFinite(b0) && Number.isFinite(v)) xs.push(v - b0);
    }
    const [lo, hi] = bootstrapMeanCI(xs, e.bootstrapReps, hashString(`${def.id}|${label}|pooled`, e.seed));
    return { mean: mean(xs), lo, hi, n: xs.length };
  }

  trajectories(def: MarkerDef): Trajectory[] {
    const e = this.ctx.c.evaluation;
    const out: Trajectory[] = [];
    for (const cls of CLASSES) {
      const days = [...this.events.entries()].filter(([d, c]) => c === cls && !this.ctx.excluded.has(d)).map(([d]) => d).sort((a, b) => a - b);
      const base = new Map(days.map((d) => [d, this.baseline(d, def)]));
      for (let k = e.kMin; k <= e.kMax; k++) {
        const xs: number[] = [];
        for (const d of days) {
          const b = base.get(d)!;
          const v = this.value(d + k, def.id);
          if (Number.isFinite(b) && Number.isFinite(v)) xs.push(v - b);
        }
        const [lo, hi] = bootstrapMeanCI(xs, e.bootstrapReps, hashString(`${def.id}|${cls}|${k}`, e.seed));
        out.push({ marker: def.id, cls, k, mean: mean(xs), lo, hi, n: xs.length });
      }
      // pooled response window: each session's mean deviation over nights (days) 1 and 2, coded k = 1.5
      const pooled: number[] = [];
      for (const d of days) {
        const b = base.get(d)!;
        const v = [1, 2].map((k) => this.value(d + k, def.id)).filter(Number.isFinite);
        if (Number.isFinite(b) && v.length) pooled.push(mean(v) - b);
      }
      const [plo, phi] = bootstrapMeanCI(pooled, e.bootstrapReps, hashString(`${def.id}|${cls}|pooled12`, e.seed));
      out.push({ marker: def.id, cls, k: 1.5, mean: mean(pooled), lo: plo, hi: phi, n: pooled.length });
    }
    // hard sessions split by activity group (e.g. hard·run vs hard·strength), where there are enough of them
    const byGroup = new Map<string, number[]>();
    for (const [d, c] of this.events) {
      if ((c !== 'hard' && c !== 'hard+long') || this.ctx.excluded.has(d)) continue;
      const g = this.groupsOfDay.get(d)!;
      (byGroup.get(g) || byGroup.set(g, []).get(g)!).push(d);
    }
    for (const [g, days] of [...byGroup].sort((x, y) => x[0].localeCompare(y[0]))) {
      if (days.length < e.tierMinSessions || byGroup.size < 2) continue;
      days.sort((x, y) => x - y);
      const label = `hard·${g}`;
      for (const k of [1, 1.5, 2]) {
        const xs: number[] = [];
        for (const d of days) {
          const b0 = this.baseline(d, def);
          const v = k === 1.5 ? mean([1, 2].map((j) => this.value(d + j, def.id)).filter(Number.isFinite)) : this.value(d + k, def.id);
          if (Number.isFinite(b0) && Number.isFinite(v)) xs.push(v - b0);
        }
        const [lo, hi] = bootstrapMeanCI(xs, e.bootstrapReps, hashString(`${def.id}|${label}|${k}`, e.seed));
        out.push({ marker: def.id, cls: label, k, mean: mean(xs), lo, hi, n: xs.length });
      }
    }
    return out;
  }

  /** Distributed-lag regression on all days: indicators for each class at lags 0..4 plus
   *  fixed effects for consecutive blocks of days; Newey-West standard errors. */
  distributedLag(def: MarkerDef): DlCoef[] {
    return [...this.dlModel(def, [[0], [1], [2], [3], [4]]), ...this.dlModel(def, [[0], [1, 2], [3, 4]]).filter((d) => d.lag !== 0)];
  }

  /** lagGroups: each group becomes one indicator per class (a group of several lags is coded by its mean lag). */
  private dlModel(def: MarkerDef, lagGroups: number[][]): DlCoef[] {
    const e = this.ctx.c.evaluation;
    const lags = lagGroups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
    const rowsX: number[][] = [], ys: number[] = [];
    const blocks = Math.floor((this.ctx.lastDay - this.ctx.firstDay) / e.dlBlockDays) + 1;
    const usedBlocks = new Set<number>();
    const pre: { d: number; v: number; b: number }[] = [];
    for (let d = this.ctx.firstDay; d <= this.ctx.lastDay; d++) {
      const v = this.value(d, def.id);
      if (!Number.isFinite(v)) continue;
      const b = Math.floor((d - this.ctx.firstDay) / e.dlBlockDays);
      usedBlocks.add(b);
      pre.push({ d, v, b });
    }
    const blockIdx = new Map([...usedBlocks].sort((a, b) => a - b).map((b, i) => [b, i]));
    for (const { d, v, b } of pre) {
      const x = new Array(blockIdx.size + CLASSES.length * lags.length).fill(0);
      x[blockIdx.get(b)!] = 1;
      CLASSES.forEach((cls, ci) =>
        lagGroups.forEach((g, li) => {
          if (g.some((L) => this.events.get(d - L) === cls)) x[blockIdx.size + ci * lags.length + li] = 1;
        }),
      );
      rowsX.push(x);
      ys.push(v);
    }
    void blocks;
    // drop indicator columns that never fire (they make the system singular)
    const p = rowsX.length ? rowsX[0].length : 0;
    const keep: number[] = [];
    for (let j = 0; j < p; j++) if (rowsX.some((r) => r[j] !== 0)) keep.push(j);
    const X = rowsX.map((r) => keep.map((j) => r[j]));
    const fit = ols(X, ys, e.dlHacLag);
    const out: DlCoef[] = [];
    if (!fit.ok) return out;
    CLASSES.forEach((cls, ci) =>
      lags.forEach((L, li) => {
        const j = keep.indexOf(blockIdx.size + ci * lags.length + li);
        if (j < 0 || !(fit.se[j] > 1e-9) || !Number.isFinite(fit.se[j])) return; // not identifiable
        out.push({ marker: def.id, cls, lag: L, est: fit.beta[j], lo: fit.beta[j] - 1.96 * fit.se[j], hi: fit.beta[j] + 1.96 * fit.se[j] });
      }),
    );
    return out;
  }

  perSessionDeviation(def: MarkerDef, cls: string, k: number): number[] {
    const out: number[] = [];
    for (const [d, c] of this.events) {
      if (c !== cls || this.ctx.excluded.has(d)) continue;
      const b = this.baseline(d, def), v = this.value(d + k, def.id);
      if (Number.isFinite(b) && Number.isFinite(v)) out.push(v - b);
    }
    return out;
  }
}

const excludesZeroDir = (t: Trajectory | DlCoef, dir: number) => {
  const lo = 'lo' in t ? t.lo : NaN, hi = 'hi' in t ? t.hi : NaN;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
  if (dir > 0) return lo > 0;
  if (dir < 0) return hi < 0;
  return lo > 0 || hi < 0;
};
const est = (t: Trajectory | DlCoef) => ('mean' in t ? t.mean : t.est);

export function timeToBaseline(traj: Trajectory[], def: MarkerDef, cls: string, swc: number, kMax: number, unit: 'night' | 'day'): string {
  const byK = new Map(traj.filter((t) => t.cls === cls && Number.isInteger(t.k)).map((t) => [t.k, t]));
  const outside = (k: number) => {
    const t = byK.get(k);
    if (!t || !Number.isFinite(t.mean)) return false;
    return def.dir === 0 ? Math.abs(t.mean) > swc : t.mean * def.dir > swc;
  };
  let last = 0;
  for (let k = 1; k <= kMax; k++) if (outside(k)) last = k;
  if (last === 0) return 'never outside normal range';
  if (last === kMax) return `not back within ${kMax} ${unit}s`;
  return `${unit} ${last + 1}`;
}

export function tierMarker(
  def: MarkerDef,
  traj: Trajectory[],
  dl: DlCoef[],
  noise: { sd: number; sd3: number; n: number; typical: number },
  coverage: number,
  nValues: number,
  consistency: number,
  c: Config,
): MarkerEval {
  const e = c.evaluation;
  const find = (cls: string, k: number) => traj.find((t) => t.cls === cls && t.k === k) ?? null;
  const hardK1 = find('hard', 1), hardK2 = find('hard', 2);
  const nHard = Math.max(hardK1?.n ?? 0, hardK2?.n ?? 0);
  const nHL = Math.max(find('hard+long', 1)?.n ?? 0, find('hard+long', 2)?.n ?? 0);
  const swc = 0.5 * noise.sd;
  const reasons: string[] = [];
  const minN = e.tierMinSessions;
  const stdOf = (cls: string) => {
    let b = 0;
    for (const k of [1, 1.5, 2]) {
      const t = find(cls, k);
      if (!t || t.n < minN || !Number.isFinite(noise.sd) || noise.sd <= 0) continue;
      if (!excludesZeroDir(t, def.dir)) continue;
      b = Math.max(b, Math.abs(t.mean) / noise.sd);
    }
    return b;
  };
  const bestFromHard = stdOf('hard'), bestHL = stdOf('hard+long');
  const best = Math.max(bestFromHard, bestHL);
  const dlStd = (cls: string) => {
    let b = 0;
    for (const d of dl) if (d.cls === cls && [1, 1.5, 2].includes(d.lag) && excludesZeroDir(d, def.dir) && noise.sd > 0) b = Math.max(b, Math.abs(d.est) / noise.sd);
    return b;
  };
  const dlHard = dlStd('hard'), dlHL = dlStd('hard+long');
  const dlAgrees = Math.max(dlHard, dlHL) >= e.supportingMinStdEffect;
  const S = e.supportingMinStdEffect, Dp = e.dependableMinStdEffect;
  // a significant move the opposite way to what research expects after hard sessions
  // (one pre-specified test: the pooled nights 1–2 response, to avoid flagging chance results)
  const pooledHard = find('hard', 1.5);
  const contra = def.dir !== 0 && !!pooledHard && pooledHard.n >= minN && (def.dir > 0 ? pooledHard.hi < 0 : pooledHard.lo > 0);
  const signOk = !pooledHard || !Number.isFinite(pooledHard.mean) || def.dir === 0 || pooledHard.mean * def.dir >= 0;
  let tier: Tier;
  if (coverage < e.tierMinCoverage || nHard < minN) {
    tier = 'insufficient';
    reasons.push(coverage < e.tierMinCoverage ? `data on only ${Math.round(coverage * 100)}% of days` : `only ${nHard} hard sessions with data`);
  } else if (contra) {
    tier = 'too-noisy';
    reasons.push(`over nights 1–2 after hard sessions it went ${def.dir > 0 ? 'down' : 'up'}, the opposite of what research expects, so it is not usable as a recovery marker for you`);
  } else if (def.dir !== 0 && bestFromHard >= Dp && dlHard >= Dp) {
    tier = 'dependable';
    reasons.push(`moves as expected after hard sessions by ${bestFromHard.toFixed(2)} × its normal noise (session-by-session, 95% CI excludes zero)`, `the all-days regression agrees (${dlHard.toFixed(2)} × noise)`);
  } else if (def.dir !== 0 && (best >= S || dlHard >= S || (dlHL >= S && signOk))) {
    tier = 'supporting';
    const parts: string[] = [];
    if (bestFromHard >= S) parts.push(`after hard sessions ${bestFromHard.toFixed(2)} × noise (session-by-session)`);
    if (bestHL >= S) parts.push(`after hard+long sessions ${bestHL.toFixed(2)} × noise (session-by-session)`);
    if (dlHard >= S) parts.push(`after hard sessions ${dlHard.toFixed(2)} × noise (regression)`);
    if (dlHL >= S) parts.push(`after hard+long sessions ${dlHL.toFixed(2)} × noise (regression)`);
    reasons.push(`a real but weaker or single-method response: ${parts.join('; ')}`);
  } else if (def.dir === 0 && ((bestFromHard >= Dp && dlHard >= Dp) || (bestHL >= Dp && dlHL >= Dp))) {
    tier = 'supporting';
    reasons.push(`changes after ${bestFromHard >= Dp ? 'hard' : 'hard+long'} sessions in both methods, but research gives no expected direction`);
  } else {
    tier = 'too-noisy';
    reasons.push('no response distinguishable from its normal variation');
  }
  const unit = def.kind === 'daily' ? 'day' : 'night';
  const ttb: Record<string, string> = {};
  for (const cls of ['hard', 'hard+long', 'long']) ttb[cls] = timeToBaseline(traj, def, cls, swc, e.kMax, unit);
  return {
    id: def.id,
    label: def.label,
    unit: def.unit,
    kind: def.kind,
    dir: def.dir,
    coverage,
    nValues,
    typical: noise.typical,
    noiseSd: noise.sd,
    swc,
    sd3: noise.sd3,
    nHard,
    hardK1,
    hardK2,
    bestStdEffect: best,
    dlAgrees,
    consistency,
    tier,
    reasons,
    timeToBaseline: ttb,
  };
}

/** Tier for the run-level easy-run marker, from days-since-demanding bins. */
export function tierEasyRun(def: MarkerDef, er: EasyRunResult, coverage: number, c: Config): MarkerEval {
  const reasons: string[] = [];
  const swc = 0.5 * er.noiseSd;
  let best = 0;
  for (const b of er.bins) {
    if (b.bin === '5+' || b.n < 5) continue;
    if (Number.isFinite(b.lo) && b.lo > 0) best = Math.max(best, b.mean / er.noiseSd);
  }
  const nNear = er.bins.filter((b) => b.bin !== '5+').reduce((s, b) => s + b.n, 0);
  let tier: Tier;
  if (er.runs < 15 || nNear < c.evaluation.tierMinSessions) {
    tier = 'insufficient';
    reasons.push(er.runs < 15 ? `only ${er.runs} easy runs could be modelled` : `only ${nNear} easy runs within 4 days of a demanding session`);
  } else if (best >= c.evaluation.dependableMinStdEffect) {
    tier = 'dependable';
    reasons.push(`easy runs after demanding sessions run ${best.toFixed(2)} × noise higher (95% CI excludes zero)`);
  } else if (best > 0) {
    tier = 'supporting';
    reasons.push('a small but real rise after demanding sessions');
  } else {
    tier = 'too-noisy';
    reasons.push('no rise distinguishable from run-to-run variation');
  }
  const k1 = er.bins.find((b) => b.bin === '1'), k2 = er.bins.find((b) => b.bin === '2');
  const toTraj = (b: typeof k1, k: number): Trajectory | null => (b ? { marker: def.id, cls: 'demanding', k, mean: b.mean, lo: b.lo, hi: b.hi, n: b.n } : null);
  let last = 0;
  for (const b of er.bins) if (b.bin !== '5+' && b.mean > swc && b.lo > 0) last = b.bin === '1' ? 1 : b.bin === '2' ? 2 : 4;
  const ttb = last === 0 ? 'never outside normal range' : last === 4 ? 'raised at 3–4 days' : `day ${last + 1}`;
  return {
    id: def.id, label: def.label, unit: def.unit, kind: def.kind, dir: def.dir,
    coverage, nValues: er.runs, typical: NaN, noiseSd: er.noiseSd, swc, sd3: NaN,
    nHard: nNear, hardK1: toTraj(k1, 1), hardK2: toTraj(k2, 2), bestStdEffect: best, dlAgrees: false,
    consistency: NaN, tier, reasons, timeToBaseline: { demanding: ttb },
  };
}

export function consistencyOf(ev: MarkerEvaluator, def: MarkerDef): number {
  if (def.dir === 0) return NaN;
  const k1 = ev.perSessionDeviation(def, 'hard', 1);
  if (k1.length < 5) return NaN;
  return k1.filter((x) => x * def.dir > 0).length / k1.length;
}

export function sessionsOfClass(sessions: Session[], cls: string, excluded: Set<number>): number {
  const ev = eventsByDay(sessions);
  return [...ev.entries()].filter(([d, c]) => c === cls && !excluded.has(d)).length;
}

export { est, excludesZeroDir };
