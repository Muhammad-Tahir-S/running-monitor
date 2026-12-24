// Round 2, review I5 and I6: where analyses are stored (the stable app must never pick up a newer schema) and how
// in-app inputs sync (merged, never silently lost).
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const missing = new Set<string>();
const writes: { table: string; op: string; row?: Row }[] = [];
function query(name: string) {
  let rows = () => db[name] ?? [];
  const filters: ((r: Row) => boolean)[] = [];
  const order: [string, boolean][] = [];
  let lim = Infinity;
  const err = () => (missing.has(name) ? { code: 'PGRST205', message: `Could not find the table 'public.${name}' in the schema cache` } : null);
  const result = () => {
    let xs = rows().filter((r) => filters.every((f) => f(r)));
    for (const [k, asc] of [...order].reverse()) xs = [...xs].sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : String(a[k]) > String(b[k]) ? 1 : 0) * (asc ? 1 : -1));
    return xs.slice(0, lim);
  };
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
    lte: (k: string, v: number) => (filters.push((r) => Number(r[k]) <= v), q),
    in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
    not: () => q,
    order: (k: string, o?: { ascending?: boolean }) => (order.push([k, o?.ascending !== false]), q),
    limit: (n: number) => ((lim = n), q),
    range: (a: number, b: number) => Promise.resolve({ data: err() ? null : result().slice(a, b + 1), error: err() }),
    maybeSingle: () => Promise.resolve(err() ? { data: null, error: err() } : { data: result()[0] ?? null, error: null }),
    then: (res: (x: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: err() ? null : result(), error: err() }).then(res, rej),
    upsert: (r: Row | Row[]) => {
      if (missing.has(name)) return Object.assign(Promise.resolve({ data: null, error: err() }), { select: () => ({ single: () => Promise.resolve({ data: null, error: err() }) }) });
      for (const row of Array.isArray(r) ? r : [r]) {
        writes.push({ table: name, op: 'upsert', row });
        const key = name.startsWith('analyses') ? 'engine_version' : name === 'daily_facts' ? 'day' : name === 'sessions' ? 'started_at' : 'user_id';
        db[name] = [...(db[name] ?? []).filter((x) => x[key] !== row[key]), row];
      }
      return Object.assign(Promise.resolve({ data: null, error: null }), { select: () => ({ single: () => Promise.resolve({ data: { id: 7 }, error: null }) }) });
    },
    delete: () => {
      const d: Record<string, unknown> = {
        eq: (k: string, v: unknown) => {
          writes.push({ table: name, op: 'delete' });
          db[name] = (db[name] ?? []).filter((r) => r[k] !== v);
          return Promise.resolve({ data: null, error: null });
        },
      };
      return d;
    },
  };
  void rows;
  rows = () => db[name] ?? [];
  return q;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: query, auth: {} }) }));

const analysis = (engineVersion: string, schemaVersion: number, asOf: string) => ({
  schemaVersion, engineVersion, configHash: 'c', inputFingerprint: 'f', generatedFor: { asOf, firstDay: asOf, lastDay: asOf },
  daily: [], sessions: [], earlierSessions: [], evaluation: [], recoveryGaps: [], status: { recommendation: { level: 'green', text: '', reasons: [] }, flags: [] },
});

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  missing.clear();
  writes.length = 0;
});

describe('I5: analyses the stable app cannot render are never where it looks', () => {
  it('stores this build\'s analysis in analyses_v3 with its schema, never in analyses_v2', async () => {
    const { saveAnalysis } = await import('../src/app/cloud');
    const { ENGINE_VERSION, SCHEMA_VERSION } = await import('../src/engine/config');
    const r = await saveAnalysis('u-1', analysis(ENGINE_VERSION, SCHEMA_VERSION, '2026-12-24') as never);
    expect(r.accountRow).toBe('saved');
    expect(writes.some((w) => w.table === 'analyses_v2')).toBe(false);
    expect(db.analyses_v3).toHaveLength(1);
    expect(db.analyses_v3[0]).toMatchObject({ user_id: 'u-1', engine_version: ENGINE_VERSION, schema_version: SCHEMA_VERSION });
  });
  it('moves earlier preview rows out of analyses_v2 and leaves the stable app\'s own row', async () => {
    db.analyses_v2 = [
      { user_id: 'u-1', engine_version: '0.4.0', as_of: '2026-11-01', config_hash: 'a', export_id: 1, result: analysis('0.4.0', 1, '2026-11-01'), updated_at: '2026-11-01' },
      { user_id: 'u-1', engine_version: '0.10.1', as_of: '2026-12-20', config_hash: 'b', export_id: 2, result: analysis('0.10.1', 3, '2026-12-20'), updated_at: '2026-12-20' },
    ];
    const { saveAnalysis } = await import('../src/app/cloud');
    const { ENGINE_VERSION, SCHEMA_VERSION } = await import('../src/engine/config');
    await saveAnalysis('u-1', analysis(ENGINE_VERSION, SCHEMA_VERSION, '2026-12-24') as never);
    expect(db.analyses_v2.map((r) => r.engine_version)).toEqual(['0.4.0']);
    expect(db.analyses_v3.map((r) => r.engine_version).sort()).toEqual([ENGINE_VERSION, '0.10.1'].sort());
  });
  it('without migration 0005 it says so and still writes nothing to analyses_v2', async () => {
    missing.add('analyses_v3');
    const { saveAnalysis } = await import('../src/app/cloud');
    const { ENGINE_VERSION, SCHEMA_VERSION } = await import('../src/engine/config');
    const r = await saveAnalysis('u-1', analysis(ENGINE_VERSION, SCHEMA_VERSION, '2026-12-24') as never);
    expect(r.accountRow).toBe('unavailable');
    expect(writes.some((w) => w.table === 'analyses_v2')).toBe(false);
  });
  it('never loads an analysis of a later schema', async () => {
    const { loadAnalysis } = await import('../src/app/cloud');
    const { SCHEMA_VERSION } = await import('../src/engine/config');
    db.analyses_v3 = [{ engine_version: '9.0.0', schema_version: SCHEMA_VERSION + 1, as_of: '2027-01-01', updated_at: '2027-01-01', result: analysis('9.0.0', SCHEMA_VERSION + 1, '2027-01-01') }];
    db.analyses_v2 = [{ engine_version: '0.4.0', as_of: '2026-11-01', updated_at: '2026-11-01', result: analysis('0.4.0', 1, '2026-11-01') }];
    const a = await loadAnalysis();
    expect(a?.engineVersion).toBe('0.4.0');
  });
});

describe('I6: in-app inputs are merged, and save failures are said', () => {
  it('a stale account row does not overwrite a newer rating made on this device', async () => {
    const { syncInputs } = await import('../src/app/inputs');
    const local = { efforts: [{ start: '2026-12-01T07:00:00.000Z', effort: 8, at: '2026-12-02T10:00:00.000Z' }] };
    const remote = { efforts: [{ start: '2026-12-01T07:00:00.000Z', effort: 3, at: '2026-12-01T10:00:00.000Z' }, { start: '2026-11-20T07:00:00.000Z', effort: 5, at: '2026-11-21T10:00:00.000Z' }] };
    const saved: unknown[] = [];
    const r = await syncInputs(local, true, { load: async () => remote, save: async (x) => void saved.push(x) });
    expect(r.inputs.efforts!.map((e) => e.effort)).toEqual([5, 8]);
    expect(saved).toHaveLength(1);
    expect(r.pending).toBe(false);
  });
  it('a newer profile on another device wins over an older one here', async () => {
    const { mergeInputs } = await import('../src/app/inputs');
    const m = mergeInputs({ profile: { sex: 'male', at: '2026-12-01T00:00:00Z' } }, { profile: { sex: 'female', at: '2026-12-03T00:00:00Z' } });
    expect(m.profile!.sex).toBe('female');
  });
  it('a failed save is reported and kept pending', async () => {
    const { syncInputs } = await import('../src/app/inputs');
    const r = await syncInputs({ efforts: [{ start: '2026-12-01T07:00:00.000Z', effort: 8, at: '2026-12-02T10:00:00.000Z' }] }, true, {
      load: async () => ({}),
      save: async () => {
        throw new Error('network down');
      },
    });
    expect(r.pending).toBe(true);
    expect(r.error).toMatch(/this device only.*network down/);
  });
  it('never writes when the account could not be read', async () => {
    const { syncInputs } = await import('../src/app/inputs');
    let saves = 0;
    const r = await syncInputs({ efforts: [{ start: '2026-12-01T07:00:00.000Z', effort: 8 }] }, true, { load: async () => null, save: async () => void saves++ });
    expect(saves).toBe(0);
    expect(r.pending).toBe(true);
    expect(r.error).toMatch(/could not be reached/);
  });
  it('loadInputs returns null (not {}) when the table is missing, and drops malformed ratings', async () => {
    const { loadInputs } = await import('../src/app/cloud');
    missing.add('user_inputs');
    expect(await loadInputs()).toBeNull();
    missing.clear();
    db.user_inputs = [{ user_id: 'u-1', profile: { dob: '1990-01-01', at: '2026-12-01T00:00:00Z' }, efforts: [{ start: 'nope', effort: 5 }, { start: '2026-12-01T07:00:00.000Z', effort: 11 }, { start: '2026-12-01T07:00:00.000Z', effort: 6 }] }];
    expect(await loadInputs()).toEqual({ profile: { dob: '1990-01-01', at: '2026-12-01T00:00:00Z' }, efforts: [{ start: '2026-12-01T07:00:00.000Z', effort: 6 }] });
  });
  it('the engine ignores sync times: same result hash with or without them', async () => {
    const { inputsHash } = await import('../src/engine/analyze');
    expect(inputsHash({ profile: { sex: 'male', at: '2026-12-01T00:00:00Z' }, efforts: [{ start: 's', effort: 4, at: 'x' }] })).toBe(inputsHash({ profile: { sex: 'male' }, efforts: [{ start: 's', effort: 4 }] }));
    expect(inputsHash({ profile: { at: '2026-12-01T00:00:00Z' } })).toBe(inputsHash({}));
  });
});
