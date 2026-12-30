import { describe, expect, it } from 'vitest';
import { computeAlignment } from '../alignment';
import { generateTerrain } from '../terrain';
import { PRESET_STAGES } from '../../stages/presets';
import {
  buildDriveProfile,
  buildTrafficRoster,
  computeTargetSpeedKmh,
  getAllowedDirections,
  resolveLanePlacement,
  sampleDriveState,
  stepTrafficCars,
  type DriveProfile,
  type TrafficCarState,
} from '../../view3d/trafficSim';

function makeFlatProfile(
  vehicleType: 'standard' | 'large',
  speedKmh: number,
  laneId: 'main' | 'climbing',
): DriveProfile {
  const points = [];
  for (let s = 0; s <= 1000; s += 20) {
    points.push({
      stationM: s,
      x: s,
      y: 0,
      elevationM: 100,
      tangentX: 1,
      tangentY: 0,
      gradePct: 0,
      radiusM: Infinity,
      targetSpeedKmh: speedKmh,
      speedKmh,
      lateralG: 0,
      laneSpec: 'two_lane' as const,
      structureType: 'earthwork' as const,
      geology: 'soft_rock' as const,
      laneId,
      laneOffsetM: laneId === 'climbing' ? 5 : 2,
    });
  }
  return {
    vehicleType,
    direction: 'forward',
    totalLengthM: 1000,
    estimatedTimeSec: 1000 / (speedKmh / 3.6),
    points,
  };
}

describe('trafficSim', () => {
  it('全車線規格の規制速度上限（30/60/80/100）を厳密に守る', () => {
    expect(computeTargetSpeedKmh('standard', 'one_half_lane', Infinity, 0, 100).speedKmh).toBe(30);
    expect(computeTargetSpeedKmh('standard', 'two_lane', Infinity, 0, 100).speedKmh).toBe(60);
    expect(computeTargetSpeedKmh('standard', 'three_lane_climbing', Infinity, 0, 100).speedKmh).toBe(60);
    expect(computeTargetSpeedKmh('standard', 'four_lane', Infinity, 0, 100).speedKmh).toBe(60);
    expect(computeTargetSpeedKmh('standard', 'exp_two_lane', Infinity, 0, 100).speedKmh).toBe(80);
    expect(computeTargetSpeedKmh('standard', 'exp_three_lane_climbing', Infinity, 0, 100).speedKmh).toBe(80);
    expect(computeTargetSpeedKmh('standard', 'exp_four_lane', Infinity, 0, 100).speedKmh).toBe(100);
    expect(computeTargetSpeedKmh('standard', 'exp_five_lane_climbing', Infinity, 0, 100).speedKmh).toBe(100);
    // 大型車は高速4車線でも車種上限(80km/h)で制限される
    expect(computeTargetSpeedKmh('large', 'exp_four_lane', Infinity, 0, 100).speedKmh).toBe(80);
  });

  it('急カーブでは速度が低下し、大型車は普通車より大きく減速する', () => {
    const straightStd = computeTargetSpeedKmh('standard', 'two_lane', Infinity, 0, 100);
    const curveStd = computeTargetSpeedKmh('standard', 'two_lane', 30, 0, 100);
    const curveLarge = computeTargetSpeedKmh('large', 'two_lane', 30, 0, 100);

    expect(curveStd.speedKmh).toBeLessThan(straightStd.speedKmh);
    expect(curveLarge.speedKmh).toBeLessThan(curveStd.speedKmh);
  });

  it('勾配による減速は上り勾配のみ適用され、下り勾配では速度低下しない', () => {
    const flatMed = computeTargetSpeedKmh('medium', 'two_lane', Infinity, 0, 100).speedKmh;
    const uphillMed = computeTargetSpeedKmh('medium', 'two_lane', Infinity, 8, 100).speedKmh;
    const downhillMed = computeTargetSpeedKmh('medium', 'two_lane', Infinity, -8, 100).speedKmh;
    const downhillLarge = computeTargetSpeedKmh('large', 'two_lane', Infinity, -9, 100).speedKmh;

    expect(uphillMed).toBeLessThan(flatMed);
    expect(downhillMed).toBe(flatMed);
    expect(downhillLarge).toBe(60);
  });

  it('登坂車線区間の上りでは中型・大型が登坂車線（外側）、普通車が本線（内側）を選ぶ', () => {
    const std = resolveLanePlacement('three_lane_climbing', 'standard', true);
    const med = resolveLanePlacement('three_lane_climbing', 'medium', true);
    const lrg = resolveLanePlacement('three_lane_climbing', 'large', true);

    expect(std.laneId).toBe('main');
    expect(med.laneId).toBe('climbing');
    expect(lrg.laneId).toBe('climbing');
    expect(lrg.laneOffsetM).toBeGreaterThan(std.laneOffsetM);
  });

  it('1.5車線区間では待避所減速を行わず30km/hで走行できる', () => {
    const at200 = computeTargetSpeedKmh('standard', 'one_half_lane', Infinity, 0, 200);
    const at100 = computeTargetSpeedKmh('standard', 'one_half_lane', Infinity, 0, 100);

    expect(at200.speedKmh).toBe(30);
    expect(at100.speedKmh).toBe(30);
  });

  it('同一レーンの遅い前走車には後続車が追従し、別レーンなら追い越せる', () => {
    const slowLarge: TrafficCarState = {
      id: 'ahead',
      vehicleType: 'large',
      direction: 'forward',
      profile: makeFlatProfile('large', 25, 'main'),
      distanceM: 120,
      currentSpeedKmh: 25,
      isFollowing: false,
    };
    const fastStdSameLane: TrafficCarState = {
      id: 'behind-same',
      vehicleType: 'standard',
      direction: 'forward',
      profile: makeFlatProfile('standard', 60, 'main'),
      distanceM: 100,
      currentSpeedKmh: 55,
      isFollowing: false,
    };

    const sameLaneCars = [slowLarge, fastStdSameLane];
    for (let t = 0; t < 40; t++) {
      stepTrafficCars(sameLaneCars, 0.1);
    }
    // 同一レーン：追い抜かずに減速して後方に留まる
    expect(fastStdSameLane.distanceM).toBeLessThan(slowLarge.distanceM);
    expect(fastStdSameLane.currentSpeedKmh).toBeLessThan(35);

    // 別レーン（大型が登坂車線、普通車が本線）：追い越し可能
    const slowClimbing: TrafficCarState = {
      ...slowLarge,
      profile: makeFlatProfile('large', 25, 'climbing'),
      distanceM: 120,
      currentSpeedKmh: 25,
    };
    const fastMain: TrafficCarState = {
      ...fastStdSameLane,
      profile: makeFlatProfile('standard', 60, 'main'),
      distanceM: 100,
      currentSpeedKmh: 60,
    };
    const splitCars = [slowClimbing, fastMain];
    for (let t = 0; t < 35; t++) {
      stepTrafficCars(splitCars, 0.1);
    }
    expect(fastMain.distanceM).toBeGreaterThan(slowClimbing.distanceM);
  });

  it('buildTrafficRoster が需要と必須車種に応じた台数・車種構成を返す（想定外車種は出さない）', () => {
    const stdOnly = buildTrafficRoster({ demandVehPerHour: 200, requiredVehicles: ['standard'] });
    const withMed = buildTrafficRoster({
      demandVehPerHour: 600,
      requiredVehicles: ['standard', 'medium'],
    });
    const high = buildTrafficRoster({
      demandVehPerHour: 1400,
      requiredVehicles: ['standard', 'medium', 'large'],
    });
    expect(high.length).toBeGreaterThan(stdOnly.length);
    expect(high.some((r) => r.vehicleType === 'large')).toBe(true);
    expect(withMed.some((r) => r.vehicleType === 'medium')).toBe(true);
    expect(withMed.some((r) => r.vehicleType === 'large')).toBe(false);
    expect(stdOnly.some((r) => r.vehicleType === 'medium')).toBe(false);
    expect(stdOnly.some((r) => r.vehicleType === 'large')).toBe(false);
  });

  it('buildDriveProfile と sampleDriveState が往路・復路とも正しく補間する', () => {
    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    const alignment = computeAlignment(stage.initialIPs, terrain);

    const fwd = buildDriveProfile(alignment, stage.initialSegments, 'standard', 'forward');
    const rev = buildDriveProfile(alignment, stage.initialSegments, 'standard', 'reverse');

    expect(fwd.points.length).toBe(alignment.samples.length);
    expect(fwd.estimatedTimeSec).toBeGreaterThan(10);
    expect(rev.estimatedTimeSec).toBeGreaterThan(10);

    const midState = sampleDriveState(fwd, fwd.totalLengthM * 0.5);
    expect(midState).not.toBeNull();
    expect(midState!.speedKmh).toBeGreaterThan(0);
    expect(midState!.lateralG).toBeGreaterThanOrEqual(0);
  });

  it('一方通行ルートでは許可された進行方向のみ車両を生成する', () => {
    const fwdDirs = getAllowedDirections([
      { segmentIndex: 0, laneSpec: 'oneway_two_lane', structureType: 'earthwork' },
    ]);
    expect(fwdDirs).toEqual(['forward']);
    const fwdRoster = buildTrafficRoster(
      { demandVehPerHour: 600, requiredVehicles: ['standard'] },
      fwdDirs,
    );
    expect(fwdRoster.every((r) => r.direction === 'forward')).toBe(true);

    const revDirs = getAllowedDirections([
      {
        segmentIndex: 0,
        laneSpec: 'exp_oneway_two_lane',
        structureType: 'earthwork',
        oneWayReversed: true,
      },
    ]);
    expect(revDirs).toEqual(['reverse']);
    const revRoster = buildTrafficRoster(
      { demandVehPerHour: 600, requiredVehicles: ['standard'] },
      revDirs,
    );
    expect(revRoster.every((r) => r.direction === 'reverse')).toBe(true);
  });

  it('速度差の大きい追いつき時でも最終衝突ガードでめり込み・追い抜きを防止する', () => {
    const stoppedAhead: TrafficCarState = {
      id: 'ahead',
      vehicleType: 'large',
      direction: 'forward',
      profile: makeFlatProfile('large', 10, 'main'),
      distanceM: 112,
      currentSpeedKmh: 10,
      isFollowing: false,
    };
    const fastBehind: TrafficCarState = {
      id: 'behind',
      vehicleType: 'standard',
      direction: 'forward',
      profile: makeFlatProfile('standard', 100, 'main'),
      distanceM: 100,
      currentSpeedKmh: 100,
      isFollowing: false,
    };

    const cars = [stoppedAhead, fastBehind];
    stepTrafficCars(cars, 0.5);
    expect(fastBehind.distanceM).toBeLessThan(stoppedAhead.distanceM);
    expect(stoppedAhead.distanceM - fastBehind.distanceM).toBeGreaterThanOrEqual(8.0);
    expect(fastBehind.isFollowing).toBe(true);
  });
});
