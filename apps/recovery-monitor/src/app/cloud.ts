// Sync with Supabase: sign-in, and storing/loading each person's own results.
// The export is read in the browser; only compact results are sent. Row-level security on every table
// means a signed-in person can only ever read or write their own rows.
import { createClient, type SupabaseClient, type Session as AuthSession } from '@supabase/supabase-js';
import type { Analysis } from '../engine/types';
import type { UserInputs } from '../engine/analyze';
import type { Plan } from '../engine/plan';
import { hashString } from '../engine/stats';
import { ENGINE_VERSION, SCHEMA_VERSION } from '../engine/config';
import { upgradeAnalysis } from './compat';

// The publishable key is meant to be public; access is enforced by row-level security in the database.
const URL = import.meta.env.VITE_SUPABASE_URL ?? 'https://aqogkzyvivjyvehlmcfr.supabase.co';
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_QVOIsEym2ixyxVFTnDWWRg_69gfIhSP';

/** Off in the single-file build that runs inside Claude (it cannot reach other servers). */
export const cloudEnabled = import.meta.env.MODE !== 'single' && !!URL && !!KEY;

let client: SupabaseClient | null = null;
export function sb(): SupabaseClient {
  // Implicit flow: the link works in whichever browser opens it (PKCE would need the same browser that asked).
  // Sessions refresh themselves and do not expire unless you sign out; the refresh token has no time limit by default.
  if (!client) client = createClient(URL, KEY, { auth: { flowType: 'implicit', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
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
  if (error) throw error;
}

/** Sign in with the 6-digit code from the email instead of the link (needed in a home-screen app, which has its own storage). */
export async function verifyCode(email: string, code: string): Promise<void> {
  const { error } = await sb().auth.verifyOtp({ email, token: code.trim(), type: 'email' });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  await sb().auth.signOut();
}

/**
 * Where analyses live (review I5). The stable app (engine 0.4, schema 1) reads public.analyses_v2 and, when it has no
 * row of its own version, falls back to the newest row of ANY version there, which it cannot render. So this build
 * (schema ≥ 4) never writes to analyses_v2: its analyses go to public.analyses_v3 (migration 0005), which the stable
 * app never reads. Rows that earlier preview builds (engines 0.5.0–0.10.1, schemas 2–3) left in analyses_v2 are moved
 * to analyses_v3 and removed from analyses_v2, so the stable app falls back to its own row (or none) again.
 */
export const ANALYSIS_TABLE = 'analyses_v3';
export const LEGACY_TABLE = 'analyses_v2';
/** Engine versions only preview builds of methodology v2 ever wrote to analyses_v2 (the stable app is 0.4.0). */
export const PREVIEW_V2_VERSIONS = ['0.5.0', '0.6.0', '0.7.0', '0.8.0', '0.9.0', '0.10.0', '0.10.1'];

/** A missing table (migration not applied yet): PostgREST says PGRST205, Postgres 42P01. Matched on the code only:
 * a missing column (42703, PGRST204) is a real schema mismatch and must surface as an error (review round 3, M8). */
export const isMissingTable = (e: unknown) => {
  const x = e as { code?: string } | null;
  return !!x && (x.code === 'PGRST205' || x.code === '42P01');
};

/** Compares engine versions (major.minor.patch); NaN parts count as 0. */
export function cmpEngine(a: string | undefined, b: string | undefined): number {
  const pa = String(a ?? '0').split('.').map((x) => Number(x) || 0), pb = String(b ?? '0').split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * Whether an analysis from the account should replace the one on this device (review round 3, I2). An older engine's
 * analysis never replaces a newer engine's, whatever its date: without migration 0005, or before the first save to
 * analyses_v3, the account's newest row is an older preview's, for the same export. Otherwise the later data wins, and
 * on the same day the newer engine. With nothing on this device, any renderable analysis is shown (an older engine's
 * with the update banner, from upgradeAnalysis).
 */
export function preferRemote(local: Pick<Analysis, 'engineVersion' | 'generatedFor'> | null, remote: Pick<Analysis, 'engineVersion' | 'generatedFor'> | null): boolean {
  if (!remote) return false;
  if (!local) return true;
  const e = cmpEngine(remote.engineVersion, local.engineVersion);
  if (e < 0) return false;
  const d = remote.generatedFor.asOf.localeCompare(local.generatedFor.asOf);
  return d > 0 || (d === 0 && e >= 0);
}

/** An analysis this build can render: schema at most its own (a later build's analysis is never shown here). */
const renderable = (r: unknown): r is Analysis => !!r && typeof r === 'object' && (Number((r as Analysis).schemaVersion) || 1) <= SCHEMA_VERSION;

/**
 * The latest analysis for this user made by this engine version; failing that, the newest this build can render:
 * from analyses_v3, then analyses_v2 (older engines, upgraded), then the original table.
 */
export async function loadAnalysis(): Promise<Analysis | null> {
  const v3 = await sb().from(ANALYSIS_TABLE).select('result').eq('engine_version', ENGINE_VERSION).maybeSingle();
  const v3ok = !v3.error;
  if (v3.error && !isMissingTable(v3.error)) throw v3.error;
  if (v3ok && v3.data && renderable(v3.data.result)) return upgradeAnalysis(v3.data.result as Analysis);
  // otherwise the newest renderable row of analyses_v3 and analyses_v2 (later data first, then the newer engine; review
  // M10: a migrated old row in analyses_v3 no longer beats a newer row in analyses_v2). Whether it may replace what this
  // device has is preferRemote's call.
  const cands: Analysis[] = [];
  if (v3ok) {
    const any3 = await sb().from(ANALYSIS_TABLE).select('result').lte('schema_version', SCHEMA_VERSION).order('as_of', { ascending: false }).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (any3.error) throw any3.error;
    if (any3.data && renderable(any3.data.result)) cands.push(any3.data.result as Analysis);
  }
  const any2 = await sb().from(LEGACY_TABLE).select('result').order('as_of', { ascending: false }).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (any2.error) throw any2.error;
  if (any2.data && renderable(any2.data.result)) cands.push(any2.data.result as Analysis);
  const later = (x: Analysis, y: Analysis) => y.generatedFor.asOf.localeCompare(x.generatedFor.asOf) || cmpEngine(y.engineVersion, x.engineVersion);
  if (cands.length) return upgradeAnalysis(cands.reduce((x, y) => (later(x, y) > 0 ? y : x)));
  const old = await sb().from('analyses').select('result').maybeSingle();
  if (old.error) throw old.error;
  return old.data?.result && renderable(old.data.result) ? upgradeAnalysis(old.data.result as Analysis) : null;
}

/** Moves preview rows (engines 0.5.0–0.10.1) out of analyses_v2 into analyses_v3, so the stable app no longer picks
 * them up. Best effort: a row is removed from analyses_v2 only after analyses_v3 holds it or a copy at least as new
 * (an analyses_v2 row newer than the analyses_v3 copy, e.g. written by a still-deployed older preview, is copied over
 * first), and the delete matches the row's user and updated_at, so a row written in between is never removed
 * (review round 3, M1). */
export async function retirePreviewRows(user_id: string): Promise<number> {
  const c = sb();
  const rows = await c.from(LEGACY_TABLE).select('engine_version,as_of,config_hash,export_id,result,updated_at').in('engine_version', PREVIEW_V2_VERSIONS);
  if (rows.error || !rows.data?.length) return 0;
  let moved = 0;
  for (const r of rows.data as { engine_version: string; as_of: string; config_hash: string; export_id: number | null; result: Analysis; updated_at: string }[]) {
    const have = await c.from(ANALYSIS_TABLE).select('as_of,updated_at').eq('engine_version', r.engine_version).maybeSingle();
    if (have.error) return moved;
    const h = have.data as { as_of: string; updated_at: string } | null;
    const v2Newer = !!h && (r.as_of > h.as_of || (r.as_of === h.as_of && Date.parse(r.updated_at) > Date.parse(h.updated_at)));
    if (!h || v2Newer) {
      const ins = await c.from(ANALYSIS_TABLE).upsert({ user_id, engine_version: r.engine_version, schema_version: Number(r.result?.schemaVersion) || 1, as_of: r.as_of, config_hash: r.config_hash, export_id: r.export_id, result: r.result, updated_at: r.updated_at });
      if (ins.error) return moved;
    }
    const del = await c.from(LEGACY_TABLE).delete().eq('user_id', user_id).eq('engine_version', r.engine_version).eq('updated_at', r.updated_at);
    if (del.error) return moved;
    moved++;
  }
  return moved;
}

/** The in-app inputs (profile corrections, ratings); {} when the account has none, null when it could not be read
 * (offline, or migration 0004 not applied), so the caller never mistakes "unknown" for "empty" (review I6). */
export async function loadInputs(): Promise<UserInputs | null> {
  try {
    const { data, error } = await sb().from('user_inputs').select('profile,efforts').maybeSingle();
    if (error) return null;
    if (!data) return {};
    const out: UserInputs = {};
    const p = data.profile as Record<string, unknown> | null;
    if (p && typeof p === 'object' && Object.keys(p).length) {
      const prof: NonNullable<UserInputs['profile']> = {};
      if (typeof p.dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.dob)) prof.dob = p.dob;
      if (p.sex === 'male' || p.sex === 'female') prof.sex = p.sex;
      if (typeof p.at === 'string') prof.at = p.at;
      if (Number.isInteger(p.v)) prof.v = p.v as number;
      if (Object.keys(prof).length) out.profile = prof;
    }
    // ratings are validated element by element (review M13): an ISO start, an effort of 1–10
    if (Array.isArray(data.efforts)) {
      const ok = (data.efforts as unknown[]).filter((e): e is { start: string; effort: number; at?: string; v?: number } => !!e && typeof e === 'object' && typeof (e as { start?: unknown }).start === 'string' && Number.isFinite(Date.parse((e as { start: string }).start)) && Number.isInteger((e as { effort?: unknown }).effort) && (e as { effort: number }).effort >= 1 && (e as { effort: number }).effort <= 10);
      if (ok.length) out.efforts = ok.map((e) => ({ start: e.start, effort: e.effort, ...(typeof e.at === 'string' ? { at: e.at } : {}), ...(Number.isInteger(e.v) ? { v: e.v } : {}) }));
    }
    return out;
  } catch {
    return null;
  }
}

export async function saveInputs(user_id: string, inputs: UserInputs): Promise<void> {
  const { error } = await sb().from('user_inputs').upsert({ user_id, profile: inputs.profile ?? {}, efforts: inputs.efforts ?? [], updated_at: new Date().toISOString() });
  if (error) throw error;
}

export async function loadPlan(): Promise<Plan | null> {
  const { data, error } = await sb().from('plans').select('plan').maybeSingle();
  if (error) throw error;
  return (data?.plan as Plan) ?? null;
}

export async function savePlan(user_id: string, plan: Plan | null): Promise<void> {
  if (plan === null) {
    const { error } = await sb().from('plans').delete().not('user_id', 'is', null);
    if (error) throw error;
    return;
  }
  const { error } = await sb().from('plans').upsert({ user_id, plan, updated_at: new Date().toISOString() });
  if (error) throw error;
}

/** Every row of a column pair for this user, paged (the API returns at most 1,000 rows per request). */
async function allRows(table: string, cols: string): Promise<Record<string, string | null>[]> {
  const out: Record<string, string | null>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb().from(table).select(cols).range(from, from + 999);
    if (error) throw error;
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
): Promise<{ replacedLatest: boolean; accountRow: 'saved' | 'kept-newer' | 'unavailable'; uploaded: { days: number; sessions: number } }> {
  const c = sb();
  const meta = { user_id, input_fingerprint: a.inputFingerprint, as_of: a.generatedFor.asOf, engine_version: a.engineVersion, config_hash: a.configHash };
  const ex = await c
    .from('exports')
    .upsert({ ...meta, file_name: file?.name ?? null, file_bytes: file?.size ?? null }, { onConflict: 'user_id,input_fingerprint,engine_version,config_hash' })
    .select('id')
    .single();
  if (ex.error) throw ex.error;
  const export_id = ex.data.id as number;

  // the latest-analysis row goes to analyses_v3 only, never analyses_v2 (review I5); without migration 0005 it is
  // not stored in the account (the caller says so), and everything else still syncs
  let accountRow: 'saved' | 'kept-newer' | 'unavailable' = 'saved';
  const cur = await c.from(ANALYSIS_TABLE).select('as_of').eq('engine_version', meta.engine_version).maybeSingle();
  if (cur.error && !isMissingTable(cur.error)) throw cur.error;
  if (cur.error) accountRow = 'unavailable';
  const replacedLatest = accountRow !== 'unavailable' && (!cur.data || cur.data.as_of <= meta.as_of);
  if (accountRow !== 'unavailable' && !replacedLatest) accountRow = 'kept-newer';
  if (replacedLatest) {
    const r = await c.from(ANALYSIS_TABLE).upsert({
      user_id,
      as_of: meta.as_of,
      engine_version: meta.engine_version,
      schema_version: Number(a.schemaVersion) || 1,
      config_hash: meta.config_hash,
      export_id,
      result: a,
      updated_at: new Date().toISOString(),
    });
    if (r.error) throw r.error;
    await retirePreviewRows(user_id);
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
    const r = await c.from('daily_facts').upsert(part, { onConflict: 'user_id,day' });
    if (r.error) throw r.error;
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
    const r = await c.from('sessions').upsert(part, { onConflict: 'user_id,started_at' });
    if (r.error) throw r.error;
    report((sent += part.length), pending.days + pending.sessions);
  }
  const st = a.status as unknown as { recommendation: { level: string; text: string; reasons: string[] }; flags: unknown[] };
  const log = await c.from('advice_log').upsert(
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
  );
  if (log.error) throw log.error;
  return { replacedLatest, accountRow, uploaded: { days: days.length, sessions: sessions.length } };
}

export interface AdviceRow {
  as_of: string;
  level: string;
  advice: string;
  engine_version: string;
}
export async function loadAdviceLog(limit = 60): Promise<AdviceRow[]> {
  const { data, error } = await sb().from('advice_log').select('as_of,level,advice,engine_version').order('as_of', { ascending: false }).limit(limit);
  if (error) throw error;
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
  if (error) throw error;
  return (data ?? []) as JournalEntry[];
}
export async function saveJournalEntry(user_id: string, e: JournalEntry): Promise<void> {
  const { error } = await sb().from('journal').upsert({ user_id, ...e, updated_at: new Date().toISOString() });
  if (error) throw error;
}
export async function deleteJournalEntry(day: string): Promise<void> {
  const { error } = await sb().from('journal').delete().eq('day', day);
  if (error) throw error;
}
