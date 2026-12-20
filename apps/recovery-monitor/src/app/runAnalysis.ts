// Runs the engine on a File (zip or export.xml). Shared by the worker and the main-thread fallback.
import { parseExport } from '../engine/parse/zip';
import { analyze } from '../engine/analyze';
import { defaultConfig } from '../engine/config';
import type { Analysis } from '../engine/types';

export interface Progress {
  phase: string;
  done: number; // 0..1
}

async function* fileChunks(file: Blob): AsyncIterable<Uint8Array> {
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value) yield value;
  }
}

export async function runAnalysis(file: File, plan: unknown, onProgress: (p: Progress) => void): Promise<Analysis> {
  const isZip = /\.zip$/i.test(file.name) || file.type.includes('zip');
  const raw = await parseExport(fileChunks(file), {
    totalBytes: file.size,
    isZip,
    onProgress: (p) => onProgress({ phase: p.phase, done: file.size ? Math.min(1, p.bytesIn / file.size) : 0 }),
  });
  onProgress({ phase: 'analysing', done: 1 });
  return analyze(raw, defaultConfig, plan ?? undefined);
}
