// Like-for-like comparison (METHOD §4): a session is compared only with earlier sessions of the same sport and
// structure family, at the closest level that has enough of them, and the level is stated. Never across families.
import type { Config } from './config';
import type { Session } from './types';
import type { RunPerf } from './performance';
import { median } from './stats';

export interface Comparison {
  sessionId: number;
  workoutId: number | null;
  level: 'L1' | 'L2' | 'L3' | 'none';
  levelText: string;
  peers: number;
  peerIds: number[];
  metrics: { key: string; value: number; peerMedian: number; betterThanPct: number; higherIsBetter: boolean }[];
}

const LEVEL_TEXT = {
  L1: (d: number) => `same pattern, same intensity, similar length, last ${Math.round(d / 30)} months`,
  L2: (d: number) => `same pattern and intensity, any length, last ${Math.round(d / 30)} months`,
  L3: (d: number) => `same kind of session, any pattern or intensity, last ${Math.round(d / 30)} months`,
};

/** The structure pattern used at L1/L2: the run–walk or interval pattern, the race distance, the Apple type, or the family. */
const patternKey = (s: Session) => s.label?.pattern ?? s.label?.family ?? '';

export function peersOf(target: Session, pool: Session[], c: Config): { level: Comparison['level']; levelText: string; peers: Session[] } {
  const k = c.compare;
  const L = target.label;
  if (!L) return { level: 'none', levelText: 'no comparable sessions yet', peers: [] };
  const base = pool.filter((p) => p !== target && p.label && p.day < target.day && p.group === target.group && p.label.family === L.family);
  const within = (days: number) => base.filter((p) => p.day >= target.day - days);
  const l2 = within(k.l1Days).filter((p) => patternKey(p) === patternKey(target) && p.label!.intensity === L.intensity);
  const l1 = l2.filter((p) => Math.abs(p.groupMin - target.groupMin) <= k.durationTol * target.groupMin);
  if (l1.length >= k.minPeers) return { level: 'L1', levelText: LEVEL_TEXT.L1(k.l1Days), peers: l1 };
  if (l2.length >= k.minPeers) return { level: 'L2', levelText: LEVEL_TEXT.L2(k.l1Days), peers: l2 };
  const l3 = within(k.l3Days);
  if (l3.length >= k.minPeers) return { level: 'L3', levelText: LEVEL_TEXT.L3(k.l3Days), peers: l3 };
  return { level: 'none', levelText: 'no comparable sessions yet', peers: [] };
}

type Metric = Comparison['metrics'][number];
function metric(key: string, v: number, xs: number[], higherIsBetter: boolean): Metric | null {
  const f = xs.filter(Number.isFinite);
  if (!Number.isFinite(v) || f.length < 3) return null;
  const better = f.filter((x) => (higherIsBetter ? v > x : v < x)).length / f.length;
  return { key, value: v, peerMedian: median(f), betterThanPct: better * 100, higherIsBetter };
}

/**
 * Compare one session with its peers. Steady and other continuous runs: pace, heart rate at the matched speed
 * (adjusted with the family's easy-run speed slope when there is one), efficiency and decoupling (steady only).
 * Run–walks and intervals: run-bout pace, work-bout heart rate and the heart-rate drop in recoveries. Strength and
 * other sessions: minutes, sRPE and average heart rate (descriptive).
 */
export function compareSession(target: Session, pool: Session[], perf: Map<number, RunPerf>, c: Config, betaOf?: (family: string) => number): Comparison {
  const { level, levelText, peers } = peersOf(target, pool, c);
  const runOf = (s: Session) => (s.mainWorkoutId !== undefined ? perf.get(s.mainWorkoutId) : undefined);
  const r = runOf(target);
  const out: Comparison = { sessionId: target.id, workoutId: r?.workoutId ?? target.mainWorkoutId ?? null, level, levelText, peers: peers.length, peerIds: peers.map((p) => p.id), metrics: [] };
  if (level === 'none') return out;
  const ms: (Metric | null)[] = [];
  const fam = target.label!.family;
  if (r && target.group === 'run' && (fam === 'run-walk' || fam === 'intervals')) {
    const pr = peers.map(runOf).filter((x): x is RunPerf => !!x);
    ms.push(metric('runPaceSecKm', r.runPaceSecKm, pr.map((x) => x.runPaceSecKm), false));
    ms.push(metric('runHr', r.runHr, pr.map((x) => x.runHr), false));
    ms.push(metric('hrDrop', r.structure?.hrDrop ?? NaN, pr.map((x) => x.structure?.hrDrop ?? NaN), true));
  } else if (r && target.group === 'run') {
    const pr = peers.map(runOf).filter((x): x is RunPerf => !!x);
    const kmh = (x: RunPerf) => (x.paceSecKm > 0 ? 3600 / x.paceSecKm : NaN);
    const beta = betaOf?.(target.label!.pattern ?? fam) ?? NaN;
    const v0 = kmh(r);
    // heart rate moved to this run's speed with the family's speed slope; as measured when there is no slope
    const adj = (x: RunPerf) => (Number.isFinite(beta) ? x.hrAvg + beta * (v0 - kmh(x)) : x.hrAvg);
    ms.push(metric('paceSecKm', r.paceSecKm, pr.map((x) => x.paceSecKm), false));
    ms.push(metric(Number.isFinite(beta) ? 'hrAtSpeed' : 'hrAvg', r.hrAvg, pr.map(adj), false));
    ms.push(metric('efSpeed', r.efSpeed, pr.map((x) => x.efSpeed), true));
    ms.push(metric('efPower', r.efPower, pr.map((x) => x.efPower), true));
    if (fam === 'steady') ms.push(metric('decSpeed', Math.abs(r.decSpeed), pr.map((x) => Math.abs(x.decSpeed)), false));
  } else {
    ms.push(metric('minutes', target.groupMin, peers.map((p) => p.groupMin), true));
    ms.push(metric('srpe', target.label!.srpe ?? NaN, peers.map((p) => p.label!.srpe ?? NaN), true));
    ms.push(metric('hrAvg', target.mainHrAvg, peers.map((p) => p.mainHrAvg), false));
  }
  out.metrics = ms.filter((m): m is Metric => !!m);
  return out;
}
