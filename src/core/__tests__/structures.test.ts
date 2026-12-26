import { describe, expect, it } from 'vitest';
import { computeAlignment } from '../alignment';
import { evaluateStructures } from '../structures';
import { generateTerrain } from '../terrain';
import type { GeologyType, IPNode, SegmentConfig } from '../types';

function makeUniformTerrain(elevationM: number, geology: GeologyType, slopeDeg = 10) {
  const t = generateTerrain('struct-test', 1000, 1000, 50);
  t.elevation.fill(elevationM);
  t.slopeDeg.fill(slopeDeg);
  t.geology.fill(geology);
  return t;
}

describe('Structure earthwork volume and geology cost factors', () => {
  const ips: IPNode[] = [
    { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: -10, fixed: true },
    { id: 'b', label: 'B', x: 600, y: 500, radiusM: 60, elevationOffsetM: -10, fixed: true },
  ];
  const segments: SegmentConfig[] = [
    { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork' },
  ];

  it('computes positive cut volume when road is below ground', () => {
    const t = makeUniformTerrain(200, 'soft_rock', 5);
    const al = computeAlignment(ips, t);
    const [b] = evaluateStructures(al, segments);
    expect(b.cutVolumeM3).toBeGreaterThan(0);
    expect(b.fillVolumeM3).toBeCloseTo(0, 1);
    expect(b.constructionCostM).toBeGreaterThan(0);
    expect(b.maintenanceCost30yM).toBeGreaterThan(0);
  });

  it('uses uniform geology multipliers (1.0) while geology layer is disabled', () => {
    const tunnelSeg: SegmentConfig[] = [
      { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'tunnel' },
    ];
    const hardRes = evaluateStructures(
      computeAlignment(ips, makeUniformTerrain(250, 'hard_rock', 15)),
      tunnelSeg,
    )[0];
    const fracRes = evaluateStructures(
      computeAlignment(ips, makeUniformTerrain(250, 'fracture_zone', 15)),
      tunnelSeg,
    )[0];

    expect(fracRes.constructionCostM).toBeCloseTo(hardRes.constructionCostM, 5);
    expect(fracRes.maintenanceCost30yM).toBeCloseTo(hardRes.maintenanceCost30yM, 5);
  });

  it('increases earthwork slope risk cost significantly on steep terrain', () => {
    const gentle = makeUniformTerrain(200, 'soft_rock', 10);
    const steep = makeUniformTerrain(200, 'soft_rock', 42);
    const earthGentle = evaluateStructures(computeAlignment(ips, gentle), [
      { segmentIndex: 0, laneSpec: 'one_half_lane', structureType: 'earthwork' },
    ])[0];
    const earthSteep = evaluateStructures(computeAlignment(ips, steep), [
      { segmentIndex: 0, laneSpec: 'one_half_lane', structureType: 'earthwork' },
    ])[0];

    expect(earthSteep.slopeRiskCostM).toBeGreaterThan(earthGentle.slopeRiskCostM);
  });
});
