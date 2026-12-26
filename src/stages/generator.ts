import { SeededRNG } from '../core/prng';
import type { IPNode, LaneSpecId, SegmentConfig, StageDefinition, VehicleType } from '../core/types';

export type DifficultyLevel = 'easy' | 'normal' | 'hard';

const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  easy: '初級',
  normal: '中級',
  hard: '上級',
};

/**
 * 任意のシード文字列と難易度から、決定論的にランダム峠ステージ（2400×1350m）を生成する。
 */
export function generateRandomStage(
  rawSeed: string,
  difficulty: DifficultyLevel,
): StageDefinition {
  const seed = rawSeed.trim() || 'random-touge-1';
  const rng = new SeededRNG(`${seed}:${difficulty}`);

  const widthM = 2400;
  const heightM = 1350;
  const cellSizeM = 25;

  const startY = Math.round(rng.range(470, 880));
  const endY = Math.round(rng.range(450, 860));
  const mid1Y = Math.round(rng.range(470, 810));
  const mid2Y = Math.round(rng.range(430, 740));
  const mid3Y = Math.round(rng.range(470, 810));

  let requiredVehicles: VehicleType[];
  let laneSpec: LaneSpecId;
  let demandVehPerHour: number;
  let annualTrafficThousand: number;
  let detourTimeMin: number;
  let targetTravelTimeMin: number;
  let budgetLimitM: number;
  let defaultRadius: number;

  if (difficulty === 'easy') {
    requiredVehicles = ['standard'];
    laneSpec = 'one_half_lane';
    demandVehPerHour = Math.round(rng.range(200, 350));
    annualTrafficThousand = Math.round(rng.range(320, 440));
    detourTimeMin = Math.round(rng.range(15, 18));
    targetTravelTimeMin = 5.5;
    budgetLimitM = 6800;
    defaultRadius = 110;
  } else if (difficulty === 'normal') {
    requiredVehicles = ['standard', 'medium'];
    laneSpec = 'one_half_lane';
    demandVehPerHour = Math.round(rng.range(450, 620));
    annualTrafficThousand = Math.round(rng.range(480, 640));
    detourTimeMin = Math.round(rng.range(17, 20));
    targetTravelTimeMin = 4.8;
    budgetLimitM = 7500;
    defaultRadius = 120;
  } else {
    requiredVehicles = ['standard', 'medium', 'large'];
    laneSpec = 'two_lane';
    demandVehPerHour = Math.round(rng.range(1000, 1350));
    annualTrafficThousand = Math.round(rng.range(850, 1150));
    detourTimeMin = Math.round(rng.range(19, 23));
    targetTravelTimeMin = 3.8;
    budgetLimitM = 11500;
    defaultRadius = 160;
  }

  const initialIPs: IPNode[] = [
    { id: 'ip-start', label: 'A（西麓）', x: 170, y: startY, radiusM: 80, elevationOffsetM: 0, fixed: true },
    { id: 'ip-1', label: 'IP1', x: 760, y: mid1Y, radiusM: defaultRadius, elevationOffsetM: 0 },
    { id: 'ip-2', label: 'IP2', x: 1240, y: mid2Y, radiusM: defaultRadius, elevationOffsetM: -20 },
    { id: 'ip-3', label: 'IP3', x: 1740, y: mid3Y, radiusM: defaultRadius, elevationOffsetM: 0 },
    { id: 'ip-end', label: 'B（東麓）', x: 2230, y: endY, radiusM: 80, elevationOffsetM: 0, fixed: true },
  ];

  const initialSegments: SegmentConfig[] = [
    { segmentIndex: 0, laneSpec, structureType: 'earthwork' },
    { segmentIndex: 1, laneSpec, structureType: difficulty === 'hard' ? 'tunnel' : 'earthwork' },
    { segmentIndex: 2, laneSpec, structureType: 'earthwork' },
    { segmentIndex: 3, laneSpec, structureType: 'earthwork' },
  ];

  const terrainProfile =
    difficulty === 'easy'
      ? { ridgeHeightM: 105, saddleDepthM: 64, valleyAmpM: 28, faultWidthScale: 0.45 }
      : difficulty === 'normal'
        ? { ridgeHeightM: 145, saddleDepthM: 76, valleyAmpM: 46, faultWidthScale: 1.0 }
        : {
            ridgeHeightM: 185,
            saddleDepthM: 66,
            valleyAmpM: 56,
            faultWidthScale: 1.25,
            secondaryFault: true,
          };

  return {
    id: `random-${seed}-${difficulty}`,
    name: `ランダム峠（${DIFFICULTY_LABELS[difficulty]} / ${seed}）`,
    description: `シード値「${seed}」（難易度: ${DIFFICULTY_LABELS[difficulty]}）から生成された峠地形です。同じシード文字列で常に同じ地形を再現できます。`,
    seed,
    widthM,
    heightM,
    cellSizeM,
    terrainProfile,
    requiredVehicles,
    demandVehPerHour,
    annualTrafficThousand,
    detourTimeMin,
    targetTravelTimeMin,
    budgetLimitM,
    initialIPs,
    initialSegments,
  };
}
