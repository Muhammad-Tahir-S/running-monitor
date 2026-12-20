// The XML library's regex tables contain a literal U+FFFD inside JS strings; some hosts reject that
// character in HTML. Rewrite it as the equivalent \uFFFD escape (same string at run time).
import { readFileSync, writeFileSync } from 'node:fs';
for (const f of process.argv.slice(2)) {
  const s = readFileSync(f, 'utf8');
  writeFileSync(f, s.replace(/\uFFFD/g, '\\uFFFD'));
}
