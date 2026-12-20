import type { Route } from '../types';
import { parseIsoUtc } from '../time';

const PT = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g;
const ATTR_LAT = /\blat="([-0-9.eE]+)"/;
const ATTR_LON = /\blon="([-0-9.eE]+)"/;
const TIME = /<time>([^<]+)<\/time>/;
const SPEED = /<speed>([-0-9.eE]+)<\/speed>/;
const HACC = /<hAcc>([-0-9.eE]+)<\/hAcc>/;

/** Parse an Apple Health GPX route. Times in GPX are UTC. Points are sorted and de-duplicated by time. */
export function parseGpx(text: string): Route {
  const t: number[] = [], lat: number[] = [], lon: number[] = [], speed: number[] = [], hacc: number[] = [];
  PT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PT.exec(text))) {
    const attrs = m[1], body = m[2];
    const la = ATTR_LAT.exec(attrs), lo = ATTR_LON.exec(attrs), ti = TIME.exec(body);
    if (!la || !lo || !ti) continue;
    const sp = SPEED.exec(body), ha = HACC.exec(body);
    t.push(parseIsoUtc(ti[1]));
    lat.push(+la[1]);
    lon.push(+lo[1]);
    const s = sp ? +sp[1] : NaN;
    speed.push(s >= 0 ? s : NaN);
    hacc.push(ha ? +ha[1] : NaN);
  }
  const idx = t.map((_, i) => i).sort((a, b) => t[a] - t[b] || a - b);
  const keep: number[] = [];
  for (const i of idx) if (!keep.length || t[i] !== t[keep[keep.length - 1]]) keep.push(i);
  return {
    t: Float64Array.from(keep.map((i) => t[i])),
    lat: Float64Array.from(keep.map((i) => lat[i])),
    lon: Float64Array.from(keep.map((i) => lon[i])),
    speed: Float64Array.from(keep.map((i) => speed[i])),
    hacc: Float64Array.from(keep.map((i) => hacc[i])),
  };
}

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Per-second speed (m/s) between first and last point. Uses device speed where present,
 *  otherwise position-derived speed; gaps over 10 s are left as NaN. */
export function perSecondSpeed(r: Route): { t0: number; v: Float64Array; distM: number } {
  const n = r.t.length;
  if (n < 2) return { t0: n ? r.t[0] : 0, v: new Float64Array(0), distM: 0 };
  const t0 = Math.floor(r.t[0]);
  const len = Math.floor(r.t[n - 1]) - t0 + 1;
  const v = new Float64Array(len).fill(NaN);
  let dist = 0;
  for (let i = 1; i < n; i++) {
    const dt = r.t[i] - r.t[i - 1];
    if (dt <= 0) continue;
    const d = haversine(r.lat[i - 1], r.lon[i - 1], r.lat[i], r.lon[i]);
    if (dt <= 10) dist += d;
    const sp = Number.isFinite(r.speed[i]) ? r.speed[i] : d / dt;
    if (dt > 10) continue;
    const a = Math.floor(r.t[i - 1]) - t0 + 1, b = Math.floor(r.t[i]) - t0;
    for (let s = Math.max(a, 0); s <= b && s < len; s++) v[s] = sp;
  }
  if (Number.isFinite(r.speed[0])) v[0] = r.speed[0];
  return { t0, v, distM: dist };
}
