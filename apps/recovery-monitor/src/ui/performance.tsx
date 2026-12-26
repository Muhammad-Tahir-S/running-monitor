// Performance: how each run went and how running is changing. Descriptive only: what happened and how it compares,
// never advice. Every number comes from analysis.performance; a card appears only when its data exists.
import { Fragment, useMemo, useState } from 'react';
import type { Analysis } from '../engine/types';
import type { Comparison, Performance, RunPerf } from '../engine/performance';
import { CLASS_NAME, dayFromIso, fixed, fmtDate, fmtMonth, isoFromDay, plural, structureName } from './format';
import { ClassTag, Icon, InfoTip, LabelTag, Segmented, Select } from './kit';
import { Bars, TimeChart } from './charts';
import type { Go } from './route';
import { RateSession } from './profile';
import { COMPARE_METRICS, compareRun, defaultLevel, searchRuns, type CompareLevel } from '../engine/runcompare';
import { defaultConfig } from '../engine/config';
import { quantile } from '../engine/stats';

const COUZENS_DEC = 'http://alancouzens.blogspot.com/2009/10/science-of-decoupling.html';
const COUZENS_EF = 'https://alancouzens.com/blog/kona_conditions.html';
const COUZENS_CURVE = 'https://alancouzens.com/endurancecorner/2015/09/fatigue-curves/';

export const pace = (secKm: number) => {
  if (!Number.isFinite(secKm) || secKm <= 0) return '—';
  const s = Math.round(secKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const kmhOf = (secKm: number) => (secKm > 0 ? 3600 / secKm : NaN);
export const clock = (sec: number) => {
  if (!Number.isFinite(sec)) return '—';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};
const shortSec = (sec: number) => (sec < 60 ? `${sec.toFixed(1)} s` : clock(sec));
const ZONE_COLORS = ['var(--cls-easy)', 'var(--cls-long)', 'var(--cls-hardlong)', 'var(--warn)', 'var(--cls-hard)'];

function perf(a: Analysis): Performance | null {
  const p = a.performance;
  return p && p.runs.length ? p : null;
}

function Empty({ text }: { text: string }) {
  return (
    <section className="card empty">
      <Icon name="gauge" size={28} className="muted" />
      <h3>No runs yet</h3>
      <p className="foot">{text}</p>
    </section>
  );
}

/* ───────────────────────── Run ───────────────────────── */
export function RunView({ a, id, go }: { a: Analysis; id?: string; go: Go }) {
  const p = perf(a);
  if (!p) return <Empty text="Performance appears once the export has a running workout." />;
  const runs = p.runs;
  const idx = Math.max(0, id ? runs.findIndex((r) => String(r.workoutId) === id) : runs.length - 1);
  const r = runs[idx === -1 ? runs.length - 1 : idx];
  const asOf = a.generatedFor.asOf;
  const pick = (k: number) => go({ section: 'performance', sub: 'run', id: String(runs[k].workoutId) });
  const isLatest = r === runs[runs.length - 1];
  const records = p.records.filter((x) => x.workoutId === r.workoutId);
  const recent = runs.slice(-60).reverse();
  return (
    <div className="stack">
      <div className="runpick">
        <button className="iconbtn" aria-label="Earlier run" disabled={idx <= 0} onClick={() => pick(idx - 1)}>
          <Icon name="back" />
        </button>
        <Select
          className="grow"
          label="Choose a run"
          value={String(r.workoutId)}
          onChange={(v) => go({ section: 'performance', sub: 'run', id: v })}
          items={(recent.includes(r) ? recent : [r, ...recent]).map((x) => ({ id: String(x.workoutId), label: `${fmtDate(x.date, asOf)} · ${fixed(x.distKm, 2)} km${x.structure ? ` · ${structureName(x.structure)}` : x.runWalk ? ` · ${x.runWalk.kind}` : ''}` }))}
        />
        <button className="iconbtn" aria-label="Later run" disabled={idx >= runs.length - 1} onClick={() => pick(idx + 1)}>
          <Icon name="chev" />
        </button>
      </div>

      <section className="card">
        <div className="card-head">
          <div className="rowline wrap">
            <h3>
              {fmtDate(r.date, asOf)}, {r.time}
            </h3>
            {r.label ? <LabelTag label={r.label} /> : <ClassTag cls={r.cls} />}
            {!r.label && (r.structure ? <span className="tag">{structureName(r.structure)}</span> : r.runWalk && <span className="tag">Run–walk {r.runWalk.kind}</span>)}
            {isLatest && <span className="tag">Latest run</span>}
          </div>
        </div>
        <div className="statgrid">
          <Stat label="Distance" value={`${fixed(r.distKm, 2)} km`} />
          <Stat label="Time" value={clock(r.durationMin * 60)} sub={r.runningMin ? `${clock(r.runningMin * 60)} running` : r.movingMin > 0 ? `${clock(r.movingMin * 60)} moving` : undefined} />
          <Stat label="Pace" value={`${pace(r.paceSecKm)} /km`} sub={Number.isFinite(kmhOf(r.paceSecKm)) ? `${fixed(kmhOf(r.paceSecKm), 1)} km/h` : undefined} tip={r.runningMin !== undefined ? 'run' : undefined} />
          <Stat label="Heart rate" value={Number.isFinite(r.hrAvg) ? `${Math.round(r.hrAvg)} bpm` : ''} sub={Number.isFinite(r.hrMax) ? `max ${Math.round(r.hrMax)}` : undefined} />
          {r.structure && (r.structure.family === 'run-walk' || r.structure.family === 'intervals') && (
            <>
              <Stat label={r.structure.family === 'run-walk' ? 'Run pace' : 'Rep pace'} value={Number.isFinite(r.runPaceSecKm) ? `${pace(r.runPaceSecKm)} /km` : ''} sub={Number.isFinite(kmhOf(r.runPaceSecKm)) ? `${fixed(kmhOf(r.runPaceSecKm), 1)} km/h` : undefined} />
              <Stat label={r.structure.family === 'run-walk' ? 'Run HR' : 'Rep HR'} value={Number.isFinite(r.runHr) ? `${Math.round(r.runHr)} bpm` : ''} />
            </>
          )}
          <Stat label="Power" value={Number.isFinite(r.powerW) ? `${Math.round(r.powerW)} W` : ''} />
          <Stat label="Efficiency" value={Number.isFinite(r.efSpeed) ? fixed(r.efSpeed, 2) : ''} sub="m per beat" tip="ef" />
          <Stat label="Decoupling" value={Number.isFinite(r.decSpeed) ? `${r.decSpeed >= 0 ? '+' : '−'}${Math.abs(r.decSpeed).toFixed(1)}%` : ''} sub={r.steady ? 'steady' : 'not steady'} tip="dec" />
          <Stat label="Elevation gain" value={Number.isFinite(r.elevM) ? `${Math.round(r.elevM)} m` : ''} />
          <Stat label="Weather" value={Number.isFinite(r.tempC) ? `${Math.round(r.tempC)} °C` : ''} sub={Number.isFinite(r.humidity) ? `${Math.round(r.humidity)}% humidity` : undefined} />
          <Stat label="Energy" value={Number.isFinite(r.kcal) ? `${Math.round(r.kcal)} kcal` : ''} />
        </div>
        {(() => {
          const ses = a.sessions.find((x) => x.id === r.sessionId) ?? a.earlierSessions?.find((x) => x.id === r.sessionId);
          return ses && !Number.isFinite(ses.effort) ? (
            <p className="foot">
              No effort rating for this run. <RateSession start={ses.start} />
            </p>
          ) : null;
        })()}
        {r.speedSource !== 'samples' && <p className="foot">{r.speedSource === 'gps' ? 'Pace from GPS route' : 'No speed data: totals only'}</p>}
      </section>

      {a.comparisons ? <Compare r={r} cmp={a.comparisons.find((x) => x.sessionId === r.sessionId) ?? null} /> : isLatest && p.latest && p.latest.metrics.length > 0 && <Compare r={r} cmp={p.latest} legacy />}

      {r.trace.min.length > 3 && <Traces r={r} />}

      {r.zonesSec.some((x) => x > 0) && <Zones r={r} p={p} hrMax={Number(a.refs.hrMax)} lthr={a.anchors?.latest.lthr.run.value} />}

      {r.splits.length > 0 && (
        <section className="card flush">
          <div className="card-head pad">
            <h3>Kilometre splits</h3>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Km</th>
                  <th className="num">Time</th>
                  <th className="num">Speed</th>
                  <th className="num">Heart rate</th>
                </tr>
              </thead>
              <tbody>
                {r.splits.map((s) => (
                  <tr key={s.km}>
                    <td>{s.km}</td>
                    <td className="num">{clock(s.sec)}</td>
                    <td className="num">{fixed(3600 / s.sec, 1)} km/h</td>
                    <td className="num">{Number.isFinite(s.hr) ? Math.round(s.hr) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {r.runWalk && (
        <section className="card flush">
          <div className="card-head pad">
            <h3>Run–walk: {plural(r.runWalk.pairs, 'piece')}</h3>
            <p className="sub">
              Run {pace(r.runWalk.runPaceSecKm)} /km · {Math.round(r.runWalk.runHr)} bpm · −{Math.round(r.runWalk.hrDrop)} bpm per walk
            </p>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Piece</th>
                  <th className="num">Run</th>
                  <th className="num">Pace</th>
                  <th className="num">Run HR</th>
                  <th className="num">Walk low</th>
                  <th className="num">Drop</th>
                </tr>
              </thead>
              <tbody>
                {r.runWalk.pieces.map((x, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td className="num">{fixed(x.runMin, 1)} min</td>
                    <td className="num">{pace(x.paceSecKm)}</td>
                    <td className="num">{Number.isFinite(x.runHr) ? Math.round(x.runHr) : '—'}</td>
                    <td className="num">{Number.isFinite(x.walkHrMin) ? Math.round(x.walkHrMin) : '—'}</td>
                    <td className="num">{Number.isFinite(x.drop) ? Math.round(x.drop) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(Number.isFinite(r.gctMs) || Number.isFinite(r.strideM) || Number.isFinite(r.voCm)) && (
        <section className="card">
          <div className="card-head">
            <h3>Running form</h3>
          </div>
          <div className="statgrid">
            <Stat label="Ground contact" value={Number.isFinite(r.gctMs) ? `${Math.round(r.gctMs)} ms` : ''} />
            <Stat label="Stride length" value={Number.isFinite(r.strideM) ? `${fixed(r.strideM, 2)} m` : ''} />
            <Stat label="Vertical bounce" value={Number.isFinite(r.voCm) ? `${fixed(r.voCm, 1)} cm` : ''} />
          </div>
        </section>
      )}

      {Object.keys(r.bestSec).length > 0 && (
        <section className="card">
          <div className="card-head">
            <h3>Best efforts in this run</h3>
            {records.length > 0 && <p className="sub">Records: {records.map((x) => x.label).join(', ')}</p>}
          </div>
          <div className="statgrid">
            {p.records
              .filter((x) => Number.isFinite(r.bestSec[x.key]))
              .map((x) => (
                <Stat key={x.key} label={x.label} value={shortSec(r.bestSec[x.key])} sub={x.workoutId === r.workoutId ? 'record' : `record ${shortSec(x.sec)}`} />
              ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value, sub, tip }: { label: string; value: string; sub?: string; tip?: 'ef' | 'dec' | 'run' }) {
  if (!value) return null;
  return (
    <div>
      <span>
        {label}
        {tip === 'run' && (
          <InfoTip title="Running seconds">
            Pace, heart rate and power use running seconds only: step cadence at or above your walk/run split (speed where the watch counted no steps). Walk breaks and stops are left out.
          </InfoTip>
        )}
        {tip === 'ef' && (
          <InfoTip title="Efficiency factor" href={COUZENS_EF} source="Couzens, Kona conditions">
            Speed in metres per minute divided by heart rate, on running seconds (walk breaks and stops left out). Compare it only between similar efforts: heat and hills lower it without any loss of fitness.
          </InfoTip>
        )}
        {tip === 'dec' && (
          <InfoTip title="Decoupling" href={COUZENS_DEC} source="Couzens, The Science of Decoupling">
            How much speed per heartbeat fell from the first half of the run to the second, on running seconds. Within about ±5% on a steady run is normal tiredness; a larger swing either way is worth noticing. It means little on intervals.
          </InfoTip>
        )}
      </span>
      <b>{value}</b>
      {sub && <em>{sub}</em>}
    </div>
  );
}

const CMP_LABEL: Record<string, string> = { paceSecKm: 'Pace', hrAvg: 'Heart rate', hrAtSpeed: 'Heart rate at this speed', efSpeed: 'Efficiency', efPower: 'Power per beat', decSpeed: 'Decoupling (size)', runPaceSecKm: 'Run-bout pace', runHr: 'Work-bout heart rate', hrDrop: 'Heart-rate drop in recoveries', minutes: 'Minutes', srpe: 'sRPE (effort × minutes)' };
function Compare({ r, cmp, legacy }: { r: RunPerf; cmp: Comparison | null; legacy?: boolean }) {
  const fmt = (k: string, v: number) => (k === 'paceSecKm' || k === 'runPaceSecKm' ? `${pace(v)} /km` : k === 'hrAvg' || k === 'hrAtSpeed' || k === 'runHr' || k === 'hrDrop' ? `${Math.round(v)} bpm` : k === 'decSpeed' ? `${v.toFixed(1)}%` : k === 'minutes' || k === 'srpe' ? `${Math.round(v)}` : v.toFixed(2));
  const word = (k: string, m: { higherIsBetter: boolean }) => (k === 'paceSecKm' || k === 'runPaceSecKm' ? 'faster than' : k === 'hrAvg' || k === 'hrAtSpeed' || k === 'runHr' ? 'lower than' : k === 'decSpeed' ? 'steadier than' : m.higherIsBetter ? 'higher than' : 'lower than');
  const kind = r.label ? `${(r.label.pattern ?? r.label.family).replace(/^run-walk/, 'run–walk')} ${r.label.intensity}` : r.structure ? `${structureName(r.structure).toLowerCase()}, ${CLASS_NAME[r.cls]?.toLowerCase()}` : CLASS_NAME[r.cls]?.toLowerCase();
  const n = cmp ? plural(cmp.peers, 'earlier run') : '';
  const sub = !cmp || cmp.level === 'none'
    ? 'Fewer than 3 earlier runs of this kind.'
    : legacy
      ? `${n} · ${kind} · similar length · 4 mo`
      : cmp.level === 'L1'
        ? `${n} · ${kind} · similar length · 6 mo`
        : cmp.level === 'L2'
          ? `${n} · ${kind} · any length · 6 mo`
          : `${n} · same structure · 12 mo`;
  return (
    <section className="card">
      <div className="card-head">
        <h3>Against similar runs</h3>
        <p className="sub">{sub}</p>
      </div>
      {cmp && cmp.metrics.length > 0 && (
        <ul className="cmprows">
          {cmp.metrics.map((m) => (
            <li key={m.key}>
              <b>{CMP_LABEL[m.key] ?? m.key}</b>
              <span className="num">
                {fmt(m.key, m.value)} <span className="muted">· usual {fmt(m.key, m.peerMedian)}</span>
              </span>
              <span className="foot">
                {word(m.key, m)} {Math.round(m.betterThanPct)}%
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Traces({ r }: { r: RunPerf }) {
  const pts = (ys: (number | null)[]) => r.trace.min.map((x, i) => ({ x, y: ys[i] }));
  const hasPower = r.trace.power.some((x) => x !== null);
  const hasPace = r.trace.paceSecKm.some((x) => x !== null);
  const tickMin = (x: number) => `${Math.round(x)} min`;
  return (
    <section className="card">
      <div className="card-head">
        <h3>Minute by minute</h3>
      </div>
      {hasPace && (
        <TimeChart
          series={[{ name: 'Pace', points: pts(r.trace.paceSecKm), color: 'var(--s1)', maxGap: 2 }]}
          unit="pace, min per km"
          yFmt={pace}
          invert
          xTickFmt={tickMin}
          xTipFmt={(x) => `${x.toFixed(1)} min`}
          ariaLabel="Pace through the run"
          height={160}
        />
      )}
      {r.trace.hr.some((x) => x !== null) && (
        <TimeChart
          series={[{ name: 'Heart rate', points: pts(r.trace.hr), color: 'var(--cls-hard)', maxGap: 2 }]}
          unit="heart rate, bpm"
          decimals={0}
          xTickFmt={tickMin}
          xTipFmt={(x) => `${x.toFixed(1)} min`}
          ariaLabel="Heart rate through the run"
          height={160}
        />
      )}
      {hasPower && (
        <TimeChart
          series={[{ name: 'Power', points: pts(r.trace.power), color: 'var(--cls-hardlong)', maxGap: 2 }]}
          unit="power, W"
          decimals={0}
          xTickFmt={tickMin}
          xTipFmt={(x) => `${x.toFixed(1)} min`}
          ariaLabel="Power through the run"
          height={160}
        />
      )}
    </section>
  );
}

function Zones({ r, p, hrMax, lthr }: { r: RunPerf; p: Performance; hrMax: number; lthr?: number }) {
  const total = r.zonesSec.reduce((x, y) => x + y, 0);
  const edges = p.zoneEdgesLatest ? p.zoneEdgesLatest.map((e) => Math.round(e)) : (p.zonesPct ?? []).map((f) => Math.round(f * hrMax));
  const names = [`Under ${edges[0]}`, ...edges.slice(0, -1).map((e, i) => `${e}–${edges[i + 1] - 1}`), `${edges[edges.length - 1]} and up`];
  return (
    <section className="card">
      <div className="card-head">
        <h3>Time by heart rate</h3>
        <p className="sub">
          {p.zoneEdgesLatest ? `From LTHR ${Math.round(lthr ?? NaN)} bpm${p.zoneBasis === 'lthr-estimated' ? ' (estimated)' : ''}, Friel` : `60–90% of max HR (${Math.round(hrMax)} bpm)`}
        </p>
      </div>
      <div className="zonebar" role="img" aria-label={names.map((n, i) => `${n} bpm ${Math.round((100 * r.zonesSec[i]) / total)}%`).join(', ')}>
        {r.zonesSec.map((s, i) => (s > 0 ? <i key={i} style={{ width: `${(100 * s) / total}%`, background: ZONE_COLORS[i] }} /> : null))}
      </div>
      <div className="zonekey">
        {names.map((n, i) => (
          <span key={n}>
            <i style={{ background: ZONE_COLORS[i] }} />
            {n} bpm: {clock(r.zonesSec[i])} ({Math.round((100 * r.zonesSec[i]) / total)}%)
          </span>
        ))}
      </div>
    </section>
  );
}

/* ───────────────────────── Compare ───────────────────────── */
const LEVEL_NAME: Record<CompareLevel, string> = { L1: 'Similar length', L2: 'Any length', L3: 'Any pattern' };
const LEVEL_HELP: Record<CompareLevel, string> = { L1: 'same kind, ±{tol}% length', L2: 'same kind, any length', L3: 'same structure' };
const windowName = (d: number) => (d % 365 === 0 ? `${d / 365} yr` : `${Math.round(d / 30)} mo`);
const SHORT_LABEL: Record<string, string> = { hrDrop: 'HR drop (recoveries)', efPower: 'Power per beat', vo: 'Bounce' };
const decOf = (key: string) => (key === 'efSpeed' || key === 'efPower' || key === 'stride' ? 2 : key === 'speed' || key === 'decSpeed' || key === 'vo' ? 1 : 0);
type SortKey = 'metric' | 'value' | 'median' | 'pct';
const describeRun = (x: RunPerf) => `${x.structure ? structureName(x.structure) : ''} ${x.label?.intensity ?? x.cls}`;
/** The first day of each month in [d0, d1] (chart ticks). */
const monthStarts = (d0: number, d1: number) => {
  const out: number[] = [];
  const s = isoFromDay(Math.floor(d0));
  for (let y = +s.slice(0, 4), m = +s.slice(5, 7); ; m === 12 ? ((m = 1), y++) : m++) {
    const d = dayFromIso(`${y}-${String(m).padStart(2, '0')}-01`);
    if (d > d1) break;
    if (d >= d0) out.push(d);
  }
  return out;
};

/** One run against earlier runs of the same type: each metric over time, its percentile and the peers' median. */
export function CompareRuns({ a, id, go }: { a: Analysis; id?: string; go: Go }) {
  const p = perf(a);
  // the analysis's own compare rules (older analyses: today's defaults for what they lack)
  // memoised on the analysis, so the comparison is computed only when its inputs change (review round 3, M7)
  const c: typeof defaultConfig = useMemo(() => {
    const saved = (a.config as Partial<typeof defaultConfig> | undefined)?.compare;
    return { ...defaultConfig, compare: { ...defaultConfig.compare, ...(saved ?? {}) } };
  }, [a]);
  const runs = useMemo(() => p?.runs ?? [], [p]);
  const idx = id ? runs.findIndex((r) => String(r.workoutId) === id) : -1;
  const r = runs[idx >= 0 ? idx : runs.length - 1];
  const [level, setLevel] = useState<CompareLevel | null>(null);
  const [win, setWin] = useState<number>(c.compare.l1Days);
  const [metric, setMetric] = useState('pace');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  // the default level is the closest with enough peers in the chosen window
  const autoLevel = useMemo(() => (r ? defaultLevel(r, runs, c, win) : 'L1'), [r, runs, c, win]);
  const lv: CompareLevel = level ?? autoLevel;
  const res = useMemo(() => (r ? compareRun(r, runs, lv, win, c) : null), [r, runs, lv, win, c]);
  const found = useMemo(() => searchRuns(runs, query, describeRun), [runs, query]);
  if (!p || !r || !res) return <Empty text="Compare appears once the export has running workouts." />;
  const asOf = a.generatedFor.asOf;
  const m = res.metrics.find((x) => x.key === metric) ?? res.metrics[0];
  const def = COMPARE_METRICS.find((x) => x.key === m?.key);
  const isPace = def?.key === 'pace';
  const dec = decOf(def?.key ?? '');
  const fmt = (v: number) => (isPace ? pace(v) : fixed(v, dec));
  const byX = new Map((m?.series ?? []).map((x) => [x.start / 86400, x]));
  const PICK_MAX = 200;
  const shown = found.slice(0, PICK_MAX);
  const pickRun = (wid: string) => go({ section: 'performance', sub: 'compare', id: wid });
  const pct = (x: number) => `${Math.round(x)}%`;
  const label = (k: string) => SHORT_LABEL[k] ?? COMPARE_METRICS.find((d) => d.key === k)?.label ?? k;
  const others = (m?.series ?? []).filter((x) => !x.target).map((x) => x.value).filter(Number.isFinite);
  const iqr = others.length >= 4 ? { lo: quantile(others, 0.25), hi: quantile(others, 0.75) } : undefined;
  const xs = (m?.series ?? []).map((x) => x.start / 86400);
  const ticks = xs.length ? monthStarts(Math.min(...xs), Math.max(...xs)) : [];
  const step = Math.max(1, Math.ceil(ticks.length / 4));
  const rows = [...res.metrics];
  if (sort) {
    // "Better than" sorts the metrics that have a better direction; heart rate (no better or worse) always last
    const val = (x: (typeof rows)[number]) => (sort.key === 'metric' ? label(x.key) : sort.key === 'value' ? x.value : sort.key === 'median' ? (x.n ? x.peerMedian : NaN) : x.n && x.betterThanPct !== null ? x.betterThanPct : NaN);
    rows.sort((x, y) => {
      const u = val(x), v = val(y);
      if (sort.key === 'pct' && Number.isNaN(u) && Number.isNaN(v)) return (y.n ? y.higherThanPct : -1) - (x.n ? x.higherThanPct : -1);
      if (typeof u === 'string' || typeof v === 'string') return String(u).localeCompare(String(v)) * sort.dir;
      if (!Number.isFinite(u)) return 1;
      if (!Number.isFinite(v)) return -1;
      return (u - v) * sort.dir;
    });
  }
  const head = (key: SortKey, text: string, num: boolean) => {
    const on = sort?.key === key;
    return (
      <th className={num ? 'num' : ''} aria-sort={on ? (sort!.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button
          type="button"
          className={`sortbtn${on ? ' on' : ''}`}
          onClick={() => {
            // round 6, M6: first direction (names A–Z, numbers high to low), then the other, then unsorted
            const first = key === 'metric' ? 1 : -1;
            setSort(!on ? { key, dir: first } : sort!.dir === first ? { key, dir: -first as 1 | -1 } : null);
          }}
        >
          {text}
          <span className="sort-ind" aria-hidden="true">{on ? (sort!.dir === 1 ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    );
  };
  return (
    <div className="stack">
      <div className="runpick">
        <input type="search" aria-label="Search runs by date, distance or type" placeholder="Search runs" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select
          className="grow"
          label="Choose a run to compare"
          value={String(r.workoutId)}
          onChange={pickRun}
          items={(shown.includes(r) ? shown : [r, ...shown]).map((x) => ({ id: String(x.workoutId), label: `${fmtDate(x.date, asOf)} · ${fixed(x.distKm, 2)} km${x.structure ? ` · ${structureName(x.structure)}` : ''}` }))}
        />
        <span className="muted foot">{found.length > PICK_MAX ? `Newest ${PICK_MAX} of ${found.length}` : plural(found.length, 'run')}</span>
      </div>
      <section className="card">
        <div className="card-head">
          <div className="rowline wrap">
            <h3>Against runs like it</h3>
            {r.label ? <LabelTag label={r.label} /> : <ClassTag cls={r.cls} />}
          </div>
          <p className="sub">{res.peers.length ? `${plural(res.peers.length, 'earlier run')} · ${LEVEL_HELP[lv].replace('{tol}', String(Math.round(c.compare.durationTol * 100)))} · ${windowName(win)}` : `None in the ${windowName(win)} before it: widen below`}</p>
        </div>
        <div className="cmp-controls">
          <Segmented label="Which runs count as alike" value={lv} onChange={(v) => setLevel(v)} items={(['L1', 'L2', 'L3'] as const).map((k) => ({ id: k, label: LEVEL_NAME[k] }))} />
          <Segmented label="How far back" value={String(win)} onChange={(v) => setWin(Number(v))} items={c.compare.windowDays.map((d) => ({ id: String(d), label: windowName(d) }))} />
        </div>
        {m && def ? (
          <>
            <Select label="Metric" className="cmp-metric" value={m.key} onChange={setMetric} items={res.metrics.map((x) => ({ id: x.key, label: label(x.key) }))} />
            <div className="cmp-figs">
              <div>
                <span>This run</span>
                <b className="num">{fmt(m.value)}</b>
              </div>
              <div>
                <span>Median ({m.n})</span>
                <b className="num">{m.n ? fmt(m.peerMedian) : '—'}</b>
              </div>
              <div>
                <span>{m.betterThanPct === null ? 'Higher than' : isPace ? 'Faster than' : 'Better than'}</span>
                <b className="num">{m.n ? pct(m.betterThanPct ?? m.higherThanPct) : '—'}</b>
              </div>
            </div>
            <TimeChart
              series={[
                { name: 'Runs like it', points: m.series.filter((x) => !x.target).map((x) => ({ x: x.start / 86400, y: x.value })), style: 'dots', color: 'var(--text-3)', r: 3.5 },
                { name: 'This run', points: m.series.filter((x) => x.target).map((x) => ({ x: x.start / 86400, y: x.value })), style: 'dots', color: 'var(--accent)', r: 6 },
              ]}
              refs={m.n ? [{ y: m.peerMedian, label: 'median' }] : []}
              band={iqr}
              legend={[
                { name: 'This run', kind: 'dot', color: 'var(--accent)', big: true },
                { name: 'Runs like it', kind: 'dot', color: 'var(--text-3)' },
                ...(m.n ? [{ name: 'Median', kind: 'dash' as const, color: 'var(--text-2)' }] : []),
                ...(iqr ? [{ name: 'Middle half', kind: 'band' as const, color: 'var(--good)' }] : []),
              ]}
              unit={def.unit === 'min per km' ? 'min/km' : def.unit}
              decimals={dec}
              yFmt={isPace ? pace : undefined}
              yTicks={5}
              invert={isPace}
              height={200}
              xTicks={ticks.filter((_, i) => i % step === 0)}
              xTickFmt={(x, first) => fmtMonth(isoFromDay(Math.floor(x)), first)}
              xTipFmt={(x) => {
                const row = byX.get(x);
                const run = row ? runs.find((q) => q.workoutId === row.workoutId) : undefined;
                return run ? fmtDate(run.date, asOf, { weekday: false }) : fmtDate(isoFromDay(Math.floor(x)), asOf, { weekday: false });
              }}
              ariaLabel={`${def.label} of this run and of ${plural(m.n, 'earlier run')} like it`}
            />
          </>
        ) : (
          <p className="foot">No metrics to compare.</p>
        )}
      </section>
      {res.metrics.length > 0 && (
        <section className="card flush">
          <div className="card-head pad rowline">
            <h3>Every metric</h3>
            <InfoTip title="Better than">
              The share of runs like it that this run beats: faster, more efficient, steadier. Heart rate, cadence and stride have no better or worse here (the others ran at other paces), so they show the share they are higher than (↑) and sort last.
            </InfoTip>
          </div>
          <div className="table-wrap">
            <table className="data cmp-table">
              <thead>
                <tr>
                  {head('metric', 'Metric', false)}
                  {head('value', 'Run', true)}
                  {head('median', 'Median', true)}
                  {head('pct', 'Better than', true)}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => {
                  const f = (v: number) => (x.key === 'pace' ? pace(v) : fixed(v, decOf(x.key)));
                  return (
                    <tr key={x.key} className={x.key === m?.key ? 'on' : ''}>
                      <td>
                        <button type="button" className="rowbtn" aria-pressed={x.key === m?.key} onClick={() => setMetric(x.key)}>
                          {label(x.key)}
                        </button>
                      </td>
                      <td className="num">{f(x.value)}</td>
                      <td className="num">{x.n ? f(x.peerMedian) : '—'}</td>
                      <td className="num">
                        {!x.n ? '—' : x.betterThanPct !== null ? pct(x.betterThanPct) : (
                          <span className="plainpct" title="No better or worse for this metric">
                            <small>higher than</small> {pct(x.higherThanPct)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

/* ───────────────────────── Progress ───────────────────────── */
type ProgressRange = '3M' | '6M' | '1Y' | 'All';
const PROGRESS_RANGES: ProgressRange[] = ['3M', '6M', '1Y', 'All'];
/** The first day (ISO) a range covers, ending on the analysis day. Exported for tests. */
export function rangeStart(r: ProgressRange, asOf: string): string {
  if (r === 'All') return '0000-01-01';
  const days = r === '3M' ? 91 : r === '6M' ? 182 : 365;
  return isoFromDay(dayFromIso(asOf) - days + 1);
}
export function Progress({ a }: { a: Analysis }) {
  const p = perf(a);
  const asOf = a.generatedFor.asOf;
  const [fam, setFam] = useState('steady');
  // one range for every Progress chart (round 4)
  const [range, setRange] = useState<ProgressRange>('1Y');
  const data = useMemo(() => {
    if (!p) return null;
    const from = rangeStart(range, asOf);
    const wk = p.weeks.filter((w) => w.key >= from);
    const mo = p.months.filter((m) => m.key >= from.slice(0, 7));
    const t = p.trends.filter((r) => r.month >= from.slice(0, 7));
    const x = (m: string) => dayFromIso(m + '-15');
    // every month from the first to the last, so a month without runs is a visible gap the cursor can land on
    const months: string[] = [];
    if (t.length)
      for (let m = t[0].month; m <= t[t.length - 1].month; ) {
        months.push(m);
        const [y, mo] = m.split('-').map(Number);
        m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
      }
    const byM = new Map(t.map((r) => [r.month, r]));
    const line = (get: (r: (typeof t)[number]) => number) => months.map((m) => {
      const r = byM.get(m);
      const v = r ? get(r) : NaN;
      return { x: x(m), y: Number.isFinite(v) ? v : null };
    });
    return { wk, mo, t, x, line };
  }, [p, range, asOf]);
  if (!p || !data) return <Empty text="Progress appears once the export has running workouts." />;
  const { wk, mo, t, line } = data;
  const allWk = p.weeks;
  const thisWeek = allWk[allWk.length - 1], lastWeek = allWk[allWk.length - 2];
  const avg4 = allWk.slice(-5, -1).reduce((s, w) => s + w.runKm, 0) / Math.max(1, Math.min(4, allWk.length - 1));
  const mticks = t.map((r) => dayFromIso(r.month + '-01'));
  const monthTick = (x: number, first: boolean) => fmtMonth(isoFromDay(x), first);
  const monthTip = (x: number) => fmtMonth(isoFromDay(x), true);
  const weekTick = (k: string, first: boolean) => {
    const i = wk.findIndex((w) => w.key === k);
    return i === 0 || wk[i - 1].key.slice(0, 7) !== k.slice(0, 7) ? fmtMonth(isoFromDay(dayFromIso(k) + 6), first) : '';
  };
  const has = (get: (r: (typeof t)[number]) => number) => t.filter((r) => Number.isFinite(get(r))).length >= 2;
  return (
    <div className="stack">
      <div className="range-bar">
        <Segmented label="Range for every chart" value={range} onChange={setRange} items={PROGRESS_RANGES.map((k) => ({ id: k, label: k }))} />
      </div>
      <section className="card">
        <div className="card-head">
          <h3>Mileage</h3>
        </div>
        <div className="headline-num">
          <span>
            <b className="num">{fixed(thisWeek?.runKm ?? 0, 1)} km</b> <span className="muted">this week</span>
          </span>
          <span className="muted">
            last week {fixed(lastWeek?.runKm ?? 0, 1)} km · 4-week average {fixed(avg4, 1)} km
          </span>
        </div>
        <Bars
          data={wk.map((w) => ({ x: w.key, value: w.runKm, sub: `${plural(w.runs, 'run')} · ${Math.round(w.runMin)} min · longest ${fixed(w.longestKm, 1)} km` }))}
          unit="km per week"
          decimals={1}
          xTickFmt={weekTick}
          xTipFmt={(x) => `Week of ${fmtDate(x, asOf, { weekday: false })}`}
          highlight={thisWeek?.key}
          ariaLabel="Running distance per week"
        />
      </section>
      {mo.length > 2 && (
        <section className="card">
          <div className="card-head">
            <h3>Distance by month</h3>
          </div>
          <Bars
            data={mo.map((m) => ({ x: m.key, value: m.runKm, sub: `${plural(m.runs, 'run')} · ${Math.round(m.runMin / 60)} h` }))}
            unit="km per month"
            decimals={0}
            xTickFmt={(x, first) => (x.endsWith('-01') || first ? fmtMonth(x + '-01', true) : '')}
            xTipFmt={(x) => fmtMonth(x + '-01', true)}
            ariaLabel="Running distance per month"
          />
        </section>
      )}
      {has((r) => r.efSpeed) && (
        <section className="card">
          <div className="card-head">
            <div className="rowline">
              <h3>Efficiency on easy runs</h3>
              <InfoTip title="Comparing like with like" href={COUZENS_EF} source="Couzens, Kona conditions">
                Metres per heartbeat, monthly median of steady easy runs (efficiency only compares similar efforts). Higher is better; hot months read lower.
              </InfoTip>
            </div>
          </div>
          <TimeChart series={[{ name: 'Efficiency', points: line((r) => r.efSpeed), style: 'line-dots', color: 'var(--s1)', maxGap: 45 }]} unit="metres per beat" decimals={2} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Efficiency on easy runs by month" />
          {has((r) => r.efPower) && (
            <TimeChart series={[{ name: 'Power per beat', points: line((r) => r.efPower), style: 'line-dots', color: 'var(--cls-hardlong)', maxGap: 45 }]} unit="watts per beat" decimals={2} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Power per beat on easy runs by month" />
          )}
        </section>
      )}
      {(() => {
        // each kind of easy run on its own line: steady easy runs, and each run–walk pattern (run-bout pace and HR)
        const fams = [...new Set(t.flatMap((r) => Object.keys(r.byFamily ?? {})))].sort((x, y) => (x === 'steady' ? -1 : y === 'steady' ? 1 : x.localeCompare(y)));
        const sel = fams.includes(fam) ? fam : fams[0] ?? 'steady';
        const famPace = (r: (typeof t)[number]) => (r.byFamily ? r.byFamily[sel]?.paceSecKm ?? NaN : r.easyPaceSecKm);
        const famHr = (r: (typeof t)[number]) => (r.byFamily ? r.byFamily[sel]?.hr ?? NaN : r.easyHr);
        if (!has(famPace)) return null;
        const name = (k: string) => (k === 'steady' ? 'Steady easy' : k.replace(/^run-walk/, 'Run–walk'));
        return (
          <section className="card">
            <div className="card-head">
              <h3>Easy runs: pace and heart rate</h3>
              <p className="sub">{sel === 'steady' ? 'Monthly median, steady easy runs' : 'Monthly median of the run bouts'}</p>
            </div>
            {fams.length > 1 && <Segmented label="Kind of run" value={sel} onChange={setFam} items={fams.map((k) => ({ id: k, label: name(k) }))} />}
            <TimeChart series={[{ name: 'Pace', points: line(famPace), style: 'line-dots', color: 'var(--s1)', maxGap: 45 }]} unit="pace, min per km" yFmt={pace} invert xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel={`${name(sel)} pace by month`} />
            <TimeChart series={[{ name: 'Heart rate', points: line(famHr), style: 'line-dots', color: 'var(--cls-hard)', maxGap: 45 }]} unit="bpm" decimals={0} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel={`${name(sel)} heart rate by month`} />
          </section>
        );
      })()}
      {has((r) => r.decSpeed) && (
        <section className="card">
          <div className="card-head">
            <div className="rowline">
              <h3>Durability</h3>
              <InfoTip title="Decoupling on long steady runs" href={COUZENS_DEC} source="Couzens, The Science of Decoupling">
                Decoupling, monthly median of steady runs of 40 minutes or more. Inside about ±5% means pace and heart rate stayed together to the end.
              </InfoTip>
            </div>
          </div>
          <TimeChart series={[{ name: 'Decoupling', points: line((r) => r.decSpeed), style: 'line-dots', color: 'var(--s1)', maxGap: 45 }]} band={{ lo: -5, hi: 5, label: '±5%' }} refs={[{ y: 0, label: '0' }]} unit="% decoupling" decimals={1} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Decoupling on long steady runs by month" />
        </section>
      )}
      {has((r) => r.gctMs) && (
        <section className="card">
          <div className="card-head">
            <h3>Running form</h3>
          </div>
          <TimeChart series={[{ name: 'Ground contact', points: line((r) => r.gctMs), style: 'line-dots', color: 'var(--s1)', maxGap: 45 }]} unit="ground contact, ms" decimals={0} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Ground contact time by month" />
          {has((r) => r.strideM) && <TimeChart series={[{ name: 'Stride', points: line((r) => r.strideM), style: 'line-dots', color: 'var(--cls-long)', maxGap: 45 }]} unit="stride length, m" decimals={2} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Stride length by month" />}
          {has((r) => r.voCm) && <TimeChart series={[{ name: 'Bounce', points: line((r) => r.voCm), style: 'line-dots', color: 'var(--cls-hardlong)', maxGap: 45 }]} unit="vertical bounce, cm" decimals={1} xTicks={mticks} xTickFmt={monthTick} xTipFmt={monthTip} ariaLabel="Vertical oscillation by month" />}
        </section>
      )}
    </div>
  );
}

/* ───────────────────────── Records ───────────────────────── */
export function Records({ a, go }: { a: Analysis; go: Go }) {
  const p = perf(a);
  if (!p) return <Empty text="Records appear once the export has running workouts." />;
  const asOf = a.generatedFor.asOf;
  const f = p.fatigue.speed;
  return (
    <div className="stack">
      <section className="card flush">
        <div className="card-head pad">
          <div className="row-between">
            <h3>Best times</h3>
            <InfoTip title="Best times">
              Short efforts come from Apple's running-speed samples, with no walking inside them. A burst of speed counts when the watch's power, step count or heart rate backs it; glitches they contradict are left out. From 1 km up, a whole run that covers the distance also counts.
            </InfoTip>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Distance</th>
                <th className="num">Time</th>
                <th className="num">Pace</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {p.records.map((r) => (
                <Fragment key={r.key}>
                <tr>
                  <td>{r.label}</td>
                  <td className="num">{shortSec(r.sec)}</td>
                  <td className="num">
                    {pace(r.paceSecKm)} /km
                    <div className="muted foot">{fixed(kmhOf(r.paceSecKm), 1)} km/h</div>
                  </td>
                  <td>
                    <button className="textbtn small" onClick={() => go({ section: 'performance', sub: 'run', id: String(r.workoutId) })}>
                      {fmtDate(r.date, asOf, { weekday: false })}
                    </button>
                    {r.source === 'whole run' && <div className="muted foot">whole run</div>}
                    {r.unverified && <div className="muted foot">unverified</div>}

                  </td>
                </tr>
                {r.unconfirmed && (
                  <tr className="unconf-row">
                    <td colSpan={4}>
                      <button className="textbtn small" onClick={() => go({ section: 'performance', sub: 'run', id: String(r.unconfirmed!.workoutId) })}>
                        <span className="chip-unverified">unverified</span> {shortSec(r.unconfirmed.sec)} · {pace(r.unconfirmed.paceSecKm)} /km · {fmtDate(r.unconfirmed.date, asOf, { weekday: false })}
                      </button>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {p.peakSpeed && (
          <p className="foot pad-x">
            Peak {fixed(p.peakSpeed.kmh, 1)} km/h, {fmtDate(p.peakSpeed.date, asOf)}
            {p.artefacts && p.artefacts.seconds > 0 ? ` · ${p.artefacts.seconds} s of glitches left out` : ''}
          </p>
        )}
      </section>
      {p.mmp.some((m) => Number.isFinite(m.speedKmh)) && (
        <section className="card flush">
          <div className="card-head pad">
            <div className="rowline">
              <h3>Best for each duration</h3>
              <InfoTip title="Fatigue curve" href={COUZENS_CURVE} source="Couzens, Fatigue Curves">
                Your best average speed for each length of effort, fitted as a straight line on log scales. The fall when the duration doubles describes how well you hold pace; smaller is flatter. Stops count as zero speed, so a window never joins two efforts across a walk.
              </InfoTip>
            </div>
            {f && (
              <p className="sub">
                −{f.fadePct.toFixed(0)}% per doubling · 1-hour pace {pace(3600 / f.hourValue)} /km
              </p>
            )}
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Duration</th>
                  <th className="num">Pace</th>
                  <th className="num">Speed</th>
                  <th className="num">Power</th>
                </tr>
              </thead>
              <tbody>
                {p.mmp.map((m) => (
                  <tr key={m.min}>
                    <td>{m.min} min</td>
                    <td className="num">{pace(3600 / m.speedKmh)} /km</td>
                    <td className="num">{fixed(m.speedKmh, 1)} km/h</td>
                    <td className="num">{Number.isFinite(m.powerW) ? `${Math.round(m.powerW)} W` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

        </section>
      )}
    </div>
  );
}

/** Compact card for Today: the latest run and how it compares. */
export function LatestRunCard({ a, go }: { a: Analysis; go: Go }) {
  const p = perf(a);
  if (!p) return null;
  const r = p.runs[p.runs.length - 1];
  const asOf = a.generatedFor.asOf;
  const pc = p.latest?.metrics.find((m) => m.key === 'paceSecKm');
  const ef = p.latest?.metrics.find((m) => m.key === 'efSpeed');
  const figs = [
    { v: fixed(r.distKm, 2), u: 'km' },
    { v: clock(r.durationMin * 60), u: 'time' },
    { v: pace(r.paceSecKm), u: `/km` },
    ...(Number.isFinite(r.hrAvg) ? [{ v: String(Math.round(r.hrAvg)), u: 'bpm avg' }] : []),
  ];
  return (
    <section className="card flush latest" aria-labelledby="lr-h">
      <div className="card-head row-between pad">
        <h3 id="lr-h">Latest run</h3>
        <button className="textbtn num" onClick={() => go({ section: 'performance', sub: 'run', id: String(r.workoutId) })}>
          {fmtDate(r.date, asOf)}
          {!r.label && r.runWalk ? ` · run–walk ${r.runWalk.kind}` : ''} <Icon name="chev" size={14} />
        </button>
      </div>
      {r.label && (
        <div className="lr-label">
          <LabelTag label={r.label} />
          {p.latest && 'level' in p.latest && (
            <span className="foot">{p.latest.level === 'none' ? 'No similar runs yet' : `vs ${plural(p.latest.peers, 'similar run')}`}</span>
          )}
        </div>
      )}
      <div className="lr-figs">
        {figs.map((f) => (
          <span key={f.u}>
            <b className="num">{f.v}</b>
            <span className="foot">{f.u}</span>
          </span>
        ))}
      </div>
      {(pc || ef) && (
        <div className="lr-ranks">
          {pc && <Rank label="Pace" pct={pc.betterThanPct} />}
          {ef && <Rank label="Efficiency" pct={ef.betterThanPct} />}
          <p className="foot">% of similar runs beaten · tick = median</p>
        </div>
      )}
    </section>
  );
}

/** Where this run sits among similar runs: the bar fills to the share it beat; the tick marks the middle. */
function Rank({ label, pct }: { label: string; pct: number }) {
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div className="rank">
      <span className="foot">{label}</span>
      <span className="rank-bar" aria-hidden="true">
        <i style={{ width: `${v}%` }} />
      </span>
      <b className="num">{Math.round(v)}%</b>
    </div>
  );
}
