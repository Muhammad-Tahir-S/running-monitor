// Presentation-only formatting. Nothing here feeds the analysis: engine strings, the Markdown report and the
// hashes stay exactly as the engine wrote them; the UI shows a tidied copy.

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;

export const isoMs = (iso: string) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
export const isoAdd = (iso: string, days: number) => new Date(isoMs(iso) + days * DAY_MS).toISOString().slice(0, 10);
export const isoDiff = (a: string, b: string) => Math.round((isoMs(a) - isoMs(b)) / DAY_MS); // a − b in days
export const isoFromDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const dayFromIso = (iso: string) => Math.round(isoMs(iso) / DAY_MS);

/** The device's local date. Display only: it never feeds the analysis. */
export function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Sat 19 Dec"; the year is added when the date is more than 300 days from `ref`. */
export function fmtDate(iso: string, ref?: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = new Date(isoMs(iso));
  const far = ref ? Math.abs(isoDiff(iso, ref)) > 300 : false;
  const y = opts.year ?? far;
  return `${opts.weekday === false ? '' : WD[d.getUTCDay()] + ' '}${d.getUTCDate()} ${MO[d.getUTCMonth()]}${y ? ' ' + d.getUTCFullYear() : ''}`;
}
/** "24 Jun 2025 – 20 Dec 2026" */
export const fmtSpan = (a: string, b: string) => `${fmtDate(a, undefined, { weekday: false, year: true })} – ${fmtDate(b, undefined, { weekday: false, year: true })}`;
/** "Sep" or "Sep ’26" (year on January and when asked) */
export function fmtMonth(iso: string, withYear = false): string {
  const d = new Date(isoMs(iso));
  return `${MO[d.getUTCMonth()]}${withYear || d.getUTCMonth() === 0 ? ` ’${String(d.getUTCFullYear()).slice(2)}` : ''}`;
}
export const weekdayShort = (iso: string) => WD[new Date(isoMs(iso)).getUTCDay()];
export const dayOfMonth = (iso: string) => new Date(isoMs(iso)).getUTCDate();

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "in 2 days", "tomorrow", "today", "2 days ago" */
export function relDays(n: number): string {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

const MONTHS = MO.join('|');
const WDS = WD.join('|');

/**
 * Tidy an engine sentence for display: ISO dates → "Sat 19 Dec", same-year dates lose the year, "day(s)" is
 * pluralised, the first letter is capitalised, and a few phrasings read more naturally.
 */
export function tidy(s: string, ref?: string): string {
  let t = s;
  t = t.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (_m, iso: string) => fmtDate(iso, ref));
  t = t.replace(/\b(\d{4})-(\d{2})\b(?!-)/g, (m, y: string, mo: string) => (+mo >= 1 && +mo <= 12 ? `${MO[+mo - 1]} ${y}` : m));
  t = t.replace(new RegExp(`\\b((?:${WDS}) )?(\\d{1,2}) (${MONTHS}) (\\d{4})\\b`, 'g'), (m, wd: string | undefined, dd: string, mon: string, yy: string) => {
    const iso = `${yy}-${String(MO.indexOf(mon) + 1).padStart(2, '0')}-${dd.padStart(2, '0')}`;
    if (!ref || Math.abs(isoDiff(iso, ref)) > 300) return m;
    return `${wd ?? ''}${dd} ${mon}`;
  });
  t = t.replace(/(\d+)((?:\s+[a-z+]+)?)\s+day\(s\)/g, (_m, n: string, mid: string) => `${n}${mid} ${n === '1' ? 'day' : 'days'}`);
  t = t.replace(/day\(s\)/g, 'days');
  t = t.replace(/\b1 days\b/g, '1 day');
  t = t.replace(/second-highest session peak of (\d+)/, 'your second-highest peak across $1 sessions');
  t = t.replace(/(\d+)-(\d+)/g, '$1–$2');
  t = t.replace(/(^|[\s(])-(\d)/g, '$1−$2');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export const signed = (v: number, d = 1) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}` : '—');
export const fixed = (v: unknown, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');
export const percent = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');

/** A change in ln units (HRV) shown as a % change: exp(Δ) − 1. Display transform only. */
export const lnToPct = (d: number) => (Math.exp(d) - 1) * 100;
export const isLn = (unit: string) => unit.startsWith('ln');

/** Value of a deviation in readable units: HRV as %, everything else in its own unit. */
export function deviation(value: number, unit: string, decimals: number): string {
  if (!Number.isFinite(value)) return '—';
  if (isLn(unit)) return `${signed(lnToPct(value), 0)}%`;
  return `${signed(value, decimals)} ${unit}`;
}

export type Level = 'green' | 'amber' | 'red' | 'na';
/** Plain words for a marker's state, from the engine's own level and the marker's expected direction. */
export function levelWord(level: Level, dir: number, value: number): string {
  if (level === 'na') return 'No recent data';
  if (level === 'green') return 'Normal';
  const up = dir > 0 || (dir === 0 && value > 0);
  const way = dir === 0 && !Number.isFinite(value) ? 'Away from usual' : up ? 'Higher than usual' : 'Lower than usual';
  if (level === 'amber') return way;
  return dir === 0 ? 'Far from usual' : up ? 'Much higher than usual' : 'Much lower than usual';
}

/** Short marker names for tight spaces (chart rows). */
export function compactLabel(l: string): string {
  return l
    .replace(' at matched speed', '')
    .replace(' during sleep', '')
    .replace(/heart rate/gi, 'HR')
    .replace(' (ln RMSSD)', '')
    .replace(' (ln SDNN, Apple)', ' (Apple SDNN)')
    .replace('temperature', 'temp.')
    .replace('Breathing disturbances', 'Breathing disturb.');
}

export const LEVEL_NAME: Record<string, string> = { green: 'Clear', amber: 'Caution', red: 'Alert', none: 'No call', na: 'No data' };
export const TIER_NAME: Record<string, string> = { dependable: 'Dependable', supporting: 'Supporting', 'too-noisy': 'Too noisy', insufficient: 'Not enough data' };
export const CLASS_NAME: Record<string, string> = { hard: 'Hard', 'hard+long': 'Hard + long', long: 'Long', easy: 'Easy', nodata: 'No HR data', 'run-nodata': 'No HR data', other: 'Not training' };
export const GROUP_NAME: Record<string, string> = { run: 'Running', walk: 'Walking', cycle: 'Cycling', swim: 'Swimming', cardio: 'Cardio', strength: 'Strength', intervals: 'Intervals', sport: 'Sport', recovery: 'Yoga and stretching', other: 'Other' };
export const STRUCTURE_NAME: Record<string, string> = { steady: 'Steady', progressive: 'Progressive', variable: 'Variable', 'run-walk': 'Run–walk', intervals: 'Intervals', race: 'Race', unknown: 'Unknown structure' };
/** "Run–walk 4:1", "Intervals medium", "Steady": the pattern when there is one, else the family. */
export const structureName = (st?: { family: string; pattern: string | null } | null) =>
  !st ? '' : st.pattern ? st.pattern.replace(/^run-walk/, 'Run–walk').replace(/^intervals/, 'Intervals') : (STRUCTURE_NAME[st.family] ?? st.family);
/** a family key ('steady', 'run-walk 4:1') in words */
export const familyName = (k: string) => structureName({ family: k.startsWith('run-walk') ? 'run-walk' : k, pattern: k.includes(' ') ? k : null });
export const clsVar = (c: string) => `var(--cls-${c === 'hard+long' ? 'hardlong' : c === 'run-nodata' || c === 'nodata' ? 'other' : c})`;
