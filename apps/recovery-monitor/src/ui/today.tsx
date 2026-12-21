// Today: the answer first (hero), then this week around today, then the markers behind the answer.
import { useState } from 'react';
import type { Analysis, Session } from '../engine/types';
import type { Status } from '../engine/status';
import type { Plan, PlanResult } from '../engine/plan';
import { markerById } from '../engine/markers';
import { CLASS_NAME, GROUP_NAME, deviation, fmtDate, isoAdd, isoDiff, levelWord, lnToPct, isLn, plural, relDays, splitAdvice, tidy, weekdayShort, dayOfMonth, clsVar, type Level } from './format';
import { Checks, Chip, ClassTag, Disclosure, Icon, StatusPill, TierTag } from './kit';
import { RangeStrip, Spark } from './charts';
import { KIND_SHORT, kindCls, planRows, statusChip, splitDetail, actualText, type PlanRow } from './plandays';
import type { Go } from './route';
import { LatestRunCard } from './performance';

export const shortLabel = (l: string) => l.replace(' (ln RMSSD)', '').replace(' (ln SDNN, Apple)', ' (Apple SDNN)');

/** Thresholds and the 3-night variation behind a flag, for the range strip and its alert value. */
export function flagScale(a: Analysis, marker: string) {
  const s = (a.config as { status: { amberZ: number; redZ: number; runAmberZ: number; runRedZ: number } }).status;
  const run = markerById(marker).kind === 'run';
  const e = a.evaluation.find((x) => x.id === marker);
  const sd = run ? (a.easyRun as { noiseSd: number }).noiseSd : e?.sd3 ?? NaN;
  return { amber: run ? s.runAmberZ : s.amberZ, red: run ? s.runRedZ : s.redZ, sd };
}

/** "26% lower than usual" for HRV, "+0.6 /min" otherwise. */
export function deviationWords(value: number, unit: string, decimals: number): string {
  if (!Number.isFinite(value)) return 'no recent data';
  if (isLn(unit)) {
    const p = lnToPct(value);
    return `${Math.abs(p).toFixed(0)}% ${p < 0 ? 'lower' : 'higher'} than usual`;
  }
  return `${deviation(value, unit, decimals)} vs usual`;
}

interface Reason {
  icon: 'thermo' | 'alert' | 'cal' | 'eye' | 'check';
  tone: 'crit' | 'warn' | 'muted' | 'plain';
  text: string;
}

export function Today({ a, plan, raw, today, go, openUpdate }: { a: Analysis; plan: PlanResult | null; raw: Plan | null; today: string; go: Go; openUpdate: () => void }) {
  const st = a.status as unknown as Status;
  const asOf = a.generatedFor.asOf;
  const age = Math.max(0, isoDiff(today, asOf));
  const stale = age >= 7;
  const rec = st.recommendation;
  const { head, rest } = splitAdvice(rec.text, asOf);
  const rows = planRows(plan, raw);

  const reasons: Reason[] = [];
  if (st.illness.flag) reasons.push({ icon: 'thermo', tone: 'crit', text: `Possible illness: ${tidy(st.illness.detail, asOf).replace(/^./, (c) => c.toLowerCase())}` });
  for (const f of st.flags.filter((x) => x.tier === 'dependable' && (x.level === 'amber' || x.level === 'red'))) {
    const def = markerById(f.marker);
    reasons.push({ icon: 'alert', tone: f.level === 'red' ? 'crit' : 'warn', text: `${shortLabel(f.label)}: ${levelWord(f.level, def.dir, f.value).toLowerCase()} (${deviation(f.value, f.unit, def.decimals)})` });
  }
  const r = st.recovery;
  if (r.lastDemanding && r.daysUntil > 0) {
    const g = a.recoveryGaps.find((x) => x.cls === r.lastDemanding!.cls);
    const who = g?.source === 'your data' ? 'your data says' : 'the research default is';
    reasons.push({ icon: 'cal', tone: 'plain', text: `${CLASS_NAME[r.lastDemanding.cls] ?? r.lastDemanding.cls} session on ${fmtDate(r.lastDemanding.date, asOf)}: ${who} ${plural(r.easyDaysNeeded, 'easy day')} before the next one` });
  }
  if (rec.level === 'green') reasons.push({ icon: 'check', tone: 'plain', text: 'All dependable markers are within your normal range' });
  for (const f of st.flags.filter((x) => x.tier !== 'dependable' && (x.level === 'amber' || x.level === 'red'))) {
    const def = markerById(f.marker);
    reasons.push({ icon: 'eye', tone: 'muted', text: `Watch: ${shortLabel(f.label)} ${deviationWords(f.value, f.unit, def.decimals)} (supporting marker, doesn't change the advice)` });
  }

  const dep = st.flags.filter((f) => f.tier === 'dependable');
  const sup = st.flags.filter((f) => f.tier !== 'dependable');

  return (
    <div className="today-grid">
      <section className={`hero ${rec.level}${stale ? ' stale' : ''}`} aria-labelledby="hero-head">
        <div className="hero-top">
          <StatusPill level={rec.level} />
          {age >= 1 && <span className="hero-asof">{stale ? `Status from ${fmtDate(asOf, today)}` : `Based on data to ${fmtDate(asOf, today)}`}</span>}
        </div>
        <h2 id="hero-head">{head}</h2>
        {rest && <p className="hero-sub">{rest.replace(/\.$/, '') + '.'}</p>}
        {stale && (
          <div className="hero-stale">
            <span>This export is {age} days old. Load a newer one for today's advice.</span>
            <button className="btn secondary small" onClick={openUpdate}>
              Update data
            </button>
          </div>
        )}
        <ul className="reasons">
          {reasons.slice(0, 3).map((x) => (
            <li key={x.text} className={x.tone}>
              <Icon name={x.icon} size={18} />
              <span>{x.text}</span>
            </li>
          ))}
        </ul>
        <Disclosure summary="Show the numbers" className="hero-more">
          <ul className="verbatim">
            {rec.reasons.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Disclosure>
      </section>

      <Week a={a} rows={rows} plan={plan} today={today} go={go} openUpdate={openUpdate} />
      <div className="latest-wrap">
        <LatestRunCard a={a} go={go} />
      </div>

      <section className="card today-markers">
        <div className="card-head">
          <h3>Your markers</h3>
          <p className="sub">Last 3 nights compared with your usual. Only dependable markers change today's advice.</p>
        </div>
        <ul className="flaglist">
          {dep.map((f) => (
            <FlagRow key={f.marker} a={a} f={f} go={go} />
          ))}
        </ul>
        {sup.length > 0 && (
          <>
            <div className="group-label">Watching (supporting)</div>
            <ul className="flaglist">
              {sup.map((f) => (
                <FlagRow key={f.marker} a={a} f={f} go={go} />
              ))}
            </ul>
          </>
        )}
        <button className="textbtn" onClick={() => go({ section: 'recovery', sub: 'markers' })}>
          All {a.evaluation.length} markers <Icon name="chev" size={16} />
        </button>
      </section>

      <div className="today-side">
        <section className="card compact">
          <Disclosure
            summary={
              <span className="rowline">
                {st.illness.flag ? <Chip tone="crit" icon="x">Possible illness</Chip> : <Icon name="check" className="good-text" />}
                <span>Illness check: {st.illness.flag ? 'possible illness' : 'clear'}</span>
              </span>
            }
          >
            <p className="foot">{tidy(st.illness.detail, asOf)}. The check looks for wrist temperature up together with sleeping heart rate, breathing rate, resting heart rate or HRV.</p>
          </Disclosure>
        </section>
        <section className="card compact">
          <Disclosure
            summary={
              <span className="rowline">
                <Icon name={st.volumeGate.ok ? 'check' : 'pause'} className={st.volumeGate.ok ? 'good-text' : 'muted'} />
                <span>{st.volumeGate.ok ? 'Ready to add volume: the last two weeks were absorbed' : 'Add volume? Not yet: hold it steady this week'}</span>
              </span>
            }
          >
            <ul className="foot list">
              {st.volumeGate.detail.map((d) => (
                <li key={d}>{tidy(d, asOf)}</li>
              ))}
            </ul>
            <p className="foot">Volume can go up when every dependable overnight marker stayed inside its normal range in each of the last two full weeks.</p>
          </Disclosure>
        </section>
      </div>
    </div>
  );
}

function FlagRow({ a, f, go }: { a: Analysis; f: Status['flags'][number]; go: Go }) {
  const def = markerById(f.marker);
  const e = a.evaluation.find((x) => x.id === f.marker);
  const sc = flagScale(a, f.marker);
  const word = levelWord(f.level as Level, def.dir, f.value);
  const alert = sc.amber * sc.sd * (def.dir || 1);
  const alertTxt = isLn(f.unit) ? `${lnToPct(alert) >= 0 ? '+' : '−'}${Math.abs(lnToPct(alert)).toFixed(0)}%` : deviation(alert, f.unit, def.decimals);
  const runDay = f.marker === 'easy_hr' ? f.detail.match(/\d{4}-\d{2}-\d{2}/)?.[0] : undefined;
  const vals = a.daily.slice(-21).map((d) => (typeof d[f.marker] === 'number' ? (d[f.marker] as number) : null));
  return (
    <li>
      <button className="flagrow" onClick={() => go({ section: 'recovery', sub: 'markers', id: f.marker })}>
        <span className="fr-name">
          {shortLabel(f.label)} <TierTag tier={f.tier} />
        </span>
        <span className="fr-val num">{deviation(f.value, f.unit, def.decimals)}</span>
        {Number.isFinite(f.z) && <RangeStrip z={f.z} amber={sc.amber} red={sc.red} level={f.level} label={`${deviation(f.value, f.unit, def.decimals)}, ${word.toLowerCase()}; alert at ${alertTxt}`} />}
        <span className={`fr-word ${f.level}`}>
          {word}
          {runDay && <span className="muted"> · run {fmtDate(runDay, a.generatedFor.asOf)}</span>}
        </span>
        <span className="fr-spark">
          <Spark values={vals} base={def.kind === 'run' ? 0 : e?.typical} />
        </span>
        <Icon name="chev" size={16} className="fr-chev" />
      </button>
    </li>
  );
}

function Week({ a, rows, plan, today, go, openUpdate }: { a: Analysis; rows: PlanRow[]; plan: PlanResult | null; today: string; go: Go; openUpdate: () => void }) {
  const st = a.status as unknown as Status;
  const asOf = a.generatedFor.asOf;
  const [sel, setSel] = useState(today);
  const days = [-3, -2, -1, 0, 1, 2, 3].map((k) => isoAdd(today, k));
  const sessByDay = new Map<string, Session[]>();
  for (const s of a.sessions) if (days.includes(s.date)) (sessByDay.get(s.date) || sessByDay.set(s.date, []).get(s.date)!).push(s);
  const r = st.recovery;
  const bandFrom = r.lastDemanding ? isoAdd(r.lastDemanding.date, 1) : '';
  const bandTo = r.earliestHard ? isoAdd(r.earliestHard, -1) : '';
  const inBand = (d: string) => !!r.lastDemanding && d >= bandFrom && d <= bandTo;
  const pending = (plan?.overdue ?? []).filter((x) => x.kind !== 'rest').length;
  const warnings = [...(plan?.todayItems ?? []), ...(plan?.upcoming ?? [])].flatMap((u) => u.warnings.map((w) => ({ date: u.date, title: u.title, w })));
  const selPlan = rows.filter((x) => x.date === sel);
  const selSess = sessByDay.get(sel) ?? [];
  const hardIn = r.earliestHard ? isoDiff(r.earliestHard, today) : null;
  return (
    <section className="card week" aria-labelledby="week-h">
      <div className="card-head row-between">
        <h3 id="week-h">Your week</h3>
        {r.earliestHard && hardIn !== null && (
          <span className="foot">{hardIn > 0 ? `Hard OK from ${fmtDate(r.earliestHard, today)} (${relDays(hardIn)})` : 'Hard sessions OK'}</span>
        )}
      </div>
      <div className="strip7" role="group" aria-label="Seven days around today">
        {days.map((d) => {
          const p = rows.find((x) => x.date === d);
          const ss = sessByDay.get(d) ?? [];
          const runs = ss.filter((s) => s.cls !== 'other' && s.counts !== false);
          const others = ss.filter((s) => !(s.cls !== 'other' && s.counts !== false));
          const isToday = d === today;
          return (
            <button key={d} className={`dcell${isToday ? ' today' : ''}${d === sel ? ' sel' : ''}${inBand(d) ? ' band' : ''}`} onClick={() => setSel(d)} aria-pressed={d === sel} aria-label={`${fmtDate(d, today)}${p ? ', planned ' + p.title : ''}${runs.length ? ', did ' + runs.map((s) => `${CLASS_NAME[s.cls].toLowerCase()} ${GROUP_NAME[s.group]?.toLowerCase() ?? ''}`).join(' and ') : ''}`}>
              <span className="dc-wd">{isToday ? 'Today' : weekdayShort(d)}</span>
              <span className="dc-d">{dayOfMonth(d)}</span>
              <span className="dc-plan">
                {p ? (
                  <>
                    <i className="dot" style={{ background: clsVar(kindCls(p.kind)) }} />
                    {KIND_SHORT[p.kind] ?? p.kind}
                  </>
                ) : (
                  <span className="muted">&nbsp;</span>
                )}
              </span>
              <span className="dc-did">
                {d <= asOf ? (
                  runs.length || others.length ? (
                    <>
                      {runs.map((s) => (
                        <i key={s.id} className="dot big" style={{ background: clsVar(s.cls) }} />
                      ))}
                      {others.slice(0, 2).map((s) => (
                        <i key={s.id} className="dot big hollow" />
                      ))}
                    </>
                  ) : (
                    <span className="muted">–</span>
                  )
                ) : d <= today ? (
                  <span className="muted" title="After your last export">?</span>
                ) : d === r.earliestHard ? (
                  <span className="dc-ok" title="Hard sessions OK from here">
                    <Icon name="check" size={11} />
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="strip-key foot">
        <span><i className="swatch band" /> Recovery days</span>
        <span><i className="dot big" style={{ background: 'var(--cls-hard)' }} /> Hard</span>
        <span><i className="dot big" style={{ background: 'var(--cls-long)' }} /> Long</span>
        <span><i className="dot big" style={{ background: 'var(--cls-easy)' }} /> Easy</span>
        <span><i className="dot big hollow" /> Not counted as load</span>
      </div>
      <div className="daydetail">
        <div className="dd-head">
          <b>{sel === today ? `Today, ${fmtDate(sel, today)}` : fmtDate(sel, today)}</b>
          {inBand(sel) && <Chip tone="warn">Recovery day: keep it easy</Chip>}
          {sel === r.earliestHard && <Chip tone="good" icon="check">Hard OK</Chip>}
        </div>
        {selPlan.length === 0 && !plan && <p className="foot">No plan loaded. Add one in Training to see planned sessions here.</p>}
        {selPlan.length === 0 && plan && <p className="foot">Nothing planned.</p>}
        {selPlan.map((p) => {
          const chip = statusChip(p, asOf, today);
          const { rx } = splitDetail(p.detail);
          return (
            <div key={p.title} className="dd-plan">
              <div className="rowline">
                <ClassTag cls={kindCls(p.kind)} label={KIND_SHORT[p.kind] === 'Str' ? 'Strength' : KIND_SHORT[p.kind]} />
                <b>{p.title}</b>
                {chip && <Chip tone={chip.tone} icon={chip.icon}>{chip.label}</Chip>}
              </div>
              {rx && <p className="rx">{rx}</p>}
              {p.actual && p.state !== 'upcoming' && p.state !== 'today' && <p className="foot">Recorded: {actualText(p.actual)}</p>}
              <Checks checks={p.checks} />
            </div>
          );
        })}
        {selPlan.length === 0 && selSess.length > 0 && (
          <p className="foot">
            Recorded: {selSess.map((s) => (s.cls === 'other' ? `${s.types.join(' + ')}, ${Math.round(s.totalMin)} min` : `${CLASS_NAME[s.cls]} ${GROUP_NAME[s.group]?.toLowerCase() ?? ''}, ${Math.round(s.groupMin)} min`)).join(' · ')}
          </p>
        )}
      </div>
      {pending > 0 && (
        <div className="callout neutral">
          <Icon name="info" size={18} />
          <span>
            {plural(pending, 'plan day')} since your last export. Update to see if {pending === 1 ? 'it was' : 'they were'} done.
          </span>
          <button className="textbtn" onClick={openUpdate}>
            Update
          </button>
        </div>
      )}
      {warnings.map((w) => (
        <div key={w.date + w.w} className="callout warn">
          <Icon name="alert" size={18} />
          <span>
            <b>
              {fmtDate(w.date, asOf)} {w.title}:
            </b>{' '}
            {tidy(w.w, asOf).replace(/; your data suggests (\d+)/, '. Your data suggests $1')}.
          </span>
        </div>
      ))}
      {plan && (
        <button className="textbtn" onClick={() => go({ section: 'plan' })}>
          Open plan <Icon name="chev" size={16} />
        </button>
      )}
    </section>
  );
}
