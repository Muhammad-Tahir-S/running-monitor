// Activities: every kind of workout, not only runs. Descriptive only: how much of each activity, how hard, how it is
// changing, and whether it counts toward recovery. Built from each workout in each session, so a warm-up walk inside a
// strength session counts as walking.
import { useMemo, useState } from 'react';
import type { Analysis, Session } from '../engine/types';
import { groupOf, type ActivityGroup } from '../engine/activity';
import { weekStart } from '../engine/time';
import { Bars } from './charts';
import { ClassTag, FilterChips, LabelTag } from './kit';
import { GROUP_NAME, dayFromIso, fixed, fmtDate, fmtMonth, isoFromDay, plural } from './format';

const WEEKS = 12; // the comparison window: last 12 weeks against the 12 before
const CHART_WEEKS = 26;
const DISTANCE: ActivityGroup[] = ['run', 'walk', 'cycle', 'swim'];

interface Span {
  recent: number; // weeks of data in the recent window
  before: number; // weeks of data in the window before it
}

interface Part {
  day: number;
  week: number;
  min: number;
  km: number;
  hrAvg: number;
  hrHist: number[];
  effort: number;
  session: Session;
}

/** Seconds at or above `bpm`, from a per-second histogram [first bpm, s, s, …]. */
function secAbove(hist: number[], bpm: number): number {
  if (hist.length < 2) return 0;
  let s = 0;
  for (let i = 1; i < hist.length; i++) if (hist[0] + i - 1 >= bpm) s += hist[i];
  return s;
}

const weighted = (ps: { min: number; hrAvg: number; effort: number }[], key: 'hrAvg' | 'effort') => {
  let w = 0,
    sum = 0;
  for (const p of ps)
    if (Number.isFinite(p[key]) && p[key] > 0) {
      w += p.min;
      sum += p[key] * p.min;
    }
  return w ? sum / w : NaN;
};

/** Whether the activity's hard or long sessions count toward recovery (easy days), as the sessions themselves are flagged. */
function loadStatus(a: Analysis, g: string): { text: string; tone: string } {
  if (g === 'recovery') return { text: 'recovery time, never training load', tone: 'muted' };
  const t = a.groupTests?.find((x) => x.group === g);
  if (t?.counts) return { text: t.reason === 'your main activity' ? 'counts toward recovery · main activity' : 'counts toward recovery', tone: 'good-text' };
  if (t) return { text: "doesn't count toward recovery yet", tone: 'muted' };
  if (g === 'walk') return { text: 'counts only when hard or long', tone: 'muted' };
  return { text: 'no hard or long sessions yet', tone: 'muted' };
}

export function Activities({ a }: { a: Analysis }) {
  const asOf = a.generatedFor.asOf;
  const asOfDay = dayFromIso(asOf);
  const now = weekStart(asOfDay);
  const from = now - (2 * WEEKS - 1) * 7;
  const all = useMemo(() => [...(a.earlierSessions ?? []), ...a.sessions], [a]);
  // the recent window runs to the export date, so this week counts only its elapsed days; the window before it
  // counts only the days the export covers
  const dataFrom = Math.min(dayFromIso(a.generatedFor.firstDay), ...all.map((s) => s.day));
  const span: Span = {
    recent: (asOfDay - (now - (WEEKS - 1) * 7) + 1) / 7,
    before: Math.max(0, now - (WEEKS - 1) * 7 - Math.max(from, dataFrom)) / 7,
  };
  const parts = useMemo(() => {
    const by = new Map<ActivityGroup, Part[]>();
    for (const s of all) {
      if (s.day < now - (CHART_WEEKS + WEEKS) * 7) continue;
      for (const p of s.parts ?? []) {
        const g = groupOf(p.type);
        const list = by.get(g) ?? [];
        list.push({
          day: s.day,
          week: weekStart(s.day),
          min: p.min,
          km: p.km,
          hrAvg: p.hrAvg,
          hrHist: p.hrHist ?? [],
          effort: p.effort,
          session: s,
        });
        by.set(g, list);
      }
    }
    return by;
  }, [all, now]);
  const recent = (ps: Part[]) => ps.filter((p) => p.week > now - WEEKS * 7);
  const before = (ps: Part[]) => ps.filter((p) => p.week <= now - WEEKS * 7 && p.week >= from);
  const groups = [...parts.keys()]
    .filter((g) => recent(parts.get(g)!).length > 0)
    .sort((x, y) => recent(parts.get(y)!).reduce((s, p) => s + p.min, 0) - recent(parts.get(x)!).reduce((s, p) => s + p.min, 0));
  const [sel, setSel] = useState<string>('all');
  const pick = groups.includes(sel as ActivityGroup) ? (sel as ActivityGroup) : null;

  if (!groups.length)
    return (
      <section className="card empty">
        <h3>No workouts in the last {WEEKS} weeks</h3>
        <p className="foot">Activities appear once the export has workouts recorded in Apple Health.</p>
      </section>
    );

  return (
    <div className="stack">
      <section className="card flush">
        <div className="card-head pad">
          <h3>Your activities</h3>
          <p className="sub">Last {WEEKS} weeks, from every workout. A warm-up walk inside a strength session counts as walking.</p>
        </div>
        <div className="pad-x">
          <FilterChips
            label="Activity"
            value={pick ?? 'all'}
            onChange={setSel}
            items={[{ id: 'all', label: 'All activities' }, ...groups.map((g) => ({ id: g, label: GROUP_NAME[g] ?? g }))]}
          />
        </div>
        {pick ? (
          <Detail a={a} g={pick} ps={parts.get(pick)!} now={now} span={span} recent={recent} before={before} />
        ) : (
          <Table a={a} groups={groups} parts={parts} now={now} span={span} recent={recent} onPick={setSel} />
        )}
      </section>
    </div>
  );
}

function Table({
  a,
  groups,
  parts,
  now,
  span,
  recent,
  onPick,
}: {
  a: Analysis;
  groups: ActivityGroup[];
  parts: Map<ActivityGroup, Part[]>;
  now: number;
  span: Span;
  recent: (ps: Part[]) => Part[];
  onPick: (g: string) => void;
}) {
  return (
    <div className="ltable act-table" role="table" aria-label={`Activities over the last ${WEEKS} weeks`}>
      <div className="lt-head num" role="row">
        <span role="columnheader">activity</span>
        <span role="columnheader">min / week</span>
        <span role="columnheader">{WEEKS} weeks</span>
      </div>
      {groups.map((g) => {
        const r = recent(parts.get(g)!);
        const sessions = new Set(r.map((p) => p.session.id)).size;
        const perWeek = r.reduce((s, p) => s + p.min, 0) / span.recent;
        const st = loadStatus(a, g);
        const weeks = Array.from({ length: WEEKS }, (_, i) => now - (WEEKS - 1 - i) * 7);
        const mins = weeks.map((w) => r.filter((p) => p.week === w).reduce((s, p) => s + p.min, 0));
        return (
          <button
            key={g}
            className="lt-row"
            role="row"
            onClick={() => onPick(g)}
            aria-label={`${GROUP_NAME[g] ?? g}: ${Math.round(perWeek)} minutes a week, ${plural(sessions, 'session')}; ${st.text}`}
          >
            <span className="lt-name" role="cell">
              <b>{GROUP_NAME[g] ?? g}</b>
              <span className="foot">
                {fixed(sessions / span.recent, 1)} a week · <span className={st.tone}>{st.text}</span>
              </span>
            </span>
            <span className="lt-val num" role="cell">
              {Math.round(perWeek)}
            </span>
            <span className="lt-chart" role="cell">
              <MiniBars values={mins} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Weekly minutes as thin bars, oldest first; the last bar is this week. */
function MiniBars({ values }: { values: number[] }) {
  const W = 96,
    H = 28,
    max = Math.max(1, ...values),
    bw = W / values.length;
  return (
    <svg className="mbars" viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="mbars-base" />
      {values.map((v, i) => {
        const h = v > 0 ? Math.max(1.5, (v / max) * (H - 2)) : 0;
        return h > 0 ? <rect key={i} x={i * bw + 1} y={H - 1 - h} width={Math.max(1, bw - 2)} height={h} className={i === values.length - 1 ? 'now' : ''} /> : null;
      })}
    </svg>
  );
}

function Detail({ a, g, ps, now, span, recent, before }: { a: Analysis; g: ActivityGroup; ps: Part[]; now: number; span: Span; recent: (ps: Part[]) => Part[]; before: (ps: Part[]) => Part[] }) {
  const asOf = a.generatedFor.asOf;
  const hrMax = Number(a.refs.hrMax);
  // minutes above your easy ceiling for this activity (older analyses: 80% of max HR)
  const sportOf = g === 'run' ? 'run' : g === 'cycle' ? 'cycle' : 'other';
  const highLine = a.anchors ? a.anchors.latest.easyCeiling[sportOf].value : 0.8 * hrMax;
  const highName = a.anchors ? 'Above easy' : 'At 80%+ max HR';
  const r = recent(ps),
    b = before(ps);
  const dist = DISTANCE.includes(g) && r.some((p) => Number.isFinite(p.km) && p.km > 0);
  const hasHist = r.some((p) => p.hrHist.length > 1);
  const stat = (xs: Part[], weeks: number) => {
    const min = xs.reduce((s, p) => s + p.min, 0);
    const covered = xs.filter((p) => p.hrHist.length > 1).reduce((s, p) => s + p.min, 0);
    const km = xs.reduce((s, p) => s + (Number.isFinite(p.km) ? p.km : 0), 0);
    const kmMin = xs.filter((p) => Number.isFinite(p.km) && p.km > 0).reduce((s, p) => s + p.min, 0);
    return {
      sessions: new Set(xs.map((p) => p.session.id)).size / weeks,
      min: min / weeks,
      km: km / weeks,
      kmh: kmMin ? km / (kmMin / 60) : NaN,
      hr: weighted(xs, 'hrAvg'),
      effort: weighted(xs, 'effort'),
      // from workouts with second-by-second heart rate only, so a lower bound when some lack it
      high: xs.reduce((s, p) => s + secAbove(p.hrHist, highLine), 0) / 60 / weeks,
      coverage: min ? covered / min : 0,
      n: xs.length,
    };
  };
  const now12 = stat(r, span.recent),
    prev12 = stat(b, span.before || 1);
  // compare only with at least 4 weeks of data before the recent window
  const cmp = span.before >= 4 && b.length > 0;
  const vs = (prev: number, d: number, unit = '') => (cmp && Number.isFinite(prev) ? `${fixed(prev, d)}${unit} the ${Math.round(span.before)} weeks before` : `last ${WEEKS} weeks`);
  const figs: { label: string; value: string; unit?: string; note: string }[] = [
    {
      label: 'Sessions',
      value: fixed(now12.sessions, 1),
      unit: '/wk',
      note: vs(prev12.sessions, 1),
    },
    {
      label: 'Time',
      value: String(Math.round(now12.min)),
      unit: 'min/wk',
      note: vs(prev12.min, 0, ' min'),
    },
    dist
      ? {
          label: 'Distance',
          value: fixed(now12.km, 1),
          unit: 'km/wk',
          note: Number.isFinite(now12.kmh) ? `${fixed(now12.kmh, 1)} km/h average, moving` : vs(prev12.km, 1, ' km'),
        }
      : hasHist
        ? {
            label: highName,
            value: String(Math.round(now12.high)),
            unit: 'min/wk',
            note: now12.coverage < 0.9 ? `from the ${Math.round(now12.coverage * 100)}% of time with second-by-second HR` : vs(prev12.high, 0, ' min'),
          }
        : {
            label: 'Effort',
            value: fixed(now12.effort, 1),
            unit: '/10',
            note: vs(prev12.effort, 1),
          },
    {
      label: 'Heart rate',
      value: fixed(now12.hr, 0),
      unit: 'bpm',
      note: cmp && Number.isFinite(prev12.hr) ? `${fixed(prev12.hr, 0)} bpm before` : 'average while active',
    },
  ];
  const weeks = Array.from({ length: CHART_WEEKS }, (_, i) => now - (CHART_WEEKS - 1 - i) * 7);
  const wk = weeks.map((w) => {
    const xs = ps.filter((p) => p.week === w);
    return {
      w,
      min: xs.reduce((s, p) => s + p.min, 0),
      n: new Set(xs.map((p) => p.session.id)).size,
      km: xs.reduce((s, p) => s + (Number.isFinite(p.km) ? p.km : 0), 0),
      high: xs.reduce((s, p) => s + secAbove(p.hrHist, highLine), 0) / 60,
    };
  });
  const st = loadStatus(a, g);
  const sessions = [...new Map(ps.map((p) => [p.session.id, p.session])).values()].sort((x, y) => y.start - x.start).slice(0, 8);
  const own = (s: Session) => (s.parts ?? []).filter((p) => groupOf(p.type) === g);
  const tick = (x: string, first: boolean) => {
    const d = isoFromDay(Number(x)),
      prev = isoFromDay(Number(x) - 7);
    return first || d.slice(0, 7) !== prev.slice(0, 7) ? fmtMonth(isoFromDay(Number(x) + 6), first) : '';
  };
  return (
    <>
      <section className="figs act-figs" aria-label={`${GROUP_NAME[g]}, last ${WEEKS} weeks`}>
        {figs.map((f) => (
          <div key={f.label} className="fig">
            <span className="fig-label">{f.label}</span>
            <b className="fig-value num">
              {f.value}
              {f.unit && <small>{f.unit}</small>}
            </b>
            <span className="fig-note">{f.note}</span>
          </div>
        ))}
      </section>
      <p className="foot pad act-status">
        <span className={st.tone}>{st.text[0].toUpperCase() + st.text.slice(1)}.</span>{' '}
        {g === 'recovery'
          ? 'Yoga, Pilates, stretching and cooldowns are kept apart from training load and never call for easy days.'
          : 'Its sessions always add to your training load. Its hard or long sessions call for easy days only once they are shown to move your dependable markers, or while no marker is dependable (Recovery › Easy days).'}
        {(() => {
          const last = sessions.find((x) => x.group === g && x.load);
          if (!last?.load) return null;
          const f = last.load.factor;
          return last.load.basis === 'srpe' ? (
            <> Load from effort × minutes, × your factor {f.value.toFixed(2)} ({f.detail}).</>
          ) : last.load.basis === 'max(trimp,srpe)' ? (
            <> Load: the larger of heart-rate TRIMP and effort × minutes × {f.value.toFixed(2)}.</>
          ) : null;
        })()}
      </p>
      <div className="act-chart">
        <Bars
          data={wk.map((x) => ({
            x: String(x.w),
            value: x.min,
            sub: `${plural(x.n, 'session')}${dist && x.km ? ` · ${fixed(x.km, 1)} km` : ''}${!dist && x.high ? ` · ${Math.round(x.high)} min ${a.anchors ? 'above easy' : 'at 80%+ max HR'}` : ''}`,
          }))}
          unit="minutes per week"
          xTickFmt={tick}
          xTipFmt={(x) => `Week of ${fmtDate(isoFromDay(Number(x)), asOf, { weekday: false })}`}
          highlight={String(now)}
          ariaLabel={`${GROUP_NAME[g]} minutes per week for the last ${CHART_WEEKS} weeks; the last bar is this week`}
        />
      </div>
      <div className="card-head pad">
        <h3>Recent sessions</h3>
      </div>
      <ul className="act-list">
        {sessions.map((s) => {
          const o = own(s);
          const min = o.reduce((x, p) => x + p.min, 0);
          const km = o.reduce((x, p) => x + (Number.isFinite(p.km) ? p.km : 0), 0);
          const hr = weighted(o, 'hrAvg');
          return (
            <li key={s.id}>
              <span className="act-date">{fmtDate(s.date, asOf)}</span>
              <span className="act-mid">
                {s.group === g && s.cls !== 'other' ? (
                  s.label ? <LabelTag label={s.label} /> : <ClassTag cls={s.cls} />
                ) : (
                  <span className="foot">{s.group === g ? 'not training' : `with ${(GROUP_NAME[s.group] ?? s.group).toLowerCase()}`}</span>
                )}
              </span>
              <span className="num act-fig">
                {Math.round(min)} min{dist && km ? ` · ${fixed(km, 1)} km` : ''}
                {Number.isFinite(hr) ? ` · ${Math.round(hr)} bpm` : ''}
                {s.label?.intensityBasis === 'srpe-relative' ? (Number.isFinite(s.label.srpe ?? NaN) ? ` · sRPE ${Math.round(s.label.srpe!)}` : ' · unrated') : ''}
                {s.load ? ` · load ${Math.round(s.load.load)}${s.load.effortAssumed ? ' (assumed effort 5)' : ''}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
