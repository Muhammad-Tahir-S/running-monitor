// @vitest-environment happy-dom
// Round 5 (minor): step counts joined the input fingerprint in round 4, so the "rate your workouts" prompt came back
// for an export whose prompt was dismissed. The dismissal saved under the fingerprint without steps still counts.
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const store = new Map<string, unknown>();
vi.mock('../src/app/storage', () => ({ load: async (k: string) => store.get(k), save: async (k: string, v: unknown) => void store.set(k, v) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('round 5: the rate prompt keeps its dismissal across the fingerprint change', async () => {
  const { parseExport } = await import('../src/engine/parse/zip');
  const { analyze } = await import('../src/engine/analyze');
  const { synthExport } = await import('./synth');
  const { RatePrompt } = await import('../src/ui/today');
  const parse = async (x: string) => {
    const bytes = new TextEncoder().encode(x);
    async function* ch() {
      yield bytes;
    }
    return parseExport(ch(), { totalBytes: bytes.length, isZip: false });
  };
  const xml = synthExport({ days: 60, seed: 3, walks: { postRunRise: 0 }, ratings: 'none' });
  it('the fingerprint without steps ignores step records, as before round 4', async () => {
    const fewer = xml.split('\n').filter((l, i) => !(l.includes('StepCount') && i % 2)).join('\n');
    const [a, b] = [await parse(xml), await parse(fewer)];
    expect(a.fingerprint).not.toBe(b.fingerprint);
    expect(a.fingerprintNoSteps).toBe(b.fingerprintNoSteps);
  });
  it('a dismissal under the old key hides the prompt and is carried over to the new key', async () => {
    const an = analyze(await parse(xml));
    const render = async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => root.render(<RatePrompt a={an} />));
      await act(async () => new Promise((r) => setTimeout(r, 0)));
      const shown = !!host.querySelector('.rate-prompt');
      await act(async () => root.unmount());
      return shown;
    };
    store.clear();
    expect(await render()).toBe(true); // shown with no dismissal (unrated sessions)
    store.set(`rate-prompt:${an.inputFingerprintNoSteps}`, true);
    expect(await render()).toBe(false);
    expect(store.get(`rate-prompt:${an.inputFingerprint}`)).toBe(true);
  });
});
