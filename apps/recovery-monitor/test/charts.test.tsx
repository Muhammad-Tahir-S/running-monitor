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
