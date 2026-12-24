// Zones and intensity domains from the personal anchors (METHOD §2): heart-rate zones from LTHR (Friel), speed
// domains from critical speed. Easy < easy ceiling (0.89 × LTHR) < moderate < LTHR ≤ hard.
import type { Config } from './config';
import type { Anchors, Sport } from './anchors';

export type Domain = 'easy' | 'moderate' | 'hard';

/** Four bpm edges: Z1 below the first, Z5 at or above the last. */
export function hrZoneEdges(a: Anchors, sport: Sport, c: Config): number[] {
  const pct = sport === 'cycle' ? c.zones.cyclePctLthr : c.zones.runPctLthr;
  return pct.map((p) => p * a.lthr[sport].value);
}

export function hrDomain(hr: number, a: Anchors, sport: Sport): Domain {
  return hr < a.easyCeiling[sport].value ? 'easy' : hr < a.lthr[sport].value ? 'moderate' : 'hard';
}

/** null when critical speed is unknown. */
export function speedDomain(kmh: number, a: Anchors, c: Config): Domain | null {
  const cs = a.cs.value;
  if (!Number.isFinite(cs) || !Number.isFinite(kmh)) return null;
  return kmh < c.zones.speedEasyFrac * cs ? 'easy' : kmh < c.zones.speedHardFrac * cs ? 'moderate' : 'hard';
}
