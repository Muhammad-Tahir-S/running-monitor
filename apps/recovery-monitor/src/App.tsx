import { useEffect, useMemo, useState } from 'react';
import type { Analysis, MarkerEval, Session, Trajectory } from './engine/types';
import type { Status } from './engine/status';
import { trackPlan, validatePlan, type Plan, type PlanResult, type TrackedDay } from './engine/plan';
import { renderReport } from './engine/report';
import { fmtDay, isoToDay } from './engine/time';
import { MARKERS, markerById } from './engine/markers';
import { Bars, Legend, LineChart, SERIES, Spark, TrajChart } from './ui/charts';
import { load, save } from './app/storage';
import type { Progress } from './app/runAnalysis';
import { cloudEnabled, currentSession, onAuthChange, loadAnalysis, loadPlan, saveAnalysis, savePlan, sendMagicLink, signOut } from './app/cloud';

declare global {
  interface Window {
    __ANALYSIS__?: Analysis;
  }
}

const TABS = ['Today', 'Markers', 'Recovery', 'Plan', 'Sessions', 'Trends', 'Data', 'Method'] as const;
type Tab = (typeof TABS)[number];

const TIER_LABEL: Record<string, string> = { dependable: 'Dependable', supporting: 'Supporting', 'too-noisy': 'Too noisy', insufficient: 'Not enough data' };
const LEVEL_LABEL: Record<string, string> = { green: 'Clear', amber: 'Caution', red: 'Back off', na: 'No data' };
const LEVEL_ICON: Record<string, string> = { green: '✓', amber: '!', red: '✕', na: '–' };
const CLASSES = ['hard', 'hard+long', 'long', 'easy'];

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const sign = (v: number, d = 1) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}` : '—');
const num = (v: unknown, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');
const dayFmt = (d: number) => fmtDay(d).replace(/ \d{4}$/, '');
const monthFmt = (d: number) => {
  const s = fmtDay(d).split(' ');
  return `${s[1]} ’${s[2].slice(2)}`;
};

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function analyseFile(file: File, plan: unknown, onProgress: (p: Progress) => void): Promise<Analysis> {
  const viaMain = async () => (await import('./app/runAnalysis')).runAnalysis(file, plan, onProgress);
  let worker: Worker;
  try {
    const W = (await import('./app/worker?worker&inline')).default;
    worker = new W();
  } catch {
    return viaMain();
  }
  return new Promise<Analysis>((resolve, reject) => {
    let started = false;
    worker.onmessage = (e) => {
      started = true;
      const m = e.data;
      if (m.type === 'progress') onProgress(m.p);
      else if (m.type === 'done') {
        resolve(m.a);
        worker.terminate();
      } else if (m.type === 'error') {
        reject(new Error(m.message));
        worker.terminate();
      }
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker.terminate();
      if (!started) viaMain().then(resolve, reject);
      else reject(new Error(ev.message || 'worker failed'));
    };
    worker.postMessage({ file, plan });
  });
}

export default function App() {
  const [a, setA] = useState<Analysis | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [source, setSource] = useState('');
  const fromHash = (): Tab => TABS.find((t) => t.toLowerCase() === location.hash.slice(1)) ?? 'Today';
  const [tab, setTabState] = useState<Tab>(fromHash);
  const setTab = (t: Tab) => {
    setTabState(t);
    try {
      history.replaceState(null, '', t === 'Today' ? location.pathname + location.search : `#${t.toLowerCase()}`);
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const on = () => setTabState(fromHash());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const [busy, setBusy] = useState<Progress | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [ready, setReady] = useState(false);
  // signed-in user (cloud mode), or 'local' when running without an account
  const [user, setUser] = useState<{ id: string; email: string } | 'local' | null>(cloudEnabled ? null : 'local');
  const [authChecked, setAuthChecked] = useState(!cloudEnabled);
  const key = (k: string) => (user && user !== 'local' ? `${k}:${user.id}` : k);

  useEffect(() => {
    if (!cloudEnabled) return;
    let alive = true;
    currentSession()
      .then((s) => {
        if (!alive) return;
        if (s?.user) setUser({ id: s.user.id, email: s.user.email ?? '' });
        setAuthChecked(true);
      })
      .catch(() => setAuthChecked(true));
    const off = onAuthChange((s) => {
      setUser((u) => (s?.user ? { id: s.user.id, email: s.user.email ?? '' } : u === 'local' ? 'local' : null));
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    setReady(false);
    setA(null);
    setPlan(null);
    (async () => {
      const savedPlan = await load<Plan>(key('plan'));
      if (savedPlan) setPlan(savedPlan);
      const saved = await load<Analysis>(key('analysis'));
      let best: Analysis | null = saved ?? null;
      let src = saved ? 'saved on this device' : '';
      if (user === 'local') {
        let emb = window.__ANALYSIS__;
        if (!emb && import.meta.env.MODE === 'single') {
          try {
            const r = await fetch('analysis.json', { cache: 'no-store' });
            if (r.ok) {
              const j = await r.json();
              if (j && j.schemaVersion && j.evaluation) emb = j;
            }
          } catch {
            /* no analysis beside the page */
          }
        }
        if (emb && (!best || emb.generatedFor.asOf > best.generatedFor.asOf)) {
          best = emb;
          src = 'export published with this page';
        }
      } else {
        try {
          const [remote, remotePlan] = await Promise.all([loadAnalysis(), loadPlan()]);
          if (remotePlan) {
            setPlan(remotePlan);
            await save(key('plan'), remotePlan);
          } else if (savedPlan) await savePlan(user.id, savedPlan);
          if (remote && (!best || remote.generatedFor.asOf >= best.generatedFor.asOf)) {
            best = remote;
            src = 'synced';
            await save(key('analysis'), remote);
          } else if (best) {
            // this device has something newer than the cloud: send it up
            await saveAnalysis(user.id, best);
            src = 'synced';
          }
        } catch (e) {
          setErr(`Could not reach your synced data: ${e instanceof Error ? e.message : String(e)}. Showing what this device has.`);
        }
      }
      setA(best);
      setSource(src);
      setReady(true);
    })();
  }, [user && user !== 'local' ? user.id : user]);

  // today's date on this device: an explicit input to plan tracking, so the same plan, data and date always give
  // the same result
  const [today, setToday] = useState(localToday);
  useEffect(() => {
    const tick = () => setToday(localToday());
    const id = setInterval(tick, 60_000);
    addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      removeEventListener('visibilitychange', tick);
    };
  }, []);
  const planResult: PlanResult | null = useMemo(() => {
    if (!a || !plan) return null;
    try {
      return trackPlan(plan, a.sessions, a.recoveryGaps, a.status as unknown as Status, today >= a.generatedFor.asOf ? today : a.generatedFor.asOf);
    } catch {
      return null;
    }
  }, [a, plan, today]);

  async function storePlan(p: Plan | null) {
    setPlan(p);
    await save(key('plan'), p);
    if (user && user !== 'local') await savePlan(user.id, p);
  }

  async function storeAnalysis(res: Analysis, file?: File) {
    setA(res);
    await save(key('analysis'), res);
    if (user && user !== 'local') {
      setNote('Saving to your account…');
      const r = await saveAnalysis(user.id, res, file ? { name: file.name, size: file.size } : undefined);
      setNote(r.replacedLatest ? 'Saved to your account. Your other devices will load it.' : 'Saved. Your account already had newer data, so that stays as the main view.');
      if (!r.replacedLatest) {
        const remote = await loadAnalysis();
        if (remote) setA(remote);
      }
      setTimeout(() => setNote(''), 6000);
    }
  }

  async function onFile(f: File) {
    setErr('');
    try {
      if (/\.json$/i.test(f.name)) {
        const j = JSON.parse(await f.text());
        if (j && j.schemaVersion && j.evaluation) {
          setSource(`analysis file ${f.name}`);
          await storeAnalysis(j);
        } else {
          await storePlan(validatePlan(j));
          setTab('Plan');
        }
        return;
      }
      setBusy({ phase: 'reading', done: 0 });
      const res = await analyseFile(f, plan ?? undefined, setBusy);
      setSource(`export ${f.name}`);
      setBusy(null);
      await storeAnalysis(res, f);
      setTab('Today');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  // a file pasted anywhere on the page (e.g. copied from the Health export sheet) or dropped on it
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') && !t.closest('.dropzone')) return;
      const f = fileFromTransfer(e.clipboardData);
      if (f) {
        e.preventDefault();
        onFile(f);
      }
    };
    const onDrop = (e: DragEvent) => {
      const f = fileFromTransfer(e.dataTransfer);
      if (f) {
        e.preventDefault();
        onFile(f);
      }
    };
    const onOver = (e: DragEvent) => e.preventDefault();
    addEventListener('paste', onPaste);
    addEventListener('drop', onDrop);
    addEventListener('dragover', onOver);
    return () => {
      removeEventListener('paste', onPaste);
      removeEventListener('drop', onDrop);
      removeEventListener('dragover', onOver);
    };
  });

  const picker = (label: string, accept: string, cls = 'btn') => (
    <label className={cls}>
      {label}
      <input type="file" accept={accept} hidden onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
    </label>
  );

  if (!authChecked) return null;
  if (!user) return <SignIn onLocal={() => setUser('local')} />;
  if (!ready) return <div className="app"><div className="busy">Loading your data…</div></div>;
  return (
    <div className="app">
      <header>
        <div className="brand">
          <svg className="logo" viewBox="0 0 24 24" width="28" height="28" aria-hidden>
            <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M3 13h4l2-5 3 9 2-6 1.5 2H21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          </svg>
          <div>
            <h1>Recovery Monitor</h1>
            {a && (
              <div className="sub">
                Data to {fmtDay(isoToDay(a.generatedFor.asOf))} · {source}
              </div>
            )}
          </div>
        </div>
        <div className="row wrap right">
          {a && picker('Load new export', '.zip,.xml,.json', 'btn small')}
          {cloudEnabled && user !== 'local' && (
            <button className="btn small" title={user.email} onClick={() => signOut().then(() => setUser(null))}>
              Sign out
            </button>
          )}
          {cloudEnabled && user === 'local' && (
            <button className="btn small" onClick={() => setUser(null)}>
              Sign in to sync
            </button>
          )}
        </div>
      </header>
      {busy && (
        <div className="busy">
          <div>
            {busy.phase === 'analysing' ? 'Analysing…' : busy.phase === 'routes' ? 'Reading GPS routes…' : 'Reading export…'} {Math.round(busy.done * 100)}%
          </div>
          <div className="bar">
            <div style={{ width: `${busy.done * 100}%` }} />
          </div>
          <div className="muted">The export is read in this browser and never uploaded.{user !== 'local' ? ' Only the results are saved to your account.' : ''}</div>
        </div>
      )}
      {err && <div className="error">{err}</div>}
      {note && <div className="busy">{note}</div>}
      {a && !busy && <DropZone onFile={onFile} onError={setErr} />}
      {!a && !busy && (
        <div className="welcome card">
          <h2>Load an Apple Health export</h2>
          <p>
            On your iPhone: Health → your picture → Export All Health Data. Then choose the <code>export.zip</code> here. It is read in this browser and never uploaded.
          </p>
          <p>The app finds which recovery markers respond to your training, how noisy each one is, how many easy days you need after each kind of session, and where you stand today.</p>
          {picker('Choose export.zip', '.zip,.xml,.json', 'btn primary')}
          <DropZone onFile={onFile} onError={setErr} big />
        </div>
      )}
      {a && (
        <>
          <nav className="tabs">
            {TABS.map((t) => (
              <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </nav>
          <main>
            {tab === 'Today' && <Today a={a} plan={planResult} today={today} go={setTab} />}
            {tab === 'Markers' && <Markers a={a} />}
            {tab === 'Recovery' && <Recovery a={a} />}
            {tab === 'Plan' && <PlanTab plan={planResult} picker={picker} onRemove={plan ? () => storePlan(null) : undefined} onPaste={(t) => storePlan(validatePlan(JSON.parse(t)))} />}
            {tab === 'Sessions' && <Sessions a={a} />}
            {tab === 'Trends' && <Trends a={a} />}
            {tab === 'Data' && <DataTab a={a} />}
            {tab === 'Method' && <Method a={a} />}
          </main>
          <footer>
            Engine {a.engineVersion} · config {a.configHash} · input {a.inputFingerprint} · same export + same engine = same result
            <div className="row wrap">
              {framed ? (
                <>
                  <CopyBtn label="Copy report (Markdown)" text={() => renderReport(a)} />
                  <CopyBtn label="Copy analysis.json" text={() => JSON.stringify(a)} />
                </>
              ) : (
                <>
                  <button className="btn small" onClick={() => download(`recovery-analysis-${a.generatedFor.asOf}.json`, JSON.stringify(a), 'application/json')}>
                    Download analysis.json
                  </button>
                  <button className="btn small" onClick={() => download(`recovery-report-${a.generatedFor.asOf}.md`, renderReport(a), 'text/markdown')}>
                    Download report
                  </button>
                </>
              )}
            </div>
          </footer>
        </>
      )}
    </div>
  );
}

const framed = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

function CopyBtn({ label, text }: { label: string; text: () => string }) {
  const [done, setDone] = useState('');
  return (
    <button
      className="btn small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          setDone('Copied');
        } catch {
          setDone('Copy was blocked');
        }
        setTimeout(() => setDone(''), 2000);
      }}
    >
      {done || label}
    </button>
  );
}

function TierBadge({ tier }: { tier: string }) {
  return <span className={`tier ${tier}`}>{TIER_LABEL[tier] ?? tier}</span>;
}

function Level({ level }: { level: string }) {
  return (
    <span className={`level ${level}`}>
      <b aria-hidden>{LEVEL_ICON[level]}</b> {LEVEL_LABEL[level]}
    </span>
  );
}

function recent(a: Analysis, id: string, n: number) {
  return a.daily.slice(-n).map((d) => (typeof d[id] === 'number' ? (d[id] as number) : null));
}

/* ───────────────────────── Today ───────────────────────── */
function Today({ a, plan, today, go }: { a: Analysis; plan: PlanResult | null; today: string; go: (t: Tab) => void }) {
  const st = a.status as unknown as Status;
  const rec = st.recommendation;
  const next = plan?.upcoming.filter((d) => isoToDay(d.date) <= isoToDay(today) + 7) ?? [];
  const age = isoToDay(today) - isoToDay(a.generatedFor.asOf);
  const untilHard = st.recovery.earliestHard ? isoToDay(st.recovery.earliestHard) - isoToDay(today) : 0;
  return (
    <div className="stack">
      {age >= 2 && (
        <div className="warnbox">
          ⚠ Your data ends {fmtDay(isoToDay(a.generatedFor.asOf))}, {age} days ago. The advice below is as of that day; load a newer export to update it.
        </div>
      )}
      <section className={`card status ${rec.level}`}>
        <Level level={rec.level} />
        <h2>{rec.text}</h2>
        <ul>
          {rec.reasons.map((r) => (
            <li key={r} className={r.startsWith('Watch') ? 'muted' : ''}>
              {r}
            </li>
          ))}
        </ul>
      </section>
      {st.recovery.lastDemanding && (
        <section className="card">
          <h3>Recovery window</h3>
          <div className="kpis">
            <div>
              <span>Last demanding session</span>
              <b>{fmtDay(isoToDay(st.recovery.lastDemanding.date))}</b>
              <em>{st.recovery.lastDemanding.cls}</em>
            </div>
            <div>
              <span>Easy days needed</span>
              <b>{st.recovery.easyDaysNeeded}</b>
              <em>{a.recoveryGaps.find((g) => g.cls === st.recovery.lastDemanding!.cls)?.source}</em>
            </div>
            <div>
              <span>Next hard session from</span>
              <b>{st.recovery.earliestHard ? fmtDay(isoToDay(st.recovery.earliestHard)) : '—'}</b>
              <em>{untilHard > 0 ? `in ${untilHard} day${untilHard === 1 ? '' : 's'}` : 'from today'}</em>
            </div>
          </div>
        </section>
      )}
      <section className="card">
        <h3>Markers right now</h3>
        <p className="muted">Last 3 nights against your recent baseline, in units of that marker's own 3-night noise. Only dependable markers change the advice.</p>
        <ul className="mlist">
          {st.flags.map((f) => {
            const def = markerById(f.marker);
            return (
              <li key={f.marker}>
                <div className="m-name">
                  {f.label} <TierBadge tier={f.tier} />
                </div>
                <div className="m-row">
                  <Level level={f.level} />
                  <span className="num">
                    {sign(f.value, def.decimals)} {f.unit}
                  </span>
                  <span className="num muted">{num(f.z, 1)} × noise</span>
                  <Spark values={recent(a, f.marker, 21)} />
                </div>
              </li>
            );
          })}
        </ul>
        <p className="muted small">
          Illness screen: {st.illness.flag ? <b className="red-text">{st.illness.detail}</b> : st.illness.detail}.
        </p>
      </section>
      <section className="card">
        <h3>Ready to add volume?</h3>
        <Level level={st.volumeGate.ok ? 'green' : 'amber'} /> {st.volumeGate.ok ? 'Yes: the last two weeks were absorbed.' : 'Not yet: hold volume steady this week.'}
        <ul className="small">
          {st.volumeGate.detail.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </section>
      {plan && (
        <section className="card">
          <h3>Plan</h3>
          {plan.overdue.length > 0 && (
            <div className="warnbox">
              <b>⚠ {plan.overdue.length} planned day{plan.overdue.length === 1 ? '' : 's'} not checked yet:</b> {plan.overdue.map((d) => `${dayFmt(isoToDay(d.date))} ${d.title}`).join(' · ')}. Your data ends {fmtDay(isoToDay(plan.dataTo))}; load a newer export to check them.
            </div>
          )}
          {plan.todayItems.length > 0 && (
            <>
              <h4>Today</h4>
              <PlanList days={plan.todayItems} />
            </>
          )}
          {next.length > 0 && (
            <>
              <h4>Next 7 days</h4>
              <PlanList days={next} />
            </>
          )}
          <button className="link" onClick={() => go('Plan')}>
            Whole plan →
          </button>
        </section>
      )}
      <section className="card">
        <h3>What your data says</h3>
        <ul>
          {a.conclusions.map((c) => (
            <li key={c.id}>{c.text}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ───────────────────────── Markers ───────────────────────── */
function Markers({ a }: { a: Analysis }) {
  const order = ['dependable', 'supporting', 'too-noisy', 'insufficient'];
  const evals = [...a.evaluation].sort((x, y) => order.indexOf(x.tier) - order.indexOf(y.tier) || y.bestStdEffect - x.bestStdEffect);
  const [sel, setSel] = useState<string>(evals[0]?.id);
  const e = evals.find((x) => x.id === sel)!;
  return (
    <div className="stack">
      <section className="card">
        <h3>Every recovery marker in your export, ranked</h3>
        <p className="muted">
          Dependable = moves in the direction research expects after hard sessions, clearly beyond its normal noise, in both the session-by-session method and the all-days regression. Tap a row for the evidence.
        </p>
        <ul className="mlist clickable">
          {evals.map((m) => {
            const def = markerById(m.id);
            const r = m.hardK2 && m.kind === 'run' ? m.hardK2 : m.hardK1;
            return (
              <li key={m.id} className={m.id === sel ? 'sel' : ''} onClick={() => setSel(m.id)}>
                <div className="m-name">
                  {m.label} <TierBadge tier={m.tier} />
                </div>
                <div className="m-grid">
                  <span>
                    <em>after hard</em>
                    {r ? `${sign(r.mean, def.decimals)} ${m.unit}` : '—'}
                    {r && <small> ({sign(r.lo, def.decimals)} to {sign(r.hi, def.decimals)})</small>}
                  </span>
                  <span>
                    <em>response, × noise</em>
                    {m.bestStdEffect ? m.bestStdEffect.toFixed(2) : 'none clear'}
                  </span>
                  <span>
                    <em>regression confirms</em>
                    {m.kind === 'run' ? 'n/a' : m.dlAgrees ? 'yes' : 'no'}
                  </span>
                  <span>
                    <em>noise SD</em>
                    {num(m.noiseSd, def.decimals)} {m.unit}
                  </span>
                  <span>
                    <em>data on</em>
                    {pct(m.coverage)} of days
                  </span>
                  <span>
                    <em>same direction</em>
                    {pct(m.consistency)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="muted small">"After hard" is the night (or day) after a hard session vs your clean 14-day baseline, with its 95% bootstrap interval; for easy-run heart rate it is 2 days after. "Same direction" is the share of hard sessions followed by a move in the expected direction.</p>
      </section>
      {e && <MarkerDetail a={a} e={e} />}
    </div>
  );
}

function MarkerDetail({ a, e }: { a: Analysis; e: MarkerEval }) {
  const def = markerById(e.id);
  const traj = a.trajectories.filter((t) => t.marker === e.id);
  const dl = a.dl.filter((d) => d.marker === e.id && Number.isInteger(d.lag) && d.lag >= 0);
  const pooled = traj.filter((t) => t.k === 1.5);
  const unitWord = def.kind === 'daily' ? 'day' : 'night';
  const last = a.daily.slice(-150);
  const pts = last.map((d) => ({ x: isoToDay(d.day), y: typeof d[e.id] === 'number' ? (d[e.id] as number) : null }));
  const marks = last.filter((d) => d.cls === 'hard' || d.cls === 'hard+long').map((d) => ({ x: isoToDay(d.day), label: String(d.cls) }));
  return (
    <section className="card">
      <h3>
        {e.label} <TierBadge tier={e.tier} />
      </h3>
      <p>{def.what}</p>
      <p className="muted">{def.research}</p>
      <ul>
        {e.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {def.kind !== 'run' ? (
        <>
          <h4>Response after each kind of session</h4>
          <Legend items={CLASSES.map((c, i) => ({ name: c, color: SERIES[i] }))} />
          <TrajChart rows={traj} classes={CLASSES} unit={e.unit} decimals={def.decimals} swc={e.swc} xLabel={(k) => (k === 0 ? 'day of' : k < 0 ? `${k}` : `${unitWord} ${k}`)} />
          <p className="muted small">
            Change from your clean 14-day baseline; dots are means, bars 95% intervals; the shaded band is ±{num(e.swc, def.decimals)} {e.unit} (half the normal day-to-day SD of {num(e.noiseSd, def.decimals)}). Back to normal: {Object.entries(e.timeToBaseline).map(([k, v]) => `${k} ${v}`).join(' · ')}.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Session</th>
                  <th>
                    {unitWord}s 1–2 pooled (session by session)
                  </th>
                  <th>Regression {unitWord} 1</th>
                  <th>Regression {unitWord} 2</th>
                </tr>
              </thead>
              <tbody>
                {CLASSES.map((c) => {
                  const p = pooled.find((t) => t.cls === c);
                  const d1 = dl.find((d) => d.cls === c && d.lag === 1), d2 = dl.find((d) => d.cls === c && d.lag === 2);
                  const f = (x?: { lo: number; hi: number }, m?: number) => (x && m !== undefined ? `${sign(m, def.decimals)} (${sign(x.lo, def.decimals)} to ${sign(x.hi, def.decimals)})` : '—');
                  return (
                    <tr key={c}>
                      <td>
                        {c} {p ? <span className="muted">n={p.n}</span> : null}
                      </td>
                      <td className="num">{f(p, p?.mean)}</td>
                      <td className="num">{f(d1, d1?.est)}</td>
                      <td className="num">{f(d2, d2?.est)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <EasyRunBins a={a} />
      )}
      <h4>Last 150 days</h4>
      <LineChart series={[{ name: e.label, points: pts, dots: def.kind === 'run', line: def.kind !== 'run' }]} unit={e.unit} decimals={def.decimals} xFmt={dayFmt} refY={def.kind === 'run' ? 0 : (e.typical ?? undefined)} marks={marks} />
      <p className="muted small">Thin vertical lines mark hard and hard+long sessions. {def.kind === 'run' ? 'Values are heart rate above (+) or below (−) what the model expects for that speed, time into the run and weather.' : `The flat line is your typical value (${num(e.typical, def.decimals)} ${e.unit}).`}</p>
    </section>
  );
}

function EasyRunBins({ a }: { a: Analysis }) {
  const er = a.easyRun as {
    bins: { bin: string; mean: number; lo: number; hi: number; n: number }[];
    noiseSd: number;
    coefficients: Record<string, number>;
    refSpeedKmh: number;
    speedBand: number[];
    note: string;
    windows: number;
  };
  const kOf: Record<string, number> = { '1': 1, '2': 2, '3-4': 3, '5+': 4 };
  const rows: Trajectory[] = er.bins.map((b) => ({ marker: 'easy_hr', cls: 'demanding', k: kOf[b.bin], mean: b.mean, lo: b.lo, hi: b.hi, n: b.n }));
  return (
    <>
      <h4>Easy-run heart rate by days since a demanding session</h4>
      <TrajChart rows={rows} classes={['demanding']} unit="bpm" decimals={1} swc={er.noiseSd / 2} xLabel={(k) => ['', '1', '2', '3–4', '5+'][k] ?? String(k)} />
      <p className="muted small center">days after the session</p>
      <p className="muted small">
        Each easy run's heart rate is compared with what a model predicts from speed, minutes into the run, the first window, temperature, humidity and a slow fitness trend. The model is fitted only on runs 5+ days after any demanding session ({er.note}). Run-to-run noise: {num(er.noiseSd, 1)} bpm. The per-year term only absorbs the slow fitness drift inside the fitting period; it is not a forecast.
      </p>
      <div className="table-wrap">
        <table>
          <tbody>
            {Object.entries(er.coefficients).map(([k, v]) => (
              <tr key={k}>
                <td>{k.replace(/_/g, ' ')}</td>
                <td className="num">{num(v, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ───────────────────────── Recovery ───────────────────────── */
function Recovery({ a }: { a: Analysis }) {
  const er = a.easyRun as { fixedSpeedIndex: { month: string; hr: number; n: number }[]; refSpeedKmh: number };
  return (
    <div className="stack">
      <section className="card">
        <h3>Easy days needed before the next hard session</h3>
        <div className="gaps">
          {a.recoveryGaps.map((g) => (
            <div key={g.cls} className="gap">
              <span className="muted">after a {g.cls} session</span>
              <div>
                <b>{g.easyDays}</b> easy day{g.easyDays === 1 ? '' : 's'}
              </div>
              <em className={g.source === 'your data' ? 'ok' : 'muted'}>{g.source}</em>
              <p className="small">{g.detail}</p>
            </div>
          ))}
        </div>
        <p className="muted small">
          Rule: the last night (or day) on which any dependable marker is still out of its normal range after that kind of session: its average change is beyond the smallest worthwhile change (half its noise SD) in the expected direction and its 95% interval excludes zero. At least 1, at most {(a.config as { recovery: { maxEasyDays: number } }).recovery.maxEasyDays}. A session type with fewer than {(a.config as { recovery: { minSessionsForPersonal: number } }).recovery.minSessionsForPersonal} sessions uses the research default.
        </p>
      </section>
      {a.groupTests && a.groupTests.length > 0 && (
        <section className="card">
          <h3>Which activities count as recovery load</h3>
          <p className="muted small">
            Every workout type is classified, but a type only counts toward recovery (baselines, easy days, today's advice) once its hard or long sessions move your dependable markers over the next two nights. Your main activity always counts.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Activity</th>
                  <th>Hard/long sessions</th>
                  <th>Nights 1–2 after</th>
                  <th>Counts?</th>
                </tr>
              </thead>
              <tbody>
                {a.groupTests.map((g) => (
                  <tr key={g.group}>
                    <td>{g.group}</td>
                    <td className="num">{g.sessions}</td>
                    <td className="small">
                      {g.responses.length
                        ? g.responses.map((r) => `${markerById(r.marker).label}: ${sign(r.mean, markerById(r.marker).decimals)} (${sign(r.lo, markerById(r.marker).decimals)} to ${sign(r.hi, markerById(r.marker).decimals)})`).join('; ')
                        : 'no dependable overnight marker yet'}
                    </td>
                    <td className="small">
                      <b>{g.counts ? 'Yes' : 'No'}</b>: {g.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="card">
        <EasyRunBins a={a} />
      </section>
      {er.fixedSpeedIndex?.length > 1 && (
        <section className="card">
          <h3>Fitness: easy-run heart rate at {num(er.refSpeedKmh, 1)} km/h</h3>
          <LineChart
            series={[{ name: 'HR at reference speed', points: er.fixedSpeedIndex.map((m) => ({ x: isoToDay(m.month + '-15'), y: m.hr })), dots: true }]}
            unit="bpm"
            decimals={1}
            xFmt={monthFmt}
            maxGap={70}
          />
          <p className="muted small">Model heart rate at the same speed, 30 minutes into the run, at your average temperature and humidity, plus each run's own deviation, averaged by month. Lower = fitter.</p>
        </section>
      )}
    </div>
  );
}

/* ───────────────────────── Plan ───────────────────────── */
const STATE_ICON: Record<string, string> = { done: '✓', 'off target': '!', 'moved a day': '↔', missed: '✕', 'awaiting data': '⚠', today: '•', upcoming: '' };

function PlanList({ days }: { days: TrackedDay[] }) {
  return (
    <ul className="plan-list">
      {days.map((d) => (
        <li key={d.date + d.title}>
          <span className={`kind ${d.kind}`}>{d.kind}</span>
          <span className="pd">{dayFmt(isoToDay(d.date))}</span>
          <span>
            <b>{d.title}</b>
            {d.state !== 'upcoming' && d.state !== 'today' && (
              <span className={`pstat s-${d.state.replace(/\s/g, '-')}`}>
                {' '}
                {STATE_ICON[d.state]} {d.state}
              </span>
            )}
            {d.detail && <div className="small muted">{d.detail}</div>}
            {d.actual && d.state !== 'upcoming' && <div className="small muted">Recorded: {d.actual}</div>}
            {d.checks.length > 0 && (
              <ul className="checks">
                {d.checks.map((c) => (
                  <li key={c.label} className={c.met === false ? 'bad' : c.met ? 'ok' : ''}>
                    {c.met === false ? '✕' : c.met ? '✓' : '–'} {c.label}: {c.actual} <span className="muted">(target {c.target})</span>
                  </li>
                ))}
              </ul>
            )}
          </span>
          {d.warnings.map((w) => (
            <div key={w} className="warn">
              ⚠ {w}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

function PlanTab({ plan, picker, onRemove, onPaste }: { plan: PlanResult | null; picker: (l: string, acc: string, cls?: string) => JSX.Element; onRemove?: () => void; onPaste: (text: string) => Promise<void> }) {
  if (!plan)
    return (
      <section className="card">
        <h3>No plan loaded</h3>
        <p>The plan is optional: everything else works without one. A plan can hold any kind of training (runs, rides, lifting, classes), each day with optional targets such as time, distance, heart rate, pace, effort or load. The app checks each day against what you recorded. It is saved with your account.</p>
        <div className="row wrap">{picker('Load plan.json', '.json', 'btn primary')}</div>
        <PastePlan onPaste={onPaste} />
        <PlanFormat />
      </section>
    );
  const ad = plan.adherence;
  return (
    <div className="stack">
      <section className="card">
        <h3>{plan.name}</h3>
        <div className="row wrap">
          {plan.links.map((l) => (
            <a key={l.url} className="btn small" href={l.url} target="_blank" rel="noreferrer">
              {l.label} ↗
            </a>
          ))}
          {picker('Replace plan', '.json', 'btn small')}
          {onRemove && (
            <button className="btn small" onClick={onRemove}>
              Remove plan
            </button>
          )}
        </div>
        <PastePlan onPaste={onPaste} small />
        <p className="muted">
          Checked so far: {ad.done} of {ad.planned} training days done as planned ({pct(ad.share)}){ad.offTarget ? `, ${ad.offTarget} off target` : ''}{ad.missed ? `, ${ad.missed} missed` : ''}. Today is {fmtDay(isoToDay(plan.today))}; your data runs to {fmtDay(isoToDay(plan.dataTo))}.
        </p>
      </section>
      {plan.overdue.length > 0 && (
        <section className="card">
          <h3>⚠ Not checked yet</h3>
          <p className="muted">These days have passed, but your latest export ends before them. Load a newer export to check them.</p>
          <PlanList days={plan.overdue} />
        </section>
      )}
      {plan.todayItems.length > 0 && (
        <section className="card">
          <h3>Today</h3>
          <PlanList days={plan.todayItems} />
        </section>
      )}
      <section className="card">
        <h3>Coming up</h3>
        {plan.upcoming.length ? <PlanList days={plan.upcoming} /> : <p className="muted">Nothing planned in the next 3 weeks.</p>}
      </section>
      <section className="card">
        <h3>So far</h3>
        <PlanList days={[...plan.past].filter((d) => d.state !== 'awaiting data').reverse()} />
      </section>
      <section className="card">
        <PlanFormat />
      </section>
    </div>
  );
}

function PlanFormat() {
  return (
    <details>
      <summary>Plan file format</summary>
      <pre>{`{
  "name": "My plan",
  "links": [{ "label": "Plan page", "url": "https://…" }],
  "days": [
    { "date": "2027-01-05", "kind": "key", "title": "5 × 800 m",
      "targets": { "fastMinutes": [6, null], "hrCap": 190 } },
    { "date": "2027-01-06", "kind": "easy", "title": "Easy run",
      "targets": { "minutes": [40, 50], "hr": [133, 146],
                   "hrZone": { "range": [133, 146], "minShare": 0.8 },
                   "pace": ["8:30", "9:30"] } },
    { "date": "2027-01-07", "kind": "cross", "activity": "cycle",
      "title": "Easy spin", "targets": { "minutes": [40, null], "hrCap": 115 } },
    { "date": "2027-01-08", "kind": "strength", "title": "Lower body",
      "targets": { "minutes": [45, 75], "effort": [6, 8] } },
    { "date": "2027-01-09", "kind": "rest", "title": "Rest" }
  ]
}`}</pre>
      <ul className="small">
        <li>
          <b>kind</b>: key, trial, long, easy, rest, cross, strength. <b>activity</b> (optional): run, cycle, strength, walk, swim, cardio, intervals, sport, any, or an Apple workout
          type such as TraditionalStrengthTraining. Without it, strength days match lifting and other days match any training.
        </li>
        <li>
          <b>targets</b> (all optional; ranges are [low, high], use null for no limit): minutes, km, hr (average), hrCap (peak), hrZone (share of time in a range, needs
          per-second heart rate), pace (["fast", "slow"] per km) or speedKmh, fastMinutes, effort (Apple effort score 1–10), load (TRIMP).
        </li>
        <li>Key and trial days also need the session to count as hard. Rest days are done when no training is recorded (walks are fine).</li>
      </ul>
    </details>
  );
}

/* ───────────────────────── Sessions ───────────────────────── */
function Sessions({ a }: { a: Analysis }) {
  const [cls, setCls] = useState('all');
  const [grp, setGrp] = useState('all');
  const [n, setN] = useState(40);
  const runs = a.sessions.filter((s) => s.cls !== 'other');
  const groups = [...new Set(runs.map((s) => s.group ?? 'run'))].sort();
  const list = [...runs.filter((s) => (cls === 'all' || s.cls === cls) && (grp === 'all' || (s.group ?? 'run') === grp))].reverse();
  const counts = (a.audit as { sessions: { byClass: Record<string, number> } }).sessions.byClass;
  return (
    <div className="stack">
      <section className="card">
        <h3>Sessions and how they were classified</h3>
        <div className="chips">
          {['all', 'hard', 'hard+long', 'long', 'easy', 'nodata'].map((c) => (
            <button key={c} className={c === cls ? 'on' : ''} onClick={() => setCls(c)}>
              {c === 'nodata' ? 'no HR' : c} {c !== 'all' && <span className="muted">{counts[c] ?? counts['run-nodata'] ?? 0}</span>}
            </button>
          ))}
        </div>
        {groups.length > 1 && (
          <div className="chips">
            {['all', ...groups].map((g) => (
              <button key={g} className={g === grp ? 'on' : ''} onClick={() => setGrp(g)}>
                {g === 'all' ? 'all activities' : g}
              </button>
            ))}
          </div>
        )}
        <p className="muted small">
          Every workout type is judged within its own activity (runs against runs, lifting against lifting). Hard = main-part HR ≥ 80% of max for 15+ min, or 10+ min at ≥ 85% of max, or an effort score of 7+, or (runs) a peak ≥ 88% of max with 3+ minutes faster than {num(a.refs.fastKmh, 1)} km/h. Long = 1.33 × your typical time or distance for that activity (and at least 45 min), or a long absolute time (runs 75 min). Walks and yoga/stretching don't count as training unless they are hard or long. Max HR used: {String(a.refs.hrMax)} ({String(a.refs.hrMaxNote)}).
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Class</th>
                <th>Activity</th>
                <th>Min</th>
                <th>km</th>
                <th>HR avg / max</th>
                <th>Fast min</th>
                <th>Effort</th>
                <th>TRIMP</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, n).map((s: Session) => (
                <tr key={s.id} className={s.excluded ? 'excl' : ''}>
                  <td>{dayFmt(s.day)} {String(s.date).slice(2, 4)}</td>
                  <td>
                    <span className={`cls ${s.cls.replace('+', '')}`}>{s.cls}</span>
                  </td>
                  <td className="small">{s.group ?? 'run'}</td>
                  <td className="num">{num(s.groupMin ?? s.runMin, 0)}</td>
                  <td className="num">{num(s.groupKm ?? s.runKm, 2)}</td>
                  <td className="num">
                    {num(s.mainHrAvg, 0)} / {num(s.groupHrMax ?? s.runHrMax, 0)}
                  </td>
                  <td className="num">{s.group === 'run' || !s.group ? num(s.fastMin, 1) : ''}</td>
                  <td className="num">{num(s.effort, 0)}{s.effortSource === 'you' ? '*' : ''}</td>
                  <td className="num">{num(s.trimp, 0)}</td>
                  <td className="small muted">
                    {[s.crit.sustained && 'sustained', s.crit.repeated && 'repeated fast', s.crit.intensity && '10+ min ≥85% max', s.crit.effort && `effort ${s.effort}`, s.crit.longByTime && `time ≥1.33× ${num(s.typMin, 0)}`, s.crit.longByDist && `km ≥1.33× ${num(s.typKm, 1)}`, s.crit.longAbs && 'long absolute time', s.excluded && 'excluded: travel/illness']
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {n < list.length && (
          <button className="btn small" onClick={() => setN(n + 60)}>
            Show more ({list.length - n} left)
          </button>
        )}
      </section>
    </div>
  );
}

/* ───────────────────────── Trends ───────────────────────── */
function Trends({ a }: { a: Analysis }) {
  const wk = a.weekly.slice(-52);
  const mo = a.monthly;
  const mline = (key: string, name: string, unit: string, d = 1, color = 'var(--s1)') => (
    <LineChart series={[{ name, points: mo.map((m) => ({ x: isoToDay(m.month + '-15'), y: typeof m[key] === 'number' ? (m[key] as number) : null })), dots: true, color }]} unit={unit} decimals={d} xFmt={monthFmt} maxGap={45} />
  );
  return (
    <div className="stack">
      <section className="card">
        <h3>Weekly running minutes</h3>
        <Bars data={wk.map((w) => ({ label: String(w.week), value: Number(w.runMin), sub: `${num(w.runKm, 1)} km · ${w.runs} runs · ${w.hard} hard` }))} unit="min" labelFmt={(l) => dayFmt(isoToDay(l))} />
      </section>
      <section className="card">
        <h3>Weekly training load, all workouts (TRIMP)</h3>
        <Bars data={wk.map((w) => ({ label: String(w.week), value: Number(w.trimp), sub: `${num(w.minAbove80, 0)} min above 80% max HR` }))} unit="TRIMP" color="var(--s2)" labelFmt={(l) => dayFmt(isoToDay(l))} />
        <p className="muted small">Banister TRIMP: minutes weighted by how high heart rate sits between your resting ({String(a.refs.hrRest)}) and max ({String(a.refs.hrMax)}).</p>
      </section>
      <section className="card">
        <h3>Sleeping heart rate, monthly average</h3>
        {mline('nightHr', 'Sleeping HR', 'bpm')}
      </section>
      <section className="card">
        <h3>Breathing rate during sleep, monthly average</h3>
        {mline('nightResp', 'Breathing rate', '/min', 2)}
      </section>
      <section className="card">
        <h3>HRV (ln RMSSD), monthly average</h3>
        {mline('lnRmssd', 'ln RMSSD', 'ln ms', 3)}
      </section>
    </div>
  );
}

/* ───────────────────────── Data ───────────────────────── */
function DataTab({ a }: { a: Analysis }) {
  const au = a.audit as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const totals = Object.entries(au.recordTotals as Record<string, number>).sort((x, y) => y[1] - x[1]);
  return (
    <div className="stack">
      <section className="card">
        <h3>What was in the export</h3>
        <div className="kpis">
          <div>
            <span>Analysis span</span>
            <b>{au.span.days} days</b>
            <em>
              {au.span.first} to {au.span.last}
            </em>
          </div>
          <div>
            <span>Sessions</span>
            <b>{au.sessions.total}</b>
            <em>{au.sessions.running} runs</em>
          </div>
          <div>
            <span>Nights</span>
            <b>{au.nights.total}</b>
            <em>{au.nights.withSleepingHr} with sleeping HR</em>
          </div>
        </div>
        <ul className="small">
          <li>Export created {au.exportDate}; export.xml {num(au.xmlMB, 0)} MB; home time zone {au.homeTimezone}.</li>
          <li>
            Workouts: {au.workouts.total}; {au.workouts.duplicatesRemoved} duplicates removed ({Object.entries(au.workouts.removedBySource).map(([k, v]) => `${k} ${v}`).join(', ')}); GPS routes parsed {au.routes.parsed}.
          </li>
          <li>Dense workout heart rate since {au.denseHrSince}; minutes-in-zone and sample-based TRIMP exist only from then.</li>
          <li>{au.sessions.beforeSpan} sessions before the first night of watch sleep data were left out.</li>
          <li>
            Excluded from baselines: {au.excludedDays} days (travel: {au.travelDays.length} days; possible illness: {au.illnessNights.length} nights).
          </li>
        </ul>
        <details>
          <summary>Possible illness nights</summary>
          <ul className="small">
            {(au.illnessNights as string[]).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </details>
        <details>
          <summary>Sources</summary>
          <ul className="small">
            {(au.sources as { name: string; isWatch: boolean }[]).map((s) => (
              <li key={s.name}>
                {s.name} {s.isWatch ? '(watch)' : ''}
              </li>
            ))}
          </ul>
        </details>
        <details>
          <summary>Record counts by type</summary>
          <table className="small">
            <tbody>
              {totals.map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td className="num">{v.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>
    </div>
  );
}

/* ───────────────────────── Method ───────────────────────── */
function Method({ a }: { a: Analysis }) {
  const c = a.config as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const e = c.evaluation, st = c.status;
  return (
    <div className="stack">
      <section className="card method">
        <h3>How every number here is made</h3>
        <p>The same export and the same engine version always give the same result: there is no randomness except bootstrap resampling, which uses a fixed seed ({e.seed}), and no clock (today = the last day in the export).</p>
        <ol>
          <li>
            <b>Read.</b> The export is streamed in the browser. Kept: heart rate, HRV, sleep stages, breathing rate, wrist temperature, blood oxygen, resting and walking heart rate, workouts and running GPS routes.
          </li>
          <li>
            <b>Clean.</b> Duplicate workouts from other apps are dropped when they overlap a watch workout by half or more. Days away from your home time zone (plus {c.exclusions.travelPadDays} days) and possible-illness nights (wrist temperature +{c.exclusions.illnessTempC} °C with another marker up, plus {c.exclusions.illnessPadDays} days) are left out of baselines.
          </li>
          <li>
            <b>Sessions.</b> Workouts less than {c.sessions.mergeGapMin} min apart are one session. Max HR = your {c.refs.hrMaxRank === 2 ? 'second' : String(c.refs.hrMaxRank)}-highest session peak. Fast = the {Math.round(c.refs.fastSpeedQuantile * 100)}th percentile of your moving GPS speed. Typical run = median of your runs in the previous {c.refs.typicalWindowDays} days.
          </li>
          <li>
            <b>Nights.</b> Watch sleep records within {c.nights.sessionGapMin} min are one night (at least {c.nights.minAsleepH} h asleep). Sleeping HR uses only heart-rate samples inside asleep intervals (at least {c.nights.minHrSamples}). HRV RMSSD is rebuilt from the beat times inside Apple's HRV readings.
          </li>
          <li>
            <b>Baseline and noise.</b> Each value is compared with the median of the previous {e.baselineDays} clean days (extended to {e.baselineExtendDays} if fewer than {e.baselineMinValues} values). Clean = at least {e.noiseCleanDays} days after any demanding session and not excluded. Noise = SD of deviations on clean days; smallest worthwhile change = half of that.
          </li>
          <li>
            <b>Response curves.</b> For each hard, hard+long, long and easy session: the deviation on days {e.kMin} to {e.kMax}, averaged across sessions, with 95% bootstrap intervals ({e.bootstrapReps} resamples).
          </li>
          <li>
            <b>Check by regression.</b> All days at once: deviation on indicators for each session type at lags 0–4 plus {e.dlBlockDays}-day block effects (slow drift), with Newey-West errors (lag {e.dlHacLag}). Overlapping sessions are separated here.
          </li>
          <li>
            <b>Tiers.</b> Not enough data: under {Math.round(e.tierMinCoverage * 100)}% coverage or under {e.tierMinSessions} hard sessions. Dependable: expected direction after hard sessions, CI excluding zero, at least {e.dependableMinStdEffect} × noise in both methods. Supporting: at least {e.supportingMinStdEffect} × noise in one method, or a no-direction marker that moves in both. Otherwise too noisy.
          </li>
          <li>
            <b>Easy-run heart rate.</b> {c.easyRun.windowMin}-min windows of easy runs; a regression of HR on speed, minutes into the run, first window, temperature, humidity and a trend, fitted on runs {c.easyRun.cleanAfterDays}+ days after a demanding session; each later run is scored by how far its HR sits above the model.
          </li>
          <li>
            <b>Today.</b> Mean of the last {st.windowNights} nights vs baseline, divided by the SD of 3-night means: caution at {st.amberZ}, back off at {st.redZ} (easy runs: {st.runAmberZ} and {st.runRedZ}). Decision order: illness → any red → inside the recovery window → two cautions → one caution → clear.
          </li>
          <li>
            <b>Volume gate.</b> Each of the last two complete weeks, every dependable overnight marker's weekly mean must sit within its smallest worthwhile change of baseline.
          </li>
        </ol>
        <details>
          <summary>All marker definitions</summary>
          <ul className="small">
            {MARKERS.map((m) => (
              <li key={m.id}>
                <b>{m.label}</b> ({m.unit}, expected after hard: {m.dir > 0 ? 'up' : m.dir < 0 ? 'down' : 'no direction'}): {m.what} <span className="muted">{m.research}</span>
              </li>
            ))}
          </ul>
        </details>
        <details>
          <summary>Full configuration (hash {a.configHash})</summary>
          <pre>{JSON.stringify(a.config, null, 2)}</pre>
        </details>
      </section>
    </div>
  );
}

/* ───────────────────────── Sign in ───────────────────────── */
function SignIn({ onLocal }: { onLocal: () => void }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | string>('idle');
  return (
    <div className="app">
      <div className="welcome card signin">
        <h1>Recovery Monitor</h1>
        <p>Finds which recovery markers in your Apple Health data respond to your training, how noisy each one is, how many easy days you need after each kind of session, and where you stand today.</p>
        <p className="muted">Sign in to keep your results in sync across your devices. Your export is read in your browser and never uploaded; only the results are saved, and only you can see them.</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setState('sending');
            try {
              await sendMagicLink(email.trim());
              setState('sent');
            } catch (er) {
              setState(er instanceof Error ? er.message : String(er));
            }
          }}
        >
          <label htmlFor="email">Email</label>
          <div className="row wrap">
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            <button className="btn primary" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
            </button>
          </div>
        </form>
        {state === 'sent' && <p>Check your email and open the link on this device.</p>}
        {state !== 'idle' && state !== 'sending' && state !== 'sent' && <p className="red-text">{state}</p>}
        <button className="link" onClick={onLocal}>
          Use without an account (this device only)
        </button>
      </div>
    </div>
  );
}

function PastePlan({ onPaste, small }: { onPaste: (text: string) => Promise<void>; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  if (!open)
    return (
      <button className={small ? 'btn small' : 'btn'} style={{ marginTop: 8 }} onClick={() => setOpen(true)}>
        {small ? 'Paste a new plan' : 'Or paste the plan text'}
      </button>
    );
  return (
    <div className="paste">
      <label htmlFor="plan-paste">Paste the plan (JSON)</label>
      <textarea id="plan-paste" value={text} onChange={(e) => setText(e.target.value)} rows={8} placeholder='{ "name": "…", "days": [ … ] }' spellCheck={false} />
      <div className="row wrap">
        <button
          className="btn primary small"
          disabled={!text.trim()}
          onClick={async () => {
            try {
              await onPaste(text);
              setText('');
              setOpen(false);
              setMsg('');
            } catch (e) {
              setMsg(e instanceof SyntaxError ? 'That is not valid JSON. Check that the whole text was pasted.' : e instanceof Error ? e.message : String(e));
            }
          }}
        >
          Use this plan
        </button>
        <button className="btn small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {msg && <p className="red-text small">{msg}</p>}
    </div>
  );
}

/* ───────────────────────── Paste / drop ───────────────────────── */
function fileFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  if (dt.files && dt.files.length) return dt.files[0];
  for (const it of Array.from(dt.items || [])) {
    if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) return f;
    }
  }
  return null;
}

/** A tap target that accepts a pasted or dropped export (or pasted JSON text). */
function DropZone({ onFile, onError, big }: { onFile: (f: File) => void; onError: (m: string) => void; big?: boolean }) {
  const [hot, setHot] = useState(false);
  return (
    <div
      className={`dropzone${big ? ' big' : ''}${hot ? ' hot' : ''}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label="Paste or drop an export here"
      inputMode="none"
      onPaste={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const f = fileFromTransfer(e.clipboardData);
        if (f) return onFile(f);
        const text = e.clipboardData.getData('text/plain').trim();
        if (text.startsWith('{')) return onFile(new File([text], 'pasted.json', { type: 'application/json' }));
        onError('The clipboard had no file in it. In Health, use Copy on the export sheet, then paste here; or use "Load new export".');
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setHot(true);
      }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setHot(false);
        const f = fileFromTransfer(e.dataTransfer);
        if (f) onFile(f);
      }}
      onBeforeInput={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (!(e.metaKey || e.ctrlKey)) e.preventDefault();
      }}
    >
      {big ? 'Or paste the export here: copy it from the Health export sheet, then tap here and choose Paste. You can also drop the file here.' : 'Paste or drop a new export here'}
    </div>
  );
}
