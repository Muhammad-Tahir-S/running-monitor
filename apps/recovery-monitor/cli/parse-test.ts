import { createReadStream, statSync } from 'node:fs';
import { parseExport } from '../src/engine/parse/zip';

const file = process.argv[2];
const total = statSync(file).size;
async function* chunks() {
  for await (const c of createReadStream(file, { highWaterMark: 1 << 20 })) yield new Uint8Array(c as Buffer);
}
const t0 = Date.now();
const raw = await parseExport(chunks(), {
  totalBytes: total,
  onProgress: (p) => process.stderr.write(`\r${p.phase} ${(p.bytesIn / 1e6).toFixed(0)}/${(total / 1e6).toFixed(0)} MB xml ${(p.xmlBytes / 1e6).toFixed(0)} MB`),
});
console.log('\nseconds', (Date.now() - t0) / 1000);
console.log('sources', raw.sources);
for (const [k, s] of Object.entries(raw.records)) console.log(k, s.t.length);
console.log('hrv', raw.hrv.t.length, 'with rmssd', raw.hrv.rmssd.filter(Number.isFinite).length);
console.log('sleep', raw.sleep.t.length, 'workouts', raw.workouts.length, 'routes', Object.keys(raw.routes).length, raw.audit.routeFiles);
console.log('fingerprint', raw.fingerprint, 'exportDate', raw.audit.exportDate);
const runs = raw.workouts.filter((w) => w.type === 'Running');
console.log('runs', runs.length, runs.slice(-3));
console.log('mem MB', (process.memoryUsage().heapUsed / 1e6).toFixed(0));
