// Web worker: parse + analyse off the main thread so the page stays responsive on a 1 GB export.
import { runAnalysis } from './runAnalysis';

self.onmessage = async (e: MessageEvent<{ file: File; plan: unknown }>) => {
  try {
    const a = await runAnalysis(e.data.file, e.data.plan, (p) => (self as unknown as Worker).postMessage({ type: 'progress', p }));
    (self as unknown as Worker).postMessage({ type: 'done', a });
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
