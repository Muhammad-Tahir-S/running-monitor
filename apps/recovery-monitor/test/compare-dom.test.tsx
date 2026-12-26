// @vitest-environment happy-dom
// Round 4: the Compare table sorts by every column (with aria-sort and a visible indicator), from the keyboard too.
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { parseExport } from '../src/engine/parse/zip';
import { analyze } from '../src/engine/analyze';
import { CompareRuns } from '../src/ui/performance';
import { synthExport } from './synth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Compare: sortable metric table', async () => {
  const bytes = new TextEncoder().encode(synthExport({ days: 120, speed: true, seed: 3 }));
  async function* ch() {
    yield bytes;
  }
  const a = analyze(await parseExport(ch(), { totalBytes: bytes.length, isZip: false }));
  it('sorts by each column, toggling direction, announced with aria-sort', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<CompareRuns a={a} go={() => undefined} />));
    const table = host.querySelector('table.cmp-table')!;
    expect(table).not.toBeNull();
    const ths = [...table.querySelectorAll('th')];
    expect(ths.map((t) => t.textContent!.replace(/[↕▲▼]/g, ''))).toEqual(['Metric', 'Run', 'Median', 'Better than']);
    const names = () => [...table.querySelectorAll('tbody tr td:first-child')].map((t) => t.textContent);
    const btn = (i: number) => table.querySelectorAll<HTMLButtonElement>('th button')[i];
    await act(async () => btn(0).click());
    expect(ths[0].getAttribute('aria-sort')).toBe('ascending');
    expect(names()).toEqual([...names()].sort((x, y) => x!.localeCompare(y!)));
    await act(async () => btn(0).click());
    expect(ths[0].getAttribute('aria-sort')).toBe('descending');
    await act(async () => btn(3).click());
    expect(ths[3].getAttribute('aria-sort')).toBe('descending');
    expect(ths[0].getAttribute('aria-sort')).toBe('none');
    // round 5, I2: every value in the column is "better than" (one direction), sorted; heart rate ("↑ higher than",
    // no better or worse) after them all
    const cells = [...table.querySelectorAll('tbody tr td:last-child')].map((t) => t.textContent!);
    // round 6, M6: no arrow that reads as a change; the plain cells say "higher than"
    expect(cells.some((t) => t.includes('↑'))).toBe(false);
    const plain = (t: string) => t.startsWith('higher than');
    const better = cells.filter((t) => !plain(t) && t !== '—').map(parseFloat);
    expect(better).toEqual([...better].sort((x, y) => y - x));
    const firstPlain = cells.findIndex(plain);
    if (firstPlain >= 0) expect(cells.slice(firstPlain).every((t) => plain(t) || t === '—')).toBe(true);
    // round 6, M6: a number column sorts the other way on the second click (worst first), and off on the third
    await act(async () => btn(3).click());
    expect(ths[3].getAttribute('aria-sort')).toBe('ascending');
    const asc = [...table.querySelectorAll('tbody tr td:last-child')].map((t) => t.textContent!).filter((t) => !plain(t) && t !== '—').map(parseFloat);
    expect(asc).toEqual([...asc].sort((x, y) => x - y));
    await act(async () => btn(3).click());
    expect(ths[3].getAttribute('aria-sort')).toBe('none');
    expect(btn(3).tagName).toBe('BUTTON'); // a native button: Enter and Space work from the keyboard
    await act(async () => root.unmount());
  });
  it('I2: the headline and the table give the same "better than" for every metric; heart rate says "higher than"', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<CompareRuns a={a} go={() => undefined} />));
    const table = host.querySelector('table.cmp-table')!;
    const rowOf = (name: string) => [...table.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('td')!.textContent === name);
    for (const tr of [...table.querySelectorAll('tbody tr')]) {
      await act(async () => tr.querySelector<HTMLButtonElement>('.rowbtn')!.click());
      const fig = host.querySelectorAll('.cmp-figs > div')[2];
      const cell = tr.querySelectorAll('td')[3].textContent!;
      const head = fig.querySelector('span')!.textContent!;
      if (cell === '—') continue;
      expect(fig.querySelector('b')!.textContent).toBe(cell.replace('higher than ', ''));
      expect(head).toMatch(cell.startsWith('higher than') ? /Higher than/ : /Better than|Faster than/);
    }
    expect(rowOf('Pace')).toBeDefined();
    // the readout and the key use the same words
    expect(host.querySelector('.chart')!.textContent).toMatch(/Runs like it/);
    expect(host.querySelector('.chart')!.textContent).not.toMatch(/Others/);
    // filters are radio groups
    expect(host.querySelectorAll('.cmp-controls [role="radiogroup"]').length).toBe(2);
    expect(host.querySelectorAll('[role="tablist"]').length).toBe(0);
    await act(async () => root.unmount());
  });
});

describe('Progress: one range filter for every chart', async () => {
  const { Progress, rangeStart } = await import('../src/ui/performance');
  const bytes = new TextEncoder().encode(synthExport({ days: 400, speed: true, seed: 4 }));
  async function* ch() {
    yield bytes;
  }
  const a = analyze(await parseExport(ch(), { totalBytes: bytes.length, isZip: false }));
  it('rangeStart', () => {
    expect(rangeStart('3M', '2026-12-24')).toBe('2026-09-25');
    expect(rangeStart('1Y', '2026-12-24')).toBe('2025-12-25');
    expect(rangeStart('All', '2026-12-24')).toBe('0000-01-01');
  });
  it('3M shows fewer weeks than All, in the table of every chart', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<Progress a={a} />));
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('.range-bar [role="radio"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(['3M', '6M', '1Y', 'All']);
    const bars = () => Number(host.querySelector('svg[data-scrub]')!.getAttribute('aria-valuemax'));
    await act(async () => tabs[3].click());
    const all = bars();
    await act(async () => tabs[0].click());
    expect(tabs[0].getAttribute('aria-checked')).toBe('true');
    expect(bars()).toBeLessThan(all);
    await act(async () => root.unmount());
  });
});
