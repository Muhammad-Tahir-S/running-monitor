// Today: the day at a glance (headline and three numbers), the markers as small charts, the week, the latest run.
import { useEffect, useState } from 'react';
import { load as loadKv, save as saveKv } from '../app/storage';
import { shownEvals } from './avail';
import type { Analysis, Session } from '../engine/types';
import type { Status } from '../engine/status';
import type { Plan, PlanResult } from '../engine/plan';
import { markerById } from '../engine/markers';
import { CLASS_NAME, GROUP_NAME, LEVEL_NAME, compactLabel, deviation, fmtDate, isoAdd, isoDiff, levelWord, lnToPct, isLn, plural, tidy, weekdayShort, dayOfMonth, clsVar, type Level } from './format';
import { Checks, Chip, ClassTag, Disclosure, Icon } from './kit';
import { KIND_SHORT, kindCls, planRows, statusChip, splitDetail, actualText, type PlanRow } from './plandays';
import type { Go } from './route';
import { LatestRunCard } from './performance';

export const shortLabel = (l: string) => l.replace(' (ln RMSSD)', '').replace(' (ln SDNN, Apple)', ' (Apple SDNN)');

/** Thresholds and the 3-night variation behind a flag, for the range strip and its alert value. */
export function flagScale(a: Analysis, marker: string) {
  const s = (a.config as { status: { amberZ: number; redZ: number; runAmberZ: number; runRedZ?: number } }).status;
  const run = markerById(marker).kind === 'run';
  const e = a.evaluation.find((x) => x.id === marker);
  const sd = run ? (a.easyRun as { noiseSd: number }).noiseSd : e?.sd3 ?? NaN;
  // an easy-run reading can raise amber at most (older analyses still had a red line for it)
  return { amber: run ? s.runAmberZ : s.amberZ, red: run ? (s.runRedZ ?? Infinity) : s.redZ, sd };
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
    <div className="today-grid ledger">
      <section className={`verdict ${st.recommendation.level}${stale ? ' stale' : ''}`} aria-labelledby="hero-head">
        <div className="verdict-top">
          <span className={`vmark ${st.recommendation.level}`}>
            <i aria-hidden="true" />
            {LEVEL_NAME[st.recommendation.level] ?? st.recommendation.level}
          </span>
        </div>
        <h2 id="hero-head">{headline(st, asOf, today)}</h2>
        {a.capabilities && a.capabilities.mode !== 'full' && (
          <p className="foot">{a.capabilities.notes.find((n) => n.id === a.capabilities!.mode)?.text}</p>
        )}
        {stale && (
          <div className="hero-stale">
            <span>This export is {age} days old.</span>
            <button className="btn secondary small" onClick={openUpdate}>
              Update data
            </button>
          </div>
        )}
        <ul className="reasons">
          {reasons(a, st).map((x) => (
            <li key={x.text} className={x.tone}>
              <Icon name={x.icon} size={16} />
              <span>{x.text}</span>
            </li>
          ))}
        </ul>
        {st.recommendation.confidence && <p className="foot">{st.recommendation.confidence}</p>}
        <Disclosure summary="Show the numbers" className="hero-more">
          <ul className="verbatim">
            {st.recommendation.reasons.map((t) => (
              <li key={t}>{t}</li>
            ))}
            {(st.recommendation.used ?? []).map((u) => (
              <li key={'z-' + u.marker}>
                {shortLabel(markerById(u.marker)?.label ?? u.marker)} z = {u.z.toFixed(1)}
              </li>
            ))}
          </ul>
        </Disclosure>
      </section>

      <Figures a={a} st={st} shown={shown} today={today} go={go} />
      <RatePrompt a={a} />

      <section className="card flush today-markers" aria-labelledby="mk-h">
        <div className="card-head row-between pad">
          <h3 id="mk-h">Markers</h3>
          <span className="foot">3-night mean vs your normal</span>
        </div>
        <div className="ltable" role="table" aria-label="Markers against your normal">
          <div className="lt-head num" role="row">
            <span role="columnheader">marker</span>
            <span role="columnheader">Δ normal</span>
            <span role="columnheader">14 days</span>
          </div>
          {[...dep, ...sup].map((f) => (
            <MarkerRow key={f.marker} a={a} f={f} onOpen={() => go({ section: 'recovery', sub: 'markers', id: f.marker })} />
          ))}
        </div>
        <div className="lt-foot">
          <span className="foot">
            <i className="mk-band" /> your normal · up = further off · supporting markers don't change the status
          </span>
          <button className="textbtn" onClick={() => go({ section: 'recovery', sub: 'markers' })}>
            All {shownEvals(a).length} markers <Icon name="chev" size={16} />
          </button>
        </div>
      </section>

      <Week a={a} rows={rows} plan={plan} today={today} go={go} openUpdate={openUpdate} />
      <div className="latest-wrap">
        <LatestRunCard a={a} go={go} />
      </div>

      <section className="card flush checks2" aria-label="Illness and volume">
        <Disclosure
          summary={
            <span className="check-cell">
              <span className="foot">Illness</span>
              <b className={st.illness.flag ? 'crit-text' : 'good-text'}>{st.illness.flag ? '▲ Possible' : '✓ Clear'}</b>
            </span>
          }
        >
          <p className="foot">{tidy(st.illness.detail, asOf)}. Flags wrist temperature up together with sleeping heart rate or breathing rate.</p>
        </Disclosure>
        <Disclosure
          summary={
            <span className="check-cell">
              <span className="foot">More volume</span>
              <b className={st.volumeGate.ok ? 'good-text' : ''}>{st.volumeGate.ok ? '✓ Absorbed' : 'Not yet'}</b>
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
    if (f.marker === 'easy_hr' && f.corroborated === false) {
      const fam = /earlier (.+?) runs/.exec(f.detail)?.[1] ?? 'earlier';
      out.push({ icon: 'eye', tone: 'muted', text: `Easy-run HR ${deviation(f.value, f.unit, def.decimals)} vs your ${fam} runs (noted, not acted on)` });
      continue;
    }
    out.push({ icon: 'alert', tone: f.level === 'red' ? 'crit' : 'warn', text: `${shortLabel(f.label)} ${deviation(f.value, f.unit, def.decimals)}, ${levelWord(f.level, def.dir, f.value).toLowerCase()}` });
  }
  const r = st.recovery;
  if (r.lastDemanding && r.daysUntil > 0) {
    const ld = r.lastDemanding;
    // the row easyDaysFor used: the band's row for the activity, else the band's row for the main activity (review M3)
    const g = ld.band ? (a.recoveryGaps.find((x) => x.key === `${ld.band}·${ld.group}`) ?? a.recoveryGaps.find((x) => x.key === `${ld.band}·${a.primaryGroup ?? 'run'}`)) : a.recoveryGaps.find((x) => x.cls === ld.cls);
    const what = ld.band ? `${ld.band === 'very-high' ? 'Very high' : ld.band[0].toUpperCase() + ld.band.slice(1)}-load ${(GROUP_NAME[ld.group ?? ''] ?? ld.group ?? '').toLowerCase()} day` : `${CLASS_NAME[ld.cls] ?? ld.cls} session`;
    const src = g?.source === 'your data' ? 'from your data' : g?.source === 'blend' ? 'your data blended with research' : 'research default';
    out.push({ icon: 'cal', tone: 'plain', text: `${what} ${fmtDate(ld.date, asOf)}: ${plural(r.easyDaysNeeded, 'easy day')} before the next (${src})` });
  }
  if (st.recommendation.level === 'none') out.push({ icon: 'eye', tone: 'muted', text: tidy(cap(st.recommendation.reasons[0] ?? ''), asOf) });
  for (const f of st.flags.filter((x) => x.tier !== 'dependable' && (x.level === 'amber' || x.level === 'red'))) {
    const def = markerById(f.marker);
    out.push({ icon: 'eye', tone: 'muted', text: `Watching ${shortLabel(f.label)} ${deviation(f.value, f.unit, def.decimals)} (supporting)` });
  }
  return out;
}

/** One short, descriptive line: what the data says, never what to do. */
function headline(st: Status, asOf: string, today: string): string {
  const off = st.flags.filter((f) => f.tier === 'dependable' && (f.level === 'amber' || f.level === 'red') && f.corroborated !== false);
  if (st.illness.flag) return 'Signs of possible illness';
  if (st.recommendation.level === 'red') return 'Your markers say you may not be ready';
  if (off.length) return `${off.length === 1 ? 'A dependable marker is' : 'Dependable markers are'} off your normal`;
  const r = st.recovery;
  if (r.lastDemanding && r.earliestHard && r.earliestHard > today) {
    const when = isoDiff(today, r.lastDemanding.date) === 0 ? "today's" : weekdayLong(r.lastDemanding.date) + "'s";
    const ld = r.lastDemanding;
    const sport: Record<string, string> = { run: 'run', cycle: 'ride', swim: 'swim', strength: 'strength session', walk: 'walk', cardio: 'session', intervals: 'session', sport: 'session', other: 'session' };
    return ld.band ? `Recovering from ${when} ${ld.band === 'very-high' ? 'very high' : ld.band}-load ${sport[ld.group ?? ''] ?? 'session'}` : `Recovering from ${when} ${(CLASS_NAME[ld.cls] ?? ld.cls).toLowerCase()} session`;
  }
  if (st.recommendation.level === 'none') return st.recommendation.text.startsWith('Building baseline') ? 'Building your baseline' : /overnight data( from a watch)?/.test(st.recommendation.text) && !st.recommendation.text.includes('nights of overnight') ? 'Readiness needs overnight data from a watch, ring or strap' : 'Not enough evidence for a readiness call';
  return 'Recovered, markers in your normal range';
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

const weekdayLong = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

interface Fig {
  label: string;
  value: string;
  unit?: string;
  fill: number;
  tone: string;
  note: string;
  onOpen?: () => void;
}

/** Three figures across the page: easy days, markers in your normal, last 7 days of load. Each has a rule bar under it. */
function Figures({ a, st, shown, today, go }: { a: Analysis; st: Status; shown: Flag[]; today: string; go: Go }) {
  const r = st.recovery;
  // counted from today, not from the last day of data
  const hardIn = r.earliestHard ? isoDiff(r.earliestHard, today) : null;
  const active = !!r.lastDemanding && hardIn !== null && hardIn > 0;
  const done = active ? Math.min(r.easyDaysNeeded, Math.max(0, isoDiff(today, r.lastDemanding!.date))) : r.easyDaysNeeded;
  const normal = shown.filter((f) => f.level === 'green').length;
  // only dependable markers decide the status; without one, a count of supporting markers would read as an all-clear
  const noCall = !shown.some((f) => f.tier === 'dependable');
  const load = (a.load ?? []).at(-1);
  const chronic = load ? (load.fitness !== undefined ? load.fitness * 7 : load.chronic ?? NaN) : NaN;
  const pct = load && chronic > 0 && load.fitness === undefined ? Math.round((load.acute / chronic - 1) * 100) : null;
  const todayLoad = (a.dayLoads ?? []).at(-1);
  const figs: Fig[] = [
    {
      label: active ? 'Easy day today' : 'Easy days',
      value: active ? `${done}/${r.easyDaysNeeded}` : '✓',
      fill: r.easyDaysNeeded ? done / r.easyDaysNeeded : 1,
      tone: active ? 'var(--warn)' : 'var(--good)',
      note: active && hardIn !== null ? `hard OK ${hardIn === 1 ? 'tomorrow' : fmtDate(r.earliestHard!, today)}` : st.recommendation.level === 'none' ? 'by research defaults' : 'recovered',
    },
    {
      label: 'Markers',
      value: noCall ? '—' : `${normal}/${shown.length}`,
      fill: noCall ? 0 : shown.length ? normal / shown.length : 0,
      tone: normal === shown.length ? 'var(--good)' : 'var(--warn)',
      note: noCall ? 'none dependable yet' : 'in your normal',
      onOpen: () => go({ section: 'recovery', sub: 'markers' }),
    },
  ];
  if (load && load.fitness !== undefined) {
    // the plain 7-day total, and today's load against your own training days (no ratio is used for decisions)
    const band = todayLoad ? (todayLoad.band === 'unknown' ? todayLoad.labelBand : todayLoad.band) : undefined;
    const bandWord: Record<string, string> = { rest: 'rest day', low: 'low for you', mid: 'mid for you', high: 'high for you', 'very-high': 'very high for you' };
    figs.push({
      label: 'Load, 7 days',
      value: String(Math.round(load.acute)),
      fill: chronic > 0 ? Math.min(1, load.acute / (chronic * 2)) : 0,
      tone: 'var(--text)',
      note: band && todayLoad ? `today: ${bandWord[band] ?? band}${todayLoad.band !== 'unknown' && todayLoad.countedLoad > 0 && Number.isFinite(todayLoad.pct) ? ` (P${Math.round(todayLoad.pct * 100)} of your last 90 days)` : ''}` : `${Math.round(chronic)} a usual week`,
      onOpen: () => go({ section: 'recovery', sub: 'trends' }),
    });
  } else if (pct !== null && load)
    figs.push({
      label: 'Load, 7 days',
      value: `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}`,
      unit: '%',
      fill: Math.min(1, load.acute / (chronic * 2)),
      tone: 'var(--text)',
      note: `${Math.round(load.acute)} vs ${Math.round(chronic)} usual`,
      onOpen: () => go({ section: 'recovery', sub: 'trends' }),
    });
  return (
    <section className="figs" aria-label="Today in figures">
      {figs.map((f) => {
        const body = (
          <>
            <span className="fig-label">{f.label}</span>
            <b className="fig-value num">
              {f.value}
              {f.unit && <small>{f.unit}</small>}
            </b>
            <span className="fig-bar" aria-hidden="true">
              <i style={{ width: `${Math.round(f.fill * 100)}%`, background: f.tone }} />
            </span>
            <span className="fig-note">{f.note}</span>
          </>
        );
        return f.onOpen ? (
          <button key={f.label} className="fig" onClick={f.onOpen}>
            {body}
          </button>
        ) : (
          <div key={f.label} className="fig">
            {body}
          </div>
        );
      })}
    </section>
  );
}

/** One marker as a ledger row: name and state, the change vs your normal, and 14 days against the normal band. */
function MarkerRow({ a, f, onOpen }: { a: Analysis; f: Flag; onOpen: () => void }) {
  const def = markerById(f.marker);
  const sc = flagScale(a, f.marker);
  const na = f.level === 'na' || !Number.isFinite(f.value);
  const pts = (f.recent ?? []).filter((p) => Number.isFinite(p.value));
  const lvl = (z: number) => (z >= sc.red ? 'red' : z >= sc.amber ? 'amber' : 'green');
  const band = sc.amber * sc.sd;
  const word = na ? 'no recent data' : levelWord(f.level as Level, def.dir, f.value).toLowerCase();
  const runDay = def.kind === 'run' ? f.recent?.[f.recent.length - 1]?.day : undefined;
  const value = na ? '—' : isLn(f.unit) ? `${lnToPct(f.value) >= 0 ? '+' : '−'}${Math.abs(lnToPct(f.value)).toFixed(0)}%` : deviation(f.value, f.unit, def.decimals);
  return (
    <button className={`lt-row ${f.level}${f.tier === 'dependable' ? '' : ' sup'}`} role="row" onClick={onOpen} aria-label={`${f.label}: ${na ? 'no recent data' : value + ', ' + word}`}>
      <span className="lt-name" role="cell">
        <b>{compactLabel(f.label)}</b>
        <span className="foot">
          <span className={`lt-state ${f.level}`}>{na ? '—' : f.level === 'green' ? '✓' : '▲'} {word}</span>
          {runDay && ` · run ${fmtDate(runDay, a.generatedFor.asOf)}`}
          {f.tier !== 'dependable' && ' · supporting'}
        </span>
      </span>
      <span className="lt-val num" role="cell">
        {value}
      </span>
      <span className="lt-chart" role="cell">
        {pts.length >= 2 && Number.isFinite(band) && band > 0 ? <MiniBand pts={pts} band={band} lvl={lvl} runs={def.kind === 'run'} /> : null}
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
      <rect x="0" y={y(band)} width={W} height={y(-band) - y(band)} className="mb-band" />
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="mb-zero" />
      {!runs && <path d={path} className="mb-line" />}
      {pts.map((p, i) => {
        const l = lvl(p.z);
        const last = i === n - 1;
        if (!last && l === 'green' && !runs) return null;
        const s = last ? 6 : runs ? 4 : 3.6;
        return <rect key={i} x={x(i) - s / 2} y={y(p.value) - s / 2} width={s} height={s} fill={LEVEL_TONE[l]} className={last ? 'mb-last' : ''} />;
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
          {inBand(sel) && <Chip tone="warn">Recovery day</Chip>}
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

/** Asks for effort ratings when recent sessions lack them (unrated strength counts as effort 5). Dismissed per export. */
function RatePrompt({ a }: { a: Analysis }) {
  const key = `rate-prompt:${a.inputFingerprint}`;
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    let alive = true;
    loadKv<boolean>(key).then((v) => alive && setHidden(!!v));
    return () => {
      alive = false;
    };
  }, [key]);
  if (!a.dayLoads) return null;
  const last = isoAdd(a.generatedFor.asOf, -13);
  const recent = a.sessions.filter((s) => s.date >= last && s.cls !== 'other' && s.group !== 'recovery');
  const unrated = recent.filter((s) => !Number.isFinite(s.effort));
  const strength = unrated.some((s) => s.group === 'strength');
  if (hidden || (unrated.length < 3 && !strength)) return null;
  return (
    <div className="callout neutral rate-prompt">
      <Icon name="info" size={18} />
      <span>Rate your workouts (1–10) in the Workout app after you finish, or in Fitness › Workouts. Unrated strength sessions are counted as effort 5.</span>
      <button
        className="textbtn"
        onClick={() => {
          setHidden(true);
          saveKv(key, true);
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
