// Streaming handler for Apple Health export.xml. Keeps only the record types the
// analysis needs, plus counts for the data audit.
import { SaxesParser } from 'saxes';
import { parseAppleDate } from '../time';
import { Hasher } from '../stats';
import type { HrvSeries, RawData, RawWorkout, Series, SleepSeries, SourceInfo } from '../types';

export const KEPT_TYPES = [
  'HeartRate',
  'RestingHeartRate',
  'WalkingHeartRateAverage',
  'RespiratoryRate',
  'AppleSleepingWristTemperature',
  'OxygenSaturation',
  'AppleSleepingBreathingDisturbances',
  'HeartRateRecoveryOneMinute',
  'VO2Max',
  'EstimatedWorkoutEffortScore',
  'WorkoutEffortScore',
];

function shortType(t: string): string {
  for (const p of ['HKQuantityTypeIdentifier', 'HKCategoryTypeIdentifier', 'HKDataType', 'HKWorkoutActivityType'])
    if (t.startsWith(p)) return t.slice(p.length);
  return t;
}

const emptySeries = (): Series => ({ t: [], t2: [], v: [], off: [], src: [] });

const DEV_RE = /name:([^,]*),[^>]*?model:([^,]*), hardware:([^,]*), software:([^,>]*)/;

/** Seconds of day from a beat time such as "9:19:03.49 pm" or "21:19:03.49". */
function beatSeconds(s: string): number {
  const m = /(\d{1,2})[:.](\d{2})[:.](\d{2}(?:[.,]\d+)?)\s*([aApP])?/.exec(s);
  if (!m) return NaN;
  let h = +m[1];
  const mi = +m[2], se = parseFloat(m[3].replace(',', '.'));
  if (m[4]) {
    const pm = m[4].toLowerCase() === 'p';
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  return h * 3600 + mi * 60 + se;
}

export function beatStats(times: number[]): { rmssd: number; sdnn: number; n: number } {
  const n = times.length;
  if (n < 20) return { rmssd: NaN, sdnn: NaN, n };
  const rr: number[] = [];
  for (let i = 1; i < n; i++) {
    let d = times[i] - times[i - 1];
    if (d < -43200) d += 86400;
    rr.push(d * 1000);
  }
  const sorted = [...rr].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const good = rr.map((x) => x > 300 && x < 2000 && Math.abs(x - med) < 0.25 * med);
  let ss = 0, pairs = 0;
  for (let i = 1; i < rr.length; i++)
    if (good[i] && good[i - 1]) {
      ss += (rr[i] - rr[i - 1]) ** 2;
      pairs++;
    }
  const g = rr.filter((_, i) => good[i]);
  const gm = g.reduce((a, b) => a + b, 0) / (g.length || 1);
  const sdnn = g.length > 1 ? Math.sqrt(g.reduce((a, b) => a + (b - gm) ** 2, 0) / (g.length - 1)) : NaN;
  return { rmssd: pairs > 10 ? Math.sqrt(ss / pairs) : NaN, sdnn, n };
}

export class ExportXmlParser {
  private sax = new SaxesParser({ xmlns: false, position: false });
  private decoder = new TextDecoder('utf-8');
  private stack: string[] = [];
  private sources: SourceInfo[] = [];
  private sourceIdx = new Map<string, number>();
  records: Record<string, Series> = {};
  hrv: HrvSeries = { ...emptySeries(), rmssd: [], sdnnBeats: [], nBeats: [] };
  sleep: SleepSeries = { ...emptySeries(), stage: [], tz: [] };
  workouts: RawWorkout[] = [];
  counts: Record<string, Record<string, number>> = {};
  devices: Record<string, Record<string, number>> = {};
  exportDate: string | null = null;
  bytes = 0;
  hasher = new Hasher();
  // per-element state
  private curRecord: { type: string; t: number; t2: number; off: number; v: number; src: number; value: string } | null = null;
  private curBeats: number[] | null = null;
  private curRecordTz: string | null = null;
  private curWorkout: RawWorkout | null = null;
  private skipDepth = 0;

  constructor() {
    for (const k of KEPT_TYPES) this.records[k] = emptySeries();
    this.sax.on('opentag', (tag) => this.open(tag.name, tag.attributes as Record<string, string>));
    this.sax.on('closetag', (tag) => this.close(tag.name));
    this.sax.on('error', (e) => {
      throw e;
    });
  }

  write(chunk: Uint8Array, final = false) {
    this.bytes += chunk.length;
    const s = this.decoder.decode(chunk, { stream: !final });
    if (s) this.sax.write(s);
    if (final) this.sax.close();
  }

  private source(name: string, device: string | undefined): number {
    let i = this.sourceIdx.get(name);
    if (i === undefined) {
      i = this.sources.length;
      this.sourceIdx.set(name, i);
      this.sources.push({ name, isWatch: /watch/i.test(name) });
    }
    if (!this.sources[i].isWatch && device && /model:Watch/.test(device)) this.sources[i].isWatch = true;
    return i;
  }

  private open(name: string, a: Record<string, string>) {
    const parent = this.stack[this.stack.length - 1];
    this.stack.push(name);
    if (this.skipDepth) {
      this.skipDepth++;
      return;
    }
    if (name === 'ExportDate') {
      this.exportDate = a.value ?? null;
      return;
    }
    if (name === 'Record') {
      if (parent !== 'HealthData') {
        this.skipDepth = 1; // nested copies inside Workout / Correlation
        return;
      }
      const type = shortType(a.type || '');
      const month = (a.startDate || '').slice(0, 7);
      const c = (this.counts[type] ||= {});
      c[month] = (c[month] || 0) + 1;
      const keep = type in this.records || type === 'HeartRateVariabilitySDNN' || type === 'SleepAnalysis';
      if (!keep) {
        this.skipDepth = 1;
        return;
      }
      const s = parseAppleDate(a.startDate), e = parseAppleDate(a.endDate);
      const src = this.source(a.sourceName || '?', a.device);
      const v = parseFloat(a.value);
      this.curRecord = { type, t: s.t, t2: e.t, off: s.off, v, src, value: a.value || '' };
      this.curRecordTz = null;
      if (type === 'HeartRateVariabilitySDNN') this.curBeats = [];
      if (type === 'HeartRate' && this.sources[src].isWatch && a.device) {
        const m = DEV_RE.exec(a.device);
        if (m) {
          const d = (this.devices[month] ||= {});
          const key = `${m[3]} ${m[4]}`;
          d[key] = (d[key] || 0) + 1;
        }
      }
      return;
    }
    if (this.curRecord) {
      if (name === 'MetadataEntry' && a.key === 'HKTimeZone') this.curRecordTz = a.value;
      else if (name === 'InstantaneousBeatsPerMinute' && this.curBeats) this.curBeats.push(beatSeconds(a.time || ''));
      return;
    }
    if (name === 'Workout') {
      const s = parseAppleDate(a.startDate), e = parseAppleDate(a.endDate);
      const src = this.source(a.sourceName || '?', a.device);
      let dur = parseFloat(a.duration);
      if (a.durationUnit === 's') dur /= 60;
      else if (a.durationUnit === 'hr') dur *= 60;
      if (!Number.isFinite(dur)) dur = (e.t - s.t) / 60;
      let dist = NaN;
      if (a.totalDistance) {
        dist = parseFloat(a.totalDistance);
        if (a.totalDistanceUnit === 'mi') dist *= 1.609344;
        else if (a.totalDistanceUnit === 'm') dist /= 1000;
      }
      this.curWorkout = {
        id: this.workouts.length,
        type: shortType(a.workoutActivityType || ''),
        src,
        t: s.t,
        t2: e.t,
        off: s.off,
        durationMin: dur,
        hrAvg: NaN,
        hrMin: NaN,
        hrMax: NaN,
        distKm: dist,
        tempC: NaN,
        humidity: NaN,
        indoor: NaN,
        tz: null,
        route: null,
      };
      return;
    }
    const w = this.curWorkout;
    if (w) {
      if (name === 'WorkoutActivity') {
        this.skipDepth = 1; // per-activity duplicates of the workout-level data
        return;
      }
      if (name === 'WorkoutStatistics' && parent === 'Workout') {
        const t = shortType(a.type || '');
        if (t === 'HeartRate') {
          w.hrAvg = parseFloat(a.average);
          w.hrMin = parseFloat(a.minimum);
          w.hrMax = parseFloat(a.maximum);
        } else if (t === 'DistanceWalkingRunning' || t === 'DistanceCycling' || t === 'DistanceSwimming') {
          let d = parseFloat(a.sum);
          if (a.unit === 'mi') d *= 1.609344;
          else if (a.unit === 'm') d /= 1000;
          if (Number.isFinite(d)) w.distKm = d;
        }
      } else if (name === 'MetadataEntry' && parent === 'Workout') {
        const k = a.key, val = a.value || '';
        if (k === 'HKWeatherTemperature') {
          const [num, unit] = val.split(/\s+/);
          const x = parseFloat(num);
          w.tempC = unit === 'degF' ? ((x - 32) * 5) / 9 : x;
        } else if (k === 'HKWeatherHumidity') w.humidity = parseFloat(val) / (val.includes('%') && parseFloat(val) > 100 ? 100 : 1);
        else if (k === 'HKIndoorWorkout') w.indoor = parseFloat(val);
        else if (k === 'HKTimeZone') w.tz = val;
      } else if (name === 'FileReference' && parent === 'WorkoutRoute') {
        const p = a.path || '';
        w.route = p.slice(p.lastIndexOf('/') + 1);
      }
    }
  }

  private close(name: string) {
    this.stack.pop();
    if (this.skipDepth) {
      this.skipDepth--;
      return;
    }
    if (name === 'Record' && this.curRecord) {
      const r = this.curRecord;
      if (r.type === 'SleepAnalysis') {
        const sl = this.sleep;
        sl.t.push(r.t); sl.t2.push(r.t2); sl.v.push(NaN); sl.off.push(r.off); sl.src.push(r.src);
        sl.stage.push(r.value.replace('HKCategoryValueSleepAnalysis', ''));
        sl.tz.push(this.curRecordTz);
        this.hasher.addNumber(r.t);
        this.hasher.addString(r.value);
      } else if (r.type === 'HeartRateVariabilitySDNN') {
        const h = this.hrv;
        const b = beatStats(this.curBeats || []);
        h.t.push(r.t); h.t2.push(r.t2); h.v.push(r.v); h.off.push(r.off); h.src.push(r.src);
        h.rmssd.push(b.rmssd); h.sdnnBeats.push(b.sdnn); h.nBeats.push(b.n);
        this.hasher.addNumber(r.t);
        this.hasher.addNumber(r.v);
      } else {
        const s = this.records[r.type];
        s.t.push(r.t); s.t2.push(r.t2); s.v.push(r.v); s.off.push(r.off); s.src.push(r.src);
        this.hasher.addNumber(r.t);
        this.hasher.addNumber(r.v);
      }
      this.curRecord = null;
      this.curBeats = null;
    } else if (name === 'Workout' && this.curWorkout) {
      const w = this.curWorkout;
      this.workouts.push(w);
      this.hasher.addNumber(w.t);
      this.hasher.addNumber(w.durationMin);
      this.hasher.addString(w.type);
      this.curWorkout = null;
    }
  }

  result(): Omit<RawData, 'routes' | 'audit' | 'fingerprint'> & {
    counts: RawData['audit']['recordCountsByTypeMonth'];
    devices: RawData['audit']['devicesByMonth'];
  } {
    return {
      sources: this.sources,
      records: this.records,
      hrv: this.hrv,
      sleep: this.sleep,
      workouts: this.workouts,
      counts: this.counts,
      devices: this.devices,
    };
  }
}
