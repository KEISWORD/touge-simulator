import { describe, expect, it } from 'vitest';
import { proposeRoadSegment } from '../clothoid';
import {
  appendSegmentToChains,
  canMergeSegmentIndices,
  computeChainAlignment,
  findConnectedABChain,
  findSnapTarget,
  getStageEndpoints,
  mergeSegmentsInChain,
  moveNodeInChain,
  rotateNodeTangentInChain,
  splitSegmentInChain,
  type ChainAnchor,
} from '../draftNetwork';
import { redesignConstantGrade } from '../gradeRedesign';
import { generateTerrain } from '../terrain';
import { PRESET_STAGES } from '../../stages/presets';
import type { RoadChain } from '../types';

describe('Clothoid proposal, multi-chain draft network, and constant grade redesign', () => {
  it('generates straight and clothoid curves matching endpoints and start tangent', () => {
    const p0 = { x: 100, y: 500 };
    const p1 = { x: 400, y: 380 };
    const straight = proposeRoadSegment(p0, { x: 1, y: 0 }, p1, true);
    expect(straight.mode).toBe('straight');
    expect(straight.minRadiusM).toBe(Infinity);
    expect(straight.points[0].x).toBeCloseTo(p0.x, 4);
    expect(straight.points[straight.points.length - 1].x).toBeCloseTo(p1.x, 4);
    // 起点接線 (1, 0) 上へまっすぐ拘束されるため Y は p0.y のまま
    expect(straight.points[straight.points.length - 1].y).toBeCloseTo(p0.y, 4);

    const curve = proposeRoadSegment(p0, { x: 1, y: 0 }, p1, false);
    expect(curve.mode).toBe('clothoid');
    expect(curve.points[0].x).toBeCloseTo(p0.x, 4);
    expect(curve.points[0].y).toBeCloseTo(p0.y, 4);
    expect(curve.points[curve.points.length - 1].x).toBeCloseTo(p1.x, 4);
    expect(curve.points[curve.points.length - 1].y).toBeCloseTo(p1.y, 4);
    expect(curve.startTangentX).toBeCloseTo(1, 4);
    expect(curve.startTangentY).toBeCloseTo(0, 4);
    expect(Number.isFinite(curve.minRadiusM)).toBe(true);
    expect(curve.arcLengthM).toBeGreaterThan(Math.hypot(p1.x - p0.x, p1.y - p0.y));

    // 両端接線指定（未接続チェーン同士の滑らか接続）
    const endTan = { x: 0.8, y: 0.6 }; // 単位ベクトル
    const joined = proposeRoadSegment(p0, { x: 1, y: 0 }, p1, false, endTan);
    expect(joined.mode).toBe('clothoid');
    expect(joined.startTangentX).toBeCloseTo(1, 4);
    expect(joined.startTangentY).toBeCloseTo(0, 4);
    expect(joined.endTangentX).toBeCloseTo(0.8, 4);
    expect(joined.endTangentY).toBeCloseTo(0.6, 4);
    expect(joined.points[0].x).toBeCloseTo(p0.x, 4);
    expect(joined.points[joined.points.length - 1].x).toBeCloseTo(p1.x, 4);
    expect(joined.points[joined.points.length - 1].y).toBeCloseTo(p1.y, 4);
  });

  it('supports placing disjoint chains and auto-merging them into a connected A-B route', () => {
    const stage = PRESET_STAGES[0];
    const endpoints = getStageEndpoints(stage);
    const mid1 = { x: 750, y: 650 };
    const mid2 = { x: 1250, y: 630 };

    // 1. 飛び地（中間区間）を先に仮設置
    let chains: RoadChain[] = [];
    const midAnchor: ChainAnchor = { x: mid1.x, y: mid1.y, tangentX: null, tangentY: null };
    const gMid = proposeRoadSegment(mid1, null, mid2, true);
    const r1 = appendSegmentToChains(
      chains,
      midAnchor,
      mid2,
      gMid,
      'one_half_lane',
      'tunnel',
      endpoints,
      40,
    );
    chains = r1.chains;
    expect(chains.length).toBe(1);
    expect(findConnectedABChain(chains, stage)).toBeNull();

    // 2. A から飛び地の始端 mid1 へ接続（自動合体）
    const anchorA: ChainAnchor = {
      x: endpoints.start.x,
      y: endpoints.start.y,
      tangentX: null,
      tangentY: null,
      stageEndpoint: 'start',
    };
    const gLeft = proposeRoadSegment(
      { x: endpoints.start.x, y: endpoints.start.y },
      null,
      mid1,
      true,
    );
    const r2 = appendSegmentToChains(
      chains,
      anchorA,
      mid1,
      gLeft,
      'one_half_lane',
      'earthwork',
      endpoints,
      40,
    );
    chains = r2.chains;
    expect(r2.merged).toBe(true);
    expect(chains.length).toBe(1);
    expect(findConnectedABChain(chains, stage)).toBeNull();

    // 3. 飛び地の終端 mid2 から B へ接続 → A-B 完全接続
    const chainEndNode = chains[0].nodes[chains[0].nodes.length - 1];
    const anchorMid2: ChainAnchor = {
      x: chainEndNode.x,
      y: chainEndNode.y,
      tangentX: 1,
      tangentY: 0,
      chainId: chains[0].id,
      endpoint: 'end',
    };
    const gRight = proposeRoadSegment(
      { x: chainEndNode.x, y: chainEndNode.y },
      { x: 1, y: 0 },
      { x: endpoints.end.x, y: endpoints.end.y },
      true,
    );
    const r3 = appendSegmentToChains(
      chains,
      anchorMid2,
      { x: endpoints.end.x, y: endpoints.end.y },
      gRight,
      'one_half_lane',
      'earthwork',
      endpoints,
      40,
    );
    chains = r3.chains;
    expect(r3.closedOnStageEndpoint).toBe(true);

    const connected = findConnectedABChain(chains, stage);
    expect(connected).not.toBeNull();
    expect(connected!.segments.length).toBe(3);
  });

  it('provides existing approach road tangents when snapping to stage endpoints A and B', () => {
    const stage = PRESET_STAGES[0];
    const endpoints = getStageEndpoints(stage);

    const snapA = findSnapTarget(
      { x: endpoints.start.x + 5, y: endpoints.start.y },
      [],
      endpoints,
      30,
    );
    expect(snapA?.stageEndpoint).toBe('start');
    expect(snapA?.tangentX).toBeCloseTo(endpoints.startTangent.x, 4);
    expect(snapA?.tangentY).toBeCloseTo(endpoints.startTangent.y, 4);

    const snapB = findSnapTarget(
      { x: endpoints.end.x - 5, y: endpoints.end.y },
      [],
      endpoints,
      30,
    );
    expect(snapB?.stageEndpoint).toBe('end');
    expect(snapB?.tangentX).toBeCloseTo(-endpoints.endTangent.x, 4);
    expect(snapB?.tangentY).toBeCloseTo(-endpoints.endTangent.y, 4);

    // A から B へ直接接続すると両端の既存道路接線に一致する
    const direct = proposeRoadSegment(
      { x: snapA!.x, y: snapA!.y },
      { x: snapA!.tangentX!, y: snapA!.tangentY! },
      { x: snapB!.x, y: snapB!.y },
      false,
      { x: -snapB!.tangentX!, y: -snapB!.tangentY! },
    );
    expect(direct.startTangentX).toBeCloseTo(endpoints.startTangent.x, 2);
    expect(direct.endTangentX).toBeCloseTo(endpoints.endTangent.x, 2);
  });

  it('redesigns contiguous segments to a constant grade and assigns structures by permissions', () => {
    const stage = PRESET_STAGES[1]; // 山・渓谷を含む地形
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    const chain: RoadChain = {
      id: 'test-grade-chain',
      nodes: [
        { id: 'n0', label: 'A', x: 200, y: 600, radiusM: 60, elevationOffsetM: 0, fixed: true },
        { id: 'n1', label: 'P1', x: 700, y: 580, radiusM: 60, elevationOffsetM: 40 },
        { id: 'n2', label: 'P2', x: 1200, y: 560, radiusM: 60, elevationOffsetM: -50 },
        { id: 'n3', label: 'B', x: 1800, y: 580, radiusM: 60, elevationOffsetM: 0, fixed: true },
      ],
      segments: [
        { segmentIndex: 0, laneSpec: 'one_half_lane', structureType: 'earthwork' },
        { segmentIndex: 1, laneSpec: 'one_half_lane', structureType: 'earthwork' },
        { segmentIndex: 2, laneSpec: 'one_half_lane', structureType: 'earthwork' },
      ],
    };

    // 橋梁・トンネル不許可 → すべて土工のまま一定勾配化
    const earthOnly = redesignConstantGrade(
      chain,
      [0, 1, 2],
      { allowBridge: false, allowTunnel: false },
      terrain,
    );
    expect(earthOnly.segments.every((s) => s.structureType === 'earthwork')).toBe(true);

    const alEarth = computeChainAlignment(earthOnly, terrain);
    const grades = alEarth.samples.slice(1, -1).map((s) => s.gradePct);
    const minG = Math.min(...grades);
    const maxG = Math.max(...grades);
    expect(maxG - minG).toBeLessThan(0.5);

    // 橋梁・トンネル許可 → 切盛が大きい区間に橋梁またはトンネルが自動割り当てされる
    const withStructures = redesignConstantGrade(
      chain,
      [0, 1, 2],
      { allowBridge: true, allowTunnel: true },
      terrain,
    );
    const assigned = withStructures.segments.map((s) => s.structureType);
    expect(assigned.some((t) => t === 'bridge' || t === 'tunnel')).toBe(true);
    expect(withStructures.segments.every((s) => s.gradeMode === 'constant')).toBe(true);
  });

  it('follows terrain elevation before constant-grade redesign when gradeMode is terrain', () => {
    const stage = PRESET_STAGES[1];
    const terrain = generateTerrain(stage.seed, stage.widthM, stage.heightM, stage.cellSizeM);
    const endpoints = getStageEndpoints(stage);
    const p0 = { x: endpoints.start.x, y: endpoints.start.y };
    const p1 = { x: 1200, y: 600 };
    const geom = proposeRoadSegment(p0, null, p1, true);
    const res = appendSegmentToChains(
      [],
      { x: p0.x, y: p0.y, tangentX: null, tangentY: null, stageEndpoint: 'start' },
      p1,
      geom,
      'one_half_lane',
      'earthwork',
      endpoints,
      30,
    );
    const chain = res.chains[0];
    expect(chain.segments[0].gradeMode).toBe('terrain');

    const alTerrain = computeChainAlignment(chain, terrain);
    // 地形追従時は緩和勾配（縦断曲線）を適用しつつ地表付近に沿い、急な折れ角が抑えられる
    const avgAbsClearance =
      alTerrain.samples.reduce((acc, s) => acc + Math.abs(s.clearanceM), 0) /
      Math.max(1, alTerrain.samples.length);
    expect(avgAbsClearance).toBeLessThan(8);
    // 両端は地表に一致
    expect(Math.abs(alTerrain.samples[0].clearanceM)).toBeLessThan(1e-3);
    expect(Math.abs(alTerrain.samples[alTerrain.samples.length - 1].clearanceM)).toBeLessThan(
      1e-3,
    );

    // 再設計後は constant モードに切り替わり勾配が一定化される
    const redesigned = redesignConstantGrade(
      chain,
      [0],
      { allowBridge: false, allowTunnel: false },
      terrain,
    );
    expect(redesigned.segments[0].gradeMode).toBe('constant');
    const alConst = computeChainAlignment(redesigned, terrain);
    const grades = alConst.samples.slice(1, -1).map((s) => s.gradePct);
    expect(Math.max(...grades) - Math.min(...grades)).toBeLessThan(0.3);

    // 終点標高オフセット指定付きの仮設置がノードへ反映されること
    const resOffset = appendSegmentToChains(
      [],
      { x: p0.x, y: p0.y, tangentX: null, tangentY: null, stageEndpoint: 'start' },
      p1,
      geom,
      'one_half_lane',
      'bridge',
      endpoints,
      30,
      15,
    );
    expect(resOffset.chains[0].nodes[1].elevationOffsetM).toBe(15);
  });

  it('splits a redesigned segment so only sections beyond ±5m become bridge or tunnel', () => {
    const terrain = generateTerrain('split-test', 1000, 400, 25);
    // 左: 平地(200m)、中央左: 山(240m)、中央右: 谷(160m)、右: 平地(200m)
    for (let y = 0; y < terrain.rows; y++) {
      for (let x = 0; x < terrain.cols; x++) {
        const wx = x * terrain.cellSizeM;
        let elev = 200;
        if (wx >= 250 && wx <= 450) elev = 235; // 計画200mに対し -35m（トンネル対象）
        else if (wx >= 550 && wx <= 750) elev = 165; // 計画200mに対し +35m（橋梁対象）
        terrain.elevation[y * terrain.cols + x] = elev;
      }
    }

    const chain: RoadChain = {
      id: 'split-chain',
      nodes: [
        { id: 'a', label: 'A', x: 50, y: 200, radiusM: 80, elevationOffsetM: 0, fixed: true },
        { id: 'b', label: 'B', x: 950, y: 200, radiusM: 80, elevationOffsetM: 0, fixed: true },
      ],
      segments: [
        { segmentIndex: 0, laneSpec: 'two_lane', structureType: 'earthwork', gradeMode: 'terrain' },
      ],
    };

    const redesigned = redesignConstantGrade(
      chain,
      [0],
      { allowBridge: true, allowTunnel: true },
      terrain,
    );
    const types = redesigned.segments.map((s) => s.structureType);
    // 両端および山と谷の間の±5m以内は土工、山部分のみトンネル、谷部分のみ橋梁に自動分割される
    expect(types).toEqual(['earthwork', 'tunnel', 'earthwork', 'bridge', 'earthwork']);
  });

  it('manually splits a segment preserving geometry and elevation, and merges contiguous segments back', () => {
    const stage = PRESET_STAGES[0];
    const terrain = generateTerrain(
      stage.seed,
      stage.widthM,
      stage.heightM,
      stage.cellSizeM,
      stage.terrainProfile,
      stage.demKey,
    );
    const endpoints = getStageEndpoints(stage);
    const p0 = { x: endpoints.start.x, y: endpoints.start.y };
    const p1 = { x: 1200, y: 980 };
    const geom = proposeRoadSegment(p0, endpoints.startTangent, p1, false);
    const { chains } = appendSegmentToChains(
      [],
      {
        x: p0.x,
        y: p0.y,
        tangentX: endpoints.startTangent.x,
        tangentY: endpoints.startTangent.y,
        stageEndpoint: 'start',
      },
      p1,
      geom,
      'two_lane',
      'earthwork',
      endpoints,
      30,
    );
    const origChain = chains[0];
    const origLen = origChain.segments[0].geometry!.arcLengthM;

    // 端から近すぎる位置は分割不可
    expect(splitSegmentInChain(origChain, 0, 0.01, terrain, endpoints)).toBeNull();

    // 40%地点で分割 → 2区間になり合計延長が一致
    const splitRes = splitSegmentInChain(origChain, 0, 0.4, terrain, endpoints);
    expect(splitRes).not.toBeNull();
    const splitChain = splitRes!.chain;
    expect(splitChain.segments.length).toBe(2);
    expect(splitChain.nodes.length).toBe(3);
    const sumLen =
      splitChain.segments[0].geometry!.arcLengthM + splitChain.segments[1].geometry!.arcLengthM;
    expect(sumLen).toBeCloseTo(origLen, 1);

    // 不連続チェック
    expect(canMergeSegmentIndices([0, 2])).toBe(false);
    expect(canMergeSegmentIndices([0, 1])).toBe(true);

    // 連続2区間を結合 → 元の1区間に戻り延長も一致
    const mergedChain = mergeSegmentsInChain(splitChain, [0, 1], endpoints);
    expect(mergedChain).not.toBeNull();
    expect(mergedChain!.segments.length).toBe(1);
    expect(mergedChain!.nodes.length).toBe(2);
    expect(mergedChain!.segments[0].geometry!.arcLengthM).toBeCloseTo(origLen, 1);

    // 区間境界ノード（中間点）のドラッグ移動：固定端は不可、中間点は前後2区間をG1連続で再計算
    expect(
      moveNodeInChain(splitChain, splitChain.nodes[0].id, 300, 900, endpoints),
    ).toBeNull();
    const midNode = splitChain.nodes[1];
    const movedChain = moveNodeInChain(
      splitChain,
      midNode.id,
      midNode.x + 40,
      midNode.y - 60,
      endpoints,
      { widthM: stage.widthM, heightM: stage.heightM },
    );
    expect(movedChain).not.toBeNull();
    expect(movedChain!.nodes[1].x).toBeCloseTo(midNode.x + 40, 3);
    expect(movedChain!.nodes[1].y).toBeCloseTo(midNode.y - 60, 3);
    const g0 = movedChain!.segments[0].geometry!;
    const g1 = movedChain!.segments[1].geometry!;
    // 境界での接線が連続（G1連続）
    expect(g0.endTangentX).toBeCloseTo(g1.startTangentX, 3);
    expect(g0.endTangentY).toBeCloseTo(g1.startTangentY, 3);

    // 境界ノードの接線向きを回転 → 指定角度へ一致し前後2区間がG1連続で再計算
    const targetAngle = -Math.PI / 4; // -45°
    const rotated = rotateNodeTangentInChain(movedChain!, midNode.id, targetAngle, endpoints);
    expect(rotated).not.toBeNull();
    expect(rotated!.nodes[1].tangentAngleRad).toBeCloseTo(targetAngle, 5);
    const rg0 = rotated!.segments[0].geometry!;
    const rg1 = rotated!.segments[1].geometry!;
    expect(rg0.endTangentX).toBeCloseTo(Math.cos(targetAngle), 3);
    expect(rg0.endTangentY).toBeCloseTo(Math.sin(targetAngle), 3);
    expect(rg1.startTangentX).toBeCloseTo(Math.cos(targetAngle), 3);
    expect(rg1.startTangentY).toBeCloseTo(Math.sin(targetAngle), 3);

    // undefined を渡すと手動接線が解除される
    const resetTan = rotateNodeTangentInChain(rotated!, midNode.id, undefined, endpoints);
    expect(resetTan).not.toBeNull();
    expect(resetTan!.nodes[1].tangentAngleRad).toBeUndefined();
  });

  it('does not auto-connect to nearby endpoints when explicitEndSnap is null, and supports merging into a segment boundary with elevation inheritance', () => {
    const stage = PRESET_STAGES[0];
    const endpoints = getStageEndpoints(stage);
    const pStart = { x: endpoints.start.x, y: endpoints.start.y };
    const pMid = { x: 1200, y: 700 };
    const pEnd = { x: endpoints.end.x, y: endpoints.end.y };

    // 1. 本線（A -> pMid(標高+12m) -> B）を作成
    const mainChain: RoadChain = {
      id: 'main',
      nodes: [
        { ...endpoints.start },
        { id: 'mid-1', label: 'P1', x: pMid.x, y: pMid.y, radiusM: 80, elevationOffsetM: 12 },
        { ...endpoints.end },
      ],
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'two_lane',
          structureType: 'earthwork',
          geometry: proposeRoadSegment(pStart, null, pMid, true),
        },
        {
          segmentIndex: 1,
          laneSpec: 'two_lane',
          structureType: 'earthwork',
          geometry: proposeRoadSegment(pMid, null, pEnd, true),
        },
      ],
    };

    // 2. pMid の近く（20m離れ）へ explicitEndSnap=null で敷設しても自動吸着しないこと
    const nearTarget = { x: pMid.x + 20, y: pMid.y + 10 };
    const freeStart = { x: 900, y: 950 };
    const noSnapGeom = proposeRoadSegment(freeStart, null, nearTarget, true);
    const resNoSnap = appendSegmentToChains(
      [mainChain],
      { x: freeStart.x, y: freeStart.y, tangentX: null, tangentY: null },
      nearTarget,
      noSnapGeom,
      'two_lane',
      'earthwork',
      endpoints,
      0,
      0,
      undefined,
      null,
    );
    expect(resNoSnap.chains.length).toBe(2);
    expect(resNoSnap.merged).toBe(false);
    expect(resNoSnap.closedOnStageEndpoint).toBe(false);
    expect(resNoSnap.chains[1].nodes[1].x).toBeCloseTo(nearTarget.x, 2);
    expect(resNoSnap.chains[1].nodes[1].y).toBeCloseTo(nearTarget.y, 2);

    // 3. 区間境界（pMid）への明示合流：標高オフセット +12m が引き継がれ、直線で接続終了する
    const branchSnap = findSnapTarget(pMid, [mainChain], endpoints, 10, undefined, true);
    expect(branchSnap?.endpoint).toBe('branch');
    expect(branchSnap?.elevationOffsetM).toBe(12);

    const mergeGeom = proposeRoadSegment(pStart, null, pMid, true);
    const resMerge = appendSegmentToChains(
      [
        {
          // 本線は pMid -> B だけ残った状態を想定し、A -> pMid の別線を合流させる
          id: 'main-tail',
          nodes: [
            { id: 'dummy', label: 'D', x: 600, y: 900, radiusM: 80, elevationOffsetM: 0 },
            { id: 'mid-1', label: 'P1', x: pMid.x, y: pMid.y, radiusM: 80, elevationOffsetM: 12 },
            { ...endpoints.end },
          ],
          segments: [
            {
              segmentIndex: 0,
              laneSpec: 'two_lane',
              structureType: 'earthwork',
              geometry: proposeRoadSegment({ x: 600, y: 900 }, null, pMid, true),
            },
            {
              segmentIndex: 1,
              laneSpec: 'two_lane',
              structureType: 'earthwork',
              geometry: proposeRoadSegment(pMid, null, pEnd, true),
            },
          ],
        },
      ],
      { x: pStart.x, y: pStart.y, tangentX: null, tangentY: null, stageEndpoint: 'start' },
      pMid,
      mergeGeom,
      'two_lane',
      'earthwork',
      endpoints,
      0,
      0,
      undefined,
      branchSnap,
    );
    expect(resMerge.closedOnStageEndpoint).toBe(true);
    expect(resMerge.nextAnchor).toBeNull();
    const mergedTailNode = resMerge.chains[1].nodes[1];
    expect(mergedTailNode.elevationOffsetM).toBe(12);

    // 4. 複数チェーンが区間境界で合流して A -> B を結ぶとき、findConnectedABChain が合成経路を返す
    const composite = findConnectedABChain(resMerge.chains, stage);
    expect(composite).not.toBeNull();
    expect(composite!.segments.length).toBe(2);
    expect(composite!.nodes[0].x).toBeCloseTo(pStart.x, 1);
    expect(composite!.nodes[composite!.nodes.length - 1].x).toBeCloseTo(pEnd.x, 1);

    // 5. トンネル区間を含む区間境界には合流スナップできないこと
    const tunnelMain: RoadChain = {
      ...mainChain,
      segments: mainChain.segments.map((s) => ({ ...s, structureType: 'tunnel' as const })),
    };
    expect(findSnapTarget(pMid, [tunnelMain], endpoints, 10, undefined, true)).toBeNull();
  });

  it('起点Aに1本目が接続済みでも2本目を接線分岐でき、途中ノードも既存接線を返す', () => {
    const stage = PRESET_STAGES[0];
    const endpoints = getStageEndpoints(stage);
    const pStart = endpoints.start;
    const pMid = { x: pStart.x + 260, y: pStart.y - 120 };
    const pEnd = endpoints.end;

    const firstChain: RoadChain = {
      id: 'first-oneway',
      nodes: [
        { id: 'n0', label: 'A', x: pStart.x, y: pStart.y, radiusM: 80, elevationOffsetM: 0, fixed: true },
        { id: 'n1', label: 'P1', x: pMid.x, y: pMid.y, radiusM: 120, elevationOffsetM: 0 },
        { id: 'n2', label: 'B', x: pEnd.x, y: pEnd.y, radiusM: 80, elevationOffsetM: 0, fixed: true },
      ],
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'oneway_two_lane',
          structureType: 'earthwork',
          geometry: proposeRoadSegment(pStart, endpoints.startTangent, pMid, false),
        },
        {
          segmentIndex: 1,
          laneSpec: 'oneway_two_lane',
          structureType: 'earthwork',
          geometry: proposeRoadSegment(pMid, null, pEnd, false),
        },
      ],
    };

    // 起点Aは既存チェーン端点が重なっていてもアプローチ道路接線を返し、新規分岐扱いになる
    const snapA = findSnapTarget(pStart, [firstChain], endpoints, 20);
    expect(snapA).not.toBeNull();
    expect(snapA!.stageEndpoint).toBe('start');
    expect(snapA!.chainId).toBeUndefined();
    expect(snapA!.tangentX).toBeCloseTo(endpoints.startTangent.x, 4);
    expect(snapA!.tangentY).toBeCloseTo(endpoints.startTangent.y, 4);

    // 途中ノードの合流スナップに既存道路の接線ベクトルが付与される
    const snapMid = findSnapTarget(pMid, [firstChain], endpoints, 20, undefined, true);
    expect(snapMid).not.toBeNull();
    expect(snapMid!.endpoint).toBe('branch');
    expect(snapMid!.tangentX).not.toBeNull();
    expect(snapMid!.tangentY).not.toBeNull();
    expect(Math.hypot(snapMid!.tangentX!, snapMid!.tangentY!)).toBeCloseTo(1, 3);
  });
});
