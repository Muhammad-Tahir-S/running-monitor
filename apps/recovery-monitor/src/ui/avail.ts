// What this analysis has data for, so screens show only what the export supports.
import type { Analysis, MarkerEval } from '../engine/types';
import { markerById } from '../engine/markers';

/** At least one run with enough data for the run views (Performance › Run, Progress, Records). */
export const hasRunPerf = (a: Analysis) => (a.performance?.runs?.length ?? 0) > 0;

/** At least one running workout in the export. Older analyses without the availability list count as having runs. */
export const hasRuns = (a: Analysis) => (a.available?.runs ? a.available.runs.n > 0 : true);

/** Markers to list: run-based markers only when the export has runs. */
export const shownEvals = (a: Analysis): MarkerEval[] => (hasRuns(a) ? a.evaluation : a.evaluation.filter((e) => markerById(e.id).kind !== 'run'));
