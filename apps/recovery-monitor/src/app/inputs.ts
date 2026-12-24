// In-app inputs (profile corrections, effort ratings): stored on this device (IndexedDB) and, when signed in, in the
// account (table user_inputs). They apply at the next analysis, because the raw export is not kept (METHOD §10).
import { createContext, useContext } from 'react';
import type { UserInputs } from '../engine/analyze';

export interface InputsApi {
  inputs: UserInputs;
  setProfile: (p: UserInputs['profile']) => Promise<void>;
  rate: (start: string, effort: number) => Promise<void>;
}

export const InputsContext = createContext<InputsApi | null>(null);
export const useInputs = () => useContext(InputsContext);

/** The rating saved in the app for a workout start (ISO, to the minute), if any. */
export function appRating(inputs: UserInputs | undefined, startEpochS: number): number | undefined {
  const m = Math.floor((startEpochS * 1000) / 60000);
  return inputs?.efforts?.find((e) => Math.floor(Date.parse(e.start) / 60000) === m)?.effort;
}

/** The highest version counter among the inputs (0 when none). */
export const maxVersion = (inputs: UserInputs | null | undefined) => Math.max(0, inputs?.profile?.v ?? 0, ...(inputs?.efforts ?? []).map((e) => e.v ?? 0));

/** Adds or replaces the rating for one workout start, stamped with a version one above every version this device has
 * seen (`v`, for syncing) and the time it was made (`at`, a tie-break only). */
export function withRating(inputs: UserInputs, start: string, effort: number, at = new Date().toISOString()): UserInputs {
  const m = Math.floor(Date.parse(start) / 60000);
  const efforts = (inputs.efforts ?? []).filter((e) => Math.floor(Date.parse(e.start) / 60000) !== m);
  return { ...inputs, efforts: [...efforts, { start, effort, at, v: maxVersion(inputs) + 1 }].sort((a, b) => a.start.localeCompare(b.start)) };
}

/** Sets (or clears) the profile correction, stamped like a rating. A cleared profile keeps its `v` and `at`. */
export function withProfile(inputs: UserInputs, p: { dob?: string; sex?: 'male' | 'female' } | undefined, at = new Date().toISOString()): UserInputs {
  return { ...inputs, profile: { ...(p?.dob ? { dob: p.dob } : {}), ...(p?.sex ? { sex: p.sex } : {}), at, v: maxVersion(inputs) + 1 } };
}

/** Whether the profile actually corrects something (a cleared profile only carries its time). */
export const hasProfile = (inputs: UserInputs | undefined) => !!(inputs?.profile?.dob || inputs?.profile?.sex);

// ---- syncing between this device and the account (review I6, round 3 M9) ----
// Each rating and the profile carry a version counter (`v`) and the time they were set (`at`). A new edit's version
// is one above every version the device has seen, the account's included after a sync, so an edit made after seeing
// another device's edit always wins, whatever either device's clock says (a fast clock no longer wins every conflict).
// Only edits made on two devices without a sync in between tie on `v`; those fall back to `at`, then to this device.
// Local and remote are merged, never replaced: ratings are a union keyed by workout start (to the minute). A cleared
// profile keeps its `v` and `at`, so clearing also syncs. The engine ignores `v` and `at` (engineInputs).

const minuteOf = (iso: string) => Math.floor(Date.parse(iso) / 60000);
const atOf = (x?: { at?: string }) => (x?.at ? Date.parse(x.at) || 0 : 0);
/** > 0 when x is the newer edit: the higher version, then the later time. An edit without a version (written by an
 * older build) is compared by time alone, so it is not lost to every versioned edit (round 4, M8). */
export const newer = (x?: { at?: string; v?: number }, y?: { at?: string; v?: number }) =>
  (x?.v === undefined || y?.v === undefined ? 0 : x.v - y.v) || atOf(x) - atOf(y);

export function mergeInputs(local: UserInputs, remote: UserInputs | null): UserInputs {
  if (!remote) return local;
  const out: UserInputs = { ...remote, ...local };
  // profile: newer `at` wins; equal (or both undated): this device's, if it has one
  const lp = local.profile, rp = remote.profile;
  out.profile = !lp ? rp : !rp ? lp : newer(rp, lp) > 0 ? rp : lp;
  if (!out.profile) delete out.profile;
  const by = new Map<number, NonNullable<UserInputs['efforts']>[number]>();
  for (const e of remote.efforts ?? []) by.set(minuteOf(e.start), e);
  for (const e of local.efforts ?? []) {
    const k = minuteOf(e.start), r = by.get(k);
    if (!r || newer(e, r) >= 0) by.set(k, e);
  }
  const efforts = [...by.values()].sort((a, b) => a.start.localeCompare(b.start));
  if (efforts.length) out.efforts = efforts;
  else delete out.efforts;
  return out;
}

const canon = (x: unknown): string => (Array.isArray(x) ? `[${x.map(canon).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${k}:${canon((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x ?? null));
/** Same profile and ratings (sync fields included). */
export const sameInputs = (a: UserInputs | null, b: UserInputs | null) =>
  canon({ p: a?.profile ?? null, e: [...(a?.efforts ?? [])].sort((x, y) => x.start.localeCompare(y.start)) }) === canon({ p: b?.profile ?? null, e: [...(b?.efforts ?? [])].sort((x, y) => x.start.localeCompare(y.start)) });

export interface InputsRemote {
  /** the account's inputs; null when the account could not be read (offline, or the table is missing) */
  load: () => Promise<UserInputs | null>;
  save: (x: UserInputs) => Promise<void>;
}

/**
 * Read-merge-write: merges what this device has with the account, and writes the merged inputs back when they differ.
 * Never writes when the account could not be read (that would drop ratings made on another device). Returns the
 * merged inputs, whether this device still has changes the account lacks, and the error to show, if any.
 */
export async function syncInputs(local: UserInputs, pending: boolean, remote: InputsRemote): Promise<{ inputs: UserInputs; pending: boolean; error: string | null }> {
  let r: UserInputs | null;
  try {
    r = await remote.load();
  } catch (e) {
    r = null;
    void e;
  }
  if (!r) return { inputs: local, pending, error: pending ? 'Your ratings and corrections are saved on this device; your account could not be reached, so they will sync next time.' : null };
  const merged = mergeInputs(local, r);
  if (sameInputs(merged, r)) return { inputs: merged, pending: false, error: null };
  try {
    await remote.save(merged);
    return { inputs: merged, pending: false, error: null };
  } catch (e) {
    return { inputs: merged, pending: true, error: `Saved on this device only: your account could not be updated (${e instanceof Error ? e.message : String(e)}). It will sync next time.` };
  }
}
