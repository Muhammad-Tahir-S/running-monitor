// Round 5 UI findings: the Markers table (I3), Easy days labels and key (C1, nits), Today's reading without z-scores.
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { Markers, Recovery, backCell } from '../src/ui/insights';
import { synthExport } from './synth';

const g = globalThis as Record<string, unknown>;
g.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
g.window ??= { matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), scrollTo: () => undefined };

describe('round 5: Markers and Easy days', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 240, seed: 4, hrBump: [4, 2], speed: true, cadence: true, steps: true, walks: { postRunRise: 6, afterHard: [5, 3, 1] } }));
  async function* ch() {
    yield bytes;
  }
  const a = analyze(await parseExport(ch(), { totalBytes: bytes.length, isZip: false }));
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  it('I3: the table has no scroller, 1st / 2nd headers (no "Night" for daily markers), short Back cells, and no list repeating it', () => {
    const html = renderToString(<Markers a={a} go={() => undefined} />);
    const kf = html.slice(html.indexOf('kf-table'), html.indexOf('</table>', html.indexOf('kf-table')));
    expect(kf).toBeTruthy();
    expect(html.slice(Math.max(0, html.indexOf('kf-table') - 200), html.indexOf('kf-table'))).not.toContain('table-wrap');
    expect(text(kf)).toMatch(/After a hard day 1st 2nd Back/);
    expect(kf).not.toMatch(/Night 1|Night 2/);
    // the dependable markers' one-line summaries ("… night 1 · back night 3") are not repeated below the table
    const dep = a.evaluation.filter((e) => e.tier === 'dependable');
    expect(dep.length).toBeGreaterThan(0);
    expect(html).not.toMatch(/row-sub">[^<]*night 1 · /);
    expect(backCell('not back within 4 nights')).toBe('> 4 nights');
    expect(backCell('never outside normal range')).toBe('in range');
    expect(backCell('day 3')).toBe('day 3');
  });
  it("nit: Today's reading shows plain levels, the z-score only in a tooltip", () => {
    const html = renderToString(<Markers a={a} go={() => undefined} />);
    const card = html.slice(html.indexOf("Today&#x27;s reading"), html.indexOf('kf-table'));
    expect(card.length).toBeGreaterThan(0);
    expect(text(card)).not.toMatch(/\bz [−+-]?\d/);
    if (/kv-grid/.test(card)) expect(text(card)).toMatch(/normal|raised|lowered|higher|lower/);
  });
  it('Easy days: honest chips and a key for the dots', () => {
    const html = renderToString(<Recovery a={a} />);
    for (const r of a.recoveryGaps) if (!r.measured) expect(r.source).not.toMatch(/your data|blend/);
    expect(text(html)).not.toMatch(/blend ·/);
    expect(html).toContain('daykey');
    expect(text(html)).toMatch(/session .*easy day .*hard OK/);
  });
});
