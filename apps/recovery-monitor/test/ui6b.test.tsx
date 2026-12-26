// Round 6 nits (copy and layout): the Markers table note, the Easy days chips, the Data page rows and the Profile rows.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { Markers, Recovery } from '../src/ui/insights';
import { YourData } from '../src/ui/data';
import { ProfileCard, easyLabel } from '../src/ui/profile';
import { synthExport } from './synth';

const g = globalThis as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
g.window ??= { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), scrollTo: () => undefined };
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('round 6 nits', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 240, seed: 4, hrBump: [4, 2], speed: true, cadence: true, steps: true, structures: ['steady', 'rw4:1'], walks: { postRunRise: 6, afterHard: [5, 3, 1] } }));
  async function* ch() {
    yield bytes;
  }
  const a = analyze(await parseExport(ch(), { totalBytes: bytes.length, isZip: false }));
  it('Markers table: "2nd" is explained, also with walking HR; "supporting" sits inside the marker button', () => {
    const html = renderToString(<Markers a={a} go={() => undefined} />);
    expect(text(html)).toMatch(/1st, 2nd: nights 1 and 2 after/);
    if (a.evaluation.some((e) => e.id === 'walking_hr' && e.tier === 'dependable')) expect(text(html)).toMatch(/walking HR: days 0 and 1/);
    expect(html).not.toMatch(/<\/button><span[^>]*kf-tier/);
  });
  it('Markers table: number columns have 8 px gutters and "supporting" has no negative margin', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8');
    expect(css).toMatch(/table\.data\.kf-table td:nth-child\(n \+ 2\),\s*table\.data\.kf-table th:nth-child\(n \+ 2\) \{\s*padding-left: 8px;/);
    const tier = css.slice(css.indexOf('.kf-tier {'), css.indexOf('}', css.indexOf('.kf-tier {')));
    expect(tier).not.toMatch(/margin-top:\s*-/);
  });
  it('Easy days: the "at least" chip does not repeat the big number', () => {
    const html = renderToString(<Recovery a={{ ...a, recoveryGaps: a.recoveryGaps.map((x, i) => (i === 0 ? { ...x, source: 'at least' as const, easyDays: 3 } : x)) }} />);
    expect(text(html)).not.toMatch(/at least 3 · raised/);
    expect(text(html)).toMatch(/\bat least\b/);
  });
  it('Data page: no zeros, "Walk/run cadence" (not the Profile\'s "split"), no "at 110 spm" on the row, no repeated workout-HR note', () => {
    const html = renderToString(<YourData a={a} source="test" today={a.generatedFor.asOf} openUpdate={() => undefined} account={{ kind: 'local' }} />);
    const t = text(html);
    expect(t).not.toMatch(/\b0 duplicates|\b0 routes|\b0 sessions before|\(travel 0|illness 0\)/);
    expect(t).toMatch(/Walk\/run cadence/);
    expect(t).not.toMatch(/Walk\/run split/);
    expect(t).not.toMatch(/· at \d+ spm/);
    expect(t).not.toMatch(/Workout heart rate is stored as dense samples/);
  });
  it('Profile: one correction button, "Walk/run speed", run–walk bouts named, the value kept whole', () => {
    const html = renderToString(<ProfileCard a={a} today={a.generatedFor.asOf} correct={<button className="corr">C</button>} />);
    expect(html.match(/class="corr"/g)?.length).toBe(1);
    expect(text(html)).toMatch(/Walk\/run speed/);
    expect(text(html)).not.toMatch(/Easy 1 pace/);
    expect(html).toMatch(/<span class="nowrap"><b>[^<]+<\/b><details class="infotip/); // the tip never wraps away from its value
    expect(easyLabel('run-walk 4:1:run')).toBe('Easy pace, run–walk 4:1 · run bouts');
    expect(easyLabel('run-walk 4:1:walk')).toBe('Easy pace, run–walk 4:1 · walk bouts');
    expect(easyLabel('steady')).toBe('Easy pace, steady');
  });
  it('touch targets: segment buttons, the select trigger and tip buttons are 44 px boxes', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8');
    const rule = (sel: string) => css.slice(css.indexOf(sel + ' {'), css.indexOf('}', css.indexOf(sel + ' {')));
    expect(rule('.seg button')).toMatch(/min-height: 44px/);
    expect(rule('.sel-trigger')).toMatch(/min-height: 44px/);
    expect(rule('.infotip > summary')).toMatch(/width: 44px;\s*height: 44px/);
    // found in the round 6 visual check: the freshness pill, small buttons, Why, Dismiss, filter chips, the Method index
    expect(rule('.fresh')).toMatch(/height: 44px/);
    expect(rule('.btn.small')).toMatch(/min-height: 44px/);
    expect(rule('.gaprows .disc > summary')).toMatch(/min-height: 44px/);
    expect(rule('.callout .textbtn')).toMatch(/min-height: 44px/);
    expect(rule('.toc a')).toMatch(/height: 44px/);
    expect(rule('.textbtn')).toMatch(/min-width: 44px/);
    // segments never narrower than their label (the automatic minimum is kept), and at least 44 px wide
    expect(rule('.seg')).toMatch(/grid-auto-columns: minmax\(max-content, 1fr\)/);
    expect(rule('.seg button')).toMatch(/min-width: 44px/);
  });
  it('a card title and its tip stay on one line ("Every metric")', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8');
    const i = css.indexOf('.card-head.rowline {');
    expect(i).toBeGreaterThan(css.indexOf('.card-head {'));
    expect(css.slice(i, css.indexOf('}', i))).toMatch(/display: flex/);
  });
});
