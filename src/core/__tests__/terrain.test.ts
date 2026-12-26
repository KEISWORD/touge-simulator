import { describe, expect, it } from 'vitest';
import { SeededRNG } from '../prng';
import { generateTerrain, sampleTerrain } from '../terrain';
import type { GeologyType } from '../types';

describe('SeededRNG and terrain generation', () => {
  it('produces deterministic random sequences for the same seed', () => {
    const a = new SeededRNG('touge-seed');
    const b = new SeededRNG('touge-seed');
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('generates identical terrain grids for the same seed', () => {
    const t1 = generateTerrain('kirigamine-2026-v1', 2000, 1400, 50);
    const t2 = generateTerrain('kirigamine-2026-v1', 2000, 1400, 50);
    expect(t1.elevation).toEqual(t2.elevation);
    expect(t1.slopeDeg).toEqual(t2.slopeDeg);
    expect(t1.geology).toEqual(t2.geology);
  });

  it('contains all 4 geology classifications on the default pass map', () => {
    const t = generateTerrain('kirigamine-2026-v1', 2000, 1400, 25);
    const set = new Set<GeologyType>(t.geology);
    expect(set.has('hard_rock')).toBe(true);
    expect(set.has('soft_rock')).toBe(true);
    expect(set.has('fracture_zone')).toBe(true);
    expect(set.has('soft_ground')).toBe(true);
  });

  it('samples finite elevation and slope within terrain bounds', () => {
    const t = generateTerrain('kirigamine-2026-v1', 2000, 1400, 25);
    const s = sampleTerrain(t, 1000, 700);
    expect(Number.isFinite(s.elevationM)).toBe(true);
    expect(s.elevationM).toBeGreaterThanOrEqual(t.minElevationM - 1e-3);
    expect(s.elevationM).toBeLessThanOrEqual(t.maxElevationM + 1e-3);
    expect(s.slopeDeg).toBeGreaterThanOrEqual(0);
  });
});
