import { describe, expect, it } from 'vitest';
import { proposeRoadSegment } from '../clothoid';
import { checkDraftPlacementConstraints } from '../draftConstraints';
import { computeChainAlignment, getStageEndpoints } from '../draftNetwork';
import { evaluateDesign } from '../evaluation';
import { evaluateRoadNetwork } from '../networkEvaluation';
import { redesignConstantGrade } from '../gradeRedesign';
import { generateTerrain, sampleTerrain } from '../terrain';
import type { LaneSpecId, RoadChain, StageDefinition } from '../types';
import { PRESET_STAGES } from '../../stages/presets';

function pickLaneSpecForStage(stage: StageDefinition): LaneSpecId {
  if (stage.requiredVehicles.includes('large') || stage.demandVehPerHour > 650) {
    return 'two_lane';
  }
  return 'one_half_lane';
}

function buildAutoConstantGradeChain(
  stage: StageDefinition,
  options: { allowBridge: boolean; allowTunnel: boolean } = { allowBridge: true, allowTunnel: true },
) {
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
  const redesigned = redesignConstantGrade(baseChain, allIndices, options, terrain);
  const alignment = computeChainAlignment(redesigned, terrain);
  const evaluation = evaluateDesign(stage, alignment, redesigned.segments);
  return { terrain, chain: redesigned, alignment, evaluation };
}

describe('実在峠プリセット13面の詰み防止・B/Cバランス検証', () => {
  for (const stage of PRESET_STAGES) {
    it(`${stage.name}: 第1期が3期構成・一定勾配再設計（橋・トンネル可）で要件達成し妥当なB/Cになる`, () => {
      expect(stage.phases?.length, `${stage.name} は3期構成`).toBe(3);
      const { terrain, evaluation } = buildAutoConstantGradeChain(stage, {
        allowBridge: true,
        allowTunnel: true,
      });
      expect(terrain.sourceAttribution).toContain('地理院タイル');
      expect(
        evaluation.allRequirementsMet,
        `${stage.name} 未達理由: ${evaluation.violations
          .filter((v) => v.severity === 'error')
          .map((v) => v.message)
          .join(' / ')} (cost=${evaluation.totalCostM.toFixed(0)}, init=${evaluation.totalConstructionCostM.toFixed(0)}, bc=${evaluation.benefitCostRatio.toFixed(2)}, time=${evaluation.representativeTravelTimeMin.toFixed(2)})`,
      ).toBe(true);
      expect(evaluation.benefitCostRatio).toBeGreaterThanOrEqual(1.0);
      expect(evaluation.rank).not.toBe('FAIL');
      if (stage.budgetLimitM !== undefined) {
        const usage = evaluation.totalConstructionCostM / stage.budgetLimitM;
        expect(
          usage,
          `${stage.name} 予算使用率 ${(usage * 100).toFixed(1)}% が低すぎます`,
        ).toBeGreaterThanOrEqual(0.55);
      }
    });
  }
});

describe('アプローチ道路の陸地性・networkEvaluation海上ルール・B/C必須化', () => {
  it('全13峠の一般道・高速道路アプローチ端点がすべて陸地上にある', () => {
    for (const stage of PRESET_STAGES) {
      const terrain = generateTerrain(
        stage.seed,
        stage.widthM,
        stage.heightM,
        stage.cellSizeM,
        stage.terrainProfile,
        stage.demKey,
      );
      const ep = getStageEndpoints(stage, Math.max(0, (stage.phases?.length ?? 1) - 1));
      const checks = [
        ep.start,
        ep.end,
        ep.startApproachFrom,
        ep.endApproachTo,
        ...(ep.expressway
          ? [
              ep.expressway.start,
              ep.expressway.end,
              ep.expressway.startApproachFrom,
              ep.expressway.endApproachTo,
            ]
          : []),
      ];
      for (const pt of checks) {
        expect(Boolean(sampleTerrain(terrain, pt.x, pt.y).isSea), `${stage.id} (${pt.x},${pt.y})`).toBe(false);
      }

      // アプローチ端点はマップ境界上にあること
      const boundaryPts = [
        ep.startApproachFrom,
        ep.endApproachTo,
        ...(ep.expressway ? [ep.expressway.startApproachFrom, ep.expressway.endApproachTo] : []),
      ];
      for (const bp of boundaryPts) {
        const onBoundary = bp.x === 0 || bp.x === stage.widthM || bp.y === 0 || bp.y === stage.heightM;
        expect(onBoundary, `${stage.id} boundary (${bp.x},${bp.y}) vs ${stage.widthM}x${stage.heightM}`).toBe(true);
      }

      // 起点・終点はマップ端から 450m 以内、かつアプローチ長 <= 550m であること
      const fixedPairs = [
        [ep.start, ep.startApproachFrom],
        [ep.end, ep.endApproachTo],
        ...(ep.expressway
          ? [
              [ep.expressway.start, ep.expressway.startApproachFrom],
              [ep.expressway.end, ep.expressway.endApproachTo],
            ]
          : []),
      ] as const;
      for (const [fp, bp] of fixedPairs) {
        const margin = Math.min(fp.x, stage.widthM - fp.x, fp.y, stage.heightM - fp.y);
        expect(margin, `${stage.id} margin=${margin}m at (${fp.x},${fp.y})`).toBeLessThanOrEqual(450);
        const appLen = Math.hypot(fp.x - bp.x, fp.y - bp.y);
        expect(appLen, `${stage.id} appLen=${appLen.toFixed(1)}m`).toBeLessThanOrEqual(550);
      }
    }
  });

  it('networkEvaluation で海上土工・浅い海底トンネル・B/C < 1.0 がエラーになる', () => {
    const oy = PRESET_STAGES.find((s) => s.id === 'stage-11-oyashirazu')!;
    const terrain = generateTerrain(oy.seed, oy.widthM, oy.heightM, oy.cellSizeM, oy.terrainProfile, oy.demKey);
    const ep = getStageEndpoints(oy, 0);
    // 海上を経由するチェーン
    const seaChain: RoadChain = {
      id: 'oy-sea-check',
      nodes: [
        { ...ep.start, id: 's' },
        { id: 'm1', label: 'M1', x: 1500, y: 200, radiusM: 120, elevationOffsetM: 0 },
        { ...ep.end, id: 'e' },
      ],
      segments: [
        { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork' },
        { segmentIndex: 1, laneSpec: 'two_lane', structureType: 'earthwork' },
      ],
    };
    const resEarth = evaluateRoadNetwork([seaChain], oy, terrain, 0);
    expect(resEarth.evaluation.violations.some((v) => v.kind === 'sea_earthwork_forbidden')).toBe(true);

    const shallowTunnelChain: RoadChain = {
      ...seaChain,
      segments: [
        { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'tunnel' },
        { segmentIndex: 1, laneSpec: 'two_lane', structureType: 'tunnel' },
      ],
    };
    const resShallow = evaluateRoadNetwork([shallowTunnelChain], oy, terrain, 0);
    expect(resShallow.evaluation.violations.some((v) => v.kind === 'sea_tunnel_cover_shortage')).toBe(true);

    // 過大コストの赤字ステージで B/C < 1.0 が FAIL になる
    const deficitStage: StageDefinition = {
      ...PRESET_STAGES[0],
      annualTrafficThousand: 10,
      detourTimeMin: 6.0,
      budgetLimitM: 999999,
    };
    const { evaluation: defEval } = buildAutoConstantGradeChain(deficitStage);
    expect(defEval.benefitCostRatio).toBeLessThan(1.0);
    expect(defEval.bcPass).toBe(false);
    expect(defEval.allRequirementsMet).toBe(false);
    expect(defEval.violations.some((v) => v.kind === 'bc_below_one')).toBe(true);
  });
});

describe('海域データと海上建設ルール', () => {
  it('さった峠・親不知に海域セルが含まれ、海上土工がエラーになる', () => {
    const satta = PRESET_STAGES.find((s) => s.id === 'stage-4-satta')!;
    const oyashirazu = PRESET_STAGES.find((s) => s.id === 'stage-11-oyashirazu')!;
    for (const st of [satta, oyashirazu]) {
      const terrain = generateTerrain(
        st.seed,
        st.widthM,
        st.heightM,
        st.cellSizeM,
        st.terrainProfile,
        st.demKey,
      );
      expect(terrain.isSea).toBeDefined();
      const seaCount = Array.from(terrain.isSea!).reduce((a, b) => a + b, 0);
      expect(seaCount).toBeGreaterThan(1000);
    }

    const oyTerrain = generateTerrain(
      oyashirazu.seed,
      oyashirazu.widthM,
      oyashirazu.heightM,
      oyashirazu.cellSizeM,
      oyashirazu.terrainProfile,
      oyashirazu.demKey,
    );
    // 日本海側（北西の海上セル）を通る仮設区間を土工で評価
    const seaChain: RoadChain = {
      id: 'sea-test',
      nodes: [
        { id: 'n0', label: 'A', x: 1000, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
        { id: 'n1', label: 'B', x: 2500, y: 500, radiusM: 80, elevationOffsetM: 0, fixed: true },
      ],
      segments: [{ segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork' }],
    };
    const al = computeChainAlignment(seaChain, oyTerrain);
    const evEarth = evaluateDesign(oyashirazu, al, seaChain.segments);
    expect(evEarth.violations.some((v) => v.kind === 'sea_earthwork_forbidden')).toBe(true);

    const evBridge = evaluateDesign(oyashirazu, al, [
      { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'bridge' },
    ]);
    expect(evBridge.violations.some((v) => v.kind === 'sea_earthwork_forbidden')).toBe(false);
  });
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
