// Older saved analyses keep loading: an analysis made by an older engine is brought up to the current shape (new
// fields missing, never invented), and marked as legacy so the screens say so. Old analyses are never re-labelled as
// new: their status block is shown as it was, with a banner asking for a data update.
import type { Analysis } from '../engine/types';
import { ENGINE_VERSION, SCHEMA_VERSION } from '../engine/config';

export type UpgradedAnalysis = Analysis & { legacy?: { schema: number; engine: string } };

export function upgradeAnalysis(a: Analysis): UpgradedAnalysis {
  if (!a || typeof a !== 'object') return a;
  const schema = Number(a.schemaVersion) || 1;
  if (schema >= SCHEMA_VERSION && a.engineVersion === ENGINE_VERSION) return a;
  if (schema >= SCHEMA_VERSION && (a.sessions ?? []).every((x) => x.load)) return a;
  const out = { ...a } as UpgradedAnalysis;
  if (schema < SCHEMA_VERSION) {
    out.legacy = { schema, engine: String(a.engineVersion ?? '?') };
    // schema 1 → 2: easy-run readings and the status confidence/used fields did not exist; the screens hide what is
    // missing (the easy-run chart falls back to residualByRun)
    if (schema < 2) {
      const st = { ...(out.status as Record<string, unknown>) };
      const rec = { ...(st.recommendation as Record<string, unknown>) };
      rec.confidence = undefined;
      rec.used = undefined;
      st.recommendation = rec;
      out.status = st;
      out.easyRun = { ...(out.easyRun as Record<string, unknown>), readings: undefined };
    }
    // schema 2 → 3: recovery gaps per load band and activity; the old class rows are mapped to bands
    if (schema < 3) {
      const primary = out.primaryGroup ?? 'run';
      const legacy = (cls: string) => (cls === 'hard+long' ? 'very-high' : cls === 'long' ? 'mid' : 'high') as 'mid' | 'high' | 'very-high';
      out.recoveryGaps = (out.recoveryGaps ?? []).map((g) => {
        const old = g as unknown as { cls: string; easyDays: number; source: string; detail: string };
        const band = legacy(old.cls);
        return { key: `${band}·${primary}`, band, group: primary, easyDays: old.easyDays, personal: null, defaultDays: old.easyDays, nEff: NaN, nEvents: 0, prior: 'research', source: (old.source === 'your data' ? 'your data' : 'research default') as 'your data' | 'research default', detail: old.detail, cls: old.cls };
      });
      const st = { ...(out.status as Record<string, unknown>) };
      const rec = st.recovery as { lastDemanding: { date: string; cls: string; band?: string; group?: string } | null } | undefined;
      if (rec?.lastDemanding) st.recovery = { ...rec, lastDemanding: { ...rec.lastDemanding, band: legacy(rec.lastDemanding.cls), group: primary } };
      out.status = st;
    }
  }
  // schema 4 → 5 (engine 0.12): no change of shape (new fields are optional); records and run metrics were computed
  // differently, so the analysis keeps the legacy banner until the export is analysed again
  // schema 5 → 6 (engine 0.13): no change of shape; recovery days, walking heart rate and effort evidence were
  // computed differently, so the analysis keeps the legacy banner until the export is analysed again
  // schema 7 → 8 (engine 0.15): no change of shape (the new recovery source 'pre-break' and 'blend' only appear in
  // new analyses); walking heart rate and the recovery margin were computed differently, so the analysis keeps the
  // legacy banner until the export is analysed again
  // engine < 0.8: no session load; the screens fall back to TRIMP
  if (out.sessions?.some((x) => !x.load)) out.sessions = out.sessions.map((x) => (x.load ? x : ({ ...x, load: { trimp: x.trimp, srpe: NaN, effortUsed: NaN, effortAssumed: false, factor: { value: NaN, source: 'none', detail: '', window: '', n: 0, confidence: 'default' }, load: x.trimp, basis: 'trimp' } } as typeof x)));
  return out;
}

export const isLegacy = (a: Analysis | null): a is UpgradedAnalysis & { legacy: { schema: number; engine: string } } => !!a && !!(a as UpgradedAnalysis).legacy;
