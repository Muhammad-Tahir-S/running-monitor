// Runs the engine on a File (zip or export.xml). Shared by the worker and the main-thread fallback.
import { parseExport } from '../engine/parse/zip';
import { analyze, type UserInputs } from '../engine/analyze';
import { defaultConfig } from '../engine/config';
import type { Analysis } from '../engine/types';

export interface Progress {
  phase: 'reading' | 'analysing' | 'saving';
  done: number; // 0..1 within the phase
  detail?: string;
}

async function* fileChunks(file: Blob): AsyncIterable<Uint8Array> {
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value) yield value;
  }
}

export async function runAnalysis(file: File, plan: unknown, onProgress: (p: Progress) => void, inputs?: UserInputs): Promise<Analysis> {
  const isZip = /\.zip$/i.test(file.name) || file.type.includes('zip');
  const raw = await parseExport(fileChunks(file), {
    totalBytes: file.size,
    isZip,
    onProgress: (p) => onProgress({ phase: 'reading', done: file.size ? Math.min(1, p.bytesIn / file.size) : 0 }),
  });
  // the engine runs in one go, so only report when the bar would visibly move
  let last = -1;
  return analyze(
    raw,
    defaultConfig,
    plan ?? undefined,
    (done, detail) => {
      if (done - last < 0.02 && done < 1) return;
      last = done;
      onProgress({ phase: 'analysing', done, detail });
    },
    inputs,
  );
}
