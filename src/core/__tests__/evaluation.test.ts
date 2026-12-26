import { describe, expect, it } from 'vitest';
import { computeAlignment } from '../alignment';
import { evaluateDesign } from '../evaluation';
import { generateTerrain } from '../terrain';
import type { StageDefinition } from '../types';

function makeFlatStage(): StageDefinition {
  return {
    id: 'eval-test',
    name: 'テスト平地ステージ',
    description: 'evaluation unit test',
    seed: 'eval-seed',
    widthM: 1200,
    heightM: 1000,
    cellSizeM: 50,
    requiredVehicles: ['standard', 'large'],
    demandVehPerHour: 600,
    annualTrafficThousand: 2000,
    detourTimeMin: 15,
    targetTravelTimeMin: 4,
    initialIPs: [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
      { id: 'b', label: 'B', x: 1100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
    ],
    initialSegments: [{ segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork' }],
  };
}

describe('Vehicle passability, road standards, climbing lane, earthwork height, and B/C evaluation', () => {
  it('passes all requirements and assigns valid S-C rank on a compliant flat 2-lane road', () => {
    const stage = makeFlatStage();
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(3);
    terrain.geology.fill('soft_rock');

    const al = computeAlignment(stage.initialIPs, terrain);
    const ev = evaluateDesign(stage, al, stage.initialSegments);

    expect(ev.requiredVehiclesPass).toBe(true);
    expect(ev.capacityPass).toBe(true);
    expect(ev.travelTimePass).toBe(true);
    expect(ev.earthworkHeightPass).toBe(true);
    expect(ev.allRequirementsMet).toBe(true);
    expect(ev.benefitCostRatio).toBeGreaterThan(0);
    expect(['S', 'A', 'B', 'C']).toContain(ev.rank);
  });

  it('fails large vehicle width and capacity requirements on a 1.5-lane road', () => {
    const stage = makeFlatStage();
    stage.demandVehPerHour = 800;
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(3);
    terrain.geology.fill('soft_rock');

    const al = computeAlignment(stage.initialIPs, terrain);
    const ev = evaluateDesign(stage, al, [
      { segmentIndex: 0, laneSpec: 'one_half_lane', structureType: 'earthwork' },
    ]);

    const large = ev.vehicleResults.find((v) => v.vehicleType === 'large');
    expect(large?.passable).toBe(false);
    expect(ev.capacityPass).toBe(false);
    expect(ev.allRequirementsMet).toBe(false);
    expect(ev.rank).toBe('FAIL');
    expect(ev.violations.some((v) => v.kind === 'width_shortage')).toBe(true);
    expect(ev.violations.some((v) => v.kind === 'capacity_shortage')).toBe(true);
  });

  it('allows standard vehicles up to 20% grade with steep slowdown while rejecting large vehicles', () => {
    const stage = makeFlatStage();
    stage.requiredVehicles = ['standard'];
    stage.initialIPs = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
      { id: 'b', label: 'B', x: 600, y: 500, radiusM: 80, elevationOffsetM: 90, fixed: true }, // 18%
    ];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(3);
    terrain.geology.fill('soft_rock');

    const al = computeAlignment(stage.initialIPs, terrain);
    const ev = evaluateDesign(stage, al, [
      { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'bridge' },
    ]);

    const std = ev.vehicleResults.find((v) => v.vehicleType === 'standard')!;
    const large = ev.vehicleResults.find((v) => v.vehicleType === 'large')!;
    expect(std.passable).toBe(true);
    expect(std.avgSpeedKmh).toBeLessThan(25);
    expect(large.passable).toBe(false);
  });

  it('improves standard vehicle travel time on steep uphill grades with climbing lane', () => {
    const stage = makeFlatStage();
    stage.requiredVehicles = ['standard'];
    stage.initialIPs = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
      { id: 'b', label: 'B', x: 1100, y: 500, radiusM: 80, elevationOffsetM: 75, fixed: true }, // 7.5%
    ];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(3);
    terrain.geology.fill('soft_rock');

    const al = computeAlignment(stage.initialIPs, terrain);
    const ev2 = evaluateDesign(stage, al, [
      { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'bridge' },
    ]);
    const ev3c = evaluateDesign(stage, al, [
      { segmentIndex: 0, laneSpec: 'three_lane_climbing', structureType: 'bridge' },
    ]);

    const t2 = ev2.vehicleResults.find((v) => v.vehicleType === 'standard')!.travelTimeMin;
    const t3c = ev3c.vehicleResults.find((v) => v.vehicleType === 'standard')!.travelTimeMin;
    expect(t3c).toBeLessThan(t2);
  });

  it('fails earthworkHeightPass when earthwork fill exceeds 20m or cut exceeds 25m', () => {
    const stage = makeFlatStage();
    stage.requiredVehicles = ['standard'];
    stage.initialIPs = [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
      { id: 'ip1', label: 'IP1', x: 600, y: 500, radiusM: 80, elevationOffsetM: 28 },
      { id: 'b', label: 'B', x: 1100, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
    ];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(3);
    terrain.geology.fill('soft_rock');

    const al = computeAlignment(stage.initialIPs, terrain);
    const ev = evaluateDesign(stage, al, [
      { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork' },
      { segmentIndex: 1, laneSpec: 'two_lane', structureType: 'earthwork' },
    ]);

    expect(ev.earthworkHeightPass).toBe(false);
    expect(ev.allRequirementsMet).toBe(false);
    expect(ev.violations.some((v) => v.kind === 'earthwork_height_exceeded')).toBe(true);
  });
});
