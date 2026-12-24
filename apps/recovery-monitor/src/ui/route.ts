// Hash routes: #today, #recovery/markers[/<id>], #recovery/days, #recovery/trends, #recovery/journal,
// #performance/run[/<workout id>], #performance/compare[/<workout id>], #performance/progress, #performance/records, #performance/activities, #performance/log, #plan, #data,
// #data/method. Older hashes redirect to their new homes.
export type Section = 'today' | 'recovery' | 'performance' | 'plan' | 'data';
export interface Route {
  section: Section;
  sub: string;
  id?: string;
}

export const SECTIONS: { id: Section; label: string; subs: { id: string; label: string }[] }[] = [
  { id: 'today', label: 'Today', subs: [] },
  { id: 'recovery', label: 'Recovery', subs: [{ id: 'markers', label: 'Markers' }, { id: 'days', label: 'Easy days' }, { id: 'trends', label: 'Trends' }, { id: 'journal', label: 'Journal' }] },
  { id: 'performance', label: 'Performance', subs: [{ id: 'run', label: 'Run' }, { id: 'compare', label: 'Compare' }, { id: 'progress', label: 'Progress' }, { id: 'records', label: 'Records' }, { id: 'activities', label: 'Activities' }, { id: 'log', label: 'Log' }] },
  { id: 'plan', label: 'Plan', subs: [] },
  { id: 'data', label: 'Data', subs: [{ id: 'yours', label: 'Your data' }, { id: 'method', label: 'How it works' }] },
];

const LEGACY: Record<string, string> = {
  markers: 'recovery/markers',
  trends: 'recovery/trends',
  plan: 'plan',
  sessions: 'performance/log',
  method: 'data/method',
  'insights/markers': 'recovery/markers',
  'insights/recovery': 'recovery/days',
  'insights/trends': 'recovery/trends',
  insights: 'recovery/markers',
  'training/plan': 'plan',
  'training/log': 'performance/log',
  training: 'plan',
};

/** A sign-in redirect puts the session in the hash (#access_token=… or #error=…). The router must leave it alone
 * so the auth client can read it; the client clears it afterwards. */
export const isAuthHash = (hash: string) => /(^|[#&])(access_token|refresh_token|error|error_description|error_code)=/.test(hash);

export function parseHash(hash: string): Route {
  if (isAuthHash(hash)) return { section: 'today', sub: '' };
  let h = decodeURIComponent(hash.replace(/^#/, '')).toLowerCase();
  const two = h.split('/').slice(0, 2).join('/');
  if (LEGACY[two] && LEGACY[two] !== two) h = LEGACY[two] + h.slice(two.length);
  else if (LEGACY[h]) h = LEGACY[h];
  const [s, sub, id] = h.split('/');
  const sec = SECTIONS.find((x) => x.id === s);
  if (!sec) return { section: 'today', sub: '' };
  const subOk = sec.subs.find((x) => x.id === sub);
  return { section: sec.id, sub: subOk ? subOk.id : sec.subs[0]?.id ?? '', id: subOk && id ? id : undefined };
}

export function toHash(r: Route): string {
  if (r.section === 'today') return '#today';
  const sec = SECTIONS.find((x) => x.id === r.section)!;
  const sub = r.sub || sec.subs[0]?.id;
  if (!sub) return `#${r.section}`;
  if (r.section === 'data' && sub === 'yours') return '#data';
  return `#${r.section}/${sub}${r.id ? '/' + r.id : ''}`;
}

export type Go = (r: Partial<Route> & { section: Section }) => void;

/** Views that need runs. Without a run in the export they are hidden, and their routes fall through to the next view. */
const RUN_ONLY = new Set(['performance/run', 'performance/compare', 'performance/progress', 'performance/records']);

/** The views of a section this export has data for. */
export function visibleSubs(section: Section, hasRuns: boolean) {
  const sec = SECTIONS.find((x) => x.id === section)!;
  return sec.subs.filter((x) => hasRuns || !RUN_ONLY.has(`${section}/${x.id}`));
}
