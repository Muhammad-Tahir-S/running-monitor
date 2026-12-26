import { useEffect, useMemo, useRef, useState } from 'react';
import type { Analysis } from './engine/types';
import type { Status } from './engine/status';
import { trackPlan, validatePlan, type Plan, type PlanResult } from './engine/plan';
import { load, save } from './app/storage';
import { isLegacy, upgradeAnalysis } from './app/compat';
import { InputsContext, syncInputs, withProfile, withRating, type InputsApi } from './app/inputs';
import type { UserInputs } from './engine/analyze';
import type { Progress } from './app/runAnalysis';
import { cloudEnabled, currentSession, onAuthChange, loadAnalysis, loadInputs, loadPlan, preferRemote, saveAnalysis, saveInputs, savePlan, signOut } from './app/cloud';
import { deviceToday, fmtDate, isoDiff } from './ui/format';
import { Icon, Logo, Segmented, Sheet, Toast } from './ui/kit';
import { SECTIONS, isAuthHash, parseHash, toHash, visibleSubs, type Go, type Route, type Section } from './ui/route';
import { hasRunPerf } from './ui/avail';
import { Activities } from './ui/activities';
import { Today } from './ui/today';
import { Markers, Recovery, Trends } from './ui/insights';
import { Log, PlanView } from './ui/training';
import { HowItWorks, YourData, useTheme } from './ui/data';
import { SignIn, UpdatePanel, fileFromTransfer } from './ui/start';
import { CompareRuns, Progress as ProgressView, Records, RunView } from './ui/performance';
import { Journal, type JournalStore } from './ui/journal';
import { deleteJournalEntry, loadJournal, saveJournalEntry, type JournalEntry } from './app/cloud';

declare global {
  interface Window {
    __ANALYSIS__?: Analysis;
  }
}

async function analyseFile(file: File, plan: unknown, onProgress: (p: Progress) => void, inputs?: UserInputs): Promise<Analysis> {
  const viaMain = async () => (await import('./app/runAnalysis')).runAnalysis(file, plan, onProgress, inputs);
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
      console.warn('analysis worker failed, using the page instead:', ev.message);
      worker.terminate();
      if (!started) viaMain().then(resolve, reject);
      else reject(new Error(ev.message || 'worker failed'));
    };
    worker.postMessage({ file, plan, inputs });
  });
}

const TAB_ICON: Record<Section, 'today' | 'training' | 'insights' | 'data' | 'gauge'> = { today: 'today', recovery: 'insights', performance: 'gauge', plan: 'training', data: 'data' };

/** The device's date, rechecked each minute. Used only to show how old the data is. */
function useDeviceToday() {
  const [t, setT] = useState(deviceToday);
  useEffect(() => {
    const tick = () => setT(deviceToday());
    const id = setInterval(tick, 60_000);
    addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      removeEventListener('visibilitychange', tick);
    };
  }, []);
  return t;
}

export default function App() {
  useTheme();
  const [a, setA] = useState<Analysis | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [inputs, setInputs] = useState<UserInputs>({});
  const [source, setSource] = useState('');
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  const [busy, setBusy] = useState<Progress | null>(null);
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState(false);
  const [ready, setReady] = useState(false);
  const today = useDeviceToday();
  const planInput = useRef<HTMLInputElement>(null);
  // signed-in user (cloud mode), or 'local' when running without an account
  const [user, setUser] = useState<{ id: string; email: string } | 'local' | null>(cloudEnabled ? null : 'local');
  const [authChecked, setAuthChecked] = useState(!cloudEnabled);
  const key = (k: string) => (user && user !== 'local' ? `${k}:${user.id}` : k);

  const toast = (t: string) => {
    setNote(t);
    setTimeout(() => setNote((n) => (n === t ? '' : n)), 5000);
  };

  // routing: canonical hashes, legacy redirects, back button
  useEffect(() => {
    const canon = toHash(parseHash(location.hash));
    if (location.hash && !isAuthHash(location.hash) && location.hash !== canon) history.replaceState(null, '', canon);
    const on = () => setRoute(parseHash(location.hash));
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  const go: Go = (r) => {
    const next = parseHash(toHash({ sub: '', ...r }));
    const h = toHash(next);
    if (h !== location.hash && !isAuthHash(location.hash)) {
      try {
        history.pushState(null, '', h);
      } catch {
        /* sandboxed */
      }
    }
    const sectionChanged = next.section !== route.section || next.sub !== route.sub;
    setRoute(next);
    if (sectionChanged) window.scrollTo({ top: 0 });
  };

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
      const savedInputs = (await load<UserInputs>(key('inputs'))) ?? {};
      setInputs(savedInputs);
      if (user !== 'local') {
        // merge with the account, never replace; push what this device has that the account lacks (review I6)
        const pending = !!(await load<boolean>(key('inputsPending')));
        const r = await syncInputs(savedInputs, pending, { load: loadInputs, save: (x) => saveInputs(user.id, x) });
        setInputs(r.inputs);
        await save(key('inputs'), r.inputs);
        await save(key('inputsPending'), r.pending);
        if (r.error) setLoadErr(r.error);
      }
      const saved = await load<Analysis>(key('analysis'));
      let best: Analysis | null = saved ?? null;
      let src = saved ? 'this device' : '';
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
          src = 'the analysis published with this page';
        }
      } else {
        try {
          const [remote, remotePlan] = await Promise.all([loadAnalysis(), loadPlan()]);
          if (remotePlan) {
            setPlan(remotePlan);
            await save(key('plan'), remotePlan);
          } else if (savedPlan) await savePlan(user.id, savedPlan);
          // an older engine's analysis never replaces this engine's (review round 3, I2)
          if (remote && preferRemote(best, remote)) {
            best = remote;
            src = 'your account (synced)';
            await save(key('analysis'), remote);
          } else if (best) {
            // this device has something newer than the cloud: send it up
            await saveAnalysis(user.id, best);
            src = 'your account (synced)';
          }
        } catch (e) {
          setLoadErr(`Could not reach your synced data (${e instanceof Error ? e.message : String(e)}). Showing what this device has.`);
        }
      }
      setA(best ? upgradeAnalysis(best) : null);
      setSource(src);
      setReady(true);
    })();
  }, [user && user !== 'local' ? user.id : user]);

  // the device's date is an explicit input to plan tracking, so the same plan, data and date always give the same result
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

  async function storeInputs(next: UserInputs) {
    setInputs(next);
    await save(key('inputs'), next);
    if (user && user !== 'local') {
      // read-merge-write, so a rating made on another device since this one loaded is kept; a failure is said, not
      // swallowed, and the change is pushed at the next load (review I6)
      const r = await syncInputs(next, true, { load: loadInputs, save: (x) => saveInputs(user.id, x) });
      setInputs(r.inputs);
      await save(key('inputs'), r.inputs);
      await save(key('inputsPending'), r.pending);
      if (r.pending) {
        toast(r.error ?? 'Saved on this device only: your account could not be reached. It will sync next time.');
        return;
      }
    }
    toast('Saved. It applies the next time you update your data.');
  }
  const inputsApi: InputsApi = {
    inputs,
    setProfile: (p) => storeInputs(withProfile(inputs, p)),
    rate: (start, effort) => storeInputs(withRating(inputs, start, effort)),
  };
  /** races from the journal, passed to the analysis as race days */
  async function raceInputs(): Promise<UserInputs['races']> {
    try {
      const entries = user && user !== 'local' ? await loadJournal() : ((await load<JournalEntry[]>(key('journal'))) ?? []);
      const races = entries.filter((e) => (e as { race?: unknown }).race).map((e) => ({ day: e.day }));
      return races.length ? races : undefined;
    } catch {
      return undefined;
    }
  }

  async function storeAnalysis(res: Analysis, file?: File) {
    setA(upgradeAnalysis(res));
    await save(key('analysis'), res);
    if (user && user !== 'local') {
      setNote('Saving to your account…');
      setBusy({ phase: 'saving', done: 0, detail: 'Saving to your account' });
      const r = await saveAnalysis(user.id, res, file ? { name: file.name, size: file.size } : undefined, (done, detail) => setBusy({ phase: 'saving', done, detail }));
      setBusy(null);
      toast(
        r.accountRow === 'unavailable'
          ? `Updated on this device: data to ${fmtDate(res.generatedFor.asOf, today)}. Your account needs a database update (migration 0005) before this version's results can sync to your other devices.`
          : r.replacedLatest
            ? `Updated: data to ${fmtDate(res.generatedFor.asOf, today)}. Your other devices will load it.`
            : 'Saved. Your account already had newer data, so that stays as the main view.',
      );
      if (r.accountRow === 'kept-newer') {
        const remote = await loadAnalysis();
        if (remote) setA(upgradeAnalysis(remote));
      }
    } else toast(`Updated: data to ${fmtDate(res.generatedFor.asOf, today)}`);
  }

  async function onFile(f: File) {
    setErr('');
    let isPlan = false;
    try {
      if (/\.json$/i.test(f.name)) {
        const j = JSON.parse(await f.text());
        if (j && j.schemaVersion && j.evaluation) {
          setSource(`the analysis file ${f.name}`);
          setSheet(false);
          await storeAnalysis(j);
          go({ section: 'today' });
        } else {
          isPlan = true;
          await storePlan(validatePlan(j));
          setSheet(false);
          toast('Plan loaded');
          go({ section: 'plan' });
        }
        return;
      }
      setSheet(true);
      setBusy({ phase: 'reading', done: 0 });
      const races = await raceInputs();
      const res = await analyseFile(f, plan ?? undefined, setBusy, { ...inputs, ...(races ? { races } : {}) });
      setSource(`the export ${f.name}`);
      await storeAnalysis(res, f);
      setSheet(false);
      go({ section: 'today' });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (isPlan) toast(`That plan could not be used: ${m}`);
      else {
        // engine bugs surface as bare JavaScript errors ("Invalid time value"); say what happened in plain words
        const plain = e instanceof RangeError || e instanceof TypeError ? `The app hit an error while analysing this export (${m}). Your file is fine; this is a bug in the app.` : m;
        console.warn('analysis failed', e);
        setErr(plain);
        setSheet(true);
      }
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

  if (!authChecked) return null;
  if (!user) return <SignIn onLocal={() => setUser('local')} />;
  if (!ready)
    return (
      <div className="loading">
        <Logo size={32} />
        <span className="foot">Loading your data…</span>
      </div>
    );

  const isCloud = cloudEnabled && user !== 'local';
  // the journal lives in Supabase when signed in, on this device otherwise
  const journalStore: JournalStore = isCloud
    ? { load: loadJournal, save: (e) => saveJournalEntry((user as { id: string }).id, e), remove: deleteJournalEntry }
    : {
        load: async () => (await load<JournalEntry[]>(key('journal'))) ?? [],
        save: async (e) => save(key('journal'), [...((await load<JournalEntry[]>(key('journal'))) ?? []).filter((x) => x.day !== e.day), e]),
        remove: async (d) => save(key('journal'), ((await load<JournalEntry[]>(key('journal'))) ?? []).filter((x) => x.day !== d)),
      };
  const planFile = (
    <input
      ref={planInput}
      type="file"
      accept=".json"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) onFile(f);
      }}
    />
  );

  if (!a)
    return (
      <div className="firstrun">
        <div className="firstrun-card">
          <div className="rowline">
            <Logo size={32} />
            <h1>Load your Apple Health export</h1>
          </div>
          <p className="lede">The app finds which recovery markers respond to your training, how many easy days you need after each kind of session, and where you stand today.</p>
          <UpdatePanel busy={busy} err={err} onFile={onFile} onError={setErr} cloud={isCloud} first />
          {cloudEnabled && user === 'local' && (
            <button className="textbtn" onClick={() => setUser(null)}>
              Sign in to sync across devices
            </button>
          )}
        </div>
        <Toast text={note} />
      </div>
    );

  const st = a.status as unknown as Status;
  const asOf = a.generatedFor.asOf;
  const age = isoDiff(today, asOf);
  const sec = SECTIONS.find((s) => s.id === route.section)!;
  const subs = visibleSubs(route.section, hasRunPerf(a));
  // a view this export has no data for (e.g. Run without runs) falls through to the first view it has
  const sub = subs.some((x) => x.id === route.sub) ? route.sub : (subs[0]?.id ?? '');
  const detailOnPhone = route.section === 'recovery' && sub === 'markers' && !!route.id;
  const badge: Partial<Record<Section, boolean>> = {
    today: st.recommendation.level === 'red',
    plan: !![...(planResult?.todayItems ?? []), ...(planResult?.upcoming ?? [])].some((u) => u.warnings.length > 0),
  };
  const fresh = (
    <button className={`fresh ${age <= 0 ? 'good' : age >= 2 ? 'warn' : ''}`} onClick={() => setSheet(true)} aria-label={`Data to ${fmtDate(asOf, today)}. Update data`}>
      <i className="fdot" aria-hidden />
      {age <= 0 ? 'Up to date' : age === 1 ? `Data to ${fmtDate(asOf, today)}` : `${age} days old`}
      <Icon name="upload" size={15} />
    </button>
  );

  return (
    <InputsContext.Provider value={inputsApi}>
    <div className="shell">
      {planFile}
      <aside className="sidebar" aria-label="Sections">
        <div className="brand">
          <Logo size={26} />
          <b>Recovery Monitor</b>
        </div>
        {fresh}
        <nav>
          {SECTIONS.map((s) => (
            <div key={s.id} className="side-group">
              <button className={`side-item${route.section === s.id ? ' on' : ''}`} aria-current={route.section === s.id ? 'page' : undefined} onClick={() => go({ section: s.id })}>
                <Icon name={TAB_ICON[s.id]} />
                {s.label}
                {badge[s.id] && <i className="badge" aria-label="needs attention" />}
              </button>
              {route.section === s.id &&
                subs.map((x) => (
                  <button key={x.id} className={`side-sub${sub === x.id ? ' on' : ''}`} aria-current={sub === x.id ? 'page' : undefined} onClick={() => go({ section: s.id, sub: x.id })}>
                    {x.label}
                  </button>
                ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="main-col">
        <header className="topbar">
          <h1>{sec.label}</h1>
          {fresh}
        </header>
        {subs.length > 0 && !detailOnPhone && (
          <div className="segbar">
            <Segmented kind="tabs" controls="main" label={`${sec.label} views`} value={sub} onChange={(v) => go({ section: sec.id, sub: v })} items={subs.map((x) => ({ id: x.id, label: x.label }))} />
          </div>
        )}
        <main id="main">
          {isLegacy(a) && (
            <div className="callout neutral">
              <Icon name="info" size={18} />
              <span>Analysed with an older method (engine {a.legacy.engine}). Update your data to see personal zones, run types and the new status rules.</span>
              <button className="textbtn" onClick={() => setSheet(true)}>
                Update data
              </button>
            </div>
          )}
          {loadErr && (
            <div className="callout warn">
              <Icon name="alert" size={18} />
              <span>{loadErr}</span>
            </div>
          )}
          {route.section === 'today' && <Today a={a} plan={planResult} raw={plan} today={today} go={go} openUpdate={() => setSheet(true)} />}
          {route.section === 'recovery' && sub === 'markers' && <Markers a={a} id={route.id} go={go} />}
          {route.section === 'recovery' && sub === 'days' && <Recovery a={a} />}
          {route.section === 'recovery' && sub === 'trends' && <Trends a={a} />}
          {route.section === 'recovery' && sub === 'journal' && <Journal store={journalStore} today={today} />}
          {route.section === 'performance' && sub === 'run' && <RunView a={a} id={route.id} go={go} />}
          {route.section === 'performance' && sub === 'compare' && <CompareRuns a={a} id={route.id} go={go} />}
          {route.section === 'performance' && sub === 'progress' && <ProgressView a={a} />}
          {route.section === 'performance' && sub === 'records' && <Records a={a} go={go} />}
          {route.section === 'plan' && (
            <PlanView
              a={a}
              plan={planResult}
              raw={plan}
              today={today}
              onChoose={() => planInput.current?.click()}
              onRemove={plan ? () => storePlan(null).then(() => toast('Plan removed')) : undefined}
              onPaste={async (t) => {
                await storePlan(validatePlan(JSON.parse(t)));
                toast('Plan loaded');
              }}
              openUpdate={() => setSheet(true)}
            />
          )}
          {route.section === 'performance' && sub === 'activities' && <Activities a={a} />}
          {route.section === 'performance' && sub === 'log' && <Log a={a} />}
          {route.section === 'data' && sub === 'yours' && (
            <YourData
              a={a}
              source={source}
              today={today}
              openUpdate={() => setSheet(true)}
              account={
                isCloud
                  ? { kind: 'cloud', email: (user as { email: string }).email, onSignOut: () => signOut().then(() => setUser(null)) }
                  : { kind: 'local', onSignIn: cloudEnabled ? () => setUser(null) : undefined }
              }
            />
          )}
          {route.section === 'data' && sub === 'method' && <HowItWorks a={a} />}
        </main>
      </div>
      <nav className="tabbar" aria-label="Sections">
        {SECTIONS.map((s) => (
          <button key={s.id} className={route.section === s.id ? 'on' : ''} aria-current={route.section === s.id ? 'page' : undefined} onClick={() => go({ section: s.id })}>
            <span className="ti">
              <Icon name={TAB_ICON[s.id]} size={24} />
              {badge[s.id] && <i className="badge" aria-label="needs attention" />}
            </span>
            {s.label}
          </button>
        ))}
      </nav>
      <Sheet open={sheet} onClose={() => setSheet(false)} title="Update your data">
        <UpdatePanel busy={busy} err={err} onFile={onFile} onError={setErr} cloud={isCloud} />
      </Sheet>
      <Toast text={note} />
    </div>
    </InputsContext.Provider>
  );
}
