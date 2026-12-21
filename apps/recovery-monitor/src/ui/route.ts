// Hash routes: #today, #training/plan, #training/log, #insights/markers[/<id>], #insights/recovery,
// #insights/trends, #data, #data/method. Old single-word hashes redirect to their new homes.
export type Section = 'today' | 'training' | 'insights' | 'data';
export interface Route {
  section: Section;
  sub: string;
  id?: string;
}

export const SECTIONS: { id: Section; label: string; subs: { id: string; label: string }[] }[] = [
  { id: 'today', label: 'Today', subs: [] },
  { id: 'training', label: 'Training', subs: [{ id: 'plan', label: 'Plan' }, { id: 'log', label: 'Log' }] },
  { id: 'insights', label: 'Insights', subs: [{ id: 'markers', label: 'Markers' }, { id: 'recovery', label: 'Recovery' }, { id: 'trends', label: 'Trends' }] },
  { id: 'data', label: 'Data', subs: [{ id: 'yours', label: 'Your data' }, { id: 'method', label: 'How it works' }] },
];

const LEGACY: Record<string, string> = {
  markers: 'insights/markers',
  recovery: 'insights/recovery',
  trends: 'insights/trends',
  plan: 'training/plan',
  sessions: 'training/log',
  method: 'data/method',
};

/** A sign-in redirect puts the session in the hash (#access_token=… or #error=…). The router must leave it alone
 * so the auth client can read it; the client clears it afterwards. */
export const isAuthHash = (hash: string) => /(^|[#&])(access_token|refresh_token|error|error_description|error_code)=/.test(hash);

export function parseHash(hash: string): Route {
  if (isAuthHash(hash)) return { section: 'today', sub: '' };
  let h = decodeURIComponent(hash.replace(/^#/, '')).toLowerCase();
  if (LEGACY[h]) h = LEGACY[h];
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
  if (r.section === 'data' && sub === 'yours') return '#data';
  return `#${r.section}/${sub}${r.id ? '/' + r.id : ''}`;
}

export type Go = (r: Partial<Route> & { section: Section }) => void;
