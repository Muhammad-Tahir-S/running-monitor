// Data: updating, account, appearance, export, what was in the export, how it works, glossary, reproducibility.
import { ProfileCard } from './profile';
import { useEffect, useState } from 'react';
import type { Analysis } from '../engine/types';
import { MARKERS } from '../engine/markers';
import { renderReport } from '../engine/report';
import { fixed, fmtDate, fmtMonth, fmtSpan, plural, tidy } from './format';
import { CopyBtn, Disclosure, Icon, InfoTip, Segmented, download, framed } from './kit';

export type Theme = 'system' | 'light' | 'dark';
export function useTheme(): [Theme, (t: Theme) => void] {
  const read = (): Theme => {
    try {
      const v = localStorage.getItem('theme');
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch {
      return 'system';
    }
  };
  const [t, setT] = useState<Theme>(read);
  useEffect(() => {
    const el = document.documentElement;
    if (t === 'system') el.removeAttribute('data-theme');
    else el.setAttribute('data-theme', t);
    try {
      if (t === 'system') localStorage.removeItem('theme');
      else localStorage.setItem('theme', t);
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
  }, [t]);
  return [t, setT];
}

export function YourData(props: {
  a: Analysis;
  source: string;
  today: string;
  account: { kind: 'cloud'; email: string; onSignOut: () => void } | { kind: 'local'; onSignIn?: () => void };
  openUpdate: () => void;
}) {
  const { a } = props;
  const [theme, setTheme] = useTheme();
  const au = a.audit as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const totals = Object.entries(au.recordTotals as Record<string, number>).sort((x, y) => y[1] - x[1]);
  const asOf = a.generatedFor.asOf;
  // round 6 nit: the "Workout HR" row already says when per-second heart rate starts
  const notes = a.conclusions.filter((c) => c.id === 'dupes');
  return (
    <div className="stack settings">
      <section className="card flush">
        <div className="srow">
          <span className="srow-main">
            <b>Data to {fmtDate(asOf, props.today)}</b>
            <span className="foot">{props.source ? `From ${props.source}` : 'Saved on this device'}</span>
          </span>
          <button className="btn primary small" onClick={props.openUpdate}>
            <Icon name="upload" size={18} /> Update data
          </button>
        </div>
      </section>

      {a.capabilities && (
        <>
          <h3 className="section-h">What your data supports</h3>
          <section className="card">
            <ul className="foot list supports">
              {(
                [
                  ['Readiness from overnight markers', a.capabilities.mode !== 'no-watch' && a.capabilities.mode !== 'new-user'],
                  ['Time in heart-rate zones (per-second heart rate)', a.capabilities.denseHr],
                  ['Effort ratings', a.capabilities.ratings !== 'none'],
                  ['Run structure and easy pace (GPS or speed)', a.capabilities.gps || a.capabilities.speed],
                  ['Power', a.capabilities.power],
                  ['Menstrual-cycle context', a.capabilities.menstrual],
                ] as [string, boolean][]
              ).map(([t, ok]) => (
                <li key={t}>
                  {ok ? '✓' : '—'} {t}
                </li>
              ))}
            </ul>
            {a.capabilities.notes.map((n) => (
              <p key={n.id} className="foot">
                {n.text}
              </p>
            ))}
          </section>
        </>
      )}

      <h3 className="section-h">Profile and zones</h3>
      <ProfileCard a={a} today={props.today} />

      <h3 className="section-h">Account</h3>
      <section className="card flush">
        {props.account.kind === 'cloud' ? (
          <div className="srow">
            <span className="srow-main">
              <span>Signed in as</span>
              <span className="foot">{props.account.email}</span>
            </span>
            <button className="btn secondary small" onClick={props.account.onSignOut}>
              Sign out
            </button>
          </div>
        ) : (
          <div className="srow">
            <span className="srow-main">
              <span>Results are kept on this device only</span>
              {props.account.onSignIn && <span className="foot">Sign in to sync them across your devices.</span>}
            </span>
            {props.account.onSignIn && (
              <button className="btn secondary small" onClick={props.account.onSignIn}>
                Sync across devices
              </button>
            )}
          </div>
        )}
      </section>

      <h3 className="section-h">Appearance</h3>
      <section className="card">
        <Segmented
          label="Appearance"
          value={theme}
          onChange={setTheme}
          items={[
            { id: 'system', label: 'System' },
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark' },
          ]}
        />
      </section>

      <h3 className="section-h">Export</h3>
      <section className="card">
        <div className="btnrow">
          {framed ? (
            <>
              <CopyBtn label="Copy report (Markdown)" text={() => renderReport(a)} />
              <CopyBtn label="Copy analysis.json" text={() => JSON.stringify(a)} />
            </>
          ) : (
            <>
              <button className="btn secondary" onClick={() => download(`recovery-report-${asOf}.md`, renderReport(a), 'text/markdown')}>
                Download report (Markdown)
              </button>
              <button className="btn secondary" onClick={() => download(`recovery-analysis-${asOf}.json`, JSON.stringify(a), 'application/json')}>
                Download analysis.json
              </button>
            </>
          )}
        </div>
        <p className="foot">The analysis file can be loaded back here or on another device instead of the full export.</p>
      </section>

      <h3 className="section-h">Your export</h3>
      <section className="card">
        <div className="kpis">
          <div>
            <span>Analysis span</span>
            <b className="num">{au.span.days}</b>
            <em>days, {fmtSpan(au.span.first, au.span.last)}</em>
          </div>
          <div>
            <span>Sessions</span>
            <b className="num">{au.sessions.total}</b>
            <em>{au.sessions.running} runs</em>
          </div>
          <div>
            <span>Nights</span>
            <b className="num">{au.nights.total}</b>
            <em>{au.nights.withSleepingHr} with sleeping HR</em>
          </div>
        </div>
        {/* key–value rows instead of sentences (round 5) */}
        <dl className="kvl">
          <dt>Exported</dt>
          <dd>{fmtDate(String(au.exportDate).slice(0, 10), asOf)} · {fixed(au.xmlMB, 0)} MB</dd>
          <dt>Time zone</dt>
          <dd>{au.homeTimezone}</dd>
          <dt>Workouts</dt>
          <dd>
            {[String(au.workouts.total), au.workouts.duplicatesRemoved > 0 && `${au.workouts.duplicatesRemoved} duplicates removed`, au.routes.parsed > 0 && `${au.routes.parsed} routes`].filter(Boolean).join(' · ')}
          </dd>
          <dt>Workout HR</dt>
          <dd>per second from {fmtMonth(au.denseHrSince + '-01', true)}</dd>
          {(au.sessions.beforeSpan > 0 || au.excludedDays > 0) && (
            <>
              <dt>Left out</dt>
              <dd>
                {/* round 6 nit: zeros hidden */}
                {[au.sessions.beforeSpan > 0 && `${plural(au.sessions.beforeSpan, 'session')} before the first night`, au.excludedDays > 0 && `${plural(au.excludedDays, 'day')} (${[au.travelDays.length && `travel ${au.travelDays.length}`, au.illnessNights.length && `illness ${au.illnessNights.length}`].filter(Boolean).join(', ')})`].filter(Boolean).join(' · ').replace(' ()', '')}
              </dd>
            </>
          )}
          {a.walkingHr && (
            <>
              <dt>Walking HR</dt>
              <dd>
                {a.walkingHr.source === 'samples' ? 'your walking minutes' : "Apple's daily average"} · {plural(a.walkingHr.sampleDays, 'day')}
                <InfoTip title="Walking HR">
                  {a.walkingHr.backgroundMinutes !== undefined && `${a.walkingHr.backgroundMinutes} min outside workouts and ${a.walkingHr.workoutMinutes} in walks used; `}
                  {`${a.walkingHr.excludedMinutes} min within ${a.walkingHr.excludeH} h after a session left out`}
                  {a.walkingHr.postSessionDays ? `; ${plural(a.walkingHr.postSessionDays, 'day')} read 7+ h after a session` : ''}
                  {a.walkingHr.cadenceSlope !== undefined && `. Each minute is moved to ${a.walkingHr.refSpm} steps per minute (your slope ${fixed(a.walkingHr.cadenceSlope, 2)} bpm per step/min) and to your whole-day level for its time of day.`}
                </InfoTip>
              </dd>
            </>
          )}
          {a.cadenceSplit && (
            <>
              <dt>Walk/run cadence</dt>
              <dd>
                {Math.round(a.cadenceSplit.value)} spm {a.cadenceSplit.source === 'yours' ? '(yours)' : '(default)'}
                <InfoTip title="Walk/run cadence">Each run uses the split learned from the runs before it; the first runs use their own cadence.</InfoTip>
              </dd>
            </>
          )}
        </dl>
        {notes.length > 0 && (
          <ul className="foot list">
            {notes.map((c) => (
              <li key={c.id}>{tidy(c.text, asOf)}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="card flush">
        <Disclosure summary={`Possible illness nights (${au.illnessNights.length})`}>
          <ul className="foot list">
            {(au.illnessNights as string[]).map((s) => (
              <li key={s}>{tidy(s.replace(/\b[a-z]+_[a-z_]+\b/g, (id) => MARKERS.find((m) => m.id === id)?.label.toLowerCase() ?? id), asOf)}</li>
            ))}
          </ul>
        </Disclosure>
        <Disclosure summary="Sources">
          <ul className="foot list">
            {(au.sources as { name: string; isWatch: boolean }[]).map((s) => (
              <li key={s.name}>
                {s.name} {s.isWatch ? '(watch)' : ''}
              </li>
            ))}
          </ul>
        </Disclosure>
        <Disclosure summary="Record counts by type">
          <table className="data">
            <tbody>
              {totals.map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="num">{v.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Disclosure>
      </section>

      <h3 className="section-h">Reproducibility</h3>
      <section className="card">
        <p className="foot">
          Engine {a.engineVersion} · settings {a.configHash} · export {a.inputFingerprint}. Same export + same engine = same result; your device's date never changes it.
        </p>
      </section>
    </div>
  );
}

const GLOSSARY: [string, string][] = [
  ['Your usual (baseline)', 'The mean of your previous 14 days, leaving out the two nights after each demanding session (28 days if data is sparse).'],
  ['Usual variation', 'How much a marker moves on clean days, as a standard deviation. "× usual variation" compares a change with that.'],
  ['Normal range', '± half the usual variation (the smallest worthwhile change). Changes inside it are treated as nothing.'],
  ['Alert line', '1.2 × the usual 3-night variation for Caution, 2 × for Back off. Easy-run heart rate can only raise Caution, and only when an overnight marker agrees.'],
  ['Dependable', 'Rises with your load across all your data, and after high-load days in both the earlier and later half of your data. Only these change the advice.'],
  ['Supporting', 'Responds to load across your data, but not in both halves. Shown as "Watch".'],
  ['Too noisy', 'No response clearly larger than its usual variation. Ignored.'],
  ['Unvalidated', 'Too little coverage, or fewer than 8 high-load days in one half of your data. Can raise Caution, never more.'],
  ['Load band', "Your day's load against your own training days of the last 90 days: low, mid, high (top third) or very high (top tenth)."],
  ['Hard, long, hard + long, easy', 'The session classes. See Performance › Log › How sessions are classified.'],
  ['Recovery days', 'The easy days after a high-load day, before the next hard one.'],
  ['Easy-run heart rate at matched speed', 'Heart rate on an easy run against your earlier runs of the same kind (steady, or the same run–walk pattern) at that speed and temperature.'],
  ['HRV', 'Beat-to-beat variation (RMSSD), analysed on a log scale. Changes are shown as a percentage: exp(change) − 1.'],
  ['Load', 'Endurance: TRIMP, minutes weighted by how high heart rate sits between resting and max (with the coefficients for your sex). Strength: effort × minutes converted to the same scale.'],
  ['95% range', 'The range the true average likely lies in. If it does not cross zero, the change is treated as real.'],
  ['Load response (regression)', 'The marker against your load of the previous two days, using all days at once, so overlapping sessions are separated.'],
  ['Clean day', 'No high-load day in the 3 days before, and not a travel or possible-illness day.'],
  ['Volume check', 'Both of the last 2 full weeks inside the normal range for every dependable overnight marker.'],
];

export function HowItWorks({ a }: { a: Analysis }) {
  const c = a.config as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const e = c.evaluation, st = c.status;
  const steps: [string, string, JSX.Element][] = [
    ['read', 'Read', <>The export is streamed in your browser. Kept: heart rate, HRV, sleep stages, breathing rate, wrist temperature, blood oxygen, resting and walking heart rate, the watch's step counts (cadence, and walking minutes for walking heart rate), workouts and running GPS routes.</>],
    ['clean', 'Clean', <>Duplicate workouts from other apps are dropped when they overlap a watch workout by half or more. Days away from your home time zone (plus {c.exclusions.travelPadDays} days) and possible-illness nights (wrist temperature +{c.exclusions.illnessTempC} °C with another marker up, plus {c.exclusions.illnessPadDays} days) are left out of baselines.</>],
    ['sessions', 'Sessions', c.anchors
      ? <>Workouts less than {c.sessions.mergeGapMin} min apart are one session. Each session is judged against your anchors of that month (Data › Your data › Profile and zones): max heart rate = the {c.anchors.hrMaxRank === 2 ? 'second' : String(c.anchors.hrMaxRank)}-highest validated peak of the last {Math.round(c.anchors.hrMaxDays / 365)} years, checked against {c.anchors.tanakaA} − {c.anchors.tanakaB} × age; resting = Apple's resting heart rate over {c.anchors.restDays} days; threshold heart rate (LTHR) from your hardest 20–60 minute efforts of the last {c.anchors.thresholdDays} days ({c.anchors.thresholdFallbackDays} if none), else {Math.round(c.anchors.lthrFallbackFrac * 100)}% of max; easy ceiling = {Math.round(c.anchors.easyCeilFrac * 100)}% of LTHR. Hard: {c.classify.hardAtLtMin}+ min at or above LTHR (or {Math.round(c.zones.speedHardFrac * 100)}% of critical speed), or {c.classify.hardNearLtMin}+ min at {Math.round(c.classify.hardNearLtFrac * 100)}% of LTHR, or effort {c.classify.effortHard}+ unless heart rate stayed easy (fewer than {c.classify.effortContradictMin} min above the easy ceiling: "hard by your rating"). Usual length = median of the previous {c.classify.typicalWindowDays} days. Shown in Performance › Log.</>
      : <>Workouts less than {c.sessions.mergeGapMin} min apart are one session. Max heart rate = your {c.refs.hrMaxRank === 2 ? 'second' : String(c.refs.hrMaxRank)}-highest session peak. Fast = the {Math.round(c.refs.fastSpeedQuantile * 100)}th percentile of your moving GPS speed. Usual run = median of your runs in the previous {c.refs.typicalWindowDays} days. Shown in Performance › Log.</>],
    ['nights', 'Nights', <>Watch sleep records within {c.nights.sessionGapMin} min are one night (at least {c.nights.minAsleepH} h asleep). Sleeping heart rate uses only samples inside asleep intervals (at least {c.nights.minHrSamples}). HRV RMSSD is rebuilt from the beat times inside Apple's HRV readings.</>],
    ['baseline', 'Your usual and its variation', c.recency
      ? <>Your usual = an average of the previous {c.recency.baselineLookbackDays} nights with weights halving every {c.recency.baselineHalfLifeDays} days (at least {c.recency.baselineMinNights} nights), leaving out nights 1–2 after high-load days. Usual variation = SD of the difference on clean nights (no high-load day in the previous {c.recency.noiseCleanAfterHighDays}) over the last {c.recency.noiseWindowDays} days (at least {c.recency.noiseMinCleanNights}, else all history); the normal range is ± half of that.</>
      : <>Each value is compared with the median of the previous {e.baselineDays} clean days (extended to {e.baselineExtendDays} if fewer than {e.baselineMinValues} values). Clean = at least {e.noiseCleanDays} days after any demanding session and not excluded. Usual variation = SD of deviations on clean days; the normal range is ± half of that.</>],
    ['curves', 'Response curves', c.recency
      ? <>For days in each load band (your day's load as a percentile of your own last {c.load.bandDays} days): the change on days {e.kMin} to {e.kMax}, averaged, with 95% ranges from {e.bootstrapReps} bootstrap resamples (fixed seed {e.seed}). Shown in Recovery › Markers.</>
      : <>For each hard, hard + long, long and easy session: the change on days {e.kMin} to {e.kMax}, averaged across sessions, with 95% ranges from {e.bootstrapReps} bootstrap resamples (fixed seed {e.seed}). Shown in Recovery › Markers.</>],
    ['regression', 'Load response', c.recency
      ? <>All days at once: the marker regressed on your load of the previous two nights' days (in units of your own high-load cut), with {e.dlBlockDays}-day blocks for slow drift and Newey-West errors (lag {e.dlHacLag}). The reported response weights recent days more, halving every {c.recency.responseHalfLifeDays} days ({c.recency.responseFastHalfLifeDays} when the change check shows your response has changed), and starts again after a new watch or a gap of more than {c.recency.reset.gapDays} days.</>
      : <>All days at once: change regressed on indicators for each session type at lags 0–4, plus {e.dlBlockDays}-day blocks for slow drift, with Newey-West errors (lag {e.dlHacLag}). Overlapping sessions are separated here.</>],
    ['tiers', 'Tiers', c.qualify
      ? <>Dependable: across all your data the marker rises with load in the expected direction (95% range excluding zero), and in both the earlier and later half of your data it is at least {c.qualify.minStdEffect} × its usual variation higher after high-load days than after low or rest days. Supporting: all history holds but one half falls short. Not usable: it went the wrong way in one half. Unvalidated: under {Math.round(e.tierMinCoverage * 100)}% coverage or fewer than {c.qualify.minHighPerHalf} high-load days in a half; it can raise Caution at most. Otherwise too noisy.</>
      : <>Not enough data: under {Math.round(e.tierMinCoverage * 100)}% coverage or under {e.tierMinSessions} hard sessions. Dependable: expected direction after hard sessions, 95% range excluding zero, at least {e.dependableMinStdEffect} × usual variation in both methods. Supporting: at least {e.supportingMinStdEffect} × in one method, or a no-direction marker that moves in both. Otherwise too noisy.</>],
    ['easyrun', 'Easy-run heart rate', c.easyRun.refDays !== undefined
      ? <>Like for like. A steady easy run gives its heart rate from minute {c.easyRun.skipMin} on; a run–walk gives the heart rate of its run bouts (the first left out), and each run–walk pattern (4:1, 9:1…) is its own kind. Each run is compared only with your earlier runs of the same kind from the last {c.easyRun.refDays} days ({c.easyRun.refFallbackDays} if there are fewer than {c.easyRun.minRef}) that were at least {c.easyRun.refMinDaysAfter} days after a demanding session, at the same speed and temperature. The speed slope is kept within its {Math.round(c.easyRun.slopeCi * 100)}% range over the last year (else {c.easyRun.betaPrior[0]}–{c.easyRun.betaPrior[1]} bpm per km/h). No calendar trend: the window absorbs fitness changes. The reading is how far the run sits above its peers, divided by their spread (at least {c.easyRun.minNoise} bpm).</>
      : <>{c.easyRun.windowMin}-minute windows of easy runs; a regression of heart rate on speed, minutes into the run, first window, temperature, humidity and a trend, fitted on runs {c.easyRun.cleanAfterDays}+ days after a demanding session. Each later run is scored by how far its heart rate sits above the model.</>],
    ...(c.structure ? [['structure', 'Run structure', <>Each run is split into bouts at your own walk/run speed (the low point between your walking and running speeds over the last {c.structure.split.windowDays} days; {c.structure.split.fallbackKmh} km/h if there is no clear low point). Below {c.structure.split.stopKmh} km/h you are stopped, which is neither walking nor running. The watch's interval steps are used first when they show a pattern. At least {c.structure.minWorkBouts} regular work bouts with recoveries make a run–walk (easy work bouts, named by its run:walk minutes to the nearest {c.structure.roundMin}) or intervals (hard work bouts). Otherwise the run is progressive (more than {c.structure.progressivePct}% faster or slower from the first third to the last), steady (30-second speeds vary by at most {Math.round(c.structure.steadyCv * 100)}%) or variable. Runs are only compared with runs of the same kind.</>] as [string, string, JSX.Element]] : []),
    ['recovery', 'Recovery days', c.recency
      ? <>Per load band and activity: the last night a dependable marker stays out of its normal range after such days, recent events counting more, blended with the research default (weight {c.recency.shrinkPriorN}; mid {c.recovery.defaultEasyDays.mid}, high {c.recovery.defaultEasyDays.high}, very high {c.recovery.defaultEasyDays['very-high']}; strength {c.recovery.strengthEasyDays.high}). Shown in Recovery › Easy days.</>
      : <>The last night on which any dependable marker is still out of its normal range after that kind of session. Shown in Recovery › Easy days.</>],
    ['today', 'Today', st.runCorroborateZ !== undefined
      ? <>Mean of the last {st.windowNights} nights vs your usual, divided by the SD of 3-night means. Decision order, first match wins: illness → Back off when two dependable overnight markers are at {st.redZ} or more, or one is there two days running → Caution inside the recovery days, or when one dependable overnight marker is at {st.amberZ} or more, or when your easy-run reading is at {st.runAmberZ} or more and an overnight marker agrees (at least {st.runCorroborateZ}) → no call when no dependable marker has a recent reading → Clear. One run can raise Caution at most, never Back off; on its own it is noted, not acted on. "Today" is the last day in the export, never the device clock.</>
      : <>Mean of the last {st.windowNights} nights vs your usual, divided by the SD of 3-night means: Caution at {st.amberZ}, Back off at {st.redZ} (easy runs: {st.runAmberZ} and {st.runRedZ}). Decision order: illness → any Back off → inside the recovery days → two Cautions → one Caution → Clear. "Today" is the last day in the export, never the device clock.</>],
    ['volume', 'Volume check', <>In each of the last two complete weeks, every dependable overnight marker's weekly mean must sit within its normal range.</>],
  ];
  return (
    <div className="stack">
      <section className="card method">
        <div className="card-head">
          <h3>How every number is made</h3>
          <p className="sub">The same export and the same engine version always give the same result. The only randomness is bootstrap resampling, and it uses a fixed seed.</p>
        </div>
        <nav className="toc" aria-label="Steps">
          {steps.map(([id, t]) => (
            <a key={id} href={`#data/method`} onClick={(ev) => {
              ev.preventDefault();
              document.getElementById(`step-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}>
              {t}
            </a>
          ))}
        </nav>
        <ol className="steps">
          {steps.map(([id, t, body]) => (
            <li key={id} id={`step-${id}`}>
              <b>{t}.</b> {body}
            </li>
          ))}
        </ol>
      </section>
      <section className="card">
        <div className="card-head">
          <h3>Glossary</h3>
        </div>
        <dl className="glossary">
          {GLOSSARY.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="card flush">
        <Disclosure summary="All marker definitions">
          <ul className="foot list">
            {MARKERS.map((m) => (
              <li key={m.id}>
                <b>{m.label}</b> ({m.unit}, expected after hard sessions: {m.dir > 0 ? 'up' : m.dir < 0 ? 'down' : 'no direction'}): {m.what} <span className="muted">{m.research}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
        <Disclosure summary={`Full settings (${a.configHash})`}>
          <pre className="code">{JSON.stringify(a.config, null, 2)}</pre>
        </Disclosure>
      </section>
    </div>
  );
}
