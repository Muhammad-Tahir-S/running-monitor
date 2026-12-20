// Training: the plan as a calendar grouped by week, and the log of every session.
import { useEffect, useRef, useState } from 'react';
import type { Analysis, Session } from '../engine/types';
import type { Plan, PlanResult } from '../engine/plan';
import { CLASS_NAME, clsVar, fixed, fmtDate, isoAdd, isoDiff, plural, tidy, weekdayShort, dayOfMonth, fmtSpan } from './format';
import { Chip, ClassTag, Disclosure, FilterChips, Icon, Overflow, useMedia } from './kit';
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
        <p className="foot">Everything else works without one. With a plan, each day shows what was planned against what your watch recorded, and upcoming key sessions are checked against your recovery gaps.</p>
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
  const pending = rows.filter((r) => r.date > asOf && r.date <= today && r.kind !== 'rest').length;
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
        const runs = days.filter((d) => !['rest', 'cross', 'strength'].includes(d.kind)).length;
        const keys = days.filter((d) => d.kind === 'key' || d.kind === 'trial').length;
        const summary = [plural(runs, 'run'), keys ? `${keys} key` : '', days.some((d) => d.kind === 'long') ? '1 long' : ''].filter(Boolean).join(' · ');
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
        {(chip || (d.status && d.actual)) && (
          <div className="pr-status">
            {chip && (
              <Chip tone={chip.tone} icon={chip.icon}>
                {chip.label}
              </Chip>
            )}
            {d.status && d.actual && d.actual !== 'no run' && <span className="foot">{actualText(d.actual)}</span>}
          </div>
        )}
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
  "name": "Trials plan",
  "links": [{ "label": "Plan page", "url": "https://…" }],
  "days": [
    { "date": "2026-12-22", "kind": "key", "title": "Goal-pace 800s",
      "detail": "3 × 800 m in 3:56–3:58 — Even splits", "minutes": 50 },
    { "date": "2026-12-27", "kind": "long", "title": "Long run", "minutes": 55 }
  ]
}`}</pre>
      <p className="foot">kind is one of: key, trial, long, easy, rest, cross, strength. Text after " — " in detail is shown as the coaching cue.</p>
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
const FILTERS = ['runs', 'hard', 'hard+long', 'long', 'easy', 'run-nodata', 'other'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABEL: Record<Filter, string> = { runs: 'All runs', hard: 'Hard', 'hard+long': 'Hard + long', long: 'Long', easy: 'Easy', 'run-nodata': 'No HR data', other: 'Other workouts' };

const why = (s: Session) =>
  [
    s.crit.sustained && 'sustained high HR',
    s.crit.repeated && 'repeated fast running',
    s.crit.longByTime && `≥1.33× usual time (${fixed(s.typMin, 0)} min)`,
    s.crit.longByDist && `≥1.33× usual distance (${fixed(s.typKm, 1)} km)`,
    s.crit.longAbs && '75+ min',
  ].filter(Boolean) as string[];

export function Log({ a }: { a: Analysis }) {
  const wide = useMedia('(min-width: 760px)');
  const [f, setF] = useState<Filter>('runs');
  const [n, setN] = useState(40);
  const asOf = a.generatedFor.asOf;
  const count = (c: Filter) => (c === 'runs' ? a.sessions.filter((s) => s.cls !== 'other').length : a.sessions.filter((s) => s.cls === c).length);
  const list = [...a.sessions.filter((s) => (f === 'runs' ? s.cls !== 'other' : s.cls === f))].reverse();
  const other = f === 'other';
  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h3>Training log</h3>
        </div>
        <FilterChips
          label="Show"
          value={f}
          onChange={(v) => {
            setF(v);
            setN(40);
          }}
          items={FILTERS.filter((c) => count(c) > 0 || c === 'runs').map((c) => ({ id: c, label: FILTER_LABEL[c], count: c === 'runs' ? undefined : count(c), color: c === 'runs' ? undefined : clsVar(c) }))}
        />
        <Disclosure summary="How sessions are classified">
          <p className="foot">
            Hard: main-part heart rate at or above 80% of max for 15+ minutes, or a peak at or above 88% of max with 3+ minutes faster than {fixed(a.refs.fastKmh, 1)} km/h. Long: 1.33 × your usual run time or distance (and at least 45 min or 6 km), or 75+ minutes. {tidy(`max heart rate used: ${a.refs.hrMax} bpm (${a.refs.hrMaxNote})`)}.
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
                  <th>{other ? 'Workout' : 'Class'}</th>
                  <th className="num">Time</th>
                  {!other && <th className="num">Distance</th>}
                  <th className="num">HR avg / max</th>
                  {!other && <th className="num">Fast min</th>}
                  <th className="num">Load</th>
                  {!other && <th>Why this class</th>}
                </tr>
              </thead>
              <tbody>
                {list.slice(0, n).map((s) => (
                  <tr key={s.id} className={s.excluded ? 'excl' : ''}>
                    <td>{fmtDate(s.date, asOf)}</td>
                    <td>{other ? s.types.join(' + ') : <ClassTag cls={s.cls} />}</td>
                    <td className="num">{fixed(other ? s.totalMin : s.runMin, 0)} min</td>
                    {!other && <td className="num">{fixed(s.runKm, 2)} km</td>}
                    <td className="num">{Number.isFinite(s.runHrAvg) && s.runHrAvg ? `${fixed(s.runHrAvg, 0)} / ${fixed(s.runHrMax, 0)}` : '—'}</td>
                    {!other && <td className="num">{fixed(s.fastMin, 1)}</td>}
                    <td className="num">{fixed(s.trimp, 0)}</td>
                    {!other && (
                      <td className="foot">
                        {why(s).join(' · ')}
                        {s.excluded && <Chip tone="neutral">Excluded: travel or illness</Chip>}
                      </td>
                    )}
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
                    <b>{fmtDate(s.date, asOf)}</b> {other ? <span className="tag">{s.types.join(' + ')}</span> : <ClassTag cls={s.cls} />}
                  </span>
                  <span className="num">{other ? `${fixed(s.totalMin, 0)} min` : `${fixed(s.runMin, 0)} min · ${fixed(s.runKm, 2)} km`}</span>
                </div>
                <div className="foot">
                  {[Number.isFinite(s.runHrAvg) && s.runHrAvg ? `HR ${fixed(s.runHrAvg, 0)} avg / ${fixed(s.runHrMax, 0)} max` : '', !other && s.fastMin ? `${fixed(s.fastMin, 0)} fast min` : '', `load ${fixed(s.trimp, 0)}`].filter(Boolean).join(' · ')}
                </div>
                {(!other && why(s).length > 0) || s.excluded ? (
                  <div className="whychips">
                    {!other && why(s).map((w) => <span key={w} className="minichip">{w}</span>)}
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
      {!list.length && <p className="foot center">No sessions of this kind {f === 'other' ? '' : `since ${fmtSpan(String((a.audit as { span: { first: string } }).span.first), asOf).split(' – ')[0]}`}.</p>}
    </div>
  );
}

