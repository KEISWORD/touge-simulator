import { ALIGNMENT_PARAMS, LANE_SPECS } from '../config/parameters';
import {
  applyTerrainVerticalSmoothing,
  applyVerticalTransitionCurves,
  computeAlignment,
  type VerticalBoundaryInfo,
} from './alignment';
import { proposeRoadSegment, reverseDraftGeometry } from './clothoid';
import { sampleTerrain } from './terrain';
import type {
  AlignmentResult,
  AlignmentSample,
  DraftSegmentGeometry,
  IPCalcResult,
  IPNode,
  LaneSpecId,
  RoadChain,
  SegmentConfig,
  StageDefinition,
  StructureType,
  TerrainGrid,
} from './types';

export interface ExpresswayStageEndpoints {
  start: IPNode;
  end: IPNode;
  startTangent: { x: number; y: number };
  startApproachFrom: { x: number; y: number };
  endTangent: { x: number; y: number };
  endApproachTo: { x: number; y: number };
  approachLaneSpec: LaneSpecId;
}

export interface StageEndpoints {
  start: IPNode;
  end: IPNode;
  /** A（西麓）へ西側から進入する既存道路の単位接線ベクトル（東向き） */
  startTangent: { x: number; y: number };
  /** A（西麓）既存道路のマップ端側の始点座標 */
  startApproachFrom: { x: number; y: number };
  /** B（東麓）から東側へ抜ける既存道路の単位接線ベクトル（東向き） */
  endTangent: { x: number; y: number };
  /** B（東麓）既存道路のマップ端側の終点座標 */
  endApproachTo: { x: number; y: number };
  /** 両端A・Bの既存接続道路の規格 */
  approachLaneSpec: LaneSpecId;
  /** 第3期（高速道路フェーズ）で新たに出現する高速道路用起点・終点 */
  expressway?: ExpresswayStageEndpoints;
}

export interface ChainAnchor {
  x: number;
  y: number;
  tangentX: number | null;
  tangentY: number | null;
  elevationOffsetM?: number;
  chainId?: string;
  endpoint?: 'start' | 'end' | 'branch';
  stageEndpoint?: 'start' | 'end' | 'exp_start' | 'exp_end';
}

function computeApproachTangent(dx: number, dy: number): { x: number; y: number } {
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

function rayToMapBoundary(
  x: number,
  y: number,
  dx: number,
  dy: number,
  widthM: number,
  heightM: number,
): { x: number; y: number } {
  const eps = 1e-6;
  let bestT = Infinity;
  if (dx < -eps) {
    const t = -x / dx;
    if (t > 0 && t < bestT) bestT = t;
  } else if (dx > eps) {
    const t = (widthM - x) / dx;
    if (t > 0 && t < bestT) bestT = t;
  }
  if (dy < -eps) {
    const t = -y / dy;
    if (t > 0 && t < bestT) bestT = t;
  } else if (dy > eps) {
    const t = (heightM - y) / dy;
    if (t > 0 && t < bestT) bestT = t;
  }
  if (!Number.isFinite(bestT)) {
    return {
      x: Math.max(0, Math.min(widthM, Math.round(x))),
      y: Math.max(0, Math.min(heightM, Math.round(y))),
    };
  }
  return {
    x: Math.max(0, Math.min(widthM, Math.round(x + dx * bestT))),
    y: Math.max(0, Math.min(heightM, Math.round(y + dy * bestT))),
  };
}

export function getStageEndpoints(stage: StageDefinition, phaseIndex = 0): StageEndpoints {
  const start = stage.initialIPs[0];
  const end = stage.initialIPs[stage.initialIPs.length - 1];
  const nextFromStart = stage.initialIPs[1] ?? end;
  const prevToEnd = stage.initialIPs[stage.initialIPs.length - 2] ?? start;

  const startTangent = stage.approachTangents?.start
    ? computeApproachTangent(stage.approachTangents.start.x, stage.approachTangents.start.y)
    : computeApproachTangent(nextFromStart.x - start.x, nextFromStart.y - start.y);
  const endTangent = stage.approachTangents?.end
    ? computeApproachTangent(stage.approachTangents.end.x, stage.approachTangents.end.y)
    : computeApproachTangent(end.x - prevToEnd.x, end.y - prevToEnd.y);

  // 起点・終点から外向きにマップ境界（外周）との交点までアプローチ道路を延長する
  const startApproachFrom = rayToMapBoundary(
    start.x,
    start.y,
    -startTangent.x,
    -startTangent.y,
    stage.widthM,
    stage.heightM,
  );
  const endApproachTo = rayToMapBoundary(
    end.x,
    end.y,
    endTangent.x,
    endTangent.y,
    stage.widthM,
    stage.heightM,
  );

  const phase = stage.phases?.[phaseIndex];
  const approachLaneSpec: LaneSpecId =
    phase?.approachLaneSpec ?? stage.initialSegments[0]?.laneSpec ?? 'two_lane';

  let expressway: ExpresswayStageEndpoints | undefined;
  if (phase?.expresswayEndpoints) {
    const expS = phase.expresswayEndpoints.start;
    const expE = phase.expresswayEndpoints.end;
    const fallbackExpTan = computeApproachTangent(expE.x - expS.x, expE.y - expS.y);
    const expStartTan = phase.expresswayEndpoints.approachTangents?.start
      ? computeApproachTangent(
          phase.expresswayEndpoints.approachTangents.start.x,
          phase.expresswayEndpoints.approachTangents.start.y,
        )
      : fallbackExpTan;
    const expEndTan = phase.expresswayEndpoints.approachTangents?.end
      ? computeApproachTangent(
          phase.expresswayEndpoints.approachTangents.end.x,
          phase.expresswayEndpoints.approachTangents.end.y,
        )
      : fallbackExpTan;
    expressway = {
      start: { ...expS, fixed: true },
      end: { ...expE, fixed: true },
      startTangent: expStartTan,
      startApproachFrom: rayToMapBoundary(
        expS.x,
        expS.y,
        -expStartTan.x,
        -expStartTan.y,
        stage.widthM,
        stage.heightM,
      ),
      endTangent: expEndTan,
      endApproachTo: rayToMapBoundary(
        expE.x,
        expE.y,
        expEndTan.x,
        expEndTan.y,
        stage.widthM,
        stage.heightM,
      ),
      approachLaneSpec: phase.expresswayEndpoints.approachLaneSpec,
    };
  }

  return {
    start: { ...start, fixed: true },
    end: { ...end, fixed: true },
    startTangent,
    startApproachFrom,
    endTangent,
    endApproachTo,
    approachLaneSpec,
    expressway,
  };
}

/**
 * 前フェーズで建設済みの全区間を「既設」としてロックする（次フェーズの差分コスト評価用）。
 */
export function lockChainsAsExisting(chains: RoadChain[]): RoadChain[] {
  return chains.map((c) => ({
    id: c.id,
    nodes: c.nodes.map((n) => ({ ...n })),
    segments: c.segments.map((s) => ({
      ...s,
      isExisting: true,
      existingLaneSpec: s.existingLaneSpec ?? s.laneSpec,
      existingStructureType: s.existingStructureType ?? s.structureType,
      geometry: s.geometry
        ? { ...s.geometry, points: s.geometry.points.map((p) => ({ ...p })) }
        : undefined,
    })),
  }));
}

export function cloneChains(chains: RoadChain[]): RoadChain[] {
  return chains.map((c) => ({
    id: c.id,
    nodes: c.nodes.map((n) => ({ ...n })),
    segments: c.segments.map((s) => ({
      ...s,
      geometry: s.geometry
        ? {
            ...s.geometry,
            points: s.geometry.points.map((p) => ({ ...p })),
          }
        : undefined,
    })),
  }));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function reindexChainSegments(chain: RoadChain): RoadChain {
  return {
    ...chain,
    segments: chain.segments.map((s, idx) => ({ ...s, segmentIndex: idx })),
  };
}

function relabelChainNodes(chain: RoadChain, endpoints: StageEndpoints): RoadChain {
  return {
    ...chain,
    nodes: chain.nodes.map((n, idx) => {
      if (Math.hypot(n.x - endpoints.start.x, n.y - endpoints.start.y) < 1) {
        return { ...n, label: endpoints.start.label, fixed: true };
      }
      if (Math.hypot(n.x - endpoints.end.x, n.y - endpoints.end.y) < 1) {
        return { ...n, label: endpoints.end.label, fixed: true };
      }
      return { ...n, label: n.label.startsWith('P') || n.label.startsWith('IP') ? n.label : `P${idx}` };
    }),
  };
}

function normalizeABChainOrder(chain: RoadChain, endpoints: StageEndpoints): RoadChain {
  if (chain.nodes.length < 2) return chain;
  const first = chain.nodes[0];
  const last = chain.nodes[chain.nodes.length - 1];
  const firstIsB = Math.hypot(first.x - endpoints.end.x, first.y - endpoints.end.y) < 1;
  const lastIsA = Math.hypot(last.x - endpoints.start.x, last.y - endpoints.start.y) < 1;
  if (firstIsB && lastIsA) {
    return relabelChainNodes(reverseChain(chain), endpoints);
  }
  return chain;
}

export function reverseChain(chain: RoadChain): RoadChain {
  const reversedNodes = [...chain.nodes].reverse().map((n) => ({
    ...n,
    ...(n.tangentAngleRad !== undefined ? { tangentAngleRad: n.tangentAngleRad + Math.PI } : {}),
  }));
  const reversedSegments = [...chain.segments].reverse().map((s, idx) => ({
    ...s,
    segmentIndex: idx,
    ...(LANE_SPECS[s.laneSpec].isOneWay ? { oneWayReversed: !s.oneWayReversed } : {}),
    geometry: s.geometry ? reverseDraftGeometry(s.geometry) : undefined,
  }));
  return {
    id: chain.id,
    nodes: reversedNodes,
    segments: reversedSegments,
  };
}

/**
 * チェーンの端点（start または end）から外側へ延びる接線ベクトルを取得する。
 */
export function getChainEndpointTangent(
  chain: RoadChain,
  endpoint: 'start' | 'end',
): { x: number; y: number } | null {
  if (chain.segments.length === 0) return null;
  if (endpoint === 'end') {
    const lastSeg = chain.segments[chain.segments.length - 1];
    if (lastSeg.geometry) {
      return { x: lastSeg.geometry.endTangentX, y: lastSeg.geometry.endTangentY };
    }
    const n = chain.nodes.length;
    if (n >= 2) {
      const dx = chain.nodes[n - 1].x - chain.nodes[n - 2].x;
      const dy = chain.nodes[n - 1].y - chain.nodes[n - 2].y;
      const len = Math.hypot(dx, dy) || 1;
      return { x: dx / len, y: dy / len };
    }
    return null;
  }
  const firstSeg = chain.segments[0];
  if (firstSeg.geometry) {
    return { x: -firstSeg.geometry.startTangentX, y: -firstSeg.geometry.startTangentY };
  }
  if (chain.nodes.length >= 2) {
    const dx = chain.nodes[0].x - chain.nodes[1].x;
    const dy = chain.nodes[0].y - chain.nodes[1].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  }
  return null;
}

/**
 * 座標 p を既存端点またはステージ A/B 端点にスナップさせる。
 */
export function findSnapTarget(
  p: { x: number; y: number },
  chains: RoadChain[],
  endpoints: StageEndpoints,
  snapRadiusM: number,
  excludeChainEndpoint?: { chainId: string; endpoint: 'start' | 'end' },
  includeBranchNodes = false,
): ChainAnchor | null {
  let bestDist = Infinity;
  let bestAnchor: ChainAnchor | null = null;

  const tryCandidate = (x: number, y: number, anchor: ChainAnchor) => {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= snapRadiusM && d < bestDist) {
      bestDist = d;
      bestAnchor = anchor;
    }
  };

  // ステージ固定端点 A / B（既存アプローチ道路の接線を引き継いで2本目以降も常に接線分岐できるように先頭で評価）
  tryCandidate(endpoints.start.x, endpoints.start.y, {
    x: endpoints.start.x,
    y: endpoints.start.y,
    tangentX: endpoints.startTangent.x,
    tangentY: endpoints.startTangent.y,
    stageEndpoint: 'start',
  });
  tryCandidate(endpoints.end.x, endpoints.end.y, {
    x: endpoints.end.x,
    y: endpoints.end.y,
    tangentX: -endpoints.endTangent.x,
    tangentY: -endpoints.endTangent.y,
    stageEndpoint: 'end',
  });

  // 第3期：高速道路用起点・終点
  if (endpoints.expressway) {
    tryCandidate(endpoints.expressway.start.x, endpoints.expressway.start.y, {
      x: endpoints.expressway.start.x,
      y: endpoints.expressway.start.y,
      tangentX: endpoints.expressway.startTangent.x,
      tangentY: endpoints.expressway.startTangent.y,
      stageEndpoint: 'exp_start',
    });
    tryCandidate(endpoints.expressway.end.x, endpoints.expressway.end.y, {
      x: endpoints.expressway.end.x,
      y: endpoints.expressway.end.y,
      tangentX: -endpoints.expressway.endTangent.x,
      tangentY: -endpoints.expressway.endTangent.y,
      stageEndpoint: 'exp_end',
    });
  }

  // 既存チェーン端点（ステージ固定端点は上記で先勝ちしているため別線分岐として接線継承）
  for (const chain of chains) {
    if (chain.nodes.length === 0) continue;
    for (const ep of ['start', 'end'] as const) {
      if (
        excludeChainEndpoint &&
        excludeChainEndpoint.chainId === chain.id &&
        excludeChainEndpoint.endpoint === ep
      ) {
        continue;
      }
      const node = ep === 'start' ? chain.nodes[0] : chain.nodes[chain.nodes.length - 1];
      const tan = getChainEndpointTangent(chain, ep);
      const isA = Math.hypot(node.x - endpoints.start.x, node.y - endpoints.start.y) < 1;
      const isB = Math.hypot(node.x - endpoints.end.x, node.y - endpoints.end.y) < 1;
      const isExpA =
        endpoints.expressway &&
        Math.hypot(node.x - endpoints.expressway.start.x, node.y - endpoints.expressway.start.y) <
          1;
      const isExpB =
        endpoints.expressway &&
        Math.hypot(node.x - endpoints.expressway.end.x, node.y - endpoints.expressway.end.y) < 1;
      if (isA || isB || isExpA || isExpB) continue;
      tryCandidate(node.x, node.y, {
        x: node.x,
        y: node.y,
        tangentX: tan?.x ?? null,
        tangentY: tan?.y ?? null,
        elevationOffsetM: node.elevationOffsetM,
        chainId: chain.id,
        endpoint: ep,
      });
    }

    // 区間境界への合流スナップ（敷設中のみ・トンネル内境界は合流禁止・既存道路接線を引き継ぐ）
    if (includeBranchNodes && chain.nodes.length >= 3) {
      for (let i = 1; i < chain.nodes.length - 1; i++) {
        const prevSeg = chain.segments[i - 1];
        const nextSeg = chain.segments[i];
        if (prevSeg?.structureType === 'tunnel' || nextSeg?.structureType === 'tunnel') {
          continue;
        }
        const node = chain.nodes[i];
        const tan = getNodeTangentInChain(chain, i);
        tryCandidate(node.x, node.y, {
          x: node.x,
          y: node.y,
          tangentX: tan?.x ?? null,
          tangentY: tan?.y ?? null,
          elevationOffsetM: node.elevationOffsetM,
          chainId: chain.id,
          endpoint: 'branch',
        });
      }
    }
  }

  return bestAnchor;
}

/**
 * チェーンの線形結果を既存の AlignmentResult 互換形式で算出する。
 * セグメントに緩和曲線点列 geometry.points があればそれを厳密に使用し、
 * なければ既存の computeAlignment(chain.nodes, terrain) へフォールバックする。
 */
export function computeChainAlignment(
  chain: RoadChain,
  terrain: TerrainGrid,
): AlignmentResult {
  const n = chain.nodes.length;
  if (n < 2) {
    return {
      ips: [],
      samples: [],
      totalLengthM: 0,
      segmentLengthsM: [],
      interferingSegments: [],
      hasCurveInterference: false,
    };
  }

  const hasAnyGeometry = chain.segments.some((s) => s.geometry && s.geometry.points.length >= 2);
  if (!hasAnyGeometry) {
    return computeAlignment(chain.nodes, terrain);
  }

  // ノードの標高計算
  const ipResults: IPCalcResult[] = chain.nodes.map((node) => {
    const ts = sampleTerrain(terrain, node.x, node.y);
    const offset = clamp(
      node.elevationOffsetM,
      ALIGNMENT_PARAMS.minElevationOffsetM,
      ALIGNMENT_PARAMS.maxElevationOffsetM,
    );
    return {
      id: node.id,
      label: node.label,
      x: node.x,
      y: node.y,
      groundElevationM: ts.elevationM,
      designElevationM: ts.elevationM + offset,
      deflectionAngleRad: 0,
      desiredRadiusM: node.radiusM,
      effectiveRadiusM: node.radiusM,
      desiredTangentM: 0,
      effectiveTangentM: 0,
      clamped: false,
      bcX: node.x,
      bcY: node.y,
      ecX: node.x,
      ecY: node.y,
      arcCenterX: null,
      arcCenterY: null,
      turnSign: 0,
    };
  });

  const segmentLengthsM: number[] = [];
  const interferingSet = new Set<number>();
  const samples: AlignmentSample[] = [];
  let cumulativeStation = 0;

  for (let segIdx = 0; segIdx < n - 1; segIdx++) {
    const seg = chain.segments[segIdx];
    const startNode = ipResults[segIdx];
    const endNode = ipResults[segIdx + 1];
    const pts = seg?.geometry?.points;

    let segPts: Array<{ x: number; y: number; radiusM: number }>;
    if (pts && pts.length >= 2) {
      segPts = pts;
    } else {
      const dist = Math.hypot(endNode.x - startNode.x, endNode.y - startNode.y);
      const count = Math.max(2, Math.ceil(dist / ALIGNMENT_PARAMS.samplingIntervalM));
      segPts = [];
      for (let k = 0; k <= count; k++) {
        const t = k / count;
        segPts.push({
          x: startNode.x + (endNode.x - startNode.x) * t,
          y: startNode.y + (endNode.y - startNode.y) * t,
          radiusM: Infinity,
        });
      }
    }

    if (seg?.geometry?.isSharpWarning) {
      interferingSet.add(segIdx);
    }

    // 区間内累積距離を計算
    const localStations: number[] = [0];
    for (let k = 1; k < segPts.length; k++) {
      localStations.push(
        localStations[k - 1] +
          Math.hypot(segPts[k].x - segPts[k - 1].x, segPts[k].y - segPts[k - 1].y),
      );
    }
    const segLen = localStations[localStations.length - 1] ?? 0;
    segmentLengthsM.push(segLen);

    const startOffset = startNode.designElevationM - startNode.groundElevationM;
    const endOffset = endNode.designElevationM - endNode.groundElevationM;
    const followTerrain = seg?.gradeMode === 'terrain';

    const startIdx = segIdx === 0 ? 0 : 1;
    for (let k = startIdx; k < segPts.length; k++) {
      const p = segPts[k];
      const t = segLen > 1e-6 ? clamp(localStations[k] / segLen, 0, 1) : 0;
      const stationM = cumulativeStation + localStations[k];
      const ts = sampleTerrain(terrain, p.x, p.y);
      const designElevationM = followTerrain
        ? ts.elevationM + startOffset * (1 - t) + endOffset * t
        : startNode.designElevationM * (1 - t) + endNode.designElevationM * t;
      samples.push({
        stationM,
        x: p.x,
        y: p.y,
        segmentIndex: segIdx,
        groundElevationM: ts.elevationM,
        designElevationM,
        clearanceM: designElevationM - ts.elevationM,
        gradePct: 0,
        radiusM: p.radiusM,
        slopeDeg: ts.slopeDeg,
        geology: ts.geology,
        isSea: ts.isSea ?? false,
        isInterfering: Boolean(seg?.geometry?.isSharpWarning),
      });
    }

    cumulativeStation += segLen;
  }

  // 地形追従区間の内部折れ角へ緩和勾配（最小縦断曲線半径ルール）を適用
  applyTerrainVerticalSmoothing(
    samples,
    chain.segments.map((s) => s.gradeMode === 'terrain'),
  );

  // 区間境界に縦断曲線（緩和勾配）を適用
  const verticalBoundaries: VerticalBoundaryInfo[] = [];
  let boundarySt = 0;
  for (let segIdx = 0; segIdx < segmentLengthsM.length - 1; segIdx++) {
    boundarySt += segmentLengthsM[segIdx];
    verticalBoundaries.push({
      stationM: boundarySt,
      prevSegLenM: segmentLengthsM[segIdx],
      nextSegLenM: segmentLengthsM[segIdx + 1],
    });
  }
  applyVerticalTransitionCurves(samples, verticalBoundaries);

  // 縦断勾配 (%) 算出
  for (let k = 0; k < samples.length; k++) {
    if (samples.length < 2) {
      samples[k].gradePct = 0;
      continue;
    }
    const prevIdx = Math.max(0, k - 1);
    const nextIdx = Math.min(samples.length - 1, k + 1);
    const ds = samples[nextIdx].stationM - samples[prevIdx].stationM;
    if (ds >= ALIGNMENT_PARAMS.minGradeDeltaM) {
      samples[k].gradePct =
        ((samples[nextIdx].designElevationM - samples[prevIdx].designElevationM) / ds) * 100;
    } else {
      samples[k].gradePct = 0;
    }
  }

  const interferingSegments = Array.from(interferingSet).sort((a, b) => a - b);

  return {
    ips: ipResults,
    samples,
    totalLengthM: cumulativeStation,
    segmentLengthsM,
    interferingSegments,
    hasCurveInterference: interferingSegments.length > 0,
  };
}

let nodeSeq = 1;
function createNodeId(prefix = 'pt'): string {
  nodeSeq += 1;
  return `${prefix}-${Date.now()}-${nodeSeq}`;
}

function makeNode(
  x: number,
  y: number,
  endpoints: StageEndpoints,
  existingLabel?: string,
  elevationOffsetM = 0,
): IPNode {
  if (Math.hypot(x - endpoints.start.x, y - endpoints.start.y) < 1) {
    return {
      id: endpoints.start.id,
      label: endpoints.start.label,
      x: endpoints.start.x,
      y: endpoints.start.y,
      radiusM: endpoints.start.radiusM,
      elevationOffsetM: 0,
      fixed: true,
    };
  }
  if (Math.hypot(x - endpoints.end.x, y - endpoints.end.y) < 1) {
    return {
      id: endpoints.end.id,
      label: endpoints.end.label,
      x: endpoints.end.x,
      y: endpoints.end.y,
      radiusM: endpoints.end.radiusM,
      elevationOffsetM: 0,
      fixed: true,
    };
  }
  if (endpoints.expressway && Math.hypot(x - endpoints.expressway.start.x, y - endpoints.expressway.start.y) < 1) {
    return {
      id: endpoints.expressway.start.id,
      label: endpoints.expressway.start.label,
      x: endpoints.expressway.start.x,
      y: endpoints.expressway.start.y,
      radiusM: endpoints.expressway.start.radiusM,
      elevationOffsetM: 0,
      fixed: true,
    };
  }
  if (endpoints.expressway && Math.hypot(x - endpoints.expressway.end.x, y - endpoints.expressway.end.y) < 1) {
    return {
      id: endpoints.expressway.end.id,
      label: endpoints.expressway.end.label,
      x: endpoints.expressway.end.x,
      y: endpoints.expressway.end.y,
      radiusM: endpoints.expressway.end.radiusM,
      elevationOffsetM: 0,
      fixed: true,
    };
  }
  return {
    id: createNodeId(),
    label: existingLabel ?? `P${nodeSeq}`,
    x,
    y,
    radiusM: ALIGNMENT_PARAMS.defaultRadiusM,
    elevationOffsetM: clamp(
      elevationOffsetM,
      ALIGNMENT_PARAMS.minElevationOffsetM,
      ALIGNMENT_PARAMS.maxElevationOffsetM,
    ),
  };
}

export interface AppendSegmentResult {
  chains: RoadChain[];
  nextAnchor: ChainAnchor | null;
  merged: boolean;
  closedOnStageEndpoint: boolean;
}

/**
 * 仮設置セグメントをチェーン群（複数飛び地対応）へ追加し、
 * 端点同士がスナップした場合は自動で合体させる。
 */
export function appendSegmentToChains(
  chains: RoadChain[],
  anchor: ChainAnchor,
  targetPoint: { x: number; y: number },
  geometry: DraftSegmentGeometry,
  defaultLaneSpec: LaneSpecId,
  defaultStructureType: StructureType,
  endpoints: StageEndpoints,
  snapRadiusM: number,
  targetElevationOffsetM = 0,
  designSpeedKmh?: number,
  explicitEndSnap?: ChainAnchor | null,
): AppendSegmentResult {
  const nextChains = cloneChains(chains);
  const exclude =
    anchor.chainId && (anchor.endpoint === 'start' || anchor.endpoint === 'end')
      ? { chainId: anchor.chainId, endpoint: anchor.endpoint }
      : undefined;
  const endSnap =
    explicitEndSnap !== undefined
      ? explicitEndSnap
      : snapRadiusM > 0
        ? findSnapTarget(targetPoint, nextChains, endpoints, snapRadiusM, exclude, true)
        : null;
  const finalX = endSnap ? endSnap.x : targetPoint.x;
  const finalY = endSnap ? endSnap.y : targetPoint.y;

  const newSeg: SegmentConfig = {
    segmentIndex: 0,
    laneSpec: defaultLaneSpec,
    structureType: defaultStructureType,
    curveMode: geometry.mode,
    gradeMode: 'terrain',
    ...(designSpeedKmh !== undefined && designSpeedKmh > 0 ? { designSpeedKmh } : {}),
    geometry: {
      ...geometry,
      points: geometry.points.map((p, idx, arr) =>
        idx === arr.length - 1 ? { ...p, x: finalX, y: finalY } : { ...p },
      ),
    },
  };

  // 起点が既存チェーンの端点に属していれば取り出して末尾側へ揃える（中間ノードからのY字分岐は新規チェーン）
  let activeChain: RoadChain;
  let activeIdx = -1;
  if (anchor.chainId && anchor.endpoint !== 'branch') {
    activeIdx = nextChains.findIndex((c) => c.id === anchor.chainId);
  }
  if (activeIdx >= 0) {
    activeChain = nextChains[activeIdx];
    if (anchor.endpoint === 'start') {
      activeChain = reverseChain(activeChain);
    }
    nextChains.splice(activeIdx, 1);
  } else {
    activeChain = {
      id: `chain-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      nodes: [makeNode(anchor.x, anchor.y, endpoints, undefined, anchor.elevationOffsetM ?? 0)],
      segments: [],
    };
  }

  // 終点が別チェーンの端点にスナップしたら合体（中間ノードへのY字合流は合体せず別チェーン接続）
  let merged = false;
  if (endSnap?.chainId && endSnap.chainId !== activeChain.id && endSnap.endpoint !== 'branch') {
    const otherIdx = nextChains.findIndex((c) => c.id === endSnap.chainId);
    if (otherIdx >= 0) {
      let other = nextChains[otherIdx];
      nextChains.splice(otherIdx, 1);
      if (endSnap.endpoint === 'end') {
        other = reverseChain(other);
      }
      activeChain = {
        id: activeChain.id,
        nodes: [...activeChain.nodes, ...other.nodes],
        segments: [...activeChain.segments, newSeg, ...other.segments],
      };
      activeChain = normalizeABChainOrder(
        relabelChainNodes(reindexChainSegments(activeChain), endpoints),
        endpoints,
      );
      nextChains.push(activeChain);
      merged = true;
      return {
        chains: nextChains,
        nextAnchor: null,
        merged,
        closedOnStageEndpoint: false,
      };
    }
  }

  // 通常の延長（または A/B・区間境界への合流到達）
  const resolvedEndOffsetM =
    endSnap?.endpoint === 'branch' && endSnap.elevationOffsetM !== undefined
      ? endSnap.elevationOffsetM
      : targetElevationOffsetM;
  const endNode = makeNode(finalX, finalY, endpoints, undefined, resolvedEndOffsetM);
  activeChain = {
    id: activeChain.id,
    nodes: [...activeChain.nodes, endNode],
    segments: [...activeChain.segments, newSeg],
  };
  activeChain = normalizeABChainOrder(
    relabelChainNodes(reindexChainSegments(activeChain), endpoints),
    endpoints,
  );
  nextChains.push(activeChain);

  const closedOnStageEndpoint =
    endSnap?.stageEndpoint !== undefined || endSnap?.endpoint === 'branch';
  const nextAnchor: ChainAnchor | null = closedOnStageEndpoint
    ? null
    : {
        x: finalX,
        y: finalY,
        tangentX: newSeg.geometry!.endTangentX,
        tangentY: newSeg.geometry!.endTangentY,
        chainId: activeChain.id,
        endpoint: 'end',
      };

  return {
    chains: nextChains,
    nextAnchor,
    merged,
    closedOnStageEndpoint,
  };
}

/**
 * 任意の起点・終点ペアが 1 本でつながっているチェーンを返す（向きは start→end に正規化）。
 */
export function findConnectedPairChain(
  chains: RoadChain[],
  start: { x: number; y: number },
  end: { x: number; y: number },
): RoadChain | null {
  for (const chain of chains) {
    if (chain.nodes.length < 2) continue;
    const first = chain.nodes[0];
    const last = chain.nodes[chain.nodes.length - 1];
    const firstIsA = Math.hypot(first.x - start.x, first.y - start.y) < 12;
    const lastIsB = Math.hypot(last.x - end.x, last.y - end.y) < 12;
    if (firstIsA && lastIsB) return chain;

    const firstIsB = Math.hypot(first.x - end.x, first.y - end.y) < 12;
    const lastIsA = Math.hypot(last.x - start.x, last.y - start.y) < 12;
    if (firstIsB && lastIsA) return reverseChain(chain);
  }

  // 単一チェーンで見つからない場合は、区間境界の合流を含む複数チェーンの最短経路を探索して仮想チェーンを構築
  const vertices: Array<{ x: number; y: number }> = [];
  const findOrAddV = (x: number, y: number): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i].x - x, vertices[i].y - y) <= 10) return i;
    }
    vertices.push({ x, y });
    return vertices.length - 1;
  };

  interface GraphEdge {
    toV: number;
    chain: RoadChain;
    segIdx: number;
    reversed: boolean;
    cost: number;
  }
  const adj: GraphEdge[][] = [];
  const ensureAdj = (v: number) => {
    while (adj.length <= v) adj.push([]);
  };

  for (const chain of chains) {
    for (let si = 0; si < chain.segments.length; si++) {
      const n0 = chain.nodes[si];
      const n1 = chain.nodes[si + 1];
      const seg = chain.segments[si];
      if (!n0 || !n1 || !seg) continue;
      const v0 = findOrAddV(n0.x, n0.y);
      const v1 = findOrAddV(n1.x, n1.y);
      ensureAdj(Math.max(v0, v1));
      const len = seg.geometry?.arcLengthM ?? Math.hypot(n1.x - n0.x, n1.y - n0.y);
      const isOneWay =
        seg.laneSpec === 'oneway_two_lane' ||
        seg.laneSpec === 'oneway_three_lane_climbing' ||
        seg.laneSpec === 'exp_oneway_two_lane' ||
        seg.laneSpec === 'exp_oneway_three_lane_climbing';
      if (isOneWay) {
        if (seg.oneWayReversed) {
          adj[v1].push({ toV: v0, chain, segIdx: si, reversed: true, cost: len });
        } else {
          adj[v0].push({ toV: v1, chain, segIdx: si, reversed: false, cost: len });
        }
      } else {
        adj[v0].push({ toV: v1, chain, segIdx: si, reversed: false, cost: len });
        adj[v1].push({ toV: v0, chain, segIdx: si, reversed: true, cost: len });
      }
    }
  }

  let vStart = -1;
  let vEnd = -1;
  let bestS = 12;
  let bestE = 12;
  for (let i = 0; i < vertices.length; i++) {
    const ds = Math.hypot(vertices[i].x - start.x, vertices[i].y - start.y);
    if (ds < bestS) {
      bestS = ds;
      vStart = i;
    }
    const de = Math.hypot(vertices[i].x - end.x, vertices[i].y - end.y);
    if (de < bestE) {
      bestE = de;
      vEnd = i;
    }
  }
  if (vStart < 0 || vEnd < 0 || vStart === vEnd) return null;

  // Dijkstra で start -> end の最短経路を探索
  const dist = new Array<number>(vertices.length).fill(Infinity);
  const prevEdge = new Array<GraphEdge | null>(vertices.length).fill(null);
  const prevV = new Array<number>(vertices.length).fill(-1);
  const visited = new Array<boolean>(vertices.length).fill(false);
  dist[vStart] = 0;

  for (let iter = 0; iter < vertices.length; iter++) {
    let u = -1;
    let bestD = Infinity;
    for (let i = 0; i < vertices.length; i++) {
      if (!visited[i] && dist[i] < bestD) {
        bestD = dist[i];
        u = i;
      }
    }
    if (u < 0 || u === vEnd) break;
    visited[u] = true;
    for (const e of adj[u] ?? []) {
      const nd = dist[u] + Math.max(1, e.cost);
      if (nd < dist[e.toV]) {
        dist[e.toV] = nd;
        prevV[e.toV] = u;
        prevEdge[e.toV] = e;
      }
    }
  }

  if (!Number.isFinite(dist[vEnd])) return null;

  const pathEdges: GraphEdge[] = [];
  let cur = vEnd;
  while (cur !== vStart && prevEdge[cur]) {
    pathEdges.push(prevEdge[cur]!);
    cur = prevV[cur];
  }
  pathEdges.reverse();
  if (pathEdges.length === 0) return null;

  const nodes: IPNode[] = [];
  const segments: SegmentConfig[] = [];
  for (let i = 0; i < pathEdges.length; i++) {
    const pe = pathEdges[i];
    const seg = pe.chain.segments[pe.segIdx];
    const fromNode = pe.reversed ? pe.chain.nodes[pe.segIdx + 1] : pe.chain.nodes[pe.segIdx];
    const toNode = pe.reversed ? pe.chain.nodes[pe.segIdx] : pe.chain.nodes[pe.segIdx + 1];
    if (i === 0) {
      nodes.push({ ...fromNode });
    }
    nodes.push({ ...toNode });
    segments.push({
      ...seg,
      segmentIndex: i,
      geometry: seg.geometry
        ? pe.reversed
          ? reverseDraftGeometry(seg.geometry)
          : { ...seg.geometry, points: seg.geometry.points.map((p) => ({ ...p })) }
        : undefined,
    });
  }

  return reindexChainSegments({
    id: 'composite-route',
    nodes,
    segments,
  });
}

/**
 * A（西麓）と B（東麓）が 1 本でつながっているチェーンを返す（向きは A→B に正規化）。
 */
export function findConnectedABChain(
  chains: RoadChain[],
  stage: StageDefinition,
): RoadChain | null {
  const endpoints = getStageEndpoints(stage);
  return findConnectedPairChain(chains, endpoints.start, endpoints.end);
}

/**
 * 第3期の高速道路用起点〜終点が 1 本でつながっているチェーンを返す（向きは高速A→高速Bに正規化）。
 */
export function findConnectedExpresswayChain(
  chains: RoadChain[],
  stage: StageDefinition,
  phaseIndex: number,
): RoadChain | null {
  const endpoints = getStageEndpoints(stage, phaseIndex);
  if (!endpoints.expressway) return null;
  return findConnectedPairChain(chains, endpoints.expressway.start, endpoints.expressway.end);
}

/**
 * 指定チェーン内の 1 区間を削除し、必要に応じてチェーンを 2 分割（飛び地化）する。
 */
export function deleteSegmentFromChains(
  chains: RoadChain[],
  chainId: string,
  segmentIndex: number,
): RoadChain[] {
  const next: RoadChain[] = [];
  for (const chain of chains) {
    if (chain.id !== chainId) {
      next.push(chain);
      continue;
    }
    if (segmentIndex < 0 || segmentIndex >= chain.segments.length) {
      next.push(chain);
      continue;
    }
    const leftNodes = chain.nodes.slice(0, segmentIndex + 1);
    const leftSegs = chain.segments.slice(0, segmentIndex);
    const rightNodes = chain.nodes.slice(segmentIndex + 1);
    const rightSegs = chain.segments.slice(segmentIndex + 1);

    if (leftSegs.length > 0 && leftNodes.length >= 2) {
      next.push(
        reindexChainSegments({
          id: chain.id,
          nodes: leftNodes.map((n) => ({ ...n })),
          segments: leftSegs.map((s) => ({ ...s })),
        }),
      );
    }
    if (rightSegs.length > 0 && rightNodes.length >= 2) {
      next.push(
        reindexChainSegments({
          id: `chain-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
          nodes: rightNodes.map((n) => ({ ...n })),
          segments: rightSegs.map((s) => ({ ...s })),
        }),
      );
    }
  }
  return next;
}

/** 分割時の最小区間長 (m) */
export const MIN_SPLIT_SEGMENT_LENGTH_M = 30;

/**
 * 選択された区間インデックス群が連続した2区間以上（結合可能）か判定する。
 */
export function canMergeSegmentIndices(indices: number[]): boolean {
  if (indices.length < 2) return false;
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  if (sorted.length < 2) return false;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) return false;
  }
  return true;
}

/**
 * 指定セグメントのポリライン点列を返す（geometry がない場合は両端2点）。
 */
function getSegmentPolyline(
  chain: RoadChain,
  segmentIndex: number,
): { x: number; y: number; radiusM: number }[] {
  const seg = chain.segments[segmentIndex];
  const n0 = chain.nodes[segmentIndex];
  const n1 = chain.nodes[segmentIndex + 1];
  if (seg?.geometry && seg.geometry.points.length >= 2) {
    return seg.geometry.points;
  }
  if (n0 && n1) {
    return [
      { x: n0.x, y: n0.y, radiusM: Infinity },
      { x: n1.x, y: n1.y, radiusM: Infinity },
    ];
  }
  return [];
}

/**
 * ポリライン上の指定割合 (0..1) における座標・接線・距離情報を返す。
 */
export function getPointOnSegmentAtFraction(
  chain: RoadChain,
  segmentIndex: number,
  fraction: number,
): {
  x: number;
  y: number;
  tangentX: number;
  tangentY: number;
  distM: number;
  totalLenM: number;
} | null {
  const pts = getSegmentPolyline(chain, segmentIndex);
  if (pts.length < 2) return null;

  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const totalLenM = cum[cum.length - 1];
  if (totalLenM <= 1e-6) return null;

  const t = Math.max(0, Math.min(1, fraction));
  const targetDist = totalLenM * t;

  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= targetDist - 1e-6 || i === pts.length - 1) {
      const segL = Math.max(1e-6, cum[i] - cum[i - 1]);
      const localT = Math.max(0, Math.min(1, (targetDist - cum[i - 1]) / segL));
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.max(1e-6, Math.hypot(dx, dy));
      return {
        x: p0.x + dx * localT,
        y: p0.y + dy * localT,
        tangentX: dx / len,
        tangentY: dy / len,
        distM: targetDist,
        totalLenM,
      };
    }
  }
  return null;
}

/**
 * ポリライン上の点 (wx, wy) に最も近い位置の割合 (0..1) を返す。
 */
export function projectPointFractionOnSegment(
  chain: RoadChain,
  segmentIndex: number,
  wx: number,
  wy: number,
): number {
  const pts = getSegmentPolyline(chain, segmentIndex);
  if (pts.length < 2) return 0.5;

  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const totalLen = cum[cum.length - 1];
  if (totalLen <= 1e-6) return 0.5;

  let bestDistSq = Infinity;
  let bestArc = totalLen * 0.5;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x;
    const ay = pts[i - 1].y;
    const bx = pts[i].x;
    const by = pts[i].y;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const u = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / lenSq)) : 0;
    const px = ax + dx * u;
    const py = ay + dy * u;
    const dSq = (wx - px) * (wx - px) + (wy - py) * (wy - py);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestArc = cum[i - 1] + Math.sqrt(lenSq) * u;
    }
  }
  return Math.max(0, Math.min(1, bestArc / totalLen));
}

/**
 * 指定チェーンの 1 区間を指定割合 (0..1) の地点で 2 区間に分割する。
 * 元の線形（点列）と計画路面高さをそのまま維持する。
 */
export function splitSegmentInChain(
  chain: RoadChain,
  segmentIndex: number,
  fraction: number,
  terrain: TerrainGrid,
  endpoints: StageEndpoints,
): { chain: RoadChain; splitNodeId: string } | null {
  if (segmentIndex < 0 || segmentIndex >= chain.segments.length) return null;
  const seg = chain.segments[segmentIndex];
  const n0 = chain.nodes[segmentIndex];
  const n1 = chain.nodes[segmentIndex + 1];
  if (!seg || !n0 || !n1) return null;

  const pts = getSegmentPolyline(chain, segmentIndex);
  if (pts.length < 2) return null;

  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const totalLen = cum[cum.length - 1];
  const t = Math.max(0, Math.min(1, fraction));
  const targetDist = totalLen * t;
  const leftLen = targetDist;
  const rightLen = totalLen - targetDist;

  if (leftLen < MIN_SPLIT_SEGMENT_LENGTH_M || rightLen < MIN_SPLIT_SEGMENT_LENGTH_M) {
    return null;
  }

  // 点列を前半・後半に分割
  const leftPts: { x: number; y: number; radiusM: number }[] = [];
  const rightPts: { x: number; y: number; radiusM: number }[] = [];
  let splitPt = { x: (n0.x + n1.x) * 0.5, y: (n0.y + n1.y) * 0.5, radiusM: Infinity };
  let splitTan = { x: 1, y: 0 };
  let splitDone = false;

  for (let i = 1; i < pts.length; i++) {
    if (!splitDone) {
      leftPts.push({ ...pts[i - 1] });
      if (cum[i] >= targetDist - 1e-6 || i === pts.length - 1) {
        const segL = Math.max(1e-6, cum[i] - cum[i - 1]);
        const localT = Math.max(0, Math.min(1, (targetDist - cum[i - 1]) / segL));
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const splitR =
          Number.isFinite(p0.radiusM) && Number.isFinite(p1.radiusM)
            ? p0.radiusM + (p1.radiusM - p0.radiusM) * localT
            : Number.isFinite(p0.radiusM)
              ? p0.radiusM
              : p1.radiusM;
        splitPt = {
          x: p0.x + (p1.x - p0.x) * localT,
          y: p0.y + (p1.y - p0.y) * localT,
          radiusM: splitR,
        };
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const dLen = Math.max(1e-6, Math.hypot(dx, dy));
        splitTan = { x: dx / dLen, y: dy / dLen };

        if (Math.hypot(splitPt.x - leftPts[leftPts.length - 1].x, splitPt.y - leftPts[leftPts.length - 1].y) > 1e-4) {
          leftPts.push({ ...splitPt });
        }
        rightPts.push({ ...splitPt });
        if (Math.hypot(p1.x - splitPt.x, p1.y - splitPt.y) > 1e-4) {
          rightPts.push({ ...p1 });
        }
        splitDone = true;
      }
    } else {
      rightPts.push({ ...pts[i] });
    }
  }
  if (leftPts.length < 2) leftPts.push({ ...splitPt });
  if (rightPts.length < 2) rightPts.push({ ...pts[pts.length - 1] });

  // 分割点ノードの標高オフセット：一定勾配区間なら路面高さをそのまま補間維持、地形追従なら0
  const ground0 = sampleTerrain(terrain, n0.x, n0.y).elevationM;
  const ground1 = sampleTerrain(terrain, n1.x, n1.y).elevationM;
  const groundSplit = sampleTerrain(terrain, splitPt.x, splitPt.y).elevationM;
  let splitOffsetM = 0;
  if (seg.gradeMode === 'constant') {
    const design0 = ground0 + n0.elevationOffsetM;
    const design1 = ground1 + n1.elevationOffsetM;
    const designSplit = design0 + (design1 - design0) * t;
    splitOffsetM = Math.max(
      ALIGNMENT_PARAMS.minElevationOffsetM,
      Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, Math.round((designSplit - groundSplit) * 10) / 10),
    );
  }

  const splitNodeId = `node-split-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const splitNode: IPNode = {
    id: splitNodeId,
    label: 'P',
    x: splitPt.x,
    y: splitPt.y,
    radiusM: ALIGNMENT_PARAMS.defaultRadiusM,
    elevationOffsetM: splitOffsetM,
  };

  const origGeom = seg.geometry;
  const startTanX = origGeom?.startTangentX ?? splitTan.x;
  const startTanY = origGeom?.startTangentY ?? splitTan.y;
  const endTanX = origGeom?.endTangentX ?? splitTan.x;
  const endTanY = origGeom?.endTangentY ?? splitTan.y;
  const minR = origGeom?.minRadiusM ?? Infinity;
  const mode = origGeom?.mode ?? seg.curveMode ?? 'clothoid';

  const leftMinR = leftPts.reduce(
    (acc, p) => (p.radiusM < acc ? p.radiusM : acc),
    minR,
  );
  const rightMinR = rightPts.reduce(
    (acc, p) => (p.radiusM < acc ? p.radiusM : acc),
    minR,
  );

  const leftGeom: DraftSegmentGeometry = {
    mode,
    points: leftPts,
    arcLengthM: leftLen,
    minRadiusM: leftMinR,
    startTangentX: startTanX,
    startTangentY: startTanY,
    endTangentX: splitTan.x,
    endTangentY: splitTan.y,
    isSharpWarning: leftMinR < ALIGNMENT_PARAMS.minRadiusM,
  };
  const rightGeom: DraftSegmentGeometry = {
    mode,
    points: rightPts,
    arcLengthM: rightLen,
    minRadiusM: rightMinR,
    startTangentX: splitTan.x,
    startTangentY: splitTan.y,
    endTangentX: endTanX,
    endTangentY: endTanY,
    isSharpWarning: rightMinR < ALIGNMENT_PARAMS.minRadiusM,
  };

  const leftSeg: SegmentConfig = {
    ...seg,
    geometry: leftGeom,
  };
  const rightSeg: SegmentConfig = {
    ...seg,
    geometry: rightGeom,
  };

  const nextNodes = [
    ...chain.nodes.slice(0, segmentIndex + 1).map((n) => ({ ...n })),
    splitNode,
    ...chain.nodes.slice(segmentIndex + 1).map((n) => ({ ...n })),
  ];
  const nextSegs = [
    ...chain.segments.slice(0, segmentIndex).map((s) => ({ ...s })),
    leftSeg,
    rightSeg,
    ...chain.segments.slice(segmentIndex + 1).map((s) => ({ ...s })),
  ];

  const nextChain = relabelChainNodes(
    reindexChainSegments({
      id: chain.id,
      nodes: nextNodes,
      segments: nextSegs,
    }),
    endpoints,
  );
  return { chain: nextChain, splitNodeId };
}

/**
 * 指定チェーンの連続する複数区間を 1 区間に結合する。
 * 元の線形（点列）を維持し、規格・構造は先頭区間を引き継ぐ。
 */
export function mergeSegmentsInChain(
  chain: RoadChain,
  segmentIndices: number[],
  endpoints: StageEndpoints,
): RoadChain | null {
  if (!canMergeSegmentIndices(segmentIndices)) return null;
  const sorted = [...new Set(segmentIndices)].sort((a, b) => a - b);
  const startIdx = sorted[0];
  const endIdx = sorted[sorted.length - 1];
  if (startIdx < 0 || endIdx >= chain.segments.length) return null;

  const firstSeg = chain.segments[startIdx];
  const lastSeg = chain.segments[endIdx];
  const mergedPts: { x: number; y: number; radiusM: number }[] = [];
  let totalLen = 0;
  let minRadiusM = Infinity;
  let allStraight = true;

  for (let i = startIdx; i <= endIdx; i++) {
    const s = chain.segments[i];
    const pts = getSegmentPolyline(chain, i);
    for (let k = 0; k < pts.length; k++) {
      if (
        mergedPts.length === 0 ||
        Math.hypot(pts[k].x - mergedPts[mergedPts.length - 1].x, pts[k].y - mergedPts[mergedPts.length - 1].y) > 1e-4
      ) {
        mergedPts.push({ ...pts[k] });
      }
    }
    if (s.geometry) {
      totalLen += s.geometry.arcLengthM;
      if (s.geometry.minRadiusM < minRadiusM) minRadiusM = s.geometry.minRadiusM;
      if (s.geometry.mode !== 'straight') allStraight = false;
    } else {
      allStraight = false;
    }
  }

  if (totalLen <= 1e-6 && mergedPts.length >= 2) {
    for (let i = 1; i < mergedPts.length; i++) {
      totalLen += Math.hypot(mergedPts[i].x - mergedPts[i - 1].x, mergedPts[i].y - mergedPts[i - 1].y);
    }
  }

  const p0 = mergedPts[0];
  const p1 = mergedPts[1] ?? p0;
  const pn1 = mergedPts[mergedPts.length - 2] ?? p0;
  const pn = mergedPts[mergedPts.length - 1] ?? p0;
  const fallbackStartLen = Math.max(1e-6, Math.hypot(p1.x - p0.x, p1.y - p0.y));
  const fallbackEndLen = Math.max(1e-6, Math.hypot(pn.x - pn1.x, pn.y - pn1.y));

  const mergedGeom: DraftSegmentGeometry = {
    mode: allStraight ? 'straight' : 'clothoid',
    points: mergedPts,
    arcLengthM: totalLen,
    minRadiusM,
    startTangentX: firstSeg.geometry?.startTangentX ?? (p1.x - p0.x) / fallbackStartLen,
    startTangentY: firstSeg.geometry?.startTangentY ?? (p1.y - p0.y) / fallbackStartLen,
    endTangentX: lastSeg.geometry?.endTangentX ?? (pn.x - pn1.x) / fallbackEndLen,
    endTangentY: lastSeg.geometry?.endTangentY ?? (pn.y - pn1.y) / fallbackEndLen,
    isSharpWarning: minRadiusM < ALIGNMENT_PARAMS.minRadiusM,
  };

  const mergedSeg: SegmentConfig = {
    ...firstSeg,
    curveMode: mergedGeom.mode,
    geometry: mergedGeom,
  };

  // startIdx+1 〜 endIdx の中間ノードを除去
  const nextNodes = [
    ...chain.nodes.slice(0, startIdx + 1).map((n) => ({ ...n })),
    ...chain.nodes.slice(endIdx + 1).map((n) => ({ ...n })),
  ];
  const nextSegs = [
    ...chain.segments.slice(0, startIdx).map((s) => ({ ...s })),
    mergedSeg,
    ...chain.segments.slice(endIdx + 1).map((s) => ({ ...s })),
  ];

  return relabelChainNodes(
    reindexChainSegments({
      id: chain.id,
      nodes: nextNodes,
      segments: nextSegs,
    }),
    endpoints,
  );
}

/**
 * 中間ノードの現在の通過接線（単位ベクトル）を返す。
 */
export function getNodeTangentInChain(
  chain: RoadChain,
  nodeIdx: number,
): { x: number; y: number } | null {
  if (nodeIdx <= 0 || nodeIdx >= chain.nodes.length - 1) return null;
  const node = chain.nodes[nodeIdx];
  if (node.tangentAngleRad !== undefined && Number.isFinite(node.tangentAngleRad)) {
    return { x: Math.cos(node.tangentAngleRad), y: Math.sin(node.tangentAngleRad) };
  }
  const prevGeom = chain.segments[nodeIdx - 1]?.geometry;
  if (prevGeom) {
    const len = Math.hypot(prevGeom.endTangentX, prevGeom.endTangentY);
    if (len > 1e-4) return { x: prevGeom.endTangentX / len, y: prevGeom.endTangentY / len };
  }
  const nextGeom = chain.segments[nodeIdx]?.geometry;
  if (nextGeom) {
    const len = Math.hypot(nextGeom.startTangentX, nextGeom.startTangentY);
    if (len > 1e-4) return { x: nextGeom.startTangentX / len, y: nextGeom.startTangentY / len };
  }
  const prevNode = chain.nodes[nodeIdx - 1];
  const nextNode = chain.nodes[nodeIdx + 1];
  const dx = nextNode.x - prevNode.x;
  const dy = nextNode.y - prevNode.y;
  const len = Math.hypot(dx, dy);
  return len > 1e-4 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
}

function rebuildAdjacentSegmentsForNode(
  chain: RoadChain,
  nodeIdx: number,
  x: number,
  y: number,
  tangentAngleRad: number | undefined,
  endpoints: StageEndpoints,
): RoadChain | null {
  const prevNode = chain.nodes[nodeIdx - 1];
  const nextNode = chain.nodes[nodeIdx + 1];
  const prevDist = Math.hypot(x - prevNode.x, y - prevNode.y);
  const nextDist = Math.hypot(nextNode.x - x, nextNode.y - y);
  if (prevDist < 12 || nextDist < 12) return null;

  let midTan: { x: number; y: number };
  if (tangentAngleRad !== undefined && Number.isFinite(tangentAngleRad)) {
    midTan = { x: Math.cos(tangentAngleRad), y: Math.sin(tangentAngleRad) };
  } else {
    // 移動先ノードでの通過接線：前後2ベクトルの正規化平均（G1連続を保つ）
    const vInX = (x - prevNode.x) / prevDist;
    const vInY = (y - prevNode.y) / prevDist;
    const vOutX = (nextNode.x - x) / nextDist;
    const vOutY = (nextNode.y - y) / nextDist;
    let midTx = vInX + vOutX;
    let midTy = vInY + vOutY;
    const midLen = Math.hypot(midTx, midTy);
    if (midLen > 1e-4) {
      midTx /= midLen;
      midTy /= midLen;
    } else {
      midTx = vOutX;
      midTy = vOutY;
    }
    midTan = { x: midTx, y: midTy };
  }

  // 前の区間の始点接線
  let prevStartTan: { x: number; y: number } | null = null;
  if (nodeIdx - 2 >= 0 && chain.segments[nodeIdx - 2]?.geometry) {
    const g = chain.segments[nodeIdx - 2].geometry!;
    prevStartTan = { x: g.endTangentX, y: g.endTangentY };
  } else if (
    Math.hypot(prevNode.x - endpoints.start.x, prevNode.y - endpoints.start.y) < 1
  ) {
    prevStartTan = endpoints.startTangent;
  } else if (
    Math.hypot(prevNode.x - endpoints.end.x, prevNode.y - endpoints.end.y) < 1
  ) {
    prevStartTan = { x: -endpoints.endTangent.x, y: -endpoints.endTangent.y };
  }

  // 後ろの区間の終点接線
  let nextEndTan: { x: number; y: number } | null = null;
  if (nodeIdx + 1 < chain.segments.length && chain.segments[nodeIdx + 1]?.geometry) {
    const g = chain.segments[nodeIdx + 1].geometry!;
    nextEndTan = { x: g.startTangentX, y: g.startTangentY };
  } else if (
    Math.hypot(nextNode.x - endpoints.end.x, nextNode.y - endpoints.end.y) < 1
  ) {
    nextEndTan = endpoints.endTangent;
  } else if (
    Math.hypot(nextNode.x - endpoints.start.x, nextNode.y - endpoints.start.y) < 1
  ) {
    nextEndTan = { x: -endpoints.startTangent.x, y: -endpoints.startTangent.y };
  }

  const prevGeom = proposeRoadSegment(
    { x: prevNode.x, y: prevNode.y },
    prevStartTan,
    { x, y },
    false,
    midTan,
  );
  const nextGeom = proposeRoadSegment(
    { x, y },
    midTan,
    { x: nextNode.x, y: nextNode.y },
    false,
    nextEndTan,
  );

  const nextNodes = chain.nodes.map((n, idx) => {
    if (idx !== nodeIdx) return { ...n };
    const updated: IPNode = { ...n, x, y };
    if (tangentAngleRad !== undefined && Number.isFinite(tangentAngleRad)) {
      updated.tangentAngleRad = tangentAngleRad;
    } else {
      delete updated.tangentAngleRad;
    }
    return updated;
  });
  const nextSegs = chain.segments.map((s, idx) => {
    if (idx === nodeIdx - 1) {
      return { ...s, curveMode: prevGeom.mode, geometry: prevGeom };
    }
    if (idx === nodeIdx) {
      return { ...s, curveMode: nextGeom.mode, geometry: nextGeom };
    }
    return { ...s };
  });

  return reindexChainSegments({
    id: chain.id,
    nodes: nextNodes,
    segments: nextSegs,
  });
}

/**
 * 指定チェーンの中間ノードを (newX, newY) へ移動し、前後2区間の緩和曲線を滑らかに再計算する。
 * 固定ノード（A・B端点）やチェーン端点は移動不可（null を返す）。
 */
export function moveNodeInChain(
  chain: RoadChain,
  nodeId: string,
  newX: number,
  newY: number,
  endpoints: StageEndpoints,
  bounds?: { widthM: number; heightM: number },
): RoadChain | null {
  const nodeIdx = chain.nodes.findIndex((n) => n.id === nodeId);
  if (nodeIdx <= 0 || nodeIdx >= chain.nodes.length - 1) return null;
  const target = chain.nodes[nodeIdx];
  if (target.fixed) return null;

  const x = bounds ? Math.max(20, Math.min(bounds.widthM - 20, newX)) : newX;
  const y = bounds ? Math.max(20, Math.min(bounds.heightM - 20, newY)) : newY;
  return rebuildAdjacentSegmentsForNode(chain, nodeIdx, x, y, target.tangentAngleRad, endpoints);
}

/**
 * 指定チェーンの中間ノードの通過接線角 (rad) を変更し、前後2区間の緩和曲線を滑らかに再計算する。
 * angleRad に undefined を渡すと手動接線を解除し、自動接線へ戻す。
 */
export function rotateNodeTangentInChain(
  chain: RoadChain,
  nodeId: string,
  angleRad: number | undefined,
  endpoints: StageEndpoints,
): RoadChain | null {
  const nodeIdx = chain.nodes.findIndex((n) => n.id === nodeId);
  if (nodeIdx <= 0 || nodeIdx >= chain.nodes.length - 1) return null;
  const target = chain.nodes[nodeIdx];
  if (target.fixed) return null;

  return rebuildAdjacentSegmentsForNode(chain, nodeIdx, target.x, target.y, angleRad, endpoints);
}
