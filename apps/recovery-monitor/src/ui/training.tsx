// Training: the plan as a calendar grouped by week, and the log of every session.
import { useEffect, useRef, useState } from 'react';
import type { Analysis, Session } from '../engine/types';
import type { Plan, PlanResult } from '../engine/plan';
import { CLASS_NAME, GROUP_NAME, clsVar, fixed, fmtDate, isoAdd, isoDiff, plural, tidy, weekdayShort, dayOfMonth, fmtSpan } from './format';
import { Checks, Chip, ClassTag, Disclosure, FilterChips, Icon, LabelTag, Overflow, useMedia } from './kit';
import { RateSession } from './profile';
import { KIND_LABEL, actualText, kindCls, planRows, splitDetail, statusChip, type PlanRow } from './plandays';

const mondayOf = (iso: string) => {
  const wd = (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return isoAdd(iso, -wd);
};
const weekRange = (mon: string) => {
  const sun = isoAdd(mon, 6);
  const sameMonth = mon.slice(5, 7) === sun.slice(5, 7);
  return sameMonth ? `${dayOfMonth(mon)}–${fmtDate(sun, undefined, { weekday: false })}` : `${fmtDate(mon, undefined, { weekday: false })} – ${fmtDate(sun, undefined, { weekday: false })}`;
};

/* ───────────────────────── Plan ───────────────────────── */
export function PlanView(props: { a: Analysis; plan: PlanResult | null; raw: Plan | null; today: string; onChoose: () => void; onRemove?: () => void; onPaste: (text: string) => Promise<void>; openUpdate: () => void }) {
  const { a, plan, raw, today } = props;
  const asOf = a.generatedFor.asOf;
  const [paste, setPaste] = useState(false);
  const [showFormat, setShowFormat] = useState(false);
  const thisWeekRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = thisWeekRef.current;
    if (el && el.getBoundingClientRect().top > innerHeight * 0.6) el.scrollIntoView({ block: 'start' });
  }, [plan]);

  if (!plan)
    return (
      <section className="card empty">
        <Icon name="cal" size={28} className="muted" />
        <h3>Add a training plan (optional)</h3>
        <p className="foot">Everything else works without one. A plan can hold any kind of training (runs, rides, lifting, classes), each day with optional targets such as time, distance, heart rate, pace, effort or load. Each day is checked against what your watch recorded, and upcoming key sessions against your recovery days.</p>
        <div className="btnrow">
          <button className="btn primary" onClick={props.onChoose}>
            Choose plan.json
          </button>
          <button className="btn secondary" onClick={() => setPaste(true)}>
            Paste plan text
          </button>
        </div>
        {paste && <PastePlan onPaste={props.onPaste} onCancel={() => setPaste(false)} />}
        <PlanFormat />
      </section>
    );

  const rows = planRows(plan, raw);
  const weeks = new Map<string, PlanRow[]>();
  for (const r of rows) (weeks.get(mondayOf(r.date)) || weeks.set(mondayOf(r.date), []).get(mondayOf(r.date))!).push(r);
  const thisMon = mondayOf(today);
  const trials = rows.filter((r) => r.kind === 'trial' && r.date >= today);
  const pending = plan.overdue.filter((r) => r.kind !== 'rest').length;
  return (
    <div className="stack">
      <section className="card plan-head">
        <div className="rowline between">
          <h2>{plan.name}</h2>
          <Overflow
            label="Plan options"
            items={[
              { label: 'Replace with a file…', onClick: props.onChoose },
              { label: 'Paste plan text…', onClick: () => setPaste(true) },
              { label: 'Plan file format', onClick: () => setShowFormat(true) },
              ...(props.onRemove ? [{ label: 'Remove plan', onClick: props.onRemove, danger: true }] : []),
            ]}
          />
        </div>
        <div className="rowline wrap">
          {trials.map((t) => (
            <span key={t.date + t.title} className="countdown">
              <b>{t.title.replace(/ time trial$/i, '')}</b> {isoDiff(t.date, today) === 0 ? 'today' : `in ${plural(isoDiff(t.date, today), 'day')}`}
            </span>
          ))}
          <Chip tone={plan.adherence.done === plan.adherence.planned ? 'good' : 'neutral'} icon={plan.adherence.done === plan.adherence.planned ? 'check' : undefined}>
            {plan.adherence.done} of {plan.adherence.planned} done
          </Chip>
          {plan.adherence.offTarget > 0 && <Chip tone="warn">{plan.adherence.offTarget} off target</Chip>}
          {plan.adherence.missed > 0 && <Chip tone="crit">{plan.adherence.missed} missed</Chip>}
        </div>
        {plan.links.length > 0 && (
          <div className="links">
            {plan.links.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer">
                {l.label} ↗
              </a>
            ))}
          </div>
        )}
        {paste && <PastePlan onPaste={props.onPaste} onCancel={() => setPaste(false)} />}
        {showFormat && <PlanFormat open />}
      </section>
      {pending > 0 && (
        <div className="callout neutral">
          <Icon name="info" size={18} />
          <span>
            {plural(pending, 'plan day')} since your last export (data to {fmtDate(asOf, today)}). Update to see if {pending === 1 ? 'it was' : 'they were'} done.
          </span>
          <button className="textbtn" onClick={props.openUpdate}>
            Update
          </button>
        </div>
      )}
      {[...weeks.entries()].map(([mon, days]) => {
        const past = mon < thisMon;
        const isThis = mon === thisMon;
        const title = isThis ? 'This week' : mon === isoAdd(thisMon, -7) ? 'Last week' : mon === isoAdd(thisMon, 7) ? 'Next week' : `Week of ${fmtDate(mon, undefined, { weekday: false })}`;
        const runs = days.filter((d) => d.kind !== 'rest').length;
        const keys = days.filter((d) => d.kind === 'key' || d.kind === 'trial').length;
        const summary = [plural(runs, 'session'), keys ? `${keys} key` : '', days.some((d) => d.kind === 'long') ? '1 long' : ''].filter(Boolean).join(' · ');
        const body = (
          <ol className="planlist">
            {days.map((d) => (
              <PlanDayRow key={d.date + d.title} d={d} asOf={asOf} today={today} />
            ))}
          </ol>
        );
        return (
          <div key={mon} ref={isThis ? thisWeekRef : undefined} className="weekblock">
            {past ? (
              <Disclosure
                summary={
                  <span className="weekhead">
                    <b>{title}</b> <span className="muted">{weekRange(mon)}</span>
                    <span className="muted foot">{days.filter((d) => statusChip(d, asOf, today)?.tone === 'good').length} of {days.length} as planned</span>
                  </span>
                }
              >
                {body}
              </Disclosure>
            ) : (
              <>
                <div className="weekhead">
                  <b>{title}</b> <span className="muted">{weekRange(mon)}</span>
                  <span className="muted foot">{summary}</span>
                </div>
                {body}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PlanDayRow({ d, asOf, today }: { d: PlanRow; asOf: string; today: string }) {
  const [more, setMore] = useState(false);
  const chip = statusChip(d, asOf, today);
  const { rx, cue } = splitDetail(d.detail);
  const isToday = d.date === today;
  const quiet = d.kind === 'rest';
  return (
    <li className={`planrow${isToday ? ' today' : ''}${quiet ? ' quiet' : ''}`} style={{ ['--strip' as string]: clsVar(kindCls(d.kind)) }}>
      <div className="pr-date">
        <span>{isToday ? 'Today' : weekdayShort(d.date)}</span>
        <b>{dayOfMonth(d.date)}</b>
      </div>
      <div className="pr-body">
        <div className="pr-title">
          <b>{d.title}</b>
          {d.title.toLowerCase() !== (KIND_LABEL[d.kind] ?? '').toLowerCase() && <ClassTag cls={kindCls(d.kind)} label={KIND_LABEL[d.kind] ?? d.kind} />}
        </div>
        {rx && <p className="rx">{rx}</p>}
        {cue && (
          <p className={`cue${more ? '' : ' clamp'}`} onClick={() => setMore(!more)}>
            {cue}
          </p>
        )}
        {cue && cue.length > 90 && (
          <button className="textbtn small" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? 'Less' : 'More'}
          </button>
        )}
        {(chip || (d.actual && d.state !== 'upcoming' && d.state !== 'today')) && (
          <div className="pr-status">
            {chip && (
              <Chip tone={chip.tone} icon={chip.icon}>
                {chip.label}
              </Chip>
            )}
            {d.actual && d.state !== 'upcoming' && d.state !== 'today' && <span className="foot">{actualText(d.actual)}</span>}
          </div>
        )}
        {d.state !== 'upcoming' && d.state !== 'today' && d.state !== 'awaiting data' && <Checks checks={d.checks} />}
        {d.warnings.map((w) => (
          <div key={w} className="callout warn small">
            <Icon name="alert" size={16} />
            <span>{tidy(w, asOf).replace(/; your data suggests (\d+)/, '. Your data suggests $1')}.</span>
          </div>
        ))}
      </div>
    </li>
  );
}

function PlanFormat({ open }: { open?: boolean }) {
  return (
    <Disclosure summary="Plan file format" open={open}>
      <pre className="code">{`{
  "name": "My plan",
  "links": [{ "label": "Plan page", "url": "https://…" }],
  "days": [
    { "date": "2027-01-05", "kind": "key", "title": "5 × 800 m",
      "detail": "5 × 800 m in 3:56–3:58 — Even splits",
      "targets": { "fastMinutes": [6, null], "hrCap": 190 } },
    { "date": "2027-01-06", "kind": "easy", "title": "Easy run",
      "targets": { "minutes": [40, 50], "hr": [133, 146],
                   "pace": ["8:30", "9:30"] } },
    { "date": "2027-01-07", "kind": "cross", "activity": "cycle",
      "title": "Easy spin", "targets": { "minutes": [40, null], "hrCap": 115 } },
    { "date": "2027-01-08", "kind": "strength", "title": "Lower body",
      "targets": { "minutes": [45, 75], "effort": [6, 8] } },
    { "date": "2027-01-09", "kind": "rest", "title": "Rest" }
  ]
}`}</pre>
      <ul className="foot list">
        <li>
          <b>kind</b>: key, trial, long, easy, rest, cross, strength. <b>activity</b> (optional): run, cycle, strength, walk, swim, cardio, intervals, sport, any, or an Apple workout type such as TraditionalStrengthTraining. Without it, strength days match lifting and other days match any training.
        </li>
        <li>
          <b>targets</b> (all optional; ranges are [low, high], null for no limit): minutes, km, hr (average), hrCap (peak), hrZone (share of time in a range), pace (["fast", "slow"] per km) or speedKmh, fastMinutes, effort (1–10), load (TRIMP).
        </li>
        <li>Key and trial days also need the session to count as hard. Rest days are done when no training is recorded (walks are fine). Text after " — " in detail is shown as the coaching cue.</li>
      </ul>
    </Disclosure>
  );
}

export function PastePlan({ onPaste, onCancel }: { onPaste: (text: string) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  return (
    <div className="paste">
      <label htmlFor="plan-paste">Paste the plan (JSON)</label>
      <textarea id="plan-paste" value={text} onChange={(e) => setText(e.target.value)} rows={7} placeholder='{ "name": "…", "days": [ … ] }' spellCheck={false} autoFocus />
      <div className="btnrow">
        <button
          className="btn primary"
          disabled={!text.trim()}
          onClick={async () => {
            try {
              await onPaste(text);
              setText('');
              setMsg('');
              onCancel();
            } catch (e) {
              setMsg(e instanceof SyntaxError ? 'That is not valid JSON. Check that the whole text was pasted.' : e instanceof Error ? e.message : String(e));
            }
          }}
        >
          Use this plan
        </button>
        <button className="btn secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {msg && <p className="crit-text foot">{msg}</p>}
    </div>
  );
}

/* ───────────────────────── Log ───────────────────────── */
const CLASSES = ['all', 'hard', 'hard+long', 'long', 'easy', 'nodata', 'other'] as const;
type ClassFilter = string;
const CLASS_FILTER_LABEL: Record<string, string> = { all: 'All training', hard: 'Hard', 'hard+long': 'Hard + long', long: 'Long', easy: 'Easy', nodata: 'No HR data', other: 'Not training' };
const SESSION_KIND_LABEL = (k: string) => (k.startsWith('run-walk ') ? `Run–walk ${k.slice(9)}` : ({ steady: 'Steady', progressive: 'Progressive', variable: 'Variable', intervals: 'Intervals', long: 'Long', race: 'Race', unknown: 'Unknown structure', strength: 'Strength', sport: 'Sport', other: 'Other', walk: 'Walk' } as Record<string, string>)[k] ?? k);

const BASIS_HINT: Record<string, string> = { trimp: 'TRIMP', srpe: 'effort × min', 'max(trimp,srpe)': 'max of TRIMP and effort × min', 'duration-default': 'assumed effort 5', none: '' };
type AnyCrit = Session['crit'] & { sustained?: boolean; intensity?: boolean; repeated?: boolean };
const why = (s: Session) =>
  [
    (s.crit as AnyCrit).atThreshold && `${fixed(s.minAbove.lt100 ?? 0, 0)} min at or above your threshold HR`,
    (s.crit as AnyCrit).nearThreshold && `${fixed(s.minAbove.lt95 ?? 0, 0)} min near your threshold HR`,
    s.crit.effort && !s.crit.effortContradicted && `effort ${s.effort}`,
    s.crit.effortContradicted && `rated ${s.effort}, heart rate stayed easy`,
    (s.crit as AnyCrit).sustained && 'sustained high HR',
    (s.crit as AnyCrit).intensity && '10+ min at 85%+ of max HR',
    (s.crit as AnyCrit).repeated && 'repeated fast running',
    s.crit.longByTime && `≥1.33× usual time (${fixed(s.typMin, 0)} min)`,
    s.crit.longByDist && `≥1.33× usual distance (${fixed(s.typKm, 1)} km)`,
    s.crit.longAbs && 'long absolute time',
  ].filter(Boolean) as string[];

/** How sessions are classified, from the analysis's own config and anchors. */
function ClassifyText({ a }: { a: Analysis }) {
  const k = (a.config as { classify: { hardAtLtMin: number; hardNearLtMin: number; hardNearLtFrac: number; effortHard: number; effortContradictMin: number; longRel: number; longMinMin: number; longAbsMin: number } }).classify;
  const A = a.anchors!.latest;
  return (
    <>
      Each workout is judged against your own thresholds, learned from your data each month (Data › Your data › Profile and zones). Hard: {k.hardAtLtMin}+ minutes at or above your threshold heart rate (LTHR, now {Math.round(A.lthr.run.value)} bpm for running), or at or above {Math.round(0.97 * 100)}% of your critical speed, or {k.hardNearLtMin}+ minutes at or above {Math.round(k.hardNearLtFrac * 100)}% of LTHR. An effort rating of {k.effortHard}+ also counts, unless per-second heart rate shows fewer than {k.effortContradictMin} minutes above your easy ceiling ({Math.round(A.easyCeiling.run.value)} bpm): then it is shown as "hard (by your rating)" and the session stays easy. Long: {k.longRel} × your usual time or distance for that activity (and at least {k.longMinMin} min), or a long absolute time (runs: {k.longAbsMin} min). Walks are not training unless they are hard or long; yoga, Pilates and stretching never are. An activity only counts toward recovery once it has been shown to move your markers, or while no marker is dependable (see Recovery › Easy days).
    </>
  );
}

export function Log({ a }: { a: Analysis }) {
  const wide = useMedia('(min-width: 760px)');
  const [f, setF] = useState<ClassFilter>('all');
  const [g, setG] = useState('all');
  const [n, setN] = useState(40);
  const asOf = a.generatedFor.asOf;
  const inGroup = (s: Session) => g === 'all' || s.group === g;
  // with labels, the filter is by kind of session (generated from the data); older analyses filter by class
  const kindOf = (s: Session) => (!s.label ? '' : s.label.family === 'run-walk' ? s.label.pattern ?? 'run-walk' : s.label.family === 'session' ? s.group : s.label.family === 'intervals' ? 'intervals' : s.label.duration === 'long' ? 'long' : s.label.family);
  const inClass = (s: Session, c: ClassFilter) => (c === 'all' ? s.cls !== 'other' : a.sessions.some((x) => x.label) ? s.cls !== 'other' && kindOf(s) === c : s.cls === c);
  const groups = [...new Set(a.sessions.filter((s) => inClass(s, f)).map((s) => s.group))].sort((x, y) => (x === 'run' ? -1 : y === 'run' ? 1 : x.localeCompare(y)));
  const list = [...a.sessions.filter((s) => inClass(s, f) && inGroup(s))].reverse();
  const count = (c: ClassFilter) => a.sessions.filter((s) => inClass(s, c) && inGroup(s)).length;
  const effort = (s: Session) => (Number.isFinite(s.effort) && s.effort ? `${fixed(s.effort, 0)}${s.effortSource === 'you' ? ' (yours)' : ''}` : '');
  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h3>Training log</h3>
        </div>
        <FilterChips
          label="Class"
          value={f}
          onChange={(v) => {
            setF(v);
            setN(40);
          }}
          items={
            a.sessions.some((x) => x.label)
              ? [{ id: 'all', label: 'All training' }, ...[...new Set(a.sessions.filter((x) => x.cls !== 'other' && x.label).map(kindOf))].sort().map((k) => ({ id: k, label: SESSION_KIND_LABEL(k), count: count(k) }))]
              : CLASSES.filter((c) => c === 'all' || count(c) > 0).map((c) => ({ id: c, label: CLASS_FILTER_LABEL[c], count: c === 'all' ? undefined : count(c), color: c === 'all' ? undefined : clsVar(c) }))
          }
        />
        {groups.length > 1 && (
          <FilterChips
            label="Activity"
            value={g}
            onChange={(v) => {
              setG(v);
              setN(40);
            }}
            items={[{ id: 'all', label: 'All activities' }, ...groups.map((x) => ({ id: x, label: GROUP_NAME[x] ?? x }))]}
          />
        )}
        <Disclosure summary="How sessions are classified">
          <p className="foot">
            {a.anchors ? <ClassifyText a={a} /> : <>Each workout is judged within its own activity (runs against runs, lifting against lifting). Hard: main-part heart rate at or above 80% of max for 15+ minutes, or 10+ minutes at 85% or more, or an effort score of 7+, or (runs) a peak at or above 88% of max with 3+ minutes faster than {fixed(a.refs.fastKmh, 1)} km/h. Long: 1.33 × your usual time or distance for that activity (and at least 45 min), or a long absolute time (runs: 75 min). Walks are not training unless they are hard or long; yoga, Pilates and stretching never are. An activity only counts toward recovery once it has been shown to move your markers, or while no marker is dependable (see Recovery › Easy days). {tidy(`max heart rate used: ${a.refs.hrMax} bpm (${a.refs.hrMaxNote})`)}.</>}
          </p>
        </Disclosure>
      </section>
      {wide ? (
        <section className="card flush">
          <div className="table-wrap">
            <table className="data log">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Class</th>
                  <th>Activity</th>
                  <th className="num">Time</th>
                  <th className="num">Distance</th>
                  <th className="num">HR avg / max</th>
                  <th className="num">Effort</th>
                  <th className="num">Load</th>
                  <th>Why this class</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, n).map((s) => (
                  <tr key={s.id} className={s.excluded ? 'excl' : ''}>
                    <td>{fmtDate(s.date, asOf)}</td>
                    <td>
                      {s.label ? <LabelTag label={s.label} /> : <ClassTag cls={s.cls} />}
                      {s.hardByRating && <Chip tone="neutral">Rated hard, heart rate stayed easy</Chip>}
                    </td>
                    <td>{s.cls === 'other' ? s.types.join(' + ') : GROUP_NAME[s.group] ?? s.group}</td>
                    <td className="num">{fixed(s.cls === 'other' ? s.totalMin : s.groupMin, 0)} min</td>
                    <td className="num">{s.groupKm ? `${fixed(s.groupKm, 2)} km` : ''}</td>
                    <td className="num">{Number.isFinite(s.mainHrAvg) && s.mainHrAvg ? `${fixed(s.mainHrAvg, 0)} / ${fixed(s.groupHrMax, 0)}` : '—'}</td>
                    <td className="num">{effort(s)}</td>
                    <td className="num" title={s.load ? BASIS_HINT[s.load.basis] : 'TRIMP'}>
                      {fixed(s.load?.load ?? s.trimp, 0)}
                      {s.load && <span className="foot"> {BASIS_HINT[s.load.basis]}</span>}
                      {s.load?.effortAssumed && <Chip tone="pending">Unrated: assumed effort 5</Chip>}
                      {!Number.isFinite(s.effort) && s.cls !== 'other' && <RateSession start={s.start} />}
                    </td>
                    <td className="foot">
                      {why(s).join(' · ')}
                      {s.cls !== 'other' && s.counts === false && <Chip tone="neutral">Not recovery load</Chip>}
                      {s.excluded && <Chip tone="neutral">Excluded: travel or illness</Chip>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="card flush">
          <ul className="loglist">
            {list.slice(0, n).map((s) => (
              <li key={s.id} className={s.excluded ? 'excl' : ''}>
                <div className="rowline between">
                  <span className="rowline">
                    <b>{fmtDate(s.date, asOf)}</b> {s.label ? <LabelTag label={s.label} /> : <ClassTag cls={s.cls} label={s.cls === 'other' ? s.types.join(' + ') : `${CLASS_NAME[s.cls]} · ${GROUP_NAME[s.group]?.toLowerCase() ?? s.group}`} />}
                    {s.hardByRating && <Chip tone="neutral">Rated hard, heart rate stayed easy</Chip>}
                  </span>
                  <span className="num">
                    {fixed(s.cls === 'other' ? s.totalMin : s.groupMin, 0)} min{s.groupKm && s.cls !== 'other' ? ` · ${fixed(s.groupKm, 2)} km` : ''}
                  </span>
                </div>
                <div className="foot">
                  {[Number.isFinite(s.mainHrAvg) && s.mainHrAvg ? `HR ${fixed(s.mainHrAvg, 0)} avg / ${fixed(s.groupHrMax, 0)} max` : '', s.group === 'run' && s.fastMin ? `${fixed(s.fastMin, 0)} fast min` : '', effort(s) ? `effort ${effort(s)}` : '', `load ${fixed(s.load?.load ?? s.trimp, 0)}${s.load ? ` (${BASIS_HINT[s.load.basis]})` : ''}`].filter(Boolean).join(' · ')}
                  {s.load?.effortAssumed && <> <Chip tone="pending">Unrated: assumed effort 5</Chip></>}
                  {!Number.isFinite(s.effort) && s.cls !== 'other' && <> <RateSession start={s.start} /></>}
                </div>
                {why(s).length > 0 || s.excluded || (s.cls !== 'other' && s.counts === false) ? (
                  <div className="whychips">
                    {why(s).map((w) => (
                      <span key={w} className="minichip">
                        {w}
                      </span>
                    ))}
                    {s.cls !== 'other' && s.counts === false && <span className="minichip">not recovery load</span>}
                    {s.excluded && <span className="minichip">Excluded: travel or illness</span>}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {n < list.length && (
        <button className="btn secondary" onClick={() => setN(n + 60)}>
          Show more ({list.length - n} left)
        </button>
      )}
      {!list.length && <p className="foot center">No sessions of this kind.</p>}
    </div>
  );
}
