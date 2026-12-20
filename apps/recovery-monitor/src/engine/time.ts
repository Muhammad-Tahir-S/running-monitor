// Time helpers. All instants are epoch seconds (UTC). Local calendar days are
// integer day numbers (days since 1970-01-01 in local wall-clock time), using the
// UTC offset written in each Apple Health timestamp.

export const DAY = 86400;

/** Parse "YYYY-MM-DD HH:MM:SS +HHMM" (Apple Health export format). */
export function parseAppleDate(s: string): { t: number; off: number } {
  const y = +s.slice(0, 4), mo = +s.slice(5, 7), d = +s.slice(8, 10);
  const h = +s.slice(11, 13), mi = +s.slice(14, 16), se = +s.slice(17, 19);
  let off = 0;
  const z = s.slice(20).trim();
  if (z.length >= 5) {
    const sign = z[0] === '-' ? -1 : 1;
    off = sign * (+z.slice(1, 3) * 60 + +z.slice(3, 5));
  }
  const t = Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - off * 60;
  return { t, off };
}

/** Parse an ISO UTC timestamp such as "2025-06-24T17:03:34Z". */
export function parseIsoUtc(s: string): number {
  const y = +s.slice(0, 4), mo = +s.slice(5, 7), d = +s.slice(8, 10);
  const h = +s.slice(11, 13), mi = +s.slice(14, 16);
  const secStr = s.slice(17).replace(/Z$/, '');
  const se = parseFloat(secStr) || 0;
  return Date.UTC(y, mo - 1, d, h, mi, 0) / 1000 + se;
}

export function localDay(t: number, offMin: number): number {
  return Math.floor((t + offMin * 60) / DAY);
}

export function localHour(t: number, offMin: number): number {
  const s = (t + offMin * 60) % DAY;
  return (s < 0 ? s + DAY : s) / 3600;
}

export function dayToIso(day: number): string {
  const d = new Date(day * DAY * 1000);
  return d.toISOString().slice(0, 10);
}

export function isoToDay(iso: string): number {
  return Math.floor(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 / DAY);
}

/** Monday-based week start for a day number (1970-01-01 was a Thursday). */
export function weekStart(day: number): number {
  const dow = (day + 3) % 7; // 0 = Monday
  return day - (dow < 0 ? dow + 7 : dow);
}

export function monthKey(day: number): string {
  return dayToIso(day).slice(0, 7);
}

export function fmtDay(day: number): string {
  const d = new Date(day * DAY * 1000);
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${d.getUTCDate()} ${m} ${d.getUTCFullYear()}`;
}

/** "Tue 22 Dec 2026" */
export function fmtDayW(day: number): string {
  const d = new Date(day * DAY * 1000);
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${fmtDay(day)}`;
}
