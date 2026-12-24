// Validation of the method on one export (METHOD §12): local only. Writes aggregates to validation-out/ (git-ignored);
// never a per-day value, a date or a raw reading.
//   npm run validate -- <export.zip|export.xml> [--out dir] [--reps n]
// Checks: 1 hard rule against ratings (causal anchors), 2 out-of-sample r of daily load against class indicators,
// 3 easy-run heart-rate noise and response per structure family, 4 structure detection from speed against watch steps,
// 5 recency rolling origin (all history against half-lives and a 90-day window, paired block bootstrap), 6 how often
// the change check would have fired.
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig, type Config } from '../src/engine/config';
import { dedupeWorkouts } from '../src/engine/clean';
import { buildRunSeries } from '../src/engine/runseries';
import { runGps, watchHr } from '../src/engine/sessions';
import { detectStructure } from '../src/engine/structure';
import { MarkerEvaluator, type Panel } from '../src/engine/evaluate';
import { effectiveBand, type Band } from '../src/engine/load';
import { markerById } from '../src/engine/markers';
import { blockBootstrapDiff, hashString, mean, ols, quantile, rng, sd, wls } from '../src/engine/stats';
import { isoToDay } from '../src/engine/time';
import { checkpointIndexBefore } from '../src/engine/anchors';
import type { Analysis, MarkerDef, RawData, Session } from '../src/engine/types';

export type Result = 'pass' | 'warn' | 'n/a';
export interface Check {
  id: string;
  name: string;
  value: string;
  expected: string;
  result: Result;
  detail?: string;
}
export interface RecencyRow {
  marker: string;
  scheme: string;
  rmse: number;
  r: number;
  dMse: number; // mean paired difference in squared error against all history (positive = worse)
  lo: number;
  hi: number;
}
export interface ValidationReport {
  engineVersion: string;
  configHash: string;
  nights: number;
  sessions: number;
  checks: Check[];
  recency: RecencyRow[];
  recencyPeriods: { marker: string; slopes: { period: number; slope: number; n: number }[] }[];
  easyRunFamilies: { family: string; scored: number; noiseSd: number; after12: number; clean: number; std: number; lo: number; hi: number }[];
  changeCheck: { marker: string; tier: string; checks: number; fired: number; consecutive: number }[];
}

const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : NaN);
const r4 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : NaN);
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
function pearson(x: number[], y: number[]): number {
  const mx = mean(x), my = mean(y);
  let a = 0, b = 0, c = 0;
  x.forEach((v, i) => {
    a += (v - mx) * (y[i] - my);
    b += (v - mx) ** 2;
    c += (y[i] - my) ** 2;
  });
  return b > 0 && c > 0 ? a / Math.sqrt(b * c) : NaN;
}
const HARD = new Set(['hard', 'hard+long']);

/** Run the analysis and every check. `reps` overrides the bootstrap replicates (tests use fewer). */
export function validate(raw: RawData, c: Config = defaultConfig, opts: { reps?: number } = {}): ValidationReport {
  const a = analyze(raw, c);
  return validateAnalysis(raw, a, c, opts);
}

export function validateAnalysis(raw: RawData, a: Analysis, c: Config = defaultConfig, opts: { reps?: number } = {}): ValidationReport {
  const reps = opts.reps ?? c.recency.changeCheck.reps;
  const all: Session[] = [...(a.earlierSessions ?? []), ...a.sessions];
  const checks: Check[] = [];

  // ---- the day panel, as the engine saw it ----
  const firstDay = isoToDay(a.daily[0].day), lastDay = isoToDay(a.daily[a.daily.length - 1].day);
  const panel: Panel = new Map();
  const excluded = new Set<number>();
  const nightMarkers = a.markers.filter((m) => m.kind === 'nightly' || m.kind === 'daily');
  for (const row of a.daily) {
    const d = isoToDay(row.day);
    if (row.excluded) excluded.add(d);
    const rec: Record<string, number> = {};
    for (const m of nightMarkers) if (typeof row[m.id] === 'number') rec[m.id] = row[m.id] as number;
    panel.set(d, rec);
  }
  const dayLoads = a.dayLoads ?? [];
  const bands = new Map<number, Band>(dayLoads.map((x) => [x.day, effectiveBand(x)]));
  const counted = new Map<number, number>(dayLoads.map((x) => [x.day, x.countedLoad]));
  const p67 = quantile(dayLoads.filter((x) => x.countedLoad > 0).map((x) => x.countedLoad), c.load.bandPct.high);
  const loadUnits = new Map<number, number>();
  if (p67 > 0) for (const x of dayLoads) if (x.countedLoad > 0) loadUnits.set(x.day, x.countedLoad / p67);
  const breakDay = (a.breaks ?? []).filter((x) => x.day <= lastDay).reduce((m, x) => Math.max(m, x.day), -Infinity);
  const ev = new MarkerEvaluator({ panel, excluded, firstDay, lastDay, bands, loadUnits, breakDay, asOf: lastDay, c });
  const defOf = (id: string) => a.markers.find((m) => m.id === id) ?? markerById(id);

  // ---- 1. the hard rule against ratings, with the anchors the engine used (the latest checkpoint strictly before
  // the session: point-in-time, the same function as the engine) ----
  {
    const cps = a.anchors?.checkpoints ?? [];
    const cpDays = cps.map((cp) => isoToDay(cp.asOf));
    const prev = (date: string) => (cps.length ? cps[checkpointIndexBefore(cpDays, isoToDay(date))] : null);
    let tp = 0, fn = 0, tn = 0, fp = 0;
    for (const s of all) {
      if ((s.group !== 'run' && s.group !== 'cycle') || !Number.isFinite(s.effort) || s.effortSource !== 'you') continue;
      const hard = s.effort >= c.classify.effortHard, easy = s.effort <= c.taxonomy.effortScale.easyMax;
      if (!hard && !easy) continue;
      const cp = prev(s.date);
      if (!cp) continue;
      const L = s.group === 'run' ? cp.lthrRun : cp.lthrCycle;
      if (!(L > 0)) continue;
      let at = 0, near = 0;
      for (const p of s.parts ?? []) {
        const h = p.hrHist;
        if (!h || h.length < 2) continue;
        for (let i = 1; i < h.length; i++) {
          const bpm = h[0] + i - 1;
          if (bpm >= L) at += h[i] / 60;
          if (bpm >= c.classify.hardNearLtFrac * L) near += h[i] / 60;
        }
      }
      const cs = s.minAbove?.csHard ?? 0;
      const phys = s.hrMode === 'dense'
        ? at >= c.classify.hardAtLtMin || near >= c.classify.hardNearLtMin || cs >= c.classify.hardAtLtMin
        : (s.mainHrAvg >= L && s.mainMin >= c.classify.hardAtLtMin) || (s.mainHrAvg >= c.classify.hardNearLtFrac * L && s.mainMin >= c.classify.hardNearLtMin) || cs >= c.classify.hardAtLtMin;
      if (hard) phys ? tp++ : fn++;
      else phys ? fp++ : tn++;
    }
    const nh = tp + fn, ne = tn + fp;
    const ba = nh && ne ? (tp / nh + tn / ne) / 2 : NaN;
    checks.push({
      id: 'hard-rule', name: 'Hard rule against your ratings (the anchors the engine used: point-in-time)',
      value: `${f(ba)} (sensitivity ${f(tp / nh)}, specificity ${f(tn / ne)}; ${nh} rated hard, ${ne} rated easy)`,
      expected: '≥ 0.85 (review: 0.92–0.94 for heart-rate rules)',
      result: nh < 5 || ne < 5 ? 'n/a' : ba >= 0.85 ? 'pass' : 'warn',
      detail: nh < 5 || ne < 5 ? 'fewer than 5 rated sessions on one side' : undefined,
    });
  }

  // ---- 2. out-of-sample r: daily load against the class indicator, 60/40 split (review §4 Q6) ----
  const hardDays = new Set(all.filter((s) => HARD.has(s.cls) && s.counts !== false).map((s) => s.day));
  // deviation from a causal 7-day-half-life baseline (as in the review's test), excluded nights skipped
  const devReview = (id: string) => {
    const out = new Map<number, number>();
    for (let d = firstDay; d <= lastDay; d++) {
      const v = ev.value(d, id);
      if (!Number.isFinite(v)) continue;
      let sw = 0, sv = 0, n = 0;
      for (let k = 1; k <= 70; k++) {
        const x = ev.value(d - k, id);
        if (!Number.isFinite(x)) continue;
        const w = 0.5 ** (k / 7);
        sw += w;
        sv += w * x;
        n++;
      }
      if (n >= 5) out.set(d, v - sv / sw);
    }
    return out;
  };
  for (const id of ['night_hr', 'night_resp']) {
    if (!nightMarkers.some((m) => m.id === id)) continue;
    const dev = devReview(id);
    const rows = [...dev].sort((x, y) => x[0] - y[0]).map(([d, v]) => ({ v, load: counted.get(d - 1) ?? 0, cls: hardDays.has(d - 1) ? 1 : 0 }));
    const cut = Math.floor(rows.length * 0.6);
    const tr = rows.slice(0, cut), te = rows.slice(cut);
    const rOf = (k: 'load' | 'cls') => {
      if (tr.length < 30 || te.length < 30) return NaN;
      const fit = ols(tr.map((x) => [1, x[k]]), tr.map((x) => x.v));
      if (!fit.ok) return NaN;
      return pearson(te.map((x) => fit.beta[0] + fit.beta[1] * x[k]), te.map((x) => x.v));
    };
    const rl = rOf('load'), rc = rOf('cls');
    checks.push({
      id: `oos-${id}`, name: `Out-of-sample r, ${defOf(id).label ?? id}: yesterday's load against "yesterday was hard"`,
      value: `load ${f(rl)}, class ${f(rc)} (train ${tr.length}, test ${te.length} nights)`,
      expected: 'load ≥ class (review: sleeping HR 0.26 against 0.14)',
      result: !Number.isFinite(rl) ? 'n/a' : rl > 0 && rl >= (Number.isFinite(rc) ? rc : -1) - 0.02 ? 'pass' : 'warn',
    });
  }

  // ---- 3. easy-run heart rate per structure family: noise and response ----
  const easyRunFamilies: ValidationReport['easyRunFamilies'] = [];
  {
    const readings = ((a.easyRun as { readings?: { family: string; resid: number; daysSince: number }[] }).readings ?? []).filter((r) => Number.isFinite(r.resid));
    const fams = [...new Set(readings.map((r) => r.family))].sort();
    for (const fam of fams) {
      const rs = readings.filter((r) => r.family === fam);
      const clean = rs.filter((r) => r.daysSince >= c.easyRun.cleanAfterDays).map((r) => r.resid);
      const after = rs.filter((r) => r.daysSince >= 1 && r.daysSince <= 2).map((r) => r.resid);
      const noise = sd(clean);
      const [lo, hi] = after.length >= 3 && clean.length >= 3 ? diffMeanCI(after, clean, Math.min(reps, 2000), hashString(`validate|easy|${fam}`, c.evaluation.seed)) : [NaN, NaN];
      const diff = mean(after) - mean(clean);
      easyRunFamilies.push({ family: fam, scored: rs.length, noiseSd: r3(noise), after12: after.length, clean: clean.length, std: r3(noise > 0 ? diff / noise : NaN), lo: r3(lo), hi: r3(hi) });
    }
    const best = easyRunFamilies.filter((x) => x.scored >= 15).sort((x, y) => y.scored - x.scored)[0];
    checks.push({
      id: 'easy-hr', name: 'Easy-run heart rate: days 1–2 after high load against clean runs (largest family)',
      value: best ? `${best.family}: ${f(best.std, 2)} SD (CI of the difference ${f(best.lo, 2)} to ${f(best.hi, 2)} bpm; noise ${f(best.noiseSd, 2)} bpm; ${best.scored} readings)` : 'no family with 15 readings',
      expected: '≥ 0.25 SD with the CI above 0, from ≥ 15 runs (review §6.5)',
      result: !best ? 'n/a' : best.std >= 0.25 && best.lo > 0 ? 'pass' : 'warn',
      detail: 'a warn here is common: easy-run heart rate then only informs, it cannot raise the status alone',
    });
  }

  // ---- 4. structure detection from speed against the watch's own steps ----
  {
    const { kept } = dedupeWorkouts(raw);
    const byId = new Map(kept.map((w) => [w.id, w]));
    const stepped = (a.performance?.runs ?? []).filter((r) => r.structure?.source === 'steps' && (r.structure.family === 'run-walk' || r.structure.family === 'intervals') && byId.has(r.workoutId));
    const series = stepped.length ? buildRunSeries(raw, stepped.map((r) => byId.get(r.workoutId)!), watchHr(raw), runGps(raw, kept), c) : new Map();
    let n = 0, hit = 0, n50 = 0, hit50 = 0;
    for (const r of stepped) {
      const s = series.get(r.workoutId);
      if (!s) continue;
      const fam = r.structure.family;
      const s2 = detectStructure(s, { ...byId.get(r.workoutId)!, steps: [] }, r.splitKmh ?? r.structure.splitKmh, () => fam === 'run-walk', c);
      const ok = s2.family === 'run-walk' || s2.family === 'intervals';
      n++;
      if (ok) hit++;
      let cov = 0;
      for (const v of s.smooth) if (Number.isFinite(v)) cov++;
      if (cov >= 0.5 * s.L) {
        n50++;
        if (ok) hit50++;
      }
    }
    checks.push({
      id: 'structure', name: 'Run–walk and interval detection from speed, against the watch\'s steps',
      value: n ? `${f(hit50 / n50, 2)} where speed covers ≥ 50 % (${hit50}/${n50}); all ${f(hit / n, 2)} (${hit}/${n})` : 'no runs with watch steps',
      expected: '≥ 0.85 where speed covers ≥ 50 % (plan risk 1)',
      result: n50 < 5 ? 'n/a' : hit50 / n50 >= 0.85 ? 'pass' : 'warn',
    });
  }

  // ---- 5. recency: rolling origin over the last 40 % of the span (port of the review's recency_followup.py) ----
  const recency: RecencyRow[] = [];
  const recencyPeriods: ValidationReport['recencyPeriods'] = [];
  const hlBase = c.recency.baselineHalfLifeDays;
  const SCHEMES: [string, number][] = [['all', Infinity], ['hl365', 365], ['hl180', 180], ['hl120', 120], ['hl60', 60], ['win90', -90]];
  const R = rng(hashString('validate|recency', c.evaluation.seed));
  const blockDays = c.recency.changeCheck.blockDays;
  const blockMean = (d: number[]) => {
    const n = d.length, out: number[] = [];
    if (n < blockDays) return [NaN, NaN];
    const nb = Math.ceil(n / blockDays);
    for (let k = 0; k < reps; k++) {
      let s = 0, m = 0;
      for (let b = 0; b < nb && m < n; b++) {
        const st = Math.floor(R() * (n - blockDays + 1));
        for (let i = 0; i < blockDays && m < n; i++, m++) s += d[st + i];
      }
      out.push(s / n);
    }
    return [quantile(out, 0.025), quantile(out, 0.975)];
  };
  const recencyMarkers = ['night_hr', 'night_resp', 'night_hr_low', 'night_lnrmssd'].filter((id) => nightMarkers.some((m) => m.id === id));
  for (const id of recencyMarkers) {
    // outcome: the night's value minus the engine's recency-weighted baseline (10-day half-life)
    const y = new Map<number, number>();
    for (let d = firstDay; d <= lastDay; d++) {
      const v = ev.value(d, id);
      if (!Number.isFinite(v)) continue;
      let sw = 0, sv = 0, n = 0;
      for (let k = 1; k <= c.recency.baselineLookbackDays; k++) {
        const x = ev.value(d - k, id);
        if (!Number.isFinite(x)) continue;
        const w = 0.5 ** (k / hlBase);
        sw += w;
        sv += w * x;
        n++;
      }
      if (n >= c.recency.baselineMinNights) y.set(d, v - sv / sw);
    }
    const X = (d: number) => [1, counted.get(d - 1) ?? 0, counted.get(d - 2) ?? 0];
    const days = [...y.keys()].sort((p, q) => p - q);
    const split = firstDay + Math.floor(0.6 * (lastDay - firstDay));
    const preds = new Map<string, number[]>(SCHEMES.map(([k]) => [k, []]));
    const obs: number[] = [];
    for (const t of days) {
      if (t <= split) continue;
      const idx = days.filter((d) => d <= t - 2);
      if (idx.length < 30) continue;
      const Xs = idx.map(X), ys = idx.map((d) => y.get(d)!);
      const xt = X(t);
      for (const [k, hl] of SCHEMES) {
        let fit;
        if (hl === Infinity) fit = ols(Xs, ys);
        else if (hl < 0) {
          const keep = idx.map((d, i) => [d, i] as const).filter(([d]) => t - d <= -hl).map(([, i]) => i);
          fit = keep.length >= 10 ? ols(keep.map((i) => Xs[i]), keep.map((i) => ys[i])) : null;
        } else fit = wls(Xs, ys, idx.map((d) => 0.5 ** ((t - d) / hl)));
        preds.get(k)!.push(fit && fit.ok ? xt.reduce((s, v, i) => s + v * fit!.beta[i], 0) : 0);
      }
      obs.push(y.get(t)!);
    }
    if (obs.length < 30) continue;
    const base = obs.map((o, i) => (o - preds.get('all')![i]) ** 2);
    for (const [k] of SCHEMES) {
      const p = preds.get(k)!;
      const se = obs.map((o, i) => (o - p[i]) ** 2);
      const d = se.map((s, i) => s - base[i]);
      const [lo, hi] = k === 'all' ? [0, 0] : blockMean(d);
      recency.push({ marker: id, scheme: k, rmse: r3(Math.sqrt(mean(se))), r: r3(pearson(p, obs)), dMse: r4(mean(d)), lo: r4(lo), hi: r4(hi) });
    }
    // has the response itself changed? slope on yesterday's load (per 10 units) in consecutive 183-day periods
    const slopes: { period: number; slope: number; n: number }[] = [];
    for (let p = 0, a0 = firstDay; a0 <= lastDay; p++, a0 += 183) {
      const idx = days.filter((d) => d >= a0 && d < a0 + 183);
      if (idx.length < 40) continue;
      const fit = ols(idx.map(X), idx.map((d) => y.get(d)!));
      if (fit.ok) slopes.push({ period: p + 1, slope: r3(fit.beta[1] * 10), n: idx.length });
    }
    recencyPeriods.push({ marker: id, slopes });
  }
  {
    const rows = recency.filter((x) => x.marker === 'night_hr');
    const all_ = rows.find((x) => x.scheme === 'all'), h365 = rows.find((x) => x.scheme === 'hl365');
    const better = recency.filter((x) => x.scheme !== 'all' && x.hi < 0);
    checks.push({
      id: 'recency', name: 'Response to load: 365-day half-life against all history (sleeping HR, rolling origin)',
      value: all_ && h365 ? `RMSE ${f(all_.rmse)} against ${f(h365.rmse)} (ΔMSE ${f(h365.dMse)}, CI ${f(h365.lo)} to ${f(h365.hi)})` : 'too few nights',
      expected: '365-day half-life within 0.01 of all history (review: 2.398 against 2.404 bpm)',
      result: !all_ || !h365 ? 'n/a' : h365.rmse - all_.rmse <= 0.01 ? 'pass' : 'warn',
    });
    checks.push({
      id: 'recency-faster', name: 'Does faster forgetting predict reliably better for any marker?',
      value: better.length ? better.map((x) => `${x.marker} ${x.scheme} (ΔMSE ${f(x.dMse)}, CI ${f(x.lo)} to ${f(x.hi)})`).join('; ') : 'no',
      expected: 'no (review: every faster scheme was worse or equal). If yes, the response changed: the change check should fire',
      result: recency.length ? (better.length ? 'warn' : 'pass') : 'n/a',
    });
  }

  // ---- 6. change check: how often it would have fired, weekly over the history ----
  const changeCheck: ValidationReport['changeCheck'] = [];
  {
    const cc = c.recency.changeCheck;
    const evC = reps === cc.reps ? ev : new MarkerEvaluator({ ...ev.ctx, c: { ...c, recency: { ...c.recency, changeCheck: { ...cc, reps } } } });
    for (const e of a.evaluation) {
      if (e.tier !== 'dependable' && e.tier !== 'supporting') continue;
      const def = defOf(e.id) as MarkerDef;
      if (def.kind === 'run') continue;
      const sdAll = evC.noise(def, 'all').sd;
      const start = Math.max(firstDay, breakDay) + cc.recentDays + cc.minEarlierDays - 1;
      let checksN = 0, fired = 0, consec = 0, prev = false;
      for (let t = lastDay; t >= start; t -= cc.stepDays) {
        const r = evC.changingAt(def, t, sdAll);
        checksN++;
        if (r.fires) fired++;
        if (r.fires && prev) consec++;
        prev = r.fires;
      }
      changeCheck.push({ marker: e.id, tier: e.tier, checks: checksN, fired, consecutive: consec });
    }
    const tot = changeCheck.reduce((s, x) => s + x.checks, 0), con = changeCheck.reduce((s, x) => s + x.consecutive, 0);
    checks.push({
      id: 'change-check', name: 'Change check: weekly checks that would have switched a response to the 120-day half-life',
      value: tot ? `${con} of ${tot} weekly checks (two in a row), ${changeCheck.reduce((s, x) => s + x.fired, 0)} single firings` : 'no dependable or supporting marker with enough history',
      expected: 'rare (≤ 10 %) unless the response truly changed (review: no change over 18 months)',
      result: !tot ? 'n/a' : con / tot <= 0.1 ? 'pass' : 'warn',
    });
  }

  return {
    engineVersion: a.engineVersion,
    configHash: a.configHash,
    nights: a.daily.filter((r) => typeof r.night_hr === 'number').length,
    sessions: all.length,
    checks,
    recency,
    recencyPeriods,
    easyRunFamilies,
    changeCheck,
  };
}

/** Percentile CI of mean(a) − mean(b), independent resamples, seeded. */
function diffMeanCI(a: number[], b: number[], reps: number, seed: number): [number, number] {
  const R = rng(seed), out: number[] = [];
  for (let k = 0; k < reps; k++) {
    let sa = 0, sb = 0;
    for (let i = 0; i < a.length; i++) sa += a[Math.floor(R() * a.length)];
    for (let i = 0; i < b.length; i++) sb += b[Math.floor(R() * b.length)];
    out.push(sa / a.length - sb / b.length);
  }
  return [quantile(out, 0.025), quantile(out, 0.975)];
}

export function renderValidation(v: ValidationReport): string {
  const L: string[] = [];
  L.push(`# Validation (engine ${v.engineVersion}, config ${v.configHash})`, '', `${v.nights} nights with sleeping heart rate, ${v.sessions} sessions.`, '');
  L.push('| Check | Value | Expected | Result |', '|---|---|---|---|');
  for (const c of v.checks) L.push(`| ${c.name} | ${c.value} | ${c.expected} | ${c.result}${c.detail ? ` (${c.detail})` : ''} |`);
  if (v.recency.length) {
    L.push('', '## Recency: rolling origin (last 40 % of the span)', '', 'ΔMSE is the paired difference in squared error against all history (positive = worse), with a 14-day moving-block bootstrap 95 % CI.', '');
    L.push('| Marker | Scheme | RMSE | r | ΔMSE | 95 % CI |', '|---|---|---|---|---|---|');
    for (const r of v.recency) L.push(`| ${r.marker} | ${r.scheme} | ${f(r.rmse)} | ${f(r.r)} | ${r.scheme === 'all' ? '–' : f(r.dMse, 4)} | ${r.scheme === 'all' ? '–' : `${f(r.lo, 4)} to ${f(r.hi, 4)}`} |`);
    L.push('', 'Slope of the next-night deviation on yesterday\'s load (per 10 units), by consecutive 183-day period:', '');
    for (const p of v.recencyPeriods) L.push(`- ${p.marker}: ${p.slopes.map((s) => `period ${s.period} ${f(s.slope, 2)} (n ${s.n})`).join(' | ') || 'too few nights'}`);
  }
  if (v.easyRunFamilies.length) {
    L.push('', '## Easy-run heart rate per family', '', '| Family | Readings | Noise SD (bpm) | Days 1–2 n | Clean n | Effect (SD) | Difference CI (bpm) |', '|---|---|---|---|---|---|---|');
    for (const e of v.easyRunFamilies) L.push(`| ${e.family} | ${e.scored} | ${f(e.noiseSd, 2)} | ${e.after12} | ${e.clean} | ${f(e.std, 2)} | ${f(e.lo, 2)} to ${f(e.hi, 2)} |`);
  }
  if (v.changeCheck.length) {
    L.push('', '## Change check history', '', '| Marker | Tier | Weekly checks | Fired | Two in a row |', '|---|---|---|---|---|');
    for (const x of v.changeCheck) L.push(`| ${x.marker} | ${x.tier} | ${x.checks} | ${x.fired} | ${x.consecutive} |`);
  }
  return L.join('\n') + '\n';
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const file = args.find((x, i) => !x.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (!file) {
    console.error('usage: npm run validate -- <export.zip|export.xml> [--out dir] [--reps n]');
    process.exit(1);
  }
  const out = opt('--out') ?? 'validation-out';
  const total = statSync(file).size;
  async function* chunks() {
    for await (const ch of createReadStream(file!, { highWaterMark: 1 << 20 })) yield new Uint8Array(ch as Buffer);
  }
  const raw = await parseExport(chunks(), { totalBytes: total });
  const v = validate(raw, defaultConfig, { reps: opt('--reps') ? +opt('--reps')! : undefined });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'validation.json'), JSON.stringify(v, null, 1));
  const md = renderValidation(v);
  writeFileSync(join(out, 'validation.md'), md);
  console.log(md);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
