// Today: the day at a glance (headline and three numbers), the markers as small charts, the week, the latest run.
import { useState } from 'react';
import type { Analysis, Session } from '../engine/types';
import type { Status } from '../engine/status';
import type { Plan, PlanResult } from '../engine/plan';
import { markerById } from '../engine/markers';
import { CLASS_NAME, GROUP_NAME, compactLabel, deviation, fmtDate, isoAdd, isoDiff, levelWord, lnToPct, isLn, plural, tidy, weekdayShort, dayOfMonth, clsVar, type Level } from './format';
import { Checks, Chip, ClassTag, Disclosure, Icon, StatusPill, TierTag } from './kit';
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

type Flag = Status['flags'][number];
const LEVEL_TONE: Record<string, string> = { green: 'var(--good)', amber: 'var(--warn)', red: 'var(--crit)', na: 'var(--axis)' };

/** Today: the state of the day at a glance (headline and three numbers), the markers as small charts, the week, the latest run. */
export function Today({ a, plan, raw, today, go, openUpdate }: { a: Analysis; plan: PlanResult | null; raw: Plan | null; today: string; go: Go; openUpdate: () => void }) {
  const st = a.status as unknown as Status;
  const asOf = a.generatedFor.asOf;
  const age = Math.max(0, isoDiff(today, asOf));
  const stale = age >= 7;
  const rows = planRows(plan, raw);
  const shown = st.flags.filter((f) => f.level !== 'na');
  const dep = st.flags.filter((f) => f.tier === 'dependable');
  const sup = st.flags.filter((f) => f.tier !== 'dependable');

  return (
    <div className="today-grid">
      <section className={`hero ${st.recommendation.level}${stale ? ' stale' : ''}`} aria-labelledby="hero-head">
        <div className="hero-top">
          <StatusPill level={st.recommendation.level} />
          {age >= 1 && <span className="hero-asof">Data to {fmtDate(asOf, today)}</span>}
        </div>
        <h2 id="hero-head">{headline(st, asOf, today)}</h2>
        {stale && (
          <div className="hero-stale">
            <span>This export is {age} days old.</span>
            <button className="btn secondary small" onClick={openUpdate}>
              Update data
            </button>
          </div>
        )}
        <div className="glance">
          <RecoveryTile st={st} today={today} />
          <MarkersTile flags={shown} onOpen={() => go({ section: 'recovery', sub: 'markers' })} />
          <LoadTile a={a} onOpen={() => go({ section: 'recovery', sub: 'trends' })} />
        </div>
        <ul className="reasons">
          {reasons(a, st).map((x) => (
            <li key={x.text} className={x.tone}>
              <Icon name={x.icon} size={16} />
              <span>{x.text}</span>
            </li>
          ))}
        </ul>
        <Disclosure summary="Show the numbers" className="hero-more">
          <ul className="verbatim">
            {st.recommendation.reasons.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Disclosure>
      </section>

      <section className="card today-markers" aria-labelledby="mk-h">
        <div className="card-head row-between">
          <h3 id="mk-h">Markers</h3>
          <span className="foot">last 3 nights vs your normal</span>
        </div>
        <div className="mtiles">
          {[...dep, ...sup].map((f) => (
            <MarkerTile key={f.marker} a={a} f={f} onOpen={() => go({ section: 'recovery', sub: 'markers', id: f.marker })} />
          ))}
        </div>
        <div className="mkey foot">
          <span><i className="mk-band" /> your normal range, 14 days</span>
          <span><i className="dot big" style={{ background: 'var(--good)' }} /> normal</span>
          <span><i className="dot big" style={{ background: 'var(--warn)' }} /> off</span>
          <span><i className="dot big" style={{ background: 'var(--crit)' }} /> far off</span>
          <span>Supporting markers don't change the status.</span>
        </div>
        <button className="textbtn" onClick={() => go({ section: 'recovery', sub: 'markers' })}>
          All {a.evaluation.length} markers <Icon name="chev" size={16} />
        </button>
      </section>

      <Week a={a} rows={rows} plan={plan} today={today} go={go} openUpdate={openUpdate} />
      <div className="latest-wrap">
        <LatestRunCard a={a} go={go} />
      </div>

      <div className="today-side checks2">
        <section className="card compact">
          <Disclosure
            summary={
              <span className="rowline">
                <Icon name={st.illness.flag ? 'thermo' : 'check'} className={st.illness.flag ? 'crit-text' : 'good-text'} />
                <span>Illness <b>{st.illness.flag ? 'possible' : 'clear'}</b></span>
              </span>
            }
          >
            <p className="foot">{tidy(st.illness.detail, asOf)}. Flags wrist temperature up together with sleeping heart rate, breathing rate, resting heart rate or HRV.</p>
          </Disclosure>
        </section>
        <section className="card compact">
          <Disclosure
            summary={
              <span className="rowline">
                <Icon name={st.volumeGate.ok ? 'check' : 'pause'} className={st.volumeGate.ok ? 'good-text' : 'muted'} />
                <span>More volume <b>{st.volumeGate.ok ? 'absorbed' : 'not yet'}</b></span>
              </span>
            }
          >
            <ul className="foot list">
              {st.volumeGate.detail.map((d) => (
                <li key={d}>{tidy(d, asOf)}</li>
              ))}
            </ul>
            <p className="foot">Shows absorbed when every dependable overnight marker stayed in its normal range in each of the last two full weeks.</p>
          </Disclosure>
        </section>
      </div>
    </div>
  );
}

interface Reason {
  icon: 'thermo' | 'alert' | 'cal' | 'eye' | 'check';
  tone: 'crit' | 'warn' | 'muted' | 'plain';
  text: string;
}

/** The facts behind the headline, one short line each. */
function reasons(a: Analysis, st: Status): Reason[] {
  const asOf = a.generatedFor.asOf;
  const out: Reason[] = [];
  if (st.illness.flag) out.push({ icon: 'thermo', tone: 'crit', text: tidy(st.illness.detail, asOf) });
  for (const f of st.flags.filter((x) => x.tier === 'dependable' && (x.level === 'amber' || x.level === 'red'))) {
    const def = markerById(f.marker);
    out.push({ icon: 'alert', tone: f.level === 'red' ? 'crit' : 'warn', text: `${shortLabel(f.label)} ${deviation(f.value, f.unit, def.decimals)}, ${levelWord(f.level, def.dir, f.value).toLowerCase()}` });
  }
  const r = st.recovery;
  if (r.lastDemanding && r.daysUntil > 0) {
    const g = a.recoveryGaps.find((x) => x.cls === r.lastDemanding!.cls);
    out.push({ icon: 'cal', tone: 'plain', text: `${CLASS_NAME[r.lastDemanding.cls] ?? r.lastDemanding.cls} session ${fmtDate(r.lastDemanding.date, asOf)}: ${plural(r.easyDaysNeeded, 'easy day')} before the next (${g?.source === 'your data' ? 'from your data' : 'research default'})` });
  }
  for (const f of st.flags.filter((x) => x.tier !== 'dependable' && (x.level === 'amber' || x.level === 'red'))) {
    const def = markerById(f.marker);
    out.push({ icon: 'eye', tone: 'muted', text: `Watching ${shortLabel(f.label)} ${deviation(f.value, f.unit, def.decimals)} (supporting)` });
  }
  return out;
}

/** One short, descriptive line: what the data says, never what to do. */
function headline(st: Status, asOf: string, today: string): string {
  const off = st.flags.filter((f) => f.tier === 'dependable' && (f.level === 'amber' || f.level === 'red'));
  if (st.illness.flag) return 'Signs of possible illness';
  if (off.some((f) => f.level === 'red')) return 'Your markers say you may not be ready';
  if (off.length) return `${off.length === 1 ? 'A dependable marker is' : 'Dependable markers are'} off your normal`;
  const r = st.recovery;
  if (r.lastDemanding && r.earliestHard && r.earliestHard > today) return `Recovering from ${isoDiff(today, r.lastDemanding.date) === 0 ? "today's" : weekdayLong(r.lastDemanding.date) + "'s"} ${(CLASS_NAME[r.lastDemanding.cls] ?? r.lastDemanding.cls).toLowerCase()} session`;
  return 'Recovered, markers in your normal range';
}

const weekdayLong = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

function Ring({ done, of, tone }: { done: number; of: number; tone: string }) {
  const c = 2 * Math.PI * 15;
  const f = of > 0 ? Math.min(1, done / of) : 1;
  return (
    <svg viewBox="0 0 36 36" className="ring" aria-hidden="true">
      <circle cx="18" cy="18" r="15" className="ring-bg" />
      <circle cx="18" cy="18" r="15" stroke={tone} strokeDasharray={`${f * c} ${c}`} transform="rotate(-90 18 18)" />
    </svg>
  );
}

/** Counted from today, not from the last day of data: the easy days after the session are the days before hard is OK again. */
function RecoveryTile({ st, today }: { st: Status; today: string }) {
  const r = st.recovery;
  const hardIn = r.earliestHard ? isoDiff(r.earliestHard, today) : null;
  const active = !!r.lastDemanding && hardIn !== null && hardIn > 0;
  const done = active ? Math.min(r.easyDaysNeeded, Math.max(0, isoDiff(today, r.lastDemanding!.date))) : r.easyDaysNeeded;
  return (
    <div className="gtile">
      <span className="gt-label">{active ? 'Easy day today' : 'Easy days'}</span>
      <span className="gt-main">
        <Ring done={done} of={r.easyDaysNeeded || 1} tone={active ? 'var(--warn)' : 'var(--good)'} />
        <b className="num">{active ? `${done}/${r.easyDaysNeeded}` : <Icon name="check" size={22} />}</b>
      </span>
      <span className="gt-sub">{active && hardIn !== null && hardIn > 0 ? `hard OK ${hardIn === 1 ? 'tomorrow, ' : ''}${fmtDate(r.earliestHard!, today)}` : 'recovered'}</span>
    </div>
  );
}

function MarkersTile({ flags, onOpen }: { flags: Flag[]; onOpen: () => void }) {
  const normal = flags.filter((f) => f.level === 'green').length;
  return (
    <button className="gtile" onClick={onOpen}>
      <span className="gt-label">Markers</span>
      <span className="gt-main">
        <b className="num">
          {normal}/{flags.length}
        </b>
      </span>
      <span className="mk-seg" aria-hidden="true">
        {flags.map((f) => (
          <i key={f.marker} style={{ background: LEVEL_TONE[f.level], opacity: f.tier === 'dependable' ? 1 : 0.55 }} />
        ))}
      </span>
      <span className="gt-sub">normal</span>
    </button>
  );
}

function LoadTile({ a, onOpen }: { a: Analysis; onOpen: () => void }) {
  const l = (a.load ?? []).slice(-28);
  const last = l[l.length - 1];
  if (!last || !(last.chronic > 0)) return <div className="gtile" />;
  const pct = Math.round((last.acute / last.chronic - 1) * 100);
  return (
    <button className="gtile" onClick={onOpen}>
      <span className="gt-label">Load, 7 days</span>
      <span className="gt-main">
        <b className="num">
          {pct > 0 ? '+' : pct < 0 ? '−' : ''}
          {Math.abs(pct)}%
        </b>
      </span>
      <LoadSpark l={l} />
      <span className="gt-sub">vs your usual week</span>
    </button>
  );
}

function LoadSpark({ l }: { l: { acute: number; chronic: number }[] }) {
  const W = 100, H = 22;
  const max = Math.max(...l.map((x) => Math.max(x.acute, x.chronic))) || 1;
  const x = (i: number) => (i / Math.max(1, l.length - 1)) * W;
  const y = (v: number) => H - 2 - (v / max) * (H - 4);
  const line = (k: 'acute' | 'chronic') => l.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="gspark" preserveAspectRatio="none" aria-hidden="true">
      <path d={line('chronic')} className="gs-base" />
      <path d={line('acute')} className="gs-line" />
    </svg>
  );
}

/** A marker as a number and a 14-day chart: the shaded band is its normal range (inside the alert line). */
function MarkerTile({ a, f, onOpen }: { a: Analysis; f: Flag; onOpen: () => void }) {
  const def = markerById(f.marker);
  const sc = flagScale(a, f.marker);
  const na = f.level === 'na' || !Number.isFinite(f.value);
  const pts = (f.recent ?? []).filter((p) => Number.isFinite(p.value));
  const lvl = (z: number) => (z >= sc.red ? 'red' : z >= sc.amber ? 'amber' : 'green');
  const band = sc.amber * sc.sd;
  const runDay = def.kind === 'run' ? f.recent?.[f.recent.length - 1]?.day : undefined;
  const word = na ? 'no recent data' : levelWord(f.level as Level, def.dir, f.value).toLowerCase();
  return (
    <button className={`mtile ${f.level}${f.tier === 'dependable' ? '' : ' sup'}`} onClick={onOpen} aria-label={`${f.label}: ${na ? 'no recent data' : deviation(f.value, f.unit, def.decimals) + ', ' + word}`}>
      <span className="mt-name">{compactLabel(f.label)}</span>
      <b className="mt-val num" style={{ color: na ? undefined : `var(--${f.level === 'green' ? 'good' : f.level === 'amber' ? 'warn' : 'crit'}-text)` }}>
        {na ? '—' : isLn(f.unit) ? `${lnToPct(f.value) >= 0 ? '+' : '−'}${Math.abs(lnToPct(f.value)).toFixed(0)}%` : deviation(f.value, f.unit, def.decimals)}
      </b>
      {pts.length >= 2 && Number.isFinite(band) && band > 0 ? <MiniBand pts={pts} band={band} lvl={lvl} runs={def.kind === 'run'} /> : <span className="mt-empty" />}
      <span className="mt-word">
        {word}
        {runDay && <span className="muted"> · run {fmtDate(runDay, a.generatedFor.asOf)}</span>}
        {f.tier !== 'dependable' && <span className="muted"> · supporting</span>}
      </span>
    </button>
  );
}

export function MiniBand({ pts, band, lvl, runs }: { pts: { value: number; z: number }[]; band: number; lvl: (z: number) => string; runs: boolean }) {
  const W = 120, H = 40;
  const top = Math.max(band * 1.9, ...pts.map((p) => Math.abs(p.value) * 1.1));
  const n = pts.length;
  const x = (i: number) => 4 + (i / Math.max(1, n - 1)) * (W - 8);
  const y = (v: number) => H / 2 - (v / top) * (H / 2 - 4);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mband" aria-hidden="true">
      <rect x="0" y={y(band)} width={W} height={y(-band) - y(band)} rx="4" className="mb-band" />
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="mb-zero" />
      {!runs && <path d={path} className="mb-line" />}
      {pts.map((p, i) => {
        const l = lvl(p.z);
        const lastPt = i === n - 1;
        if (!lastPt && l === 'green' && !runs) return null;
        return <circle key={i} cx={x(i)} cy={y(p.value)} r={lastPt ? 4.5 : runs ? 3 : 2.5} fill={LEVEL_TONE[l]} className={lastPt ? 'mb-last' : ''} />;
      })}
    </svg>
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
  return (
    <section className="card week" aria-labelledby="week-h">
      <div className="card-head row-between">
        <h3 id="week-h">Your week</h3>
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
