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
  }
  return out;
}

export const isLegacy = (a: Analysis | null): a is UpgradedAnalysis & { legacy: { schema: number; engine: string } } => !!a && !!(a as UpgradedAnalysis).legacy;
