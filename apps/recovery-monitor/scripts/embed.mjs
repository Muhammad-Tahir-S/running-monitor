// Builds one self-contained HTML page with an analysis.json built in (for viewing on a phone).
// usage: node scripts/embed.mjs <analysis.json> <out.html>   (run `npm run build:single` first)
import { readFileSync, writeFileSync } from 'node:fs';
const [src, out] = process.argv.slice(2);
const html = readFileSync('dist-single/index.html', 'utf8');
const json = readFileSync(src, 'utf8').replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
if (!html.includes('<!--ANALYSIS-->')) throw new Error('placeholder missing from dist-single/index.html');
writeFileSync(out, html.replace('<!--ANALYSIS-->', () => `<script>window.__ANALYSIS__=${json};</script>`));
console.log(`${out}: ${(readFileSync(out).length / 1024).toFixed(0)} KB`);
