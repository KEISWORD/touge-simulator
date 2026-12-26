import { describe, expect, it } from 'vitest';
import { proposeRoadSegment } from '../clothoid';
import { checkDraftPlacementConstraints } from '../draftConstraints';
import { computeChainAlignment } from '../draftNetwork';
import { evaluateDesign } from '../evaluation';
import { redesignConstantGrade } from '../gradeRedesign';
import { generateTerrain, sampleTerrain } from '../terrain';
import type { LaneSpecId, RoadChain, StageDefinition } from '../types';
import { generateRandomStage, type DifficultyLevel } from '../../stages/generator';
import { PRESET_STAGES } from '../../stages/presets';

function pickLaneSpecForStage(stage: StageDefinition): LaneSpecId {
  if (stage.requiredVehicles.includes('large') || stage.demandVehPerHour > 650) {
    return 'two_lane';
  }
  return 'one_half_lane';
}

function buildAutoConstantGradeChain(stage: StageDefinition) {
  const terrain = generateTerrain(
    stage.seed,
    stage.widthM,
    stage.heightM,
    stage.cellSizeM,
    stage.terrainProfile,
    stage.demKey,
  );
  const laneSpec = pickLaneSpecForStage(stage);
  const baseChain: RoadChain = {
    id: `test-${stage.id}`,
    nodes: stage.initialIPs.map((n) => ({ ...n, elevationOffsetM: 0 })),
    segments: stage.initialSegments.map((s, idx) => ({
      ...s,
      segmentIndex: idx,
      laneSpec,
      structureType: 'earthwork',
      gradeMode: 'terrain',
    })),
  };
  const allIndices = baseChain.segments.map((_, i) => i);
  const redesigned = redesignConstantGrade(
    baseChain,
    allIndices,
    { allowBridge: true, allowTunnel: true },
    terrain,
  );
  const alignment = computeChainAlignment(redesigned, terrain);
  const evaluation = evaluateDesign(stage, alignment, redesigned.segments);
  return { terrain, chain: redesigned, alignment, evaluation };
}

describe('実在峠プリセット6面の詰み防止・B/Cバランス検証', () => {
  for (const stage of PRESET_STAGES) {
    it(`${stage.name}: 一定勾配再設計（橋・トンネル可）で要件達成し妥当なB/Cになる`, () => {
      const { terrain, evaluation } = buildAutoConstantGradeChain(stage);
      expect(terrain.sourceAttribution).toContain('地理院タイル');
      expect(
        evaluation.allRequirementsMet,
        `${stage.name} 未達理由: ${evaluation.violations
          .filter((v) => v.severity === 'error')
          .map((v) => v.message)
          .join(' / ')}`,
      ).toBe(true);
      expect(evaluation.benefitCostRatio).toBeGreaterThanOrEqual(1.0);
      expect(evaluation.rank).not.toBe('FAIL');
    });
  }
});

describe('ランダム峠生成（初級・中級・上級）の再現性とクリア可能性', () => {
  const difficulties: DifficultyLevel[] = ['easy', 'normal', 'hard'];
  for (const diff of difficulties) {
    it(`ランダム(${diff}): 同一シードで再現でき、標準設計でクリアできる`, () => {
      const s1 = generateRandomStage('balance-seed-2026', diff);
      const s2 = generateRandomStage('balance-seed-2026', diff);
      expect(s1).toEqual(s2);

      const { evaluation } = buildAutoConstantGradeChain(s1);
      expect(
        evaluation.allRequirementsMet,
        `random(${diff}) 未達理由: ${evaluation.violations
          .filter((v) => v.severity === 'error')
          .map((v) => v.message)
          .join(' / ')}`,
      ).toBe(true);
    });
  }
});

describe('設計速度ガード（シティスカ風リアルタイム制約チェック）', () => {
  const stage = PRESET_STAGES[0];
  const terrain = generateTerrain(
    stage.seed,
    stage.widthM,
    stage.heightM,
    stage.cellSizeM,
    stage.terrainProfile,
    stage.demKey,
  );

  it('車線規格が設計速度より低い場合はブロックされる', () => {
    const geom = proposeRoadSegment({ x: 200, y: 600 }, { x: 1, y: 0 }, { x: 600, y: 600 }, true);
    const res = checkDraftPlacementConstraints({
      designSpeedId: '80',
      laneSpecId: 'two_lane',
      structureType: 'earthwork',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: 0,
    });
    expect(res.allowed).toBe(false);
    expect(res.reasons.some((r) => r.includes('車線規格が低すぎます'))).toBe(true);
  });

  it('最小曲線半径を下回る急カーブはブロックされる', () => {
    const geom = proposeRoadSegment({ x: 300, y: 600 }, { x: 1, y: 0 }, { x: 380, y: 500 }, false);
    const res = checkDraftPlacementConstraints({
      designSpeedId: '60',
      laneSpecId: 'two_lane',
      structureType: 'earthwork',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: 0,
    });
    expect(res.allowed).toBe(false);
    expect(res.reasons.some((r) => r.includes('カーブがきつすぎます'))).toBe(true);
  });

  it('最大縦断勾配を超える急坂はブロックされ、オフセット調整で解消できる', () => {
    const geom = proposeRoadSegment({ x: 300, y: 600 }, { x: 1, y: 0 }, { x: 500, y: 600 }, true);
    const e0 = sampleTerrain(terrain, 300, 600).elevationM;
    const e1 = sampleTerrain(terrain, 500, 600).elevationM;
    const blocked = checkDraftPlacementConstraints({
      designSpeedId: '60',
      laneSpecId: 'two_lane',
      structureType: 'bridge',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: e0 - e1 + 30, // 200mで+30m = 15% > 8%
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons.some((r) => r.includes('勾配がきつすぎます'))).toBe(true);

    const ok = checkDraftPlacementConstraints({
      designSpeedId: '60',
      laneSpecId: 'two_lane',
      structureType: 'bridge',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: e0 - e1 + 8, // 200mで+8m = 4% <= 8%
    });
    expect(ok.allowed).toBe(true);
  });

  it('フリー（制限なし）は常に敷設許可される', () => {
    const geom = proposeRoadSegment({ x: 300, y: 600 }, { x: 1, y: 0 }, { x: 360, y: 520 }, false);
    const res = checkDraftPlacementConstraints({
      designSpeedId: 'free',
      laneSpecId: 'one_half_lane',
      structureType: 'earthwork',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: 50,
    });
    expect(res.allowed).toBe(true);
  });
});
