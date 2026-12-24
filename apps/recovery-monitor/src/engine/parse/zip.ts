// Stream an Apple Health export zip (or a bare export.xml) into RawData.
// Works in browsers (File.stream()) and Node (fs streams) alike.
import { Unzip, UnzipInflate } from 'fflate';
import { ExportXmlParser } from './exportParser';
import { parseGpx } from './gpx';
import type { RawData, Route } from '../types';

export interface ParseProgress {
  phase: 'reading' | 'routes' | 'done';
  bytesIn: number;
  totalBytes?: number;
  xmlBytes: number;
  routes: number;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function parseExport(
  chunks: AsyncIterable<Uint8Array>,
  opts: { totalBytes?: number; onProgress?: (p: ParseProgress) => void; isZip?: boolean } = {},
): Promise<RawData> {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const xml = new ExportXmlParser();
  let xmlDone = false;
  const pendingRoutes: Record<string, Uint8Array> = {};
  const routes: Record<string, Route> = {};
  let routeFiles = 0;
  let bytesIn = 0;
  let lastReport = 0;
  const report = (phase: ParseProgress['phase']) => {
    opts.onProgress?.({ phase, bytesIn, totalBytes: opts.totalBytes, xmlBytes: xml.bytes, routes: routeFiles });
  };
  const decoder = new TextDecoder('utf-8');
  const neededRoutes = () => new Set(xml.workouts.filter((w) => w.type === 'Running' && w.route).map((w) => w.route as string));

  let first = true;
  let unzip: Unzip | null = null;
  for await (const chunk of chunks) {
    bytesIn += chunk.length;
    if (first) {
      first = false;
      const isZip = opts.isZip ?? (chunk[0] === 0x50 && chunk[1] === 0x4b);
      if (isZip) {
        unzip = new Unzip();
        unzip.register(UnzipInflate);
        unzip.onfile = (f) => {
          const name = f.name;
          if (/(^|\/)export\.xml$/i.test(name)) {
            f.ondata = (err, dat, final) => {
              if (err) throw err;
              xml.write(dat, final);
              if (final) xmlDone = true;
            };
            f.start();
          } else if (/\.gpx$/i.test(name)) {
            const base = name.slice(name.lastIndexOf('/') + 1);
            if (xmlDone && !neededRoutes().has(base)) return; // not a running route
            const parts: Uint8Array[] = [];
            f.ondata = (err, dat, final) => {
              if (err) throw err;
              parts.push(dat);
              if (final) {
                routeFiles++;
                pendingRoutes[base] = concat(parts);
              }
            };
            f.start();
          }
        };
      }
    }
    if (unzip) unzip.push(chunk, false);
    else xml.write(chunk, false);
    // about every 1% of the file (at least every 256 kB) so the bar moves smoothly
    if (bytesIn - lastReport > Math.max(2.56e5, (opts.totalBytes ?? 1e8) / 100)) {
      lastReport = bytesIn;
      report('reading');
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  if (unzip) unzip.push(new Uint8Array(0), true);
  else {
    xml.write(new Uint8Array(0), true);
    xmlDone = true;
  }
  report('routes');
  const need = neededRoutes();
  let parsed = 0;
  for (const name of Object.keys(pendingRoutes).sort()) {
    if (!need.has(name)) continue;
    routes[name] = parseGpx(decoder.decode(pendingRoutes[name]));
    for (let i = 0; i < routes[name].t.length; i += 10) {
      xml.hasher.addNumber(routes[name].t[i]);
      xml.hasher.addNumber(routes[name].lat[i]);
    }
    parsed++;
  }
  const r = xml.result();
  const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();
  report('done');
  return {
    sources: r.sources,
    me: r.me,
    records: r.records,
    hrv: r.hrv,
    sleep: r.sleep,
    workouts: r.workouts,
    routes,
    audit: {
      recordCountsByTypeMonth: r.counts,
      devicesByMonth: r.devices,
      exportDate: xml.exportDate,
      xmlBytes: xml.bytes,
      routeFiles,
      routeFilesParsed: parsed,
      parseSeconds: (ended - started) / 1000,
    },
    fingerprint: xml.hasher.digest(),
    fingerprintNoSteps: xml.hasher.digestNoSteps(),
  };
}
