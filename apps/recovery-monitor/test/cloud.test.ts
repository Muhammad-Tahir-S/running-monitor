// Checks that what the app sends to Supabase matches the tables (column names, required values, one user id).
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';

const calls: { table: string; op: string; rows: Record<string, unknown>[]; opts?: unknown }[] = [];
const stored: Record<string, Record<string, unknown>[]> = {};
const drop: Record<string, number> = {}; // requests to fail as a lost connection, by table
function table(name: string) {
  const q: Record<string, unknown> = {};
  const done = (data: unknown) => Object.assign(Promise.resolve({ data, error: null }), q);
  Object.assign(q, {
    upsert: (rows: unknown, opts?: unknown) => {
      if (drop[name] > 0) {
        drop[name]--;
        return Promise.resolve({ data: null, error: { message: 'TypeError: Load failed', details: '', hint: '', code: '' }, status: 0 });
      }
      const rs = (Array.isArray(rows) ? rows : [rows]) as Record<string, unknown>[];
      calls.push({ table: name, op: 'upsert', rows: rs, opts });
      (stored[name] ||= []).push(...rs);
      return Object.assign(done(null), { select: () => ({ single: () => Promise.resolve({ data: { id: 7 }, error: null }) }) });
    },
    select: () => ({
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
      range: (a: number, b: number) => Promise.resolve({ data: (stored[name] ?? []).slice(a, b + 1), error: null }),
    }),
  });
  return q;
}
vi.mock('@supabase/postgrest-js', () => ({ PostgrestClient: class { from = table; } }));
vi.mock('@supabase/auth-js', () => ({ GoTrueClient: class {} }));

const COLS: Record<string, string[]> = {
  exports: ['user_id', 'input_fingerprint', 'as_of', 'engine_version', 'config_hash', 'file_name', 'file_bytes'],
  analyses_v2: ['user_id', 'export_id', 'as_of', 'engine_version', 'config_hash', 'result', 'updated_at'],
  daily_facts: ['user_id', 'day', 'facts', 'hash', 'export_id'],
  sessions: ['user_id', 'started_at', 'day', 'cls', 'run_min', 'run_km', 'hr_avg', 'trimp', 'detail', 'hash', 'export_id'],
  advice_log: ['user_id', 'as_of', 'engine_version', 'config_hash', 'level', 'advice', 'reasons', 'flags', 'export_id'],
};
const REQUIRED: Record<string, string[]> = {
  exports: ['user_id', 'input_fingerprint', 'as_of', 'engine_version', 'config_hash'],
  analyses_v2: ['user_id', 'as_of', 'engine_version', 'config_hash', 'result'],
  daily_facts: ['user_id', 'day', 'facts'],
  sessions: ['user_id', 'started_at', 'day', 'cls', 'detail'],
  advice_log: ['user_id', 'as_of', 'engine_version', 'config_hash', 'level', 'advice', 'reasons', 'flags'],
};

const SAMPLE = process.env.ANALYSIS_JSON ?? '/home/claude/recovery-monitor/out/analysis.json';
describe.skipIf(!existsSync(SAMPLE))('saveAnalysis payloads', () => {
  it('match the table columns and always carry the user id', async () => {
    const { saveAnalysis } = await import('../src/app/cloud');
    const a = JSON.parse(readFileSync(SAMPLE, 'utf8'));
    await saveAnalysis('u-1', a, { name: 'export.zip', size: 1 });
    const tables = new Set(calls.map((c) => c.table));
    expect([...tables].sort()).toEqual(['advice_log', 'analyses_v2', 'daily_facts', 'exports', 'sessions']);
    for (const c of calls) {
      for (const r of c.rows) {
        for (const k of Object.keys(r)) expect(COLS[c.table]).toContain(k);
        for (const k of REQUIRED[c.table]) expect(r[k], `${c.table}.${k}`).not.toBeNull();
        expect(r.user_id).toBe('u-1');
      }
    }
    const days = calls.filter((c) => c.table === 'daily_facts').flatMap((c) => c.rows);
    expect(days.length).toBe(a.daily.length);
    expect(new Set(days.map((d) => d.day)).size).toBe(days.length);
    const ses = calls.filter((c) => c.table === 'sessions').flatMap((c) => c.rows);
    expect(new Set(ses.map((d) => d.started_at)).size).toBe(ses.length);
    expect(JSON.stringify(calls.find((c) => c.table === 'analyses_v2')!.rows[0]).length).toBeLessThan(2_000_000);
  });
  it('uploads nothing again when the same analysis is saved twice', async () => {
    const { saveAnalysis } = await import('../src/app/cloud');
    const a = JSON.parse(readFileSync(SAMPLE, 'utf8'));
    const r = await saveAnalysis('u-1', a, { name: 'export.zip', size: 1 });
    expect(r.uploaded).toEqual({ days: 0, sessions: 0 });
  });
});

describe('errors from Supabase', () => {
  it('read as words, not [object Object]', async () => {
    const { dbError } = await import('../src/app/cloud');
    expect(String(dbError({ message: 'new row violates row-level security policy', code: '42501', hint: '' }))).toBe('Error: new row violates row-level security policy · code 42501');
    expect(dbError({ message: 'TypeError: Load failed' }).message).toMatch(/connection dropped/);
    const e = new Error('kept');
    expect(dbError(e)).toBe(e);
  });
});

describe.skipIf(!existsSync(SAMPLE))('an upload that loses its connection', () => {
  it('sends the dropped rows again and finishes', async () => {
    const { saveAnalysis } = await import('../src/app/cloud');
    const a = JSON.parse(readFileSync(SAMPLE, 'utf8'));
    for (const k of Object.keys(stored)) delete stored[k];
    calls.length = 0;
    drop.daily_facts = 1;
    const r = await saveAnalysis('u-1', a, { name: 'export.zip', size: 1 });
    expect(drop.daily_facts).toBe(0);
    expect(r.uploaded.days).toBe(a.daily.length);
    expect(new Set(stored.daily_facts.map((d) => d.day)).size).toBe(a.daily.length);
  }, 15000);
});
