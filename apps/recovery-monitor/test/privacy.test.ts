// Guard: no health data may enter the repository through test fixtures.
import { describe, expect, it } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('privacy guard', () => {
  const dir = join(__dirname);
  it('keeps test files small and free of exports', () => {
    for (const f of files(dir)) {
      expect(statSync(f).size, f).toBeLessThan(200_000);
      expect(f, f).not.toMatch(/export(_cda)?\.xml$|\.gpx$|\.zip$/);
    }
  });
  it('tracks no export, route, archive or analysis file anywhere in the app', () => {
    let tracked: string[] = [];
    try {
      tracked = execSync('git ls-files', { cwd: join(__dirname, '..'), encoding: 'utf8' }).split('\n').filter(Boolean);
    } catch {
      return; // not a git checkout
    }
    expect(tracked.length).toBeGreaterThan(20);
    for (const f of tracked) expect(f, f).not.toMatch(/export(_cda)?\.xml$|\.gpx$|\.zip$|analysis\.json$|\.analysis\.json$/);
  });
});
