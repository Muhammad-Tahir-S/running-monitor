// Sync with Supabase: sign-in, and storing/loading each person's own results.
// The export is read in the browser; only compact results are sent. Row-level security on every table
// means a signed-in person can only ever read or write their own rows.
import { GoTrueClient, type Session as AuthSession } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';
import type { Analysis } from '../engine/types';
import type { Plan } from '../engine/plan';
import { hashString } from '../engine/stats';
import { ENGINE_VERSION } from '../engine/config';

// The publishable key is meant to be public; access is enforced by row-level security in the database.
const URL = import.meta.env.VITE_SUPABASE_URL ?? 'https://aqogkzyvivjyvehlmcfr.supabase.co';
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_QVOIsEym2ixyxVFTnDWWRg_69gfIhSP';

/** Off in the single-file build that runs inside Claude (it cannot reach other servers). */
export const cloudEnabled = import.meta.env.MODE !== 'single' && !!URL && !!KEY;

// Built from the two parts of supabase-js this app uses (sign-in and table reads/writes), set up the way supabase-js
// sets them up, with the same saved-session key so existing sign-ins carry over. Leaving out realtime and file storage
// keeps about 80 KB of code out of the first download.
type Client = { auth: GoTrueClient; from: PostgrestClient['from'] };
let client: Client | null = null;
export function sb(): Client {
  if (!client) {
    const base = new globalThis.URL(URL.endsWith('/') ? URL : URL + '/');
    const keyHeaders = { apikey: KEY, Authorization: `Bearer ${KEY}` };
    // Implicit flow: the link works in whichever browser opens it (PKCE would need the same browser that asked).
    // Sessions refresh themselves and do not expire unless you sign out; the refresh token has no time limit by default.
    const auth = new GoTrueClient({
      url: new globalThis.URL('auth/v1', base).href,
      headers: keyHeaders,
      storageKey: `sb-${base.hostname.split('.')[0]}-auth-token`,
      flowType: 'implicit',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    });
    // every table request carries the signed-in person's token, so row-level security sees who is asking
    const withAuth =
      (f: typeof fetch): typeof fetch =>
      async (input, init) => {
        const headers = new Headers(init?.headers);
        if (!headers.has('apikey')) headers.set('apikey', KEY);
        if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${(await auth.getSession()).data.session?.access_token ?? KEY}`);
        return f(input, { ...init, headers });
      };
    const rest = new PostgrestClient(new globalThis.URL('rest/v1', base).href, { wrapFetch: withAuth });
    client = { auth, from: rest.from.bind(rest) };
  }
  return client;
}

export type { AuthSession };

export async function currentSession(): Promise<AuthSession | null> {
  const { data } = await sb().auth.getSession();
  return data.session;
}

export function onAuthChange(fn: (s: AuthSession | null) => void): () => void {
  const { data } = sb().auth.onAuthStateChange((_e, s) => fn(s));
  return () => data.subscription.unsubscribe();
}

export async function sendMagicLink(email: string): Promise<void> {
  const { error } = await sb().auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.origin + window.location.pathname },
  });
  if (error) throw dbError(error);
}

/** Sign in with the 6-digit code from the email instead of the link (needed in a home-screen app, which has its own storage). */
export async function verifyCode(email: string, code: string): Promise<void> {
  const { error } = await sb().auth.verifyOtp({ email, token: code.trim(), type: 'email' });
  if (error) throw dbError(error);
}

export async function signOut(): Promise<void> {
  await sb().auth.signOut();
}

/**
 * The latest analysis for this user made by this engine version; failing that, the newest made by any version
 * (shown until the next export is loaded). Each engine version has its own row, so a preview build never replaces
 * what the stable app shows.
 */
export async function loadAnalysis(): Promise<Analysis | null> {
  const mine = await sb().from('analyses_v2').select('result').eq('engine_version', ENGINE_VERSION).maybeSingle();
  if (mine.error) throw dbError(mine.error);
  if (mine.data) return mine.data.result as Analysis;
  const any = await sb().from('analyses_v2').select('result').order('as_of', { ascending: false }).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (any.error) throw dbError(any.error);
  if (any.data) return any.data.result as Analysis;
  const old = await sb().from('analyses').select('result').maybeSingle();
  if (old.error) throw dbError(old.error);
  return (old.data?.result as Analysis) ?? null;
}

export async function loadPlan(): Promise<Plan | null> {
  const { data, error } = await sb().from('plans').select('plan').maybeSingle();
  if (error) throw dbError(error);
  return (data?.plan as Plan) ?? null;
}

export async function savePlan(user_id: string, plan: Plan | null): Promise<void> {
  if (plan === null) {
    const { error } = await sb().from('plans').delete().not('user_id', 'is', null);
    if (error) throw dbError(error);
    return;
  }
  const { error } = await sb().from('plans').upsert({ user_id, plan, updated_at: new Date().toISOString() });
  if (error) throw dbError(error);
}

/**
 * Supabase returns database and network failures as plain objects ({ message, code, hint }), not Errors, so they
 * printed as "[object Object]". This turns them into an Error with a message a person can read.
 */
export function dbError(e: unknown): Error {
  if (e instanceof Error) return e;
  const o = (e ?? {}) as { message?: string; code?: string; hint?: string };
  const msg = o.message || 'unknown error';
  if (/^(TypeError|FetchError|AbortError)\b|Load failed|Failed to fetch|NetworkError/i.test(msg))
    return Object.assign(new Error('the connection dropped before the upload finished (this happens when you switch apps mid-upload)'), { network: true });
  return new Error([msg, o.hint, o.code && `code ${o.code}`].filter(Boolean).join(' · '));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const whenVisible = () =>
  typeof document === 'undefined' || document.visibilityState === 'visible'
    ? Promise.resolve()
    : new Promise<void>((r) => document.addEventListener('visibilitychange', function f() { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', f); r(); } }));

/**
 * Runs a request again when it failed for lack of a connection (status 0), after the page is back on screen:
 * iOS pauses or drops requests while you are in another app. Writes here are upserts, so repeating one is safe.
 */
async function retry<T extends { error: unknown; status?: number }>(make: () => PromiseLike<T>, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await make();
    if (!r.error || r.status !== 0 || i >= tries - 1) return r;
    await whenVisible();
    await sleep(1000 * 2 ** i);
  }
}

/** Every row of a column pair for this user, paged (the API returns at most 1,000 rows per request). */
async function allRows(table: string, cols: string): Promise<Record<string, string | null>[]> {
  const out: Record<string, string | null>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await retry(() => sb().from(table).select(cols).range(from, from + 999));
    if (error) throw dbError(error);
    out.push(...((data ?? []) as unknown as Record<string, string | null>[]));
    if (!data || data.length < 1000) return out;
  }
}

/** A short hash of a row's content, so unchanged rows are not uploaded again. */
export const rowHash = (x: unknown) => hashString(JSON.stringify(x)).toString(36);

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/**
 * Store a new analysis. The latest-analysis row is only replaced when the new one reaches the same day or later,
 * so loading an older export never overwrites newer results. Daily values and sessions are upserted; the advice
 * for the export's last day is added to the add-only log.
 */
export async function saveAnalysis(
  user_id: string,
  a: Analysis,
  file?: { name: string; size: number },
  onProgress?: (done: number, detail: string) => void,
): Promise<{ replacedLatest: boolean; uploaded: { days: number; sessions: number } }> {
  const c = sb();
  const meta = { user_id, input_fingerprint: a.inputFingerprint, as_of: a.generatedFor.asOf, engine_version: a.engineVersion, config_hash: a.configHash };
  const ex = await retry(() => c
    .from('exports')
    .upsert({ ...meta, file_name: file?.name ?? null, file_bytes: file?.size ?? null }, { onConflict: 'user_id,input_fingerprint,engine_version,config_hash' })
    .select('id')
    .single());
  if (ex.error) throw dbError(ex.error);
  const export_id = ex.data.id as number;

  const cur = await retry(() => c.from('analyses_v2').select('as_of').eq('engine_version', meta.engine_version).maybeSingle());
  if (cur.error) throw dbError(cur.error);
  const replacedLatest = !cur.data || cur.data.as_of <= meta.as_of;
  if (replacedLatest) {
    const r = await retry(() => c.from('analyses_v2').upsert({
      user_id,
      as_of: meta.as_of,
      engine_version: meta.engine_version,
      config_hash: meta.config_hash,
      export_id,
      result: a,
      updated_at: new Date().toISOString(),
    }));
    if (r.error) throw dbError(r.error);
  }

  // only rows whose content changed since the last upload are sent
  onProgress?.(0.05, 'Checking what your account already has');
  const [haveDays, haveSessions] = await Promise.all([allRows('daily_facts', 'day,hash'), allRows('sessions', 'started_at,hash')]);
  const dayHash = new Map(haveDays.map((r) => [String(r.day), r.hash]));
  const sessHash = new Map(haveSessions.map((r) => [new Date(String(r.started_at)).toISOString(), r.hash]));
  const days = a.daily
    .map((d) => {
      const { day, ...facts } = d as Record<string, unknown> & { day: string };
      return { user_id, day, facts, hash: rowHash(facts), export_id };
    })
    .filter((r) => dayHash.get(r.day) !== r.hash);
  // days and sessions are counted together so the bar moves at an even pace
  let sent = 0;
  const report = (n: number, total: number) => onProgress?.(0.1 + 0.85 * (total ? n / total : 1), total ? `Uploaded ${n.toLocaleString()} of ${total.toLocaleString()} changed rows` : 'Nothing new to upload');
  const pending = { days: days.length, sessions: 0 };
  for (const part of chunks(days, 500)) {
    const r = await retry(() => c.from('daily_facts').upsert(part, { onConflict: 'user_id,day' }));
    if (r.error) throw dbError(r.error);
    report((sent += part.length), pending.days + pending.sessions);
  }
  const sessions = [...(a.earlierSessions ?? []), ...a.sessions]
    .map((s) => ({
    user_id,
    hash: rowHash(s),
    started_at: new Date(s.start * 1000).toISOString(),
    day: s.date,
    cls: s.cls,
    run_min: Number.isFinite(s.runMin) ? s.runMin : null,
    run_km: Number.isFinite(s.runKm) ? s.runKm : null,
    hr_avg: Number.isFinite(s.runHrAvg) ? s.runHrAvg : null,
    trimp: Number.isFinite(s.trimp) ? s.trimp : null,
    detail: s,
    export_id,
  }))
    .filter((r) => sessHash.get(r.started_at) !== r.hash);
  pending.sessions = sessions.length;
  report(sent, pending.days + pending.sessions);
  for (const part of chunks(sessions, 300)) {
    const r = await retry(() => c.from('sessions').upsert(part, { onConflict: 'user_id,started_at' }));
    if (r.error) throw dbError(r.error);
    report((sent += part.length), pending.days + pending.sessions);
  }
  const st = a.status as unknown as { recommendation: { level: string; text: string; reasons: string[] }; flags: unknown[] };
  const log = await retry(() => c.from('advice_log').upsert(
    {
      user_id,
      as_of: a.generatedFor.asOf,
      engine_version: a.engineVersion,
      config_hash: a.configHash,
      level: st.recommendation.level,
      advice: st.recommendation.text,
      reasons: st.recommendation.reasons,
      flags: st.flags,
      export_id,
    },
    { onConflict: 'user_id,as_of,engine_version,config_hash', ignoreDuplicates: true },
  ));
  if (log.error) throw dbError(log.error);
  return { replacedLatest, uploaded: { days: days.length, sessions: sessions.length } };
}

export interface AdviceRow {
  as_of: string;
  level: string;
  advice: string;
  engine_version: string;
}
export async function loadAdviceLog(limit = 60): Promise<AdviceRow[]> {
  const { data, error } = await sb().from('advice_log').select('as_of,level,advice,engine_version').order('as_of', { ascending: false }).limit(limit);
  if (error) throw dbError(error);
  return (data ?? []) as AdviceRow[];
}

export interface JournalEntry {
  day: string;
  feeling: number | null;
  soreness: number | null;
  fatigue: number | null;
  stress: number | null;
  sick: boolean;
  time_off: boolean;
  note: string | null;
  race: { km: number; sec: number; name?: string } | null;
}
const JOURNAL_COLS = 'day,feeling,soreness,fatigue,stress,sick,time_off,note,race';
export async function loadJournal(): Promise<JournalEntry[]> {
  const { data, error } = await sb().from('journal').select(JOURNAL_COLS).order('day', { ascending: false }).limit(1000);
  if (error) throw dbError(error);
  return (data ?? []) as JournalEntry[];
}
export async function saveJournalEntry(user_id: string, e: JournalEntry): Promise<void> {
  const { error } = await sb().from('journal').upsert({ user_id, ...e, updated_at: new Date().toISOString() });
  if (error) throw dbError(error);
}
export async function deleteJournalEntry(day: string): Promise<void> {
  const { error } = await sb().from('journal').delete().eq('day', day);
  if (error) throw dbError(error);
}
