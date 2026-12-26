// @vitest-environment happy-dom
// Round 6 UI findings: section views are tabs, not a radio group (I2); a radio group with nothing selected is reachable
// with Tab, and arrow keys do not commit a choice that saves at once (I3).
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Segmented } from '../src/ui/kit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(el: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return { host, root };
}
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
const items = ['1', '2', '3', '4'].map((x) => ({ id: x, label: x }));

describe('round 6 I2: section views are tabs', () => {
  it('kind="tabs" renders a tablist with aria-selected and aria-controls, no radios', async () => {
    const { host, root } = await mount(<Segmented kind="tabs" controls="main" label="Performance views" value="2" onChange={() => undefined} items={items} />);
    expect(host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="radio"]').length).toBe(0);
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false']);
    expect(tabs.every((t) => t.getAttribute('aria-controls') === 'main')).toBe(true);
    await act(async () => root.unmount());
  });
  it('arrow keys move focus between tabs without opening a page; Enter or a tap opens it', async () => {
    const onChange = vi.fn();
    const { host, root } = await mount(<Segmented kind="tabs" label="views" value="1" onChange={onChange} items={items} />);
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[0].focus();
    await act(async () => key(tabs[0], 'ArrowRight'));
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(tabs[1]);
    await act(async () => tabs[1].click());
    expect(onChange).toHaveBeenCalledWith('2');
    await act(async () => root.unmount());
  });
  it('the app uses tabs for the section sub-navigation', () => {
    const src = readFileSync(resolve(__dirname, '../src/App.tsx'), 'utf8');
    expect(src).toMatch(/<Segmented kind="tabs" controls="main" label=\{`\$\{sec\.label\} views`\}/);
  });
});

describe('round 6 I3: radio groups', () => {
  it('with nothing selected, the first item is the tab stop', async () => {
    const { host, root } = await mount(<Segmented label="Effort" value="" onChange={() => undefined} items={items} />);
    const r = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(r.map((x) => x.tabIndex)).toEqual([0, -1, -1, -1]);
    await act(async () => root.unmount());
  });
  it('a filter (default) follows the radio pattern: arrows, Up/Down, Home and End move and select', async () => {
    const onChange = vi.fn();
    const { host, root } = await mount(<Segmented label="Range" value="2" onChange={onChange} items={items} />);
    const r = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    await act(async () => key(r[1], 'ArrowDown'));
    expect(onChange).toHaveBeenLastCalledWith('3');
    await act(async () => key(r[1], 'ArrowUp'));
    expect(onChange).toHaveBeenLastCalledWith('1');
    await act(async () => key(r[1], 'End'));
    expect(onChange).toHaveBeenLastCalledWith('4');
    await act(async () => key(r[1], 'Home'));
    expect(onChange).toHaveBeenLastCalledWith('1');
    await act(async () => root.unmount());
  });
  it('commit="explicit" (the effort rating, which saves at once): arrows move focus only; Enter/Space/tap selects', async () => {
    const onChange = vi.fn();
    const { host, root } = await mount(<Segmented label="Effort" commit="explicit" value="" onChange={onChange} items={items} />);
    const r = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    r[0].focus();
    await act(async () => key(r[0], 'ArrowRight'));
    await act(async () => key(r[1], 'ArrowRight'));
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(r[2]);
    expect(r[2].tabIndex).toBe(0);
    await act(async () => r[2].click()); // what Enter or Space does on a button
    expect(onChange).toHaveBeenCalledWith('3');
    await act(async () => root.unmount());
  });
  it('the effort rating uses commit="explicit"', () => {
    const src = readFileSync(resolve(__dirname, '../src/ui/profile.tsx'), 'utf8');
    expect(src).toMatch(/label="Effort, 1 to 10"\s+commit="explicit"/);
  });
});

describe('round 6 M8: Today\'s reading', async () => {
  const { readingLevel } = await import('../src/ui/insights');
  it('a marker with no bad direction is "higher" / "lower" (neutral), never "raised"', () => {
    expect(readingLevel(2, 0, 1.2)).toBe('higher');
    expect(readingLevel(-2, 0, 1.2)).toBe('lower');
    expect(readingLevel(2, 1, 1.2)).toBe('raised');
    expect(readingLevel(-2, -1, 1.2)).toBe('lowered');
    expect(readingLevel(-2, 1, 1.2)).toBe('lower');
    expect(readingLevel(0.5, 0, 1.2)).toBe('normal');
  });
});
