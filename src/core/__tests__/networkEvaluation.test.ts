import { describe, expect, it } from 'vitest';
import { PRESET_STAGES } from '../../stages/presets';
import {
  computePortalPierLayout,
  detectJunctions3D,
  evalJunctionPlaneElev,
  getExpresswayMedianHalfM,
  getTwinTunnelLayout,
  isTwinTunnelSpec,
} from '../../view3d/roadMesh';
import { resolveLanePlacement } from '../../view3d/trafficSim';
import { proposeRoadSegment } from '../clothoid';
import { checkDraftPlacementConstraints } from '../draftConstraints';
import {
  findConnectedABChain,
  findConnectedExpresswayChain,
  getStageEndpoints,
  lockChainsAsExisting,
} from '../draftNetwork';
import {
  BRIDGE_CROSSING_CLEARANCE_M,
  detectRoadCrossings,
  evaluateRoadNetwork,
  TUNNEL_CROSSING_CLEARANCE_M,
} from '../networkEvaluation';
import { generateTerrain } from '../terrain';
import type { RoadChain } from '../types';

function makeStraightChain(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: {
    laneSpec: RoadChain['segments'][0]['laneSpec'];
    structureType: RoadChain['segments'][0]['structureType'];
    offset0?: number;
    offset1?: number;
    oneWayReversed?: boolean;
  },
): RoadChain {
  const geom = proposeRoadSegment({ x: x0, y: y0 }, null, { x: x1, y: y1 }, true);
  return {
    id,
    nodes: [
      { id: `${id}-n0`, label: 'S', x: x0, y: y0, radiusM: 80, elevationOffsetM: opts.offset0 ?? 0 },
      { id: `${id}-n1`, label: 'E', x: x1, y: y1, radiusM: 80, elevationOffsetM: opts.offset1 ?? 0 },
    ],
    segments: [
      {
        segmentIndex: 0,
        laneSpec: opts.laneSpec,
        structureType: opts.structureType,
        curveMode: 'straight',
        gradeMode: 'constant',
        geometry: geom,
        oneWayReversed: opts.oneWayReversed,
      },
    ],
  };
}

describe('One-way bypasses, grade-separated crossings, 3-phase upgrades, and 3D expressway specs', () => {
  it('detects plane crossing conflicts and allows valid bridge/tunnel grade separations', () => {
    const terrain = generateTerrain('crossing-test', 1000, 1000, 50);
    terrain.elevation.fill(200);

    // 1. 平面交差（土工×土工）→ 干渉エラー
    const c1 = makeStraightChain('c1', 100, 500, 900, 500, {
      laneSpec: 'two_lane',
      structureType: 'earthwork',
    });
    const c2 = makeStraightChain('c2', 500, 100, 500, 900, {
      laneSpec: 'two_lane',
      structureType: 'earthwork',
    });
    const planeRes = detectRoadCrossings([c1, c2], terrain);
    expect(planeRes.length).toBe(1);
    expect(planeRes[0].isConflict).toBe(true);

    // 2. 橋梁だが高さ不足（4m < 6.5m）→ 干渉エラー
    const cBridgeLow = makeStraightChain('c2-low', 500, 100, 500, 900, {
      laneSpec: 'two_lane',
      structureType: 'bridge',
      offset0: 4,
      offset1: 4,
    });
    const lowBridgeRes = detectRoadCrossings([c1, cBridgeLow], terrain);
    expect(lowBridgeRes[0].isConflict).toBe(true);
    expect(lowBridgeRes[0].requiredClearanceM).toBe(BRIDGE_CROSSING_CLEARANCE_M);

    // 3. 橋梁で十分な高さ（8m >= 6.5m）→ 立体交差OK
    const cBridgeOk = makeStraightChain('c2-ok', 500, 100, 500, 900, {
      laneSpec: 'two_lane',
      structureType: 'bridge',
      offset0: 8,
      offset1: 8,
    });
    const okBridgeRes = detectRoadCrossings([c1, cBridgeOk], terrain);
    expect(okBridgeRes.length).toBe(1);
    expect(okBridgeRes[0].isConflict).toBe(false);

    // 4. トンネルで十分な深さ（-13m -> 差13m >= 11.5m）→ 立体交差OK
    const cTunnelOk = makeStraightChain('c2-tun', 500, 100, 500, 900, {
      laneSpec: 'two_lane',
      structureType: 'tunnel',
      offset0: -13,
      offset1: -13,
    });
    const okTunnelRes = detectRoadCrossings([c1, cTunnelOk], terrain);
    expect(okTunnelRes.length).toBe(1);
    expect(okTunnelRes[0].isConflict).toBe(false);
    expect(okTunnelRes[0].requiredClearanceM).toBe(TUNNEL_CROSSING_CLEARANCE_M);
  });

  it('evaluates one-way separate-alignment bypasses (requires both directions connected)', () => {
    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const ep = getStageEndpoints(stage, 0);

    // A→B の片方向一方通行のみ → 未開通
    const upOnly = makeStraightChain('up', ep.start.x, ep.start.y, ep.end.x, ep.end.y, {
      laneSpec: 'oneway_two_lane',
      structureType: 'tunnel',
    });
    const resOneSide = evaluateRoadNetwork([upOnly], stage, terrain, 0);
    expect(resOneSide.isConnected).toBe(false);
    expect(resOneSide.evaluation.violations.some((v) => v.kind === 'oneway_disconnected')).toBe(
      true,
    );

    // B→A の下り専用別線を追加 → 両方向開通し往復容量 4000 台/h
    const downSide = makeStraightChain('down', ep.end.x, ep.end.y, ep.start.x, ep.start.y, {
      laneSpec: 'oneway_two_lane',
      structureType: 'tunnel',
    });
    const resBoth = evaluateRoadNetwork([upOnly, downSide], stage, terrain, 0);
    expect(resBoth.isConnected).toBe(true);
    expect(resBoth.evaluation.capacityVehPerHour).toBeGreaterThanOrEqual(3800);
  });

  it('supports 2-3 phases on all 13 presets, incremental existing-road costs, and phase-3 expressway endpoints', () => {
    for (const st of PRESET_STAGES) {
      expect(st.phases?.length).toBeGreaterThanOrEqual(2);
      expect(st.phases?.length).toBeLessThanOrEqual(3);
      if (st.phases?.length === 3) {
        const p3 = st.phases[2];
        expect(Boolean(p3.expresswayEndpoints) || p3.approachLaneSpec === 'four_lane').toBe(true);
      }
    }

    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const ep1 = getStageEndpoints(stage, 0);
    const baseChain = makeStraightChain('gen', ep1.start.x, ep1.start.y, ep1.end.x, ep1.end.y, {
      laneSpec: 'two_lane',
      structureType: 'tunnel',
    });
    const evalPhase1 = evaluateRoadNetwork([baseChain], stage, terrain, 0);
    expect(evalPhase1.evaluation.totalConstructionCostM).toBeGreaterThan(0);

    // 既設ロックして第2期へ進むと、未変更区間の新規建設費は 0（維持費は継続）
    const locked = lockChainsAsExisting([baseChain]);
    const evalPhase2 = evaluateRoadNetwork(locked, stage, terrain, 1);
    expect(evalPhase2.evaluation.totalConstructionCostM).toBeCloseTo(0, 5);
    expect(evalPhase2.evaluation.totalMaintenanceCost30yM).toBeGreaterThan(0);

    // 第3期：高速道路用起点・終点が出現し、一般道＋高速道路の合算容量でクリア可能
    const ep3 = getStageEndpoints(stage, 2);
    expect(ep3.expressway).toBeDefined();
    const expChain = makeStraightChain(
      'exp',
      ep3.expressway!.start.x,
      ep3.expressway!.start.y,
      ep3.expressway!.end.x,
      ep3.expressway!.end.y,
      {
        laneSpec: 'exp_four_lane',
        structureType: 'tunnel',
      },
    );
    const evalPhase3 = evaluateRoadNetwork([...locked, expChain], stage, terrain, 2);
    expect(evalPhase3.generalConnected).toBe(true);
    expect(evalPhase3.expresswayConnected).toBe(true);
    expect(evalPhase3.evaluation.capacityVehPerHour).toBeGreaterThanOrEqual(
      stage.phases![2].demandVehPerHour,
    );
  });

  it('configures 3D expressway medians, non-overlapping twin tunnels, and vehicle lane offsets', () => {
    expect(getExpresswayMedianHalfM('exp_two_lane')).toBe(0);
    expect(getExpresswayMedianHalfM('exp_three_lane_climbing')).toBeGreaterThan(1);
    expect(getExpresswayMedianHalfM('exp_four_lane')).toBeGreaterThan(1);
    expect(isTwinTunnelSpec('two_lane')).toBe(false);
    expect(isTwinTunnelSpec('exp_three_lane_climbing')).toBe(false);
    expect(isTwinTunnelSpec('four_lane')).toBe(true);
    expect(isTwinTunnelSpec('exp_four_lane')).toBe(true);
    expect(isTwinTunnelSpec('exp_five_lane_climbing')).toBe(true);

    // 4車線双設トンネルの左右チューブ内壁間に十分な岩盤柱が確保されていること
    const layout4 = getTwinTunnelLayout('four_lane', true);
    const pillar4 =
      layout4.leftCenterM + layout4.rightCenterM - (layout4.leftTubeHalfW + layout4.rightTubeHalfW + 0.56);
    expect(pillar4).toBeGreaterThan(6);

    // 5車線双設トンネル（上り3車線・下り2車線）も内壁間が干渉しないこと
    const layout5 = getTwinTunnelLayout('exp_five_lane_climbing', true);
    const pillar5 =
      layout5.leftCenterM + layout5.rightCenterM - (layout5.leftTubeHalfW + layout5.rightTubeHalfW + 0.56);
    expect(pillar5).toBeGreaterThan(6);

    // 車両が双設トンネル内の実際のチューブ車線範囲内に収まっていること
    const std4 = resolveLanePlacement('four_lane', 'standard', true, 'tunnel');
    const lrg4 = resolveLanePlacement('four_lane', 'large', true, 'tunnel');
    expect(std4.laneOffsetM).toBeGreaterThan(layout4.leftCenterM - layout4.leftTubeHalfW);
    expect(lrg4.laneOffsetM).toBeLessThan(layout4.leftCenterM + layout4.leftTubeHalfW);
  });

  it('enforces budget limits and penalizes B/C when over-building above stage demand', () => {
    const stage = PRESET_STAGES[0]; // 逢坂山 第1期（需要220台/h・予算5500百万円）
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const ep = getStageEndpoints(stage, 0);

    const appropriate = makeStraightChain('ok', ep.start.x, ep.start.y, ep.end.x, ep.end.y, {
      laneSpec: 'one_half_lane',
      structureType: 'tunnel',
    });
    const overbuilt = makeStraightChain('over', ep.start.x, ep.start.y, ep.end.x, ep.end.y, {
      laneSpec: 'exp_four_lane',
      structureType: 'tunnel',
    });

    const evalOk = evaluateRoadNetwork([appropriate], stage, terrain, 0);
    const evalOver = evaluateRoadNetwork([overbuilt], stage, terrain, 0);

    // 過剰規格では予算超過となり建設不可、かつ需要ベースB/Cも明確に悪化する
    expect(evalOver.evaluation.budgetPass).toBe(false);
    expect(evalOver.evaluation.allRequirementsMet).toBe(false);
    expect(evalOver.evaluation.violations.some((v) => v.kind === 'budget_exceeded')).toBe(true);
    expect(evalOver.evaluation.benefitCostRatio).toBeLessThan(
      evalOk.evaluation.benefitCostRatio * 0.5,
    );
  });

  it('allows drafting earthwork segments over hills using average grade and extracts separate general/expressway routes', () => {
    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const ep = getStageEndpoints(stage, 2);

    // 両端の平均勾配が上限以内なら、途中に起伏があっても土工のまま敷設可能
    const geom = proposeRoadSegment(
      { x: ep.start.x, y: ep.start.y },
      null,
      { x: ep.end.x, y: ep.end.y },
      true,
    );
    const draftRes = checkDraftPlacementConstraints({
      designSpeedId: '60',
      laneSpecId: 'two_lane',
      structureType: 'earthwork',
      geometry: geom,
      terrain,
      startElevOffsetM: 0,
      endElevOffsetM: 0,
    });
    expect(draftRes.allowed).toBe(true);

    // 第3期：一般道と高速道路の開通チェーンを個別に抽出できる
    const genChain = makeStraightChain('gen', ep.start.x, ep.start.y, ep.end.x, ep.end.y, {
      laneSpec: 'four_lane',
      structureType: 'tunnel',
    });
    const expChain = makeStraightChain(
      'exp',
      ep.expressway!.start.x,
      ep.expressway!.start.y,
      ep.expressway!.end.x,
      ep.expressway!.end.y,
      {
        laneSpec: 'exp_four_lane',
        structureType: 'tunnel',
      },
    );
    expect(findConnectedABChain([genChain, expChain], stage)?.id).toBe('gen');
    expect(findConnectedExpresswayChain([genChain, expChain], stage, 2)?.id).toBe('exp');
  });

  it('switches bridge pier to a straddling portal pier when crossing over another road', () => {
    const pier = {
      x: 500,
      y: 500,
      designElev: 212,
      leftVecX: 0,
      leftVecY: -1,
      forwardVecX: 1,
      forwardVecY: 0,
      leftWidthM: 4,
      rightWidthM: 4,
      deckThicknessM: 1.8,
    };

    // 下に道路がない場合は通常の単柱橋脚
    const normal = computePortalPierLayout(pier, [], 'upper');
    expect(normal.isPortal).toBe(false);

    // 下に別チェーンの道路（幅10m、標高200m）が通る場合は門型橋脚へ切替し、左右柱が下の道路外側に立つ
    const portal = computePortalPierLayout(
      pier,
      [{ chainId: 'lower', x: 500, y: 500, designElev: 200, halfWidthM: 5 }],
      'upper',
    );
    expect(portal.isPortal).toBe(true);
    expect(portal.leftColLat).toBeGreaterThan(7);
    expect(portal.rightColLat).toBeLessThan(-7);
    expect(portal.beamWidthM).toBeGreaterThan(16);
  });

  it('attaches chainId, segmentIndex, and map coordinates to vehicle/capacity/earthwork violations', () => {
    const stage = PRESET_STAGES[0]; // 第2期は大型車必須・需要1300
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const ep = getStageEndpoints(stage, 1);
    const narrowChain = makeStraightChain(
      'narrow-gen',
      ep.start.x,
      ep.start.y,
      ep.end.x,
      ep.end.y,
      { laneSpec: 'one_half_lane', structureType: 'earthwork' },
    );

    const res = evaluateRoadNetwork([narrowChain], stage, terrain, 1);
    const capV = res.evaluation.violations.find((v) => v.kind === 'capacity_shortage');
    const largeV = res.evaluation.violations.find((v) => v.vehicleType === 'large');
    expect(capV?.chainId).toBe('narrow-gen');
    expect(capV?.segmentIndex).toBe(0);
    expect(capV?.x).not.toBeNull();
    expect(capV?.y).not.toBeNull();
    expect(largeV?.chainId).toBe('narrow-gen');
    expect(largeV?.segmentIndex).toBe(0);
    expect(largeV?.x).not.toBeNull();
    expect(largeV?.y).not.toBeNull();
  });

  it('detects 3-arm ground junctions for 3D intersection rendering and excludes tunnel junctions', () => {
    const terrain = generateTerrain('jct-test', 1200, 1000, 25);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(0);

    const mainChain: RoadChain = {
      id: 'main',
      nodes: [
        { id: 'n0', label: 'A', x: 200, y: 500, radiusM: 80, elevationOffsetM: 0 },
        { id: 'n1', label: 'M', x: 600, y: 500, radiusM: 80, elevationOffsetM: 0 },
        { id: 'n2', label: 'B', x: 1000, y: 500, radiusM: 80, elevationOffsetM: 0 },
      ],
      segments: [
        { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork', geometry: proposeRoadSegment({ x: 200, y: 500 }, null, { x: 600, y: 500 }, true) },
        { segmentIndex: 1, laneSpec: 'two_lane', structureType: 'earthwork', geometry: proposeRoadSegment({ x: 600, y: 500 }, null, { x: 1000, y: 500 }, true) },
      ],
    };
    const branchChain = makeStraightChain('branch', 600, 800, 600, 500, {
      laneSpec: 'two_lane',
      structureType: 'earthwork',
    });

    const jcts = detectJunctions3D([mainChain, branchChain], terrain);
    expect(jcts.length).toBe(1);
    expect(jcts[0].arms.length).toBe(3);
    expect(jcts[0].junctionType).toBe('signalized');
    expect(jcts[0].x).toBeCloseTo(600, 1);
    expect(jcts[0].y).toBeCloseTo(500, 1);

    // 1.5車線が合流する場合は無信号（止まれ）交差点
    const narrowBranch = makeStraightChain('narrow-b', 600, 800, 600, 500, {
      laneSpec: 'one_half_lane',
      structureType: 'earthwork',
    });
    const stopJcts = detectJunctions3D([mainChain, narrowBranch], terrain);
    expect(stopJcts.length).toBe(1);
    expect(stopJcts[0].junctionType).toBe('unsignalized_stop');

    // 高速道路を含む場合は交差点ではなく分岐・合流（expressway_ramp）
    const expMain: RoadChain = {
      ...mainChain,
      segments: mainChain.segments.map((s) => ({ ...s, laneSpec: 'exp_two_lane' as const })),
    };
    const expBranch = makeStraightChain('exp-b', 600, 800, 600, 500, {
      laneSpec: 'exp_two_lane',
      structureType: 'earthwork',
    });
    const expJcts = detectJunctions3D([expMain, expBranch], terrain);
    expect(expJcts.length).toBe(1);
    expect(expJcts[0].junctionType).toBe('expressway_ramp');

    // トンネル区間を含む合流は地上交差点として検出しない＆評価でエラーとなる
    const tunnelBranch = makeStraightChain('t-branch', 600, 800, 600, 500, {
      laneSpec: 'two_lane',
      structureType: 'tunnel',
    });
    expect(detectJunctions3D([mainChain, tunnelBranch], terrain).length).toBe(0);
    const evalTunnelJct = evaluateRoadNetwork(
      [mainChain, tunnelBranch],
      PRESET_STAGES[0],
      terrain,
      0,
    );
    expect(evalTunnelJct.evaluation.crossingsPass).toBe(false);
    expect(
      evalTunnelJct.evaluation.violations.some((v) =>
        v.message.includes('トンネル内では交差点・合流を作れません'),
      ),
    ).toBe(true);
  });

  it('computes through-road slope plane for junctions on a sloped pass road', () => {
    const terrain = generateTerrain('slope-jct', 1200, 1000, 25);
    // 東向きに +6% の一定上り坂地形（x=200 で 200m, x=600 で 224m, x=1000 で 248m）
    for (let ry = 0; ry < terrain.rows; ry++) {
      for (let rx = 0; rx < terrain.cols; rx++) {
        const wx = rx * terrain.cellSizeM;
        terrain.elevation[ry * terrain.cols + rx] = 200 + (wx - 200) * 0.06;
      }
    }
    terrain.slopeDeg.fill(3.4);

    const throughRoad: RoadChain = {
      id: 'through',
      nodes: [
        { id: 't0', label: 'A', x: 200, y: 500, radiusM: 80, elevationOffsetM: 0 },
        { id: 't1', label: 'M', x: 600, y: 500, radiusM: 80, elevationOffsetM: 0 },
        { id: 't2', label: 'B', x: 1000, y: 500, radiusM: 80, elevationOffsetM: 0 },
      ],
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'two_lane',
          structureType: 'earthwork',
          gradeMode: 'constant',
          geometry: proposeRoadSegment({ x: 200, y: 500 }, null, { x: 600, y: 500 }, true),
        },
        {
          segmentIndex: 1,
          laneSpec: 'two_lane',
          structureType: 'earthwork',
          gradeMode: 'constant',
          geometry: proposeRoadSegment({ x: 600, y: 500 }, null, { x: 1000, y: 500 }, true),
        },
      ],
    };
    const sideRoad = makeStraightChain('side', 600, 800, 600, 500, {
      laneSpec: 'two_lane',
      structureType: 'earthwork',
    });

    const jcts = detectJunctions3D([throughRoad, sideRoad], terrain);
    expect(jcts.length).toBe(1);
    const j = jcts[0];
    // 通過側（東向き +6%）の勾配が slopeX ≈ 0.06, slopeY ≈ 0 として算出されること
    expect(j.slopeX).toBeCloseTo(0.06, 2);
    expect(Math.abs(j.slopeY)).toBeLessThan(0.01);
    // 中心から東へ +10m の傾斜平面標高が中心より +0.6m 高いこと
    expect(evalJunctionPlaneElev(j, j.x + 10, j.y) - j.designElev).toBeCloseTo(0.6, 2);
  });

  it('起点（高速A）から2本の一方通行高速チェーンが接線分岐する場合、expressway_ramp として検出される', () => {
    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM, stage.terrainProfile, stage.demKey);
    const ep = getStageEndpoints(stage, 2);
    expect(ep.expressway).toBeDefined();
    const expS = ep.expressway!.start;
    const expT = ep.expressway!.startTangent;
    const leftX = expT.y;
    const leftY = -expT.x;
    const targetUp = { x: expS.x + expT.x * 260 + leftX * 35, y: expS.y + expT.y * 260 + leftY * 35 };
    const targetDown = { x: expS.x + expT.x * 260 - leftX * 35, y: expS.y + expT.y * 260 - leftY * 35 };

    const upChain: RoadChain = {
      id: 'exp-up',
      nodes: [
        { ...expS, id: 'u0' },
        { id: 'u1', label: 'U1', x: targetUp.x, y: targetUp.y, radiusM: 200, elevationOffsetM: 0 },
      ],
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'exp_oneway_two_lane',
          structureType: 'earthwork',
          geometry: proposeRoadSegment(expS, expT, targetUp, false),
        },
      ],
    };
    const downChain: RoadChain = {
      id: 'exp-down',
      nodes: [
        { ...expS, id: 'd0' },
        { id: 'd1', label: 'D1', x: targetDown.x, y: targetDown.y, radiusM: 200, elevationOffsetM: 0 },
      ],
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'exp_oneway_two_lane',
          structureType: 'earthwork',
          oneWayReversed: true,
          geometry: proposeRoadSegment(expS, expT, targetDown, false),
        },
      ],
    };

    const jcts = detectJunctions3D([upChain, downChain], terrain, undefined, ep);
    expect(jcts.some((j) => j.junctionType === 'expressway_ramp' && j.arms.length === 3)).toBe(true);
  });

  it('一般道で双方向1本＋互いに逆向きの一方通行2本が交わるとき、信号・横断歩道なしの分岐扱いになる', () => {
    const terrain = generateTerrain('gen-split-test', 1200, 1000, 25);
    terrain.elevation.fill(200);
    terrain.slopeDeg.fill(0);

    const twoWay = makeStraightChain('gen-2w', 200, 500, 600, 500, {
      laneSpec: 'two_lane',
      structureType: 'earthwork',
    });
    const outOneWay = makeStraightChain('gen-out', 600, 500, 950, 420, {
      laneSpec: 'oneway_two_lane',
      structureType: 'earthwork',
      oneWayReversed: false,
    });
    const inOneWay = makeStraightChain('gen-in', 600, 500, 950, 580, {
      laneSpec: 'oneway_two_lane',
      structureType: 'earthwork',
      oneWayReversed: true,
    });

    const splitJcts = detectJunctions3D([twoWay, outOneWay, inOneWay], terrain);
    expect(splitJcts.length).toBe(1);
    expect(splitJcts[0].junctionType).toBe('expressway_ramp');

    // 同方向の一方通行2本（両方 out）は双方向⇔一方通行の分離ではないため、分岐扱いしない
    const sameDirOneWay = makeStraightChain('gen-out2', 600, 500, 950, 580, {
      laneSpec: 'oneway_two_lane',
      structureType: 'earthwork',
      oneWayReversed: false,
    });
    const sameDirJcts = detectJunctions3D([twoWay, outOneWay, sameDirOneWay], terrain);
    expect(sameDirJcts.length).toBe(1);
    expect(sameDirJcts[0].junctionType).toBe('signalized');
  });
});
