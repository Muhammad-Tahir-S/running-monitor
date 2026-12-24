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
    expect(ths.map((t) => t.textContent!.replace(/[↕▲▼]/g, ''))).toEqual(['Metric', 'Run', 'Median', 'Pctl']);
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
    const pcts = [...table.querySelectorAll('tbody tr td:last-child')].map((t) => parseFloat(t.textContent!)).filter(Number.isFinite);
    expect(pcts).toEqual([...pcts].sort((x, y) => y - x));
    expect(btn(3).tagName).toBe('BUTTON'); // a native button: Enter and Space work from the keyboard
    await act(async () => root.unmount());
  });
});
