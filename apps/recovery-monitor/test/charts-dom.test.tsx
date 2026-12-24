// @vitest-environment happy-dom
// Round 4 review (I8): a chart whose svg appears after mount (no data at first) still gets the roving tab stop.
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TimeChart } from '../src/ui/charts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const pts = [0, 7, 14, 21].map((d) => ({ x: 20000 + d, y: 600 + d }));
const chart = (points: typeof pts) => <TimeChart series={[{ name: 'Runs', points, style: 'line' }]} unit="u" xTickFmt={String} xTipFmt={String} ariaLabel="Pace" />;

describe('I8: roving tab stop', () => {
  it('a chart that gets its data after mount becomes keyboard-reachable', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(chart([])));
    expect(host.querySelector('svg[data-scrub]')).toBeNull();
    await act(async () => root.render(chart(pts)));
    const svg = host.querySelector('svg[data-scrub]')!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute('tabindex')).toBe('0');
    await act(async () => root.unmount());
  });
  it('two charts on a page share one tab stop', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<>{chart(pts)}{chart(pts)}</>));
    const stops = [...host.querySelectorAll('svg[data-scrub]')].map((x) => x.getAttribute('tabindex'));
    expect(stops.sort()).toEqual(['-1', '0']);
    await act(async () => root.unmount());
  });
});
