// Command-line runner: node/tsx cli/analyze.ts <export.zip|export.xml> [--plan plan.json] [--out dir] [--config config.json]
//   [--only-group <group>]: dev flag, keeps only workouts of one activity group (e.g. cycle) to simulate a one-sport user
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { defaultConfig } from '../src/engine/config';
import { renderReport } from '../src/engine/report';
import { groupOf } from '../src/engine/activity';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true);
if (!file) {
  console.error('usage: tsx cli/analyze.ts <export.zip> [--plan plan.json] [--out dir] [--config overrides.json]');
  process.exit(1);
}
const outDir = opt('--out') ?? 'out';
const plan = opt('--plan') ? JSON.parse(readFileSync(opt('--plan')!, 'utf8')) : undefined;
const config = opt('--config') ? deepMerge(structuredClone(defaultConfig), JSON.parse(readFileSync(opt('--config')!, 'utf8'))) : defaultConfig;

function deepMerge<T>(a: T, b: unknown): T {
  for (const [k, v] of Object.entries(b as Record<string, unknown>)) {
    const cur = (a as Record<string, unknown>)[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object') deepMerge(cur, v);
    else (a as Record<string, unknown>)[k] = v;
  }
  return a;
}

const total = statSync(file).size;
async function* chunks() {
  for await (const c of createReadStream(file!, { highWaterMark: 1 << 20 })) yield new Uint8Array(c as Buffer);
}
const t0 = Date.now();
const raw = await parseExport(chunks(), {
  totalBytes: total,
  onProgress: (p) => process.stderr.write(`\r${p.phase} ${(p.bytesIn / 1e6).toFixed(0)}/${(total / 1e6).toFixed(0)} MB`),
});
process.stderr.write(`\nparsed in ${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
const only = opt('--only-group');
if (only) raw.workouts = raw.workouts.filter((w) => groupOf(w.type) === only);
const t1 = Date.now();
const a = analyze(raw, config, plan);
process.stderr.write(`analysed in ${((Date.now() - t1) / 1000).toFixed(1)} s\n`);
mkdirSync(outDir, { recursive: true });
const json = JSON.stringify(a);
writeFileSync(join(outDir, 'analysis.json'), json);
writeFileSync(join(outDir, 'report.md'), renderReport(a));
const sha = createHash('sha256').update(json).digest('hex');
writeFileSync(join(outDir, 'analysis.sha256'), sha + '\n');
console.log(JSON.stringify({ out: outDir, sha256: sha, asOf: a.generatedFor.asOf, fingerprint: a.inputFingerprint }, null, 1));
