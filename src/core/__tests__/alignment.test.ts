import { describe, expect, it } from 'vitest';
import { ALIGNMENT_PARAMS } from '../../config/parameters';
import { computeAlignment } from '../alignment';
import { generateTerrain } from '../terrain';
import type { IPNode } from '../types';

const flatTerrain = () => generateTerrain('alignment-test-seed', 1000, 1000, 50);

describe('IP method alignment and curve interference clamping', () => {
  it('computes tangent length T = R * tan(Δ/2) accurately for a 90° bend', () => {
    const terrain = flatTerrain();
    const ips: IPNode[] = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
      { id: 'ip1', label: 'IP1', x: 500, y: 500, radiusM: 100, elevationOffsetM: 0 },
      { id: 'b', label: 'B', x: 500, y: 100, radiusM: 60, elevationOffsetM: 0, fixed: true },
    ];

    const res = computeAlignment(ips, terrain);
    const ip1 = res.ips[1];
    expect(ip1.clamped).toBe(false);
    expect(ip1.deflectionAngleRad).toBeCloseTo(Math.PI / 2, 4);
    expect(ip1.effectiveTangentM).toBeCloseTo(100, 2);
    expect(ip1.effectiveRadiusM).toBeCloseTo(100, 2);
    expect(res.hasCurveInterference).toBe(false);
    expect(res.totalLengthM).toBeGreaterThan(600);
  });

  it('auto-clamps radius and sets warning flags when adjacent tangents interfere', () => {
    const terrain = flatTerrain();
    // IP1-IP2 間距離は 120m だが、R=200 の90°カーブ2つで T1+T2 = 400m > 120m
    const ips: IPNode[] = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
      { id: 'ip1', label: 'IP1', x: 400, y: 500, radiusM: 200, elevationOffsetM: 0 },
      { id: 'ip2', label: 'IP2', x: 400, y: 380, radiusM: 200, elevationOffsetM: 0 },
      { id: 'b', label: 'B', x: 700, y: 380, radiusM: 60, elevationOffsetM: 0, fixed: true },
    ];

    const res = computeAlignment(ips, terrain);
    expect(res.hasCurveInterference).toBe(true);
    expect(res.interferingSegments).toContain(1);
    expect(res.ips[1].clamped).toBe(true);
    expect(res.ips[2].clamped).toBe(true);

    const sumEffectiveT = res.ips[1].effectiveTangentM + res.ips[2].effectiveTangentM;
    expect(sumEffectiveT).toBeLessThanOrEqual(
      120 * ALIGNMENT_PARAMS.tangentClampMargin + 1e-3,
    );
    expect(res.samples.some((s) => s.isInterfering)).toBe(true);
  });

  it('calculates longitudinal grade accurately from elevation offsets', () => {
    const terrain = flatTerrain();
    // ほぼ平坦にした上でオフセット差 50m / 距離 500m ≈ 10%
    terrain.elevation.fill(200);
    const ips: IPNode[] = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
      { id: 'b', label: 'B', x: 600, y: 500, radiusM: 60, elevationOffsetM: 50, fixed: true },
    ];

    const res = computeAlignment(ips, terrain);
    const mid = res.samples[Math.floor(res.samples.length / 2)];
    expect(mid.gradePct).toBeCloseTo(10, 1);
  });

  it('applies smooth parabolic vertical transition curve at segment boundaries without grade overshoot', () => {
    const terrain = flatTerrain();
    terrain.elevation.fill(200);
    // 前半 +10% 上り (300m で +30m)、後半 0% 平坦 (300m)
    const ips: IPNode[] = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
      { id: 'ip1', label: 'IP1', x: 400, y: 500, radiusM: 60, elevationOffsetM: 30 },
      { id: 'b', label: 'B', x: 700, y: 500, radiusM: 60, elevationOffsetM: 30, fixed: true },
    ];

    const res = computeAlignment(ips, terrain);
    // 境界 (station=300m) 付近では勾配が +10% と 0% の中間 (約 +5%) になり、凸部が丸く下がる
    const boundarySample = res.samples.reduce((best, s) =>
      Math.abs(s.stationM - 300) < Math.abs(best.stationM - 300) ? s : best,
    );
    expect(boundarySample.gradePct).toBeGreaterThan(2);
    expect(boundarySample.gradePct).toBeLessThan(8);
    expect(boundarySample.designElevationM).toBeLessThan(230);

    // どの測点も元の最大勾配 10% を超えない（オーバーシュートなし）
    const maxGrade = Math.max(...res.samples.map((s) => s.gradePct));
    expect(maxGrade).toBeLessThanOrEqual(10.05);
  });
});
