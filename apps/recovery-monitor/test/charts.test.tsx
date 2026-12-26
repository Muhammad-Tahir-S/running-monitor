// Round 3, M2–M5: chart caption, scrubber accessibility, root overscroll and clipping.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { Bars, TimeChart } from '../src/ui/charts';

const pts = [0, 7, 14, 21].map((d) => ({ x: 20000 + d, y: 600 + d }));
const time = (style: 'dots' | 'line') => renderToString(<TimeChart series={[{ name: 'Runs like it', points: pts, style }]} unit="u" xTickFmt={String} xTipFmt={String} ariaLabel="Pace of runs like it" />);

describe('M2: the dotted-line caption', () => {
  it('only on charts that draw a dotted connector', () => {
    expect(time('dots')).not.toContain('Dotted line');
    expect(time('dots')).not.toContain('gap-line');
    expect(time('line')).toContain('Dotted line');
    expect(time('line')).toContain('gap-line');
  });
});

describe('M3: the scrubber for keyboards and screen readers', () => {
  it('is a slider whose value text is the readout, with a value, and the readout is live (not announced twice)', () => {
    const html = time('line');
    expect(html).not.toContain('role="img"');
    expect(html).toContain('role="slider"');
    expect(html).toMatch(/aria-valuetext="No value selected/);
    expect(html).toContain('aria-valuenow="0"');
    expect(html).not.toContain('aria-describedby');
    expect(html).toMatch(/class="chart-readout"[^>]*aria-live="polite"/);
  });
  it('sets no tab stop while rendering (one roving stop is chosen on the page)', () => {
    const html = renderToString(<Bars data={[{ x: 'a', value: 1 }, { x: 'b', value: 2 }]} unit="km" xTickFmt={String} xTipFmt={String} ariaLabel="Weekly km" />);
    expect(html).not.toMatch(/tabindex/i);
    expect(html).toContain('data-scrub');
  });
});

describe('M4, M5: styles', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  it('does not turn off overscroll (swipe-back) on the root', () => {
    const root = /html \{[^}]*\}\s*body \{[^}]*\}/.exec(css)![0];
    expect(root).not.toMatch(/overscroll-behavior/);
  });
  it('clips the plot area, not the whole picture', () => {
    const rule = /\.chart svg \{[^}]*\}/.exec(css)![0];
    expect(rule).toMatch(/overflow: visible/);
    expect(time('line')).toMatch(/<clipPath id="[^"]+"><rect/);
  });
});

describe('round 5: pace ticks and tick text', async () => {
  const { uniqueTicks } = await import('../src/ui/charts');
  const { pace } = await import('../src/ui/performance'); // seconds per km → m:ss
  it('pace ticks never repeat a label, even over a span of a few seconds', () => {
    for (const [lo, hi] of [[350.4, 352.2], [351, 354], [294, 372], [351.06, 351.12]]) {
      const t = uniqueTicks(lo, hi, 5, pace);
      expect(t.length).toBeGreaterThanOrEqual(1);
      expect(new Set(t.map(pace)).size, `${lo}-${hi}`).toBe(t.length);
    }
  });
  it('round 6 M7: pace values within one second still get at least two y labels', () => {
    const narrow = [1, 2, 3, 4].map((x, i) => ({ x, y: 341.1 + 0.1 * i }));
    const html = renderToString(<TimeChart series={[{ name: 'Pace', points: narrow, style: 'dots' }]} unit="pace" yFmt={pace} invert xTickFmt={String} xTipFmt={String} ariaLabel="x" />);
    const ylabels = (html.match(/<text[^>]*text-anchor="end"[^>]*>[^<]*<\/text>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, ''));
    expect(new Set(ylabels).size).toBeGreaterThanOrEqual(2);
  });
  it('tick text is hidden from the slider’s accessible content', () => {
    const html = renderToString(<TimeChart series={[{ name: 'Runs like it', points: pts, style: 'dots' }]} unit="u" xTickFmt={String} xTipFmt={String} ariaLabel="x" />);
    const ticks = html.match(/<text[^>]*class="tick"[^>]*>/g) ?? [];
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) expect(t).toContain('aria-hidden="true"');
  });
});
