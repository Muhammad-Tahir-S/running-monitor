// Insights: which markers respond (Markers), how long recovery takes (Recovery), and the long view (Trends).
import { effectiveBand } from '../engine/load';
import { useEffect, useMemo, useState } from 'react';
import { hasRuns, shownEvals } from './avail';
import type { Analysis, MarkerEval, Trajectory } from '../engine/types';
import type { Status } from '../engine/status';
import { markerById } from '../engine/markers';
import { CLASS_NAME, GROUP_NAME, clsVar, familyName, compactLabel, dayFromIso, fixed, fmtDate, fmtMonth, isLn, isoFromDay, lnToPct, percent, plural, signed, tidy, deviation, levelWord, type Level } from './format';
import { Chip, ClassTag, Disclosure, FilterChips, Icon, TierTag, useMedia } from './kit';
import { Bars, Forest, ResponseChart, TimeChart } from './charts';
import { MiniBand, flagScale, shortLabel } from './today';
import type { Go } from './route';

const TIER_ORDER = ['dependable', 'supporting', 'too-noisy', 'insufficient'];
const TIER_GROUP: Record<string, string> = {
  dependable: 'Dependable: these set your advice',
  supporting: "Supporting: shown as 'Watch'",
  'too-noisy': 'Too noisy or not usable for you: ignored',
  insufficient: 'Not enough data',
};

const hardResp = (m: MarkerEval) => (markerById(m.id).kind === 'run' ? m.hardK2 : m.hardK1);

function whenWord(kind: string) {
  return kind === 'run' ? '2 days after hard sessions' : kind === 'daily' ? 'the day after hard sessions' : 'the night after hard sessions';
}
function backWord(s?: string) {
  if (!s) return '';
  if (s === 'never outside normal range') return 'stays in its normal range';
  if (s.startsWith('not back')) return s;
  return `back to normal by ${s}`;
}
function fmtVal(v: number, unit: string, d: number) {
  return isLn(unit) ? `${signed(lnToPct(v), 0)}%` : `${signed(v, d)} ${unit}`;
}

/** One plain line per marker, from stored fields only. */
function plainLine(m: MarkerEval): string {
  const def = markerById(m.id);
  const r = hardResp(m);
  if (!r || !Number.isFinite(r.mean)) return 'Not enough hard sessions with data to measure yet';
  const clear = !(r.lo <= 0 && r.hi >= 0);
  if (!clear && m.tier === 'supporting' && m.reasons[0]) return tidy(m.reasons[0]);
  if (!clear) return `No clear change ${whenWord(def.kind)}`;
  const back = backWord(m.timeToBaseline?.hard);
  return `${fmtVal(r.mean, m.unit, def.decimals)} ${whenWord(def.kind)}${back ? ' · ' + back : ''}`;
}

function sortedEvals(a: Analysis) {
  return [...shownEvals(a)].sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier) || y.bestStdEffect - x.bestStdEffect);
}

/* ───────────────────────── Markers ───────────────────────── */
export function Markers({ a, id, go }: { a: Analysis; id?: string; go: Go }) {
  const wide = useMedia('(min-width: 1024px)');
  const evals = useMemo(() => sortedEvals(a), [a]);
  const sel = evals.find((e) => e.id === id);
  useEffect(() => {
    if (id && !wide) window.scrollTo({ top: 0 });
  }, [id, wide]);
  if (sel && !wide) return <MarkerDetail a={a} e={sel} onBack={() => go({ section: 'recovery', sub: 'markers' })} />;
  const shown = sel ?? (wide ? evals[0] : undefined);
  return (
    <div className={wide ? 'twopane' : 'stack'}>
      <div className="stack">
        <KeyFindings a={a} evals={evals} go={go} />
        <section className="card">
          <div className="card-head">
            <h3>{a.dayLoads ? 'How much each marker moves after a high-load day' : 'How much each marker moves after a hard session'}</h3>
            <p className="sub">{a.dayLoads ? 'The night after a high-load day, relative to its usual night-to-night variation. Dependable also needs the response to hold in both halves of your data. Open a marker for the evidence.' : 'Relative to its usual night-to-night variation. Tiers also need a second method to agree. Open a marker for the evidence.'}</p>
          </div>
          <Forest
            rows={evals
              .map((m) => {
                const r = hardResp(m);
                const dir = m.dir || Math.sign(r?.mean ?? 0) || 1;
                if (!r || !m.noiseSd || !Number.isFinite(r.mean)) return null;
                const v = (r.mean * dir) / m.noiseSd;
                const lo = ((dir > 0 ? r.lo : r.hi) * dir) / m.noiseSd;
                const hi = ((dir > 0 ? r.hi : r.lo) * dir) / m.noiseSd;
                return { id: m.id, label: compactLabel(m.label), v, lo, hi, filled: m.tier === 'dependable' };
              })
              .filter((x): x is NonNullable<typeof x> => !!x)}
            guide={(a.config as { qualify?: { minStdEffect: number }; evaluation: { dependableMinStdEffect?: number } }).qualify?.minStdEffect ?? (a.config as { evaluation: { dependableMinStdEffect?: number } }).evaluation.dependableMinStdEffect ?? 0.15}
            onPick={(mid) => go({ section: 'recovery', sub: 'markers', id: mid })}
          />
          <p className="foot">Dots: average change in the expected direction, in units of usual variation (filled = dependable). Lines: 95% range.</p>
        </section>
        <section className="card flush">
          {TIER_ORDER.map((t) => {
            const list = evals.filter((e) => e.tier === t);
            if (!list.length) return null;
            const rows = (
              <ul className="rows">
                {list.map((m) => (
                  <li key={m.id}>
                    <button className={`row${shown?.id === m.id && wide ? ' sel' : ''}`} onClick={() => go({ section: 'recovery', sub: 'markers', id: m.id })} aria-current={shown?.id === m.id && wide ? 'true' : undefined}>
                      <span className="row-main">
                        <span className="row-title">{shortLabel(m.label)}</span>
                        <span className="row-sub">{plainLine(m)}</span>
                      </span>
                      <Icon name="chev" size={16} className="muted" />
                    </button>
                  </li>
                ))}
              </ul>
            );
            return (
              <div key={t} className="group">
                {t === 'too-noisy' ? (
                  <Disclosure
                    summary={
                      <span className="group-label inline">
                        {TIER_GROUP[t]} <span className="muted">· Show {plural(list.length, 'marker')}</span>
                      </span>
                    }
                  >
                    {rows}
                  </Disclosure>
                ) : (
                  <>
                    <div className="group-label">
                      <TierTag tier={t} /> <span>{TIER_GROUP[t].split(': ')[1]}</span>
                    </div>
                    {rows}
                  </>
                )}
              </div>
            );
          })}
        </section>
      </div>
      {wide && shown && (
        <div className="pane-detail">
          <MarkerDetail a={a} e={shown} />
        </div>
      )}
    </div>
  );
}

function KeyFindings({ a, evals, go }: { a: Analysis; evals: MarkerEval[]; go: Go }) {
  const by = (t: string) => evals.filter((e) => e.tier === t);
  const chips = (list: MarkerEval[]) => (
    <span className="namechips">
      {list.map((m) => (
        <button key={m.id} className="namechip" onClick={() => go({ section: 'recovery', sub: 'markers', id: m.id })}>
          {shortLabel(m.label)}
        </button>
      ))}
    </span>
  );
  const resp = a.conclusions.filter((c) => c.id.startsWith('resp-'));
  const dep = by('dependable'), sup = by('supporting'), noisy = by('too-noisy'), few = by('insufficient');
  return (
    <section className="card">
      <div className="card-head">
        <h3>What responds to your training</h3>
      </div>
      <div className="findings">
        <div>
          <p>
            <b>{dep.length ? `${plural(dep.length, 'marker')} you can depend on.` : 'No marker is dependable yet.'}</b> {dep.length ? 'These set your daily advice.' : 'More hard sessions with watch data will help.'}
          </p>
          {chips(dep)}
        </div>
        {sup.length > 0 && (
          <div>
            <p>
              <b>{plural(sup.length, 'supporting marker')}</b>, with a weaker or one-method response. Shown as "Watch".
            </p>
            {chips(sup)}
          </div>
        )}
        <p className="foot">
          {noisy.length ? `${plural(noisy.length, 'marker')} too noisy to act on` : ''}
          {noisy.length && few.length ? '; ' : ''}
          {few.length ? `${few.length} without enough data` : ''}
          {noisy.length || few.length ? '.' : ''}
        </p>
        {resp.length > 0 && (
          <ul className="foot list">
            {resp.map((c) => (
              <li key={c.id}>{tidy(c.text, a.generatedFor.asOf)}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function backStat(s?: string) {
  if (!s) return '—';
  if (s === 'never outside normal range') return 'Stays in range';
  if (s.startsWith('not back within')) return s.replace('not back within', 'Not within');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Rolling median over the 7 calendar days ending on each day, when at least 4 values exist. */
function rollingMedian(pts: { x: number; y: number | null }[], days = 7, min = 4) {
  const out: { x: number; y: number | null }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const w = pts.filter((p) => p.x > pts[i].x - days && p.x <= pts[i].x && p.y !== null && Number.isFinite(p.y)).map((p) => p.y as number).sort((u, v) => u - v);
    out.push({ x: pts[i].x, y: w.length >= min ? (w.length % 2 ? w[(w.length - 1) / 2] : (w[w.length / 2 - 1] + w[w.length / 2]) / 2) : null });
  }
  return out;
}

function monthTicks(x0: number, x1: number) {
  const out: number[] = [];
  const d = new Date(x0 * 86_400_000);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  for (;;) {
    if (m > 11) {
      m = 0;
      y++;
    }
    const t = Math.round(Date.UTC(y, m, 1) / 86_400_000);
    if (t > x1) break;
    out.push(t);
    m++;
  }
  return out;
}

/** The time split: each half's nights 1–2 response after high-load days, in SD of the normal range, against the
 * 0.15 SD bar; and the all-history response with its 95% range. */
function Halves({ e, unit, decimals }: { e: MarkerEval; unit: string; decimals: number }) {
  const h = e.halves!;
  const bar = 0.15;
  const W = (x: number) => `${Math.min(100, Math.max(0, (Math.abs(x) / 1) * 100))}%`;
  const row = (name: string, x: { contrast: number; n: number }) => (
    <div className="half-row" key={name}>
      <span className="foot">{name}</span>
      <span className="half-bar" aria-hidden>
        <i style={{ width: Number.isFinite(x.contrast) ? W(x.contrast) : '0%', background: Number.isFinite(x.contrast) && x.contrast * e.dir >= bar ? 'var(--good)' : 'var(--axis)' }} />
      </span>
      <span className="num foot">
        {Number.isFinite(x.contrast) ? `${x.contrast >= 0 ? '+' : '−'}${Math.abs(x.contrast).toFixed(2)} SD` : '—'} · {x.n} high-load days
      </span>
    </div>
  );
  return (
    <div className="halves">
      <span className="eyebrow">Does it hold up over time?</span>
      {row('Earlier data', h.early)}
      {row('Later data', h.late)}
      {e.fullHistory && (
        <p className="foot">
          All your data: {e.fullHistory.beta12 >= 0 ? '+' : '−'}
          {Math.abs(e.fullHistory.beta12).toFixed(decimals)} {unit} per high-load day (95% range {e.fullHistory.lo.toFixed(decimals)} to {e.fullHistory.hi.toFixed(decimals)}). Dependable needs the range to exclude zero and both halves to reach {bar} SD.
        </p>
      )}
      {Number.isFinite(e.oosR2 ?? NaN) && <p className="foot">Explains {Math.max(0, Math.round((e.oosR2 ?? 0) * 100))}% of night-to-night variation in your later data, from a fit on the earlier data.</p>}
    </div>
  );
}

export function MarkerDetail({ a, e, onBack }: { a: Analysis; e: MarkerEval; onBack?: () => void }) {
  const def = markerById(e.id);
  const asOf = a.generatedFor.asOf;
  const st = a.status as unknown as Status;
  const flag = st.flags.find((f) => f.marker === e.id);
  const unitWord = def.kind === 'daily' ? 'day' : 'night';
  const traj = a.trajectories.filter((t) => t.marker === e.id);
  // schema 3: response curves per load band (compared with low-load days); older analyses: per session class
  const byBand = traj.some((t) => t.cls === 'high' || t.cls === 'very-high');
  const counts: Record<string, number> = {};
  // the same days the curves use: the effective band (label band while percentiles form), excluded days left out (review M4)
  const excludedDays = new Set(a.daily.filter((d) => d.excluded).map((d) => dayFromIso(d.day as string)));
  if (byBand) for (const d of a.dayLoads ?? []) if (!excludedDays.has(d.day)) counts[effectiveBand(d)] = (counts[effectiveBand(d)] ?? 0) + 1;
  else for (const x of a.sessions) if (x.counts !== false) counts[x.cls] = (counts[x.cls] ?? 0) + 1;
  const [cls0, setCls] = useState(byBand ? 'high' : 'hard');
  const cls = byBand && !['high', 'very-high', 'mid'].includes(cls0) ? 'high' : cls0;
  const BAND_NAME: Record<string, string> = { high: 'High load', 'very-high': 'Very high load', mid: 'Mid load' };
  const BAND_CLS: Record<string, string> = { high: 'hard', 'very-high': 'hard+long', mid: 'long' };
  const colorOf = (k: string) => clsVar(byBand ? BAND_CLS[k] ?? 'hard' : k);
  const nameOf = (k: string) => (byBand ? BAND_NAME[k] : CLASS_NAME[k]) ?? k;
  const dl = a.dl.filter((d) => d.marker === e.id && Number.isInteger(d.lag) && d.lag >= 0);
  const pooled = traj.filter((t) => t.k === 1.5);
  const last = a.daily.slice(-150);
  const pts = last.map((d) => ({ x: dayFromIso(d.day as string), y: typeof d[e.id] === 'number' ? (d[e.id] as number) : null }));
  const rug = byBand ? last.filter((d) => d.band === 'high' || d.band === 'very-high').map((d) => ({ x: dayFromIso(d.day as string), color: clsVar(BAND_CLS[d.band as string]) })) : last.filter((d) => d.cls === 'hard' || d.cls === 'hard+long').map((d) => ({ x: dayFromIso(d.day as string), color: clsVar(d.cls as string) }));
  const r = hardResp(e);
  const sc = flag ? flagScale(a, e.id) : null;
  const latest = [...pts].reverse().find((p) => p.y !== null);
  const fmtY = (v: number) => (isLn(e.unit) ? `${v.toFixed(def.decimals)} ${e.unit}` : `${v.toFixed(def.decimals)} ${e.unit}`);
  return (
    <div className="stack detail">
      {onBack && (
        <button className="backbtn" onClick={onBack}>
          <Icon name="back" size={18} /> Markers
        </button>
      )}
      <section className="card">
        <div className="detail-head">
          <h2>{e.label}</h2>
          <TierTag tier={e.tier} />
        </div>
        <p>{tidy(e.reasons[0] ?? '', asOf)}.</p>
        {e.changing && <p className="foot warn-text">Response changing: using the last ~4 months more.</p>}
        {e.reasons.slice(1).map((t) => (
          <p key={t} className="foot">
            {tidy(t, asOf)}.
          </p>
        ))}
        {flag && sc && (
          <div className="rightnow">
            <div className="rowline between">
              <span className="eyebrow">Right now</span>
              <span className="num">
                {deviation(flag.value, flag.unit, def.decimals)} <span className={`fr-word ${flag.level}`}>{levelWord(flag.level as Level, def.dir, flag.value)}</span>
              </span>
            </div>
            {(flag.recent?.length ?? 0) >= 2 && Number.isFinite(sc.sd) && (
              <div className="rn-chart">
                <MiniBand pts={flag.recent!} band={sc.amber * sc.sd} lvl={(z) => (z >= sc.red ? 'red' : z >= sc.amber ? 'amber' : 'green')} runs={def.kind === 'run'} />
                <span className="foot">{def.kind === 'run' ? 'Recent easy runs' : 'Last 14 days'}; the shaded band is your normal range.</span>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>What happens after a session</h3>
          {def.kind !== 'run' && <p className="sub">{byBand ? 'Change from your usual after days of each load band (your own last 90 days). Low-load days are the grey dashed comparison.' : 'Change from your usual, averaged over every session of that kind. Easy sessions are the grey dashed comparison.'}</p>}
        </div>
        {def.kind !== 'run' ? (
          <>
            <FilterChips
              label="Session type"
              value={cls}
              onChange={setCls}
              items={(byBand ? ['high', 'very-high', 'mid'] : ['hard', 'hard+long', 'long']).map((c) => ({ id: c, label: nameOf(c), count: counts[c] ?? 0, color: colorOf(c) }))}
            />
            <ResponseChart
              rows={traj}
              cls={cls}
              color={colorOf(cls)}
              compare={byBand ? 'low' : 'easy'}
              unit={`${e.unit} vs your usual`}
              decimals={def.decimals}
              band={e.swc}
              xLabel={(k, narrow) => (narrow ? (k === 0 ? 'S' : k < 0 ? `−${-k}` : String(k)) : k === 0 ? 'Session' : k < 0 ? `${-k} before` : `${unitWord[0].toUpperCase() + unitWord.slice(1)} ${k}`)}
              xCaption={`${unitWord}s after the session (S = session day)`}
              ariaLabel={`${e.label}: average change after ${nameOf(cls)} ${byBand ? 'days' : 'sessions'}, with ${byBand ? 'low-load days' : 'easy sessions'} for comparison`}
            />
            <div className="bigstat">
              <span className="eyebrow">Back to normal after {nameOf(cls).toLowerCase()} {byBand ? 'days' : 'sessions'}</span>
              <b>{backStat(e.timeToBaseline[cls])}</b>
            </div>
            {e.halves && <Halves e={e} unit={e.unit} decimals={def.decimals} />}
          </>
        ) : (
          <EasyRunChart a={a} />
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Last 150 {unitWord === 'night' && def.kind !== 'run' ? 'nights' : 'days'}</h3>
          <p className="sub">{def.kind === 'run' ? 'Each easy run: heart rate above (+) or below (−) what the model expects for that speed, time into the run and weather.' : 'Ticks along the bottom mark hard and hard + long sessions.'}</p>
        </div>
        <TimeChart
          series={
            def.kind === 'run'
              ? runSeries(a, last.length ? dayFromIso(last[0].day as string) : 0, pts)
              : [
                  { name: unitWord === 'night' ? 'Nightly' : 'Daily', points: pts, style: 'faint-dots', color: 'var(--s1)' },
                  { name: '7-night median', points: rollingMedian(pts), style: 'line', color: 'var(--s1)', maxGap: 3 },
                ]
          }
          refs={def.kind === 'run' ? [{ y: 0, label: 'expected' }] : Number.isFinite(e.typical) ? [{ y: e.typical, label: `usual ${e.typical.toFixed(def.decimals)}` }] : []}
          rug={rug}
          bands={lutealBands(last)}
          unit={def.kind === 'run' ? 'bpm vs expected' : e.unit}
          decimals={def.decimals}
          xTicks={pts.length ? monthTicks(pts[0].x, pts[pts.length - 1].x) : undefined}
          xTickFmt={(x, first) => fmtMonth(isoFromDay(x), first)}
          xTipFmt={(x) => fmtDate(isoFromDay(x), asOf)}
          ariaLabel={`${e.label}, last 150 ${unitWord}s. Usual ${fixed(e.typical, def.decimals)} ${e.unit}${latest?.y != null ? `, latest ${fmtY(latest.y)}` : ''}.`}
        />
        {def.kind !== 'run' && (
          <div className="legend">
            <span>
              <i style={{ background: 'var(--s1)', opacity: 0.45 }} className="dotkey" /> {unitWord === 'night' ? 'Each night' : 'Each day'}
            </span>
            <span>
              <i style={{ background: 'var(--s1)' }} /> 7-{unitWord} median
            </span>
            <span>
              <i className="tickkey" style={{ background: 'var(--cls-hard)' }} /> Hard
            </span>
            <span>
              <i className="tickkey" style={{ background: 'var(--cls-hardlong)' }} /> Hard + long
            </span>
          </div>
        )}
      </section>

      <section className="card flush">
        <Disclosure summary="Evidence and numbers">
          <dl className="facts">
            <div>
              <dt>{unitWord === 'night' ? 'Night' : 'Day'} after a hard session{def.kind === 'run' ? ' (2 days after)' : ''}</dt>
              <dd className="num">{r ? `${fmtVal(r.mean, e.unit, def.decimals)} (${fmtVal(r.lo, e.unit, def.decimals)} to ${fmtVal(r.hi, e.unit, def.decimals)})` : '—'}</dd>
            </div>
            <div>
              <dt>Size vs usual variation</dt>
              <dd className="num">{e.bestStdEffect ? `${e.bestStdEffect.toFixed(2)} ×` : 'none clear'}</dd>
            </div>
            <div>
              <dt>Second method agrees</dt>
              <dd>{def.kind === 'run' ? 'not used' : e.dlAgrees ? 'Yes' : 'No'}</dd>
            </div>
            <div>
              <dt>Usual {unitWord}-to-{unitWord} variation</dt>
              <dd className="num">
                {fixed(e.noiseSd, def.decimals)} {e.unit}
              </dd>
            </div>
            <div>
              <dt>Data on</dt>
              <dd className="num">
                {percent(e.coverage)} of {unitWord}s
              </dd>
            </div>
            <div>
              <dt>Hard sessions that moved it as expected</dt>
              <dd className="num">{percent(e.consistency)}</dd>
            </div>
          </dl>
          {def.kind !== 'run' && (
            <>
              <h4>By session type</h4>
              <div className="stacked">
                {['hard', 'hard+long', 'long', 'easy'].map((c) => {
                  const p = pooled.find((t) => t.cls === c);
                  const d1 = dl.find((d) => d.cls === c && d.lag === 1), d2 = dl.find((d) => d.cls === c && d.lag === 2);
                  const f = (x?: { lo: number; hi: number }, m?: number) => (x && m !== undefined ? `${signed(m, def.decimals)} (${signed(x.lo, def.decimals)} to ${signed(x.hi, def.decimals)})` : '—');
                  return (
                    <div key={c} className="stacked-row">
                      <div>
                        <ClassTag cls={c} /> {p && <span className="muted foot">{plural(p.n, 'session')}</span>}
                      </div>
                      <dl>
                        <dt>{unitWord}s 1–2, session by session</dt>
                        <dd className="num">{f(p, p?.mean)}</dd>
                        <dt>Regression, {unitWord} 1</dt>
                        <dd className="num">{f(d1, d1?.est)}</dd>
                        <dt>Regression, {unitWord} 2</dt>
                        <dd className="num">{f(d2, d2?.est)}</dd>
                      </dl>
                    </div>
                  );
                })}
              </div>
              <p className="foot">
                In {e.unit}. The shaded band is ±{fixed(e.swc, def.decimals)} {e.unit}, half the usual variation of {fixed(e.noiseSd, def.decimals)}. Back to normal: {Object.entries(e.timeToBaseline).map(([k, v]) => `${CLASS_NAME[k] ?? k} ${v}`).join(' · ')}.
              </p>
            </>
          )}
        </Disclosure>
        <Disclosure summary="About this marker">
          <p>{def.what}</p>
          <p className="foot">{def.research}</p>
        </Disclosure>
      </section>
    </div>
  );
}

const cfgEasy = (a: Analysis) => (a.config as { easyRun: { refDays: number; refFallbackDays: number; minRef: number; refMinDaysAfter: number } }).easyRun;
const FAMILY_COLORS = ['var(--s1)', 'var(--cls-long)', 'var(--cls-hard)', 'var(--cls-easy)', 'var(--axis)'];

type EasyRun = {
  bins: { bin: string; mean: number; lo: number; hi: number; n: number }[];
  readings?: { day: number; family: string; resid: number; z: number; nRef: number; refWindowDays: number; betaClamped: boolean }[];
  families?: { family: string; runs: number; scored: number }[];
  residualByRun: { day: number; resid: number }[];
  noiseSd: number;
  coefficients: Record<string, number>;
  refSpeedKmh: number;
  note: string;
  fixedSpeedIndex: { month: string; hr: number; n: number }[];
};

function EasyRunChart({ a }: { a: Analysis }) {
  const er = a.easyRun as EasyRun;
  const kOf: Record<string, number> = { '1': 1, '2': 2, '3-4': 3, '5+': 4 };
  const rows: Trajectory[] = er.bins.map((b) => ({ marker: 'easy_hr', cls: 'demanding', k: kOf[b.bin], mean: b.mean, lo: b.lo, hi: b.hi, n: b.n }));
  const lab = ['', '1', '2', '3–4', '5+'];
  return (
    <>
      <ResponseChart
        rows={rows}
        cls="demanding"
        color="var(--cls-hard)"
        unit="bpm vs expected"
        decimals={1}
        band={er.noiseSd / 2}
        xLabel={(k, narrow) => (narrow ? lab[k] ?? String(k) : `Day ${lab[k] ?? k}`)}
        xCaption="days after a demanding session"
        ariaLabel="Easy-run heart rate above what the model expects, by days since a demanding session"
      />
      <p className="foot">
        Run-to-run variation: {fixed(er.noiseSd, 1)} bpm.{' '}
        {er.readings
          ? <>Each run is compared only with your earlier runs of the same kind (steady with steady, each run–walk pattern with its own pattern), at least {cfgEasy(a).refMinDaysAfter} days after a demanding session, in the last {cfgEasy(a).refDays} days ({cfgEasy(a).refFallbackDays} when there are fewer than {cfgEasy(a).minRef}).</>
          : <>Older analysis: one model for all easy runs. Update your data for like-for-like comparisons.</>}
      </p>
      {er.families && er.families.length > 0 && (
        <p className="foot">
          {er.families.map((f) => `${familyName(f.family)}: ${f.scored} of ${f.runs} runs scored`).join(' · ')}
          {er.readings?.some((r) => r.betaClamped) && <> · <Chip tone="neutral">speed slope limited on some runs</Chip></>}
        </p>
      )}
    </>
  );
}

/** Luteal days as faint bands (menstrual-cycle context; no adjustment is made to the markers). */
function lutealBands(rows: Analysis['daily']) {
  const out: { x0: number; x1: number; color: string }[] = [];
  for (const r of rows) {
    if (r.cyclePhase !== 'luteal') continue;
    const x = dayFromIso(r.day as string);
    const last = out[out.length - 1];
    if (last && x - last.x1 <= 1) last.x1 = x + 0.5;
    else out.push({ x0: x - 0.5, x1: x + 0.5, color: 'var(--cls-hardlong)' });
  }
  return out;
}

/** Easy-run readings coloured by family (steady, each run–walk pattern); older analyses: one series. */
function runSeries(a: Analysis, from: number, pts: { x: number; y: number | null }[]) {
  const er = a.easyRun as EasyRun;
  if (!er.readings) return [{ name: 'Easy run', points: pts, style: 'dots' as const, color: 'var(--s1)' }];
  const fams = [...new Set(er.readings.map((r) => r.family))];
  return fams.map((f, i) => ({
    name: familyName(f),
    points: er.readings!.filter((r) => r.family === f && r.day >= from).map((r) => ({ x: r.day, y: r.resid })),
    style: 'dots' as const,
    color: FAMILY_COLORS[i % FAMILY_COLORS.length],
  }));
}

/* ───────────────────────── Recovery ───────────────────────── */
const LEGACY_OF: Record<string, string> = { high: 'hard', 'very-high': 'hard+long', mid: 'long' };
const legacyBandOf = (cls: string) => (cls === 'hard+long' ? 'very-high' : cls === 'long' ? 'mid' : 'high');
/** strength is the main activity and no marker is dependable: the spacing rule applies */
const strengthFirst = (a: Analysis) => a.primaryGroup === 'strength' && !a.evaluation.some((e) => e.tier === 'dependable');
const COEF_LABEL: Record<string, string> = {
  intercept: 'Starting value (bpm)',
  per_kmh: 'per km/h of speed',
  per_min_elapsed: 'per minute into the run',
  first_window: 'first window of the run',
  per_degC: 'per °C',
  per_pct_humidity: 'per % humidity',
  per_year: 'per year (slow fitness drift)',
};

export function Recovery({ a }: { a: Analysis }) {
  const cfg = a.config as { recovery: { maxEasyDays: number } };
  const er = a.easyRun as EasyRun;
  const asOf = a.generatedFor.asOf;
  return (
    <div className="stack">
      <section className="card flush">
        <div className="card-head pad">
          <h3>Easy days to take after each kind of session</h3>
          <p className="sub">Before the next hard session. Worked out from how long your dependable markers stay out of range.</p>
        </div>
        <ul className="gaprows">
          {a.recoveryGaps.map((g) => {
            const band = g.band ?? legacyBandOf(g.cls ?? 'hard');
            const bandWord = band === 'very-high' ? 'very high' : band;
            const title = g.key ? `After a ${bandWord}-load ${(GROUP_NAME[g.group] ?? g.group).toLowerCase()} day` : `After ${CLASS_NAME[g.cls ?? '']?.toLowerCase() ?? g.cls}`;
            const chip = g.source === 'your data' ? 'your data' : g.source === 'blend' ? `blend: ${g.nEvents} of your sessions + research` : 'research default';
            return (
              <li key={g.key ?? g.cls}>
                <div className="gap-main">
                  <ClassTag cls={LEGACY_OF[band] ?? 'hard'} label={title} />
                  <div className="gap-num">
                    <b className="num">{g.easyDays}</b> <span>easy {g.easyDays === 1 ? 'day' : 'days'}</span>
                  </div>
                  <div className="daydots" aria-label={`Session, then ${plural(g.easyDays, 'easy day')}, then hard is OK`}>
                    <i className="dd s" style={{ background: clsVar(LEGACY_OF[band] ?? 'hard') }} />
                    {Array.from({ length: g.easyDays }, (_, i) => (
                      <i key={i} className="dd e" />
                    ))}
                    <span className="dd ok">
                      <Icon name="check" size={12} />
                    </span>
                  </div>
                  <span className={g.source === 'your data' ? 'src good-text' : 'src muted'}>
                    <Chip tone={g.source === 'your data' ? 'good' : g.source === 'blend' ? 'neutral' : 'pending'}>{chip}</Chip>
                    {g.prior === 'pre-break' && <span className="foot"> · prior from before your latest break</span>}
                  </span>
                </div>
                <Disclosure summary="Why">
                  <p className="foot">{tidy(g.detail, asOf)}.</p>
                </Disclosure>
              </li>
            );
          })}
        </ul>
        {strengthFirst(a) && <p className="foot pad">Your overnight markers don't track your lifting; the spacing rule applies: 2 easy days after a high-load strength day.</p>}
        {(a.breaks ?? []).map((br) => (
          <p key={br.day + br.kind} className="foot pad">
            {br.kind === 'device' ? `Your watch changed in ${isoFromDay(br.day).slice(0, 7)}; responses re-learned from then.` : br.kind === 'gap' ? `A long gap in your overnight data ended on ${fmtDate(isoFromDay(br.day), asOf)}; responses re-learned from then.` : `${br.detail}; responses re-learned from then.`}
          </p>
        ))}
        <Disclosure summary="How this is worked out">
          <p className="foot">
            {a.recoveryGaps.some((g) => g.key)
              ? `For each load band (your day's load against your own last 90 days of training) and activity: the last night on which a dependable marker is still beyond half its usual variation after such days, with recent events counting more (365-day half-life). Your estimate is blended with the research default (mid 1, high 2, very high 3 easy days; strength 2) weighted by how many events you have, at least 1 and at most ${cfg.recovery.maxEasyDays}. Fewer than 8 effective events: the research default.`
              : `The number is the last night (or day) on which any dependable marker is still out of its normal range after that kind of session: its average change is beyond half its usual variation in the expected direction, and its 95% range excludes zero. At least 1, at most ${cfg.recovery.maxEasyDays}.`}
          </p>
        </Disclosure>
      </section>
      {a.groupTests && a.groupTests.length > 0 && (
        <section className="card flush">
          <div className="card-head pad">
            <h3>Which activities count toward recovery</h3>
            <p className="sub">Every workout is classified within its own activity. An activity counts toward recovery once its hard or long sessions move your dependable markers over the next two nights, tested only on days at least {(a.config as { evaluation: { groupCleanDays?: number } }).evaluation.groupCleanDays ?? 2} days from your other counted hard sessions. Your main activity always counts. With no dependable marker, every activity counts.</p>
          </div>
          <ul className="grouptests">
            {[...a.groupTests].sort((x, y) => Number(y.counts) - Number(x.counts) || y.sessions - x.sessions).map((g) => (
              <li key={g.group}>
                <div className="rowline between">
                  <b>{GROUP_NAME[g.group] ?? g.group}</b>
                  {g.counts ? (
                    <Chip tone="good" icon="check">
                      Counts
                    </Chip>
                  ) : (
                    <Chip tone="neutral">Doesn't count yet</Chip>
                  )}
                </div>
                <span className="foot">
                  {/so far$|dependable yet/.test(g.reason) ? tidy(g.reason) : `${plural(g.sessions, 'hard or long session')}${g.clean !== undefined && g.clean !== g.sessions ? `, ${g.clean} tested` : ''} · ${tidy(g.reason)}`}
                </span>
                {g.responses
                  .filter((r) => r.n > 0 && Number.isFinite(r.mean))
                  .map((r) => {
                    const d = markerById(r.marker);
                    return (
                      <span key={r.marker} className="foot">
                        {shortLabel(d.label)}, nights 1–2 after: {signed(r.mean, d.decimals)} {d.unit} ({signed(r.lo, d.decimals)} to {signed(r.hi, d.decimals)})
                      </span>
                    );
                  })}
              </li>
            ))}
          </ul>
        </section>
      )}
      {hasRuns(a) && (
      <section className="card">
        <div className="card-head">
          <h3>Easy-run heart rate after demanding sessions</h3>
          <p className="sub">{er.readings ? "Each easy run's heart rate against your earlier runs of the same kind at the same speed and temperature." : "Each easy run's heart rate compared with what a model predicts from speed, time into the run, temperature and humidity."}</p>
        </div>
        <EasyRunChart a={a} />
        <Disclosure summary="Model details">
          <table className="data">
            <tbody>
              {Object.entries(er.coefficients).map(([k, v]) => (
                <tr key={k}>
                  <td>{COEF_LABEL[k] ?? k.replace(/_/g, ' ')}</td>
                  <td className="num">{k === 'intercept' ? fixed(v, 1) : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} bpm`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">{tidy(er.note, asOf)}. {er.readings ? 'Coefficients of the latest run’s comparison. There is no calendar trend term: the comparison window absorbs fitness drift.' : 'The per-year term only absorbs slow fitness drift inside the fitting period; it is not a forecast.'}</p>
        </Disclosure>
      </section>
      )}
    </div>
  );
}

/* ───────────────────────── Trends ───────────────────────── */
export function Trends({ a }: { a: Analysis }) {
  const asOf = a.generatedFor.asOf;
  const wk = a.weekly.slice(-52);
  const mo = a.monthly;
  const er = a.easyRun as EasyRun;
  const ev = (id: string) => a.evaluation.find((e) => e.id === id);
  const monthX = (m: string) => dayFromIso(m + '-15');
  const mticks = mo.map((m) => dayFromIso(m.month + '-01'));
  const weekTick = (x: string, first: boolean) => {
    const i = wk.findIndex((w) => w.week === x);
    const prev = i > 0 ? String(wk[i - 1].week) : '';
    return i === 0 || prev.slice(0, 7) !== x.slice(0, 7) ? fmtMonth(isoFromDay(dayFromIso(x) + 6), first) : '';
  };
  const capacity = a.conclusions.find((c) => c.id === 'capacity');
  const monthly = (key: string, id: string, name: string, unit: string, d: number, transform?: (v: number) => number, foot?: string) => {
    const e = ev(id);
    const t = transform ?? ((v: number) => v);
    const pts = mo.map((m) => ({ x: monthX(String(m.month)), y: typeof m[key] === 'number' ? t(m[key] as number) : null }));
    const typ = e && Number.isFinite(e.typical) ? t(e.typical) : undefined;
    const cover: [number, number] | undefined = e && typ !== undefined ? [t(e.typical - e.noiseSd), t(e.typical + e.noiseSd)] : undefined;
    return (
      <section className="card">
        <div className="card-head">
          <h3>{name}</h3>
          {foot && <p className="sub">{foot}</p>}
        </div>
        <TimeChart
          series={[{ name, points: pts, style: 'line-dots', color: 'var(--s1)', maxGap: 45 }]}
          refs={typ !== undefined ? [{ y: typ, label: `your usual ${typ.toFixed(d)}` }] : []}
          yCover={cover}
          unit={unit}
          decimals={d}
          xTicks={mticks}
          xTickFmt={(x, first) => fmtMonth(isoFromDay(x), first)}
          xTipFmt={(x) => fmtMonth(isoFromDay(x), true)}
          ariaLabel={`${name} by month${typ !== undefined ? `, usual ${typ.toFixed(d)} ${unit}` : ''}`}
        />
      </section>
    );
  };
  return (
    <div className="stack">
      {capacity && (
        <section className="card">
          <p>{tidy(capacity.text, asOf)}</p>
        </section>
      )}
      {hasRuns(a) && (
        <section className="card">
          <div className="card-head">
            <h3>Weekly running time</h3>
        </div>
        <Bars
          data={wk.map((w) => ({ x: String(w.week), value: Number(w.runMin), sub: `${fixed(w.runKm, 1)} km · ${plural(Number(w.runs), 'run')} · ${w.hard} hard` }))}
          unit="minutes per week"
          xTickFmt={weekTick}
          xTipFmt={(x) => `Week of ${fmtDate(x, asOf, { weekday: false })}`}
          highlight={String(wk[wk.length - 1]?.week)}
          ariaLabel="Running minutes per week for the last year; the last bar is this week"
        />
        </section>
      )}
      <section className="card">
        <div className="card-head">
          <h3>Weekly training load</h3>
          {a.sessions.some((x) => x.load) && <p className="sub">Endurance: TRIMP from heart rate. Strength: effort × minutes converted to the same scale with your own factor; unrated strength counts as effort 5.</p>}
          <p className="sub">
            Every workout except yoga and stretching: minutes weighted by how high heart rate sits between resting and max. Today's "Load, 7 days" uses the same measure.{' '}
            {a.anchors
              ? `Each session uses the anchors of its own month; now resting ${Math.round(a.anchors.latest.hrRest.value)} bpm (${a.anchors.latest.hrRest.detail}) and max ${Math.round(a.anchors.latest.hrMax.value)} bpm (${a.anchors.latest.hrMax.detail}).`
              : `Resting ${String(a.refs.hrRest)}, max ${String(a.refs.hrMax)} bpm.`}
          </p>
        </div>
        <Bars
          data={wk.map((w) => ({ x: String(w.week), value: Number(w.trimp), sub: w.minAboveEasy !== undefined ? `${fixed(w.minAboveEasy, 0)} min above your easy ceiling` : `${fixed(w.minAbove80, 0)} min above 80% of max HR` }))}
          unit="load (TRIMP) per week"
          xTickFmt={weekTick}
          xTipFmt={(x) => `Week of ${fmtDate(x, asOf, { weekday: false })}`}
          highlight={String(wk[wk.length - 1]?.week)}
          ariaLabel="Training load per week for the last year"
        />
      </section>
      {er.fixedSpeedIndex?.length > 1 && (
        <section className="card">
          <div className="card-head">
            <h3>Aerobic fitness</h3>
            <p className="sub">Heart rate on steady easy runs at {fixed(er.refSpeedKmh, 1)} km/h, monthly. Lower = fitter.</p>
          </div>
          <TimeChart
            series={[{ name: 'HR at reference speed', points: er.fixedSpeedIndex.map((m) => ({ x: monthX(m.month), y: m.hr })), style: 'line-dots', color: 'var(--s1)', maxGap: 70 }]}
            unit="bpm"
            decimals={1}
            xTicks={er.fixedSpeedIndex.map((m) => dayFromIso(m.month + '-01'))}
            xTickFmt={(x, first) => fmtMonth(isoFromDay(x), first)}
            xTipFmt={(x) => fmtMonth(isoFromDay(x), true)}
            ariaLabel={`Easy-run heart rate at ${fixed(er.refSpeedKmh, 1)} km/h by month`}
          />
          <p className="foot">{er.readings ? 'Each steady easy run’s heart rate moved to the reference speed with its own speed slope, then the median by month.' : 'Model heart rate at the same speed, 30 minutes into the run, at your average temperature and humidity, plus each run’s own deviation, averaged by month.'}</p>
        </section>
      )}
      {a.load && a.load.length > 28 && (
        <section className="card">
          <div className="card-head">
            <h3>Training load</h3>
            {a.load[a.load.length - 1].fitness !== undefined ? (
              <p className="sub">Fitness and fatigue: your daily load averaged with exponential weights over about 42 and 7 days. When fatigue runs well above fitness you have taken on more than usual. Shown for context only: no ratio of the two is used for any advice.</p>
            ) : (
              <p className="sub">Load (TRIMP) over the last 7 days against your weekly average over the last 28. When the 7-day line runs well above the other, you have taken on more than usual.</p>
            )}
          </div>
          {a.load[a.load.length - 1].fitness !== undefined ? (
            <>
              <TimeChart
                series={[
                  { name: 'Fatigue (7 days)', points: a.load.slice(-365).map((d) => ({ x: dayFromIso(d.day), y: d.fatigue ?? null })), color: 'var(--cls-hard)', maxGap: 2 },
                  { name: 'Fitness (42 days)', points: a.load.slice(-365).map((d) => ({ x: dayFromIso(d.day), y: d.fitness ?? null })), color: 'var(--s1)', maxGap: 2 },
                ]}
                unit="load per day"
                decimals={0}
                xTicks={monthTicks(dayFromIso(a.load.slice(-365)[0].day), dayFromIso(a.load[a.load.length - 1].day))}
                xTickFmt={(x, first) => fmtMonth(isoFromDay(x), first)}
                xTipFmt={(x) => fmtDate(isoFromDay(x), asOf)}
                ariaLabel="Training load: fitness and fatigue"
              />
              <div className="legend">
                <span>
                  <i style={{ background: 'var(--cls-hard)' }} /> Fatigue, 7 days
                </span>
                <span>
                  <i style={{ background: 'var(--s1)' }} /> Fitness, 42 days
                </span>
              </div>
            </>
          ) : (
            <>
              <TimeChart
                series={[
                  { name: 'Last 7 days', points: a.load.slice(-365).map((d) => ({ x: dayFromIso(d.day), y: d.acute })), color: 'var(--cls-hard)', maxGap: 2 },
                  { name: 'Weekly average, 28 days', points: a.load.slice(-365).map((d) => ({ x: dayFromIso(d.day), y: Number.isFinite(d.chronic ?? NaN) ? d.chronic! : null })), color: 'var(--s1)', maxGap: 2 },
                ]}
                unit="load per week"
                decimals={0}
                xTicks={monthTicks(dayFromIso(a.load.slice(-365)[0].day), dayFromIso(a.load[a.load.length - 1].day))}
                xTickFmt={(x, first) => fmtMonth(isoFromDay(x), first)}
                xTipFmt={(x) => fmtDate(isoFromDay(x), asOf)}
                ariaLabel="Training load: last 7 days against the 28-day weekly average"
              />
              <div className="legend">
                <span>
                  <i style={{ background: 'var(--cls-hard)' }} /> Last 7 days
                </span>
                <span>
                  <i style={{ background: 'var(--s1)' }} /> Weekly average, 28 days
                </span>
              </div>
            </>
          )}
        </section>
      )}
      {monthly('nightHr', 'night_hr', 'Sleeping heart rate', 'bpm', 1, undefined, 'Monthly average. Lower is usually better recovered.')}
      {monthly('nightResp', 'night_resp', 'Breathing rate during sleep', 'breaths per minute', 2, undefined, 'Monthly average.')}
      {monthly('lnRmssd', 'night_lnrmssd', 'HRV', 'ms (RMSSD)', 0, Math.exp, 'Monthly average of nightly RMSSD (averaged on a log scale). Higher = more recovered.')}
    </div>
  );
}
