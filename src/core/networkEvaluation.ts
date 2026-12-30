import {
  EVALUATION_PARAMS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
  VEHICLE_SPECS,
} from '../config/parameters';
import { computeChainAlignment, getStageEndpoints } from './draftNetwork';
import { computeNeedBasedBenefits, computeVehicleSpeedKmh, evaluateDesign } from './evaluation';
import { evaluateStructures } from './structures';
import type {
  AlignmentResult,
  EvaluationResult,
  LaneSpecId,
  Rank,
  RoadChain,
  RoadCrossingInfo,
  SegmentCostBreakdown,
  StageDefinition,
  StagePhaseDefinition,
  StructureType,
  TerrainGrid,
  VehiclePassResult,
  VehicleType,
  Violation,
} from './types';

/** 立体交差の必要路面差（橋梁：大型車建築限界 4.5m + 桁厚 2.0m） */
export const BRIDGE_CROSSING_CLEARANCE_M = 6.5;
/** 立体交差の必要路面差（トンネル：内空高 6.5m + 土被り 5.0m） */
export const TUNNEL_CROSSING_CLEARANCE_M = 11.5;

interface PolySeg {
  chainIdx: number;
  segIdx: number;
  stationM: number;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  structureType: StructureType;
}

function segmentIntersect2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): { t: number; u: number; x: number; y: number } | null {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-6) return null;
  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) {
    const tc = Math.max(0, Math.min(1, t));
    const uc = Math.max(0, Math.min(1, u));
    return { t: tc, u: uc, x: ax + rx * tc, y: ay + ry * tc };
  }
  return null;
}

/**
 * 全チェーン間の道路交差（および同一チェーン内のループ交差）を検出し、
 * 立体交差クリアランス（橋梁 6.5m / トンネル 11.5m）の成否を判定する。
 */
export function detectRoadCrossings(
  chains: RoadChain[],
  terrain: TerrainGrid,
): RoadCrossingInfo[] {
  const alignments = chains.map((c) => computeChainAlignment(c, terrain));
  const polySegs: PolySeg[] = [];

  // 分岐・合流ノード座標を収集（接続部付近は交差除外）
  const junctionPts: Array<{ x: number; y: number }> = [];
  for (const c of chains) {
    for (const n of c.nodes) {
      junctionPts.push({ x: n.x, y: n.y });
    }
  }

  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    const samples = alignments[ci].samples;
    for (let k = 1; k < samples.length; k++) {
      const p0 = samples[k - 1];
      const p1 = samples[k];
      const seg = chain.segments[p1.segmentIndex] ?? chain.segments[chain.segments.length - 1];
      if (!seg) continue;
      polySegs.push({
        chainIdx: ci,
        segIdx: p1.segmentIndex,
        stationM: (p0.stationM + p1.stationM) * 0.5,
        x1: p0.x,
        y1: p0.y,
        z1: p0.designElevationM,
        x2: p1.x,
        y2: p1.y,
        z2: p1.designElevationM,
        structureType: seg.structureType,
      });
    }
  }

  const rawCrossings: RoadCrossingInfo[] = [];

  for (let i = 0; i < polySegs.length; i++) {
    const a = polySegs[i];
    const aMinX = Math.min(a.x1, a.x2);
    const aMaxX = Math.max(a.x1, a.x2);
    const aMinY = Math.min(a.y1, a.y2);
    const aMaxY = Math.max(a.y1, a.y2);

    for (let j = i + 1; j < polySegs.length; j++) {
      const b = polySegs[j];
      // 同一チェーン内の近接区間（45m以内）は除外
      if (a.chainIdx === b.chainIdx && Math.abs(a.stationM - b.stationM) < 45) continue;

      if (
        Math.max(b.x1, b.x2) < aMinX ||
        Math.min(b.x1, b.x2) > aMaxX ||
        Math.max(b.y1, b.y2) < aMinY ||
        Math.min(b.y1, b.y2) > aMaxY
      ) {
        continue;
      }

      const hit = segmentIntersect2D(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2);
      if (!hit) continue;

      // 分岐・合流ノードの直近（18m以内）で標高差が 2m 未満なら接続部とみなして除外
      const zA = a.z1 + (a.z2 - a.z1) * hit.t;
      const zB = b.z1 + (b.z2 - b.z1) * hit.u;
      if (
        a.chainIdx !== b.chainIdx &&
        Math.abs(zA - zB) < 2.0 &&
        junctionPts.some((jp) => Math.hypot(jp.x - hit.x, jp.y - hit.y) < 18)
      ) {
        continue;
      }

      const upperIsA = zA >= zB;
      const upperElevM = upperIsA ? zA : zB;
      const lowerElevM = upperIsA ? zB : zA;
      const upperStructure = upperIsA ? a.structureType : b.structureType;
      const lowerStructure = upperIsA ? b.structureType : a.structureType;
      const clearanceM = upperElevM - lowerElevM;

      let requiredClearanceM = BRIDGE_CROSSING_CLEARANCE_M;
      let isConflict = false;
      let reason = '立体交差OK';

      if (upperStructure === 'bridge') {
        requiredClearanceM = BRIDGE_CROSSING_CLEARANCE_M;
        if (clearanceM < requiredClearanceM) {
          isConflict = true;
          reason = `橋梁の立体交差高さ不足（${clearanceM.toFixed(1)}m / 必要 ${requiredClearanceM.toFixed(1)}m以上）`;
        }
      } else if (lowerStructure === 'tunnel') {
        requiredClearanceM = TUNNEL_CROSSING_CLEARANCE_M;
        if (clearanceM < requiredClearanceM) {
          isConflict = true;
          reason = `トンネル立体交差の土被り不足（${clearanceM.toFixed(1)}m / 必要 ${requiredClearanceM.toFixed(1)}m以上）`;
        }
      } else {
        isConflict = true;
        reason = '道路同士が平面交差（上側を橋梁または下側をトンネルに変更してください）';
      }

      rawCrossings.push({
        x: hit.x,
        y: hit.y,
        upperElevM,
        lowerElevM,
        clearanceM,
        requiredClearanceM,
        upperStructure,
        lowerStructure,
        isConflict,
        reason,
      });
    }
  }

  // 25m以内の重複交差を 1 件に集約（conflict優先）
  const merged: RoadCrossingInfo[] = [];
  for (const c of rawCrossings) {
    const near = merged.find((m) => Math.hypot(m.x - c.x, m.y - c.y) < 25);
    if (!near) {
      merged.push(c);
    } else if (c.isConflict && !near.isConflict) {
      Object.assign(near, c);
    }
  }
  return merged;
}

interface DirectedEdge {
  fromV: number;
  toV: number;
  chainIdx: number;
  segIdx: number;
  lengthM: number;
  travelTimeMin: number;
  vehicleTimeMin: Record<VehicleType, number>;
  capacityVehPerHour: number;
  laneSpec: LaneSpecId;
  isOneWay: boolean;
  isExpressway: boolean;
  breakdown: SegmentCostBreakdown;
}

interface NetworkRouteResult {
  connectedBothWays: boolean;
  forwardConnected: boolean;
  reverseConnected: boolean;
  forwardTimeMin: number;
  reverseTimeMin: number;
  totalCapacityVehPerHour: number;
  usedEdges: DirectedEdge[];
}

function getEffectiveStageForPhase(
  stage: StageDefinition,
  phaseIndex: number,
): { stage: StageDefinition; phase: StagePhaseDefinition | null } {
  const phase = stage.phases?.[phaseIndex] ?? null;
  if (!phase) return { stage, phase: null };
  return {
    phase,
    stage: {
      ...stage,
      requiredVehicles: phase.requiredVehicles,
      demandVehPerHour: phase.demandVehPerHour,
      annualTrafficThousand: phase.annualTrafficThousand,
      detourTimeMin: phase.detourTimeMin,
      targetTravelTimeMin: phase.targetTravelTimeMin,
      budgetLimitM: phase.budgetLimitM ?? stage.budgetLimitM,
    },
  };
}

/**
 * 複数チェーン・Y字分岐/合流・一方通行・高速道路併用・立体交差・差分コストに対応した統合評価。
 */
export function evaluateRoadNetwork(
  chains: RoadChain[],
  stage: StageDefinition,
  terrain: TerrainGrid,
  phaseIndex = 0,
): {
  evaluation: EvaluationResult;
  isConnected: boolean;
  generalConnected: boolean;
  expresswayConnected: boolean;
  primaryAlignment: AlignmentResult | null;
  crossings: RoadCrossingInfo[];
} {
  const { stage: effStage, phase } = getEffectiveStageForPhase(stage, phaseIndex);
  const endpoints = getStageEndpoints(stage, phaseIndex);
  const crossings = detectRoadCrossings(chains, terrain);

  if (chains.length === 0) {
    const empty = evaluateDesign(
      effStage,
      {
        ips: [],
        samples: [],
        totalLengthM: 0,
        segmentLengthsM: [],
        interferingSegments: [],
        hasCurveInterference: false,
      },
      [],
    );
    return {
      evaluation: { ...empty, crossingsPass: true, crossings },
      isConnected: false,
      generalConnected: false,
      expresswayConnected: !endpoints.expressway,
      primaryAlignment: null,
      crossings,
    };
  }

  // 頂点マージ（10m以内のノードを同一頂点として扱う）
  const vertices: Array<{ x: number; y: number }> = [];
  const findOrAddVertex = (x: number, y: number): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i].x - x, vertices[i].y - y) <= 10) return i;
    }
    vertices.push({ x, y });
    return vertices.length - 1;
  };

  const vStartA = findOrAddVertex(endpoints.start.x, endpoints.start.y);
  const vEndB = findOrAddVertex(endpoints.end.x, endpoints.end.y);
  const vExpA = endpoints.expressway
    ? findOrAddVertex(endpoints.expressway.start.x, endpoints.expressway.start.y)
    : -1;
  const vExpB = endpoints.expressway
    ? findOrAddVertex(endpoints.expressway.end.x, endpoints.expressway.end.y)
    : -1;

  const edges: DirectedEdge[] = [];
  const allBreakdowns: SegmentCostBreakdown[] = [];
  const chainAlignments: AlignmentResult[] = [];
  let totalConstructionCostM = 0;
  let totalMaintenanceCost30yM = 0;
  let totalLengthM = 0;
  let anyCurveInterference = false;
  let anyEarthworkHeightExceeded = false;
  const violations: Violation[] = [];

  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    const alignment = computeChainAlignment(chain, terrain);
    chainAlignments.push(alignment);
    if (alignment.hasCurveInterference) anyCurveInterference = true;

    const breakdowns = evaluateStructures(alignment, chain.segments);
    for (let si = 0; si < chain.segments.length; si++) {
      const seg = chain.segments[si];
      const b = breakdowns[si];
      if (!b) continue;
      const n0 = chain.nodes[si];
      const n1 = chain.nodes[si + 1];
      if (!n0 || !n1) continue;

      // 既設区間の差分建設費計算（維持費は継続、建設費は増分のみ）
      let incrementalConstructM = b.constructionCostM;
      if (seg.isExisting) {
        const prevLane = seg.existingLaneSpec ?? seg.laneSpec;
        const prevStruct = seg.existingStructureType ?? seg.structureType;
        if (prevLane === seg.laneSpec && prevStruct === seg.structureType) {
          incrementalConstructM = 0;
        } else {
          // 既設時の基準建設費を概算控除（拡幅・構造変更の差分のみ計上）
          const prevMult = LANE_SPECS[prevLane].costWidthMultiplier;
          const curMult = LANE_SPECS[seg.laneSpec].costWidthMultiplier;
          const ratio = prevStruct === seg.structureType ? Math.max(0, 1 - prevMult / Math.max(0.1, curMult)) : 0.85;
          incrementalConstructM = b.constructionCostM * ratio;
        }
      }

      const adjBreakdown: SegmentCostBreakdown = {
        ...b,
        chainId: chain.id,
        constructionCostM: incrementalConstructM,
        totalCostM: incrementalConstructM + b.maintenanceCost30yM,
      };
      allBreakdowns.push(adjBreakdown);
      totalConstructionCostM += incrementalConstructM;
      totalMaintenanceCost30yM += b.maintenanceCost30yM;
      totalLengthM += b.lengthM;

      const firstSample = alignment.samples.find((s) => s.segmentIndex === si) ?? null;
      const laneSpecObj = LANE_SPECS[seg.laneSpec];
      const laneStdOk =
        b.minRadiusM >= laneSpecObj.minRadiusM && b.maxAbsGradePct <= laneSpecObj.maxGradePct;

      if (!laneStdOk) {
        const parts: string[] = [];
        if (b.minRadiusM < laneSpecObj.minRadiusM) {
          parts.push(`R${b.minRadiusM.toFixed(0)}m/最小${laneSpecObj.minRadiusM}m`);
        }
        if (b.maxAbsGradePct > laneSpecObj.maxGradePct) {
          parts.push(`勾配${b.maxAbsGradePct.toFixed(1)}%/上限${laneSpecObj.maxGradePct}%`);
        }
        violations.push({
          id: `std-c${ci}-s${si}`,
          kind: 'road_standard_warning',
          severity: 'warning',
          chainId: chain.id,
          segmentIndex: si,
          stationM: firstSample?.stationM ?? null,
          x: firstSample?.x ?? null,
          y: firstSample?.y ?? null,
          message: `区間${si + 1}: ${laneSpecObj.shortLabel}の基準外（${parts.join('・')}）・速度低下`,
        });
      }

      // 海上土工禁止・海上トンネル土被り不足・土工切盛上限チェック
      if (seg.structureType === 'earthwork') {
        if (b.hasSeaSample) {
          anyEarthworkHeightExceeded = true;
          violations.push({
            id: `sea-earth-c${ci}-s${si}`,
            kind: 'sea_earthwork_forbidden',
            severity: 'error',
            chainId: chain.id,
            segmentIndex: si,
            stationM: firstSample?.stationM ?? null,
            x: firstSample?.x ?? null,
            y: firstSample?.y ?? null,
            message: `区間${si + 1}: 海上は土工で建設できません（橋梁または海底トンネルに変更してください）`,
          });
        }
        if (
          b.maxFillClearanceM > STRUCTURE_PARAMS.maxEarthworkFillM ||
          b.maxCutDepthM > STRUCTURE_PARAMS.maxEarthworkCutM
        ) {
          anyEarthworkHeightExceeded = true;
          let worstX = (n0.x + n1.x) * 0.5;
          let worstY = (n0.y + n1.y) * 0.5;
          let worstAbsClearance = -1;
          for (const s of alignment.samples) {
            if (s.segmentIndex !== si) continue;
            const absC = Math.abs(s.clearanceM);
            if (absC > worstAbsClearance) {
              worstAbsClearance = absC;
              worstX = s.x;
              worstY = s.y;
            }
          }
          violations.push({
            id: `earthwork-c${ci}-s${si}`,
            kind: 'earthwork_height_exceeded',
            severity: 'error',
            chainId: chain.id,
            segmentIndex: si,
            stationM: null,
            x: worstX,
            y: worstY,
            message: `区間${si + 1}: 土工の切盛高さ上限超過（盛${b.maxFillClearanceM.toFixed(1)}m / 切${b.maxCutDepthM.toFixed(1)}m）`,
          });
        } else if (
          b.maxFillClearanceM > STRUCTURE_PARAMS.warnEarthworkFillM ||
          b.maxCutDepthM > STRUCTURE_PARAMS.warnEarthworkCutM
        ) {
          violations.push({
            id: `struct-earth-c${ci}-s${si}`,
            kind: 'structure_mismatch',
            severity: 'warning',
            chainId: chain.id,
            segmentIndex: si,
            stationM: firstSample?.stationM ?? null,
            x: firstSample?.x ?? null,
            y: firstSample?.y ?? null,
            message: `区間${si + 1}: 高盛土・長大切土（盛${b.maxFillClearanceM.toFixed(1)}m / 切${b.maxCutDepthM.toFixed(1)}m・対策費増）`,
          });
        }
      } else if (seg.structureType === 'bridge') {
        if (b.maxCutDepthM > Math.abs(STRUCTURE_PARAMS.bridgeBelowGroundWarnM)) {
          violations.push({
            id: `struct-bridge-c${ci}-s${si}`,
            kind: 'structure_mismatch',
            severity: 'warning',
            chainId: chain.id,
            segmentIndex: si,
            stationM: firstSample?.stationM ?? null,
            x: firstSample?.x ?? null,
            y: firstSample?.y ?? null,
            message: `区間${si + 1}: 橋梁が地中に埋まっています（-${b.maxCutDepthM.toFixed(1)}m）`,
          });
        }
      } else if (seg.structureType === 'tunnel') {
        if (b.hasSeaSample && b.maxFillClearanceM > -5.0) {
          anyEarthworkHeightExceeded = true;
          violations.push({
            id: `sea-tunnel-cover-c${ci}-s${si}`,
            kind: 'sea_tunnel_cover_shortage',
            severity: 'error',
            chainId: chain.id,
            segmentIndex: si,
            stationM: firstSample?.stationM ?? null,
            x: firstSample?.x ?? null,
            y: firstSample?.y ?? null,
            message: `区間${si + 1}: 海底トンネルの深さが不足しています（海面下5m以上の深さが必要）`,
          });
        } else if (b.maxFillClearanceM > STRUCTURE_PARAMS.tunnelAboveGroundWarnM) {
          violations.push({
            id: `struct-tunnel-c${ci}-s${si}`,
            kind: 'structure_mismatch',
            severity: 'warning',
            chainId: chain.id,
            segmentIndex: si,
            stationM: firstSample?.stationM ?? null,
            x: firstSample?.x ?? null,
            y: firstSample?.y ?? null,
            message: `区間${si + 1}: トンネルが地上に出ています（+${b.maxFillClearanceM.toFixed(1)}m）`,
          });
        }
      }

      // 車種別・方向別（順方向 / 逆方向）の所要時間を測点積分で算出
      const segSamples = alignment.samples.filter((s) => s.segmentIndex === si);
      const calcDirTime = (vt: VehicleType, rev: boolean): number => {
        if (segSamples.length < 2) {
          const v = computeVehicleSpeedKmh(vt, seg.laneSpec, b.minRadiusM, 0, laneStdOk, seg.designSpeedKmh);
          return (b.lengthM / 1000 / Math.max(8, v)) * 60;
        }
        let hrs = 0;
        for (let k = 1; k < segSamples.length; k++) {
          const prev = segSamples[k - 1];
          const curr = segSamples[k];
          const dsKm = Math.max(0, curr.stationM - prev.stationM) / 1000;
          const grade = rev ? -curr.gradePct : curr.gradePct;
          const vKmh = computeVehicleSpeedKmh(
            vt,
            seg.laneSpec,
            curr.radiusM,
            grade,
            laneStdOk,
            seg.designSpeedKmh,
          );
          hrs += dsKm / Math.max(8, vKmh);
        }
        return hrs * 60;
      };
      const fwdTimes: Record<VehicleType, number> = {
        standard: calcDirTime('standard', false),
        medium: calcDirTime('medium', false),
        large: calcDirTime('large', false),
      };
      const revTimes: Record<VehicleType, number> = {
        standard: calcDirTime('standard', true),
        medium: calcDirTime('medium', true),
        large: calcDirTime('large', true),
      };

      const v0 = findOrAddVertex(n0.x, n0.y);
      const v1 = findOrAddVertex(n1.x, n1.y);
      const isOneWay = Boolean(laneSpecObj.isOneWay);

      if (isOneWay) {
        const fromV = seg.oneWayReversed ? v1 : v0;
        const toV = seg.oneWayReversed ? v0 : v1;
        const vtTimes = seg.oneWayReversed ? revTimes : fwdTimes;
        edges.push({
          fromV,
          toV,
          chainIdx: ci,
          segIdx: si,
          lengthM: b.lengthM,
          travelTimeMin: vtTimes.standard,
          vehicleTimeMin: vtTimes,
          capacityVehPerHour: b.capacityVehPerHour,
          laneSpec: seg.laneSpec,
          isOneWay: true,
          isExpressway: laneSpecObj.isExpressway,
          breakdown: adjBreakdown,
        });
      } else {
        edges.push({
          fromV: v0,
          toV: v1,
          chainIdx: ci,
          segIdx: si,
          lengthM: b.lengthM,
          travelTimeMin: fwdTimes.standard,
          vehicleTimeMin: fwdTimes,
          capacityVehPerHour: b.capacityVehPerHour,
          laneSpec: seg.laneSpec,
          isOneWay: false,
          isExpressway: laneSpecObj.isExpressway,
          breakdown: adjBreakdown,
        });
        edges.push({
          fromV: v1,
          toV: v0,
          chainIdx: ci,
          segIdx: si,
          lengthM: b.lengthM,
          travelTimeMin: revTimes.standard,
          vehicleTimeMin: revTimes,
          capacityVehPerHour: b.capacityVehPerHour,
          laneSpec: seg.laneSpec,
          isOneWay: false,
          isExpressway: laneSpecObj.isExpressway,
          breakdown: adjBreakdown,
        });
      }
    }
  }

  // Dijkstra 最短時間経路探索（方向別）
  const shortestPath = (
    src: number,
    dst: number,
    expresswayOnly: boolean,
  ): { timeMin: number; bottleneckCap: number; pathEdges: DirectedEdge[] } | null => {
    if (src < 0 || dst < 0) return null;
    const dist = new Array<number>(vertices.length).fill(Infinity);
    const prevEdge = new Array<DirectedEdge | null>(vertices.length).fill(null);
    const visited = new Array<boolean>(vertices.length).fill(false);
    dist[src] = 0;

    for (let step = 0; step < vertices.length; step++) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < vertices.length; i++) {
        if (!visited[i] && dist[i] < best) {
          best = dist[i];
          u = i;
        }
      }
      if (u < 0 || u === dst) break;
      visited[u] = true;
      for (const e of edges) {
        if (e.fromV !== u) continue;
        if (expresswayOnly && !e.isExpressway) continue;
        const nd = dist[u] + e.travelTimeMin;
        if (nd < dist[e.toV]) {
          dist[e.toV] = nd;
          prevEdge[e.toV] = e;
        }
      }
    }

    if (!Number.isFinite(dist[dst])) return null;
    const pathEdges: DirectedEdge[] = [];
    let cur = dst;
    let bottleneck = Infinity;
    while (cur !== src) {
      const pe = prevEdge[cur];
      if (!pe) return null;
      pathEdges.push(pe);
      // 一方通行は片方向容量なので往復換算で 2 倍、双方向はそのまま往復容量
      const twoWayCap = pe.isOneWay ? pe.capacityVehPerHour * 2 : pe.capacityVehPerHour;
      if (twoWayCap < bottleneck) bottleneck = twoWayCap;
      cur = pe.fromV;
    }
    pathEdges.reverse();
    return {
      timeMin: dist[dst],
      bottleneckCap: Number.isFinite(bottleneck) ? bottleneck : 0,
      pathEdges,
    };
  };

  const evalPair = (src: number, dst: number, expresswayOnly: boolean): NetworkRouteResult => {
    const fwd = shortestPath(src, dst, expresswayOnly);
    const rev = shortestPath(dst, src, expresswayOnly);
    const usedEdges = [...(fwd?.pathEdges ?? []), ...(rev?.pathEdges ?? [])];
    const cap =
      fwd && rev ? Math.round(Math.min(fwd.bottleneckCap, rev.bottleneckCap)) : 0;
    return {
      connectedBothWays: Boolean(fwd && rev),
      forwardConnected: Boolean(fwd),
      reverseConnected: Boolean(rev),
      forwardTimeMin: fwd?.timeMin ?? Infinity,
      reverseTimeMin: rev?.timeMin ?? Infinity,
      totalCapacityVehPerHour: cap,
      usedEdges,
    };
  };

  const generalRoute = evalPair(vStartA, vEndB, false);
  const expRoute = endpoints.expressway ? evalPair(vExpA, vExpB, true) : null;

  const generalConnected = generalRoute.connectedBothWays;
  const expresswayConnected = !endpoints.expressway || Boolean(expRoute?.connectedBothWays);
  const isConnected = generalConnected && expresswayConnected;

  // 一方通行の片側未接続エラー
  if (
    (generalRoute.forwardConnected !== generalRoute.reverseConnected) ||
    (expRoute && expRoute.forwardConnected !== expRoute.reverseConnected)
  ) {
    violations.push({
      id: 'oneway-disconnected',
      kind: 'oneway_disconnected',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: '上り・下りのどちらか片方が開通していません（一方通行の向きや別線接続を確認してください）',
    });
  }

  if (endpoints.expressway && !expresswayConnected) {
    violations.push({
      id: 'expressway-disconnected',
      kind: 'expressway_disconnected',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: '高速道路用の起点〜終点（高速規格）が両方向開通していません',
    });
  }

  // トンネル内の合流・交差点禁止チェック（3枝以上が同一標高で合流し、いずれかがトンネル区間）
  interface TunnelJctCluster {
    x: number;
    y: number;
    elevM: number;
    armCount: number;
    hasTunnel: boolean;
    tunnelChainId: string | null;
    tunnelSegIdx: number | null;
  }
  const tunnelJctClusters: TunnelJctCluster[] = [];
  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    const al = chainAlignments[ci];
    if (!al || al.ips.length < 2) continue;
    for (let si = 0; si < chain.segments.length; si++) {
      const seg = chain.segments[si];
      const endpointsPair = [al.ips[si], al.ips[si + 1]];
      for (const ip of endpointsPair) {
        if (!ip) continue;
        let cluster = tunnelJctClusters.find(
          (cl) =>
            Math.hypot(cl.x - ip.x, cl.y - ip.y) <= 10 &&
            Math.abs(cl.elevM - ip.designElevationM) < 2.0,
        );
        if (!cluster) {
          cluster = {
            x: ip.x,
            y: ip.y,
            elevM: ip.designElevationM,
            armCount: 0,
            hasTunnel: false,
            tunnelChainId: null,
            tunnelSegIdx: null,
          };
          tunnelJctClusters.push(cluster);
        }
        cluster.armCount += 1;
        if (seg.structureType === 'tunnel') {
          cluster.hasTunnel = true;
          if (cluster.tunnelChainId === null) {
            cluster.tunnelChainId = chain.id;
            cluster.tunnelSegIdx = si;
          }
        }
      }
    }
  }
  const tunnelJunctionConflicts = tunnelJctClusters.filter(
    (cl) => cl.armCount >= 3 && cl.hasTunnel,
  );
  for (let i = 0; i < tunnelJunctionConflicts.length; i++) {
    const tj = tunnelJunctionConflicts[i];
    violations.push({
      id: `tunnel-junction-${i}`,
      kind: 'road_crossing_conflict',
      severity: 'error',
      chainId: tj.tunnelChainId,
      segmentIndex: tj.tunnelSegIdx,
      stationM: null,
      x: tj.x,
      y: tj.y,
      message: 'トンネル内では交差点・合流を作れません',
    });
  }

  // 立体交差干渉エラー
  const conflictCrossings = crossings.filter((c) => c.isConflict);
  const crossingsPass =
    conflictCrossings.length === 0 && tunnelJunctionConflicts.length === 0;
  for (let i = 0; i < conflictCrossings.length; i++) {
    const c = conflictCrossings[i];
    violations.push({
      id: `crossing-conflict-${i}`,
      kind: 'road_crossing_conflict',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: c.x,
      y: c.y,
      message: c.reason,
    });
  }

  // 必須車種チェック（使用されている全エッジに対して幅・R・勾配と発生位置を判定）
  interface LocatedBreakdown {
    chainIdx: number;
    chainId: string;
    segIdx: number;
    breakdown: SegmentCostBreakdown;
  }
  const usedLocated = new Map<string, LocatedBreakdown>();
  for (const e of [...generalRoute.usedEdges, ...(expRoute?.usedEdges ?? [])]) {
    const key = `${e.chainIdx}-${e.segIdx}`;
    if (!usedLocated.has(key)) {
      usedLocated.set(key, {
        chainIdx: e.chainIdx,
        chainId: chains[e.chainIdx].id,
        segIdx: e.segIdx,
        breakdown: e.breakdown,
      });
    }
  }
  const activeLocated: LocatedBreakdown[] =
    usedLocated.size > 0
      ? Array.from(usedLocated.values())
      : chains.flatMap((c, ci) => {
          const bks = evaluateStructures(chainAlignments[ci], c.segments);
          return bks.map((bk, si) => ({
            chainIdx: ci,
            chainId: c.id,
            segIdx: si,
            breakdown: bk,
          }));
        });

  const getSegMidPoint = (chainIdx: number, segIdx: number): { x: number; y: number } | null => {
    const segSamples = chainAlignments[chainIdx]?.samples.filter((s) => s.segmentIndex === segIdx);
    if (segSamples && segSamples.length > 0) {
      const mid = segSamples[Math.floor(segSamples.length / 2)];
      return { x: mid.x, y: mid.y };
    }
    const c = chains[chainIdx];
    const n0 = c?.nodes[segIdx];
    const n1 = c?.nodes[segIdx + 1];
    if (n0 && n1) return { x: (n0.x + n1.x) * 0.5, y: (n0.y + n1.y) * 0.5 };
    return null;
  };

  interface VehicleFailLoc {
    chainId: string;
    segIdx: number;
    x: number | null;
    y: number | null;
    kind: 'width_shortage' | 'radius_shortage' | 'grade_exceeded';
  }
  const vehicleFirstFailLoc = new Map<VehicleType, VehicleFailLoc>();

  const vehicleResults: VehiclePassResult[] = (
    ['standard', 'medium', 'large'] as VehicleType[]
  ).map((vt) => {
    const spec = VEHICLE_SPECS[vt];
    const failedReasons: string[] = [];
    for (const loc of activeLocated) {
      const b = loc.breakdown;
      const laneW = LANE_SPECS[b.laneSpec].widthM;
      if (laneW < spec.minWidthM) {
        failedReasons.push(`幅不足(${laneW.toFixed(1)}m < ${spec.minWidthM}m)`);
        if (!vehicleFirstFailLoc.has(vt)) {
          const pt = getSegMidPoint(loc.chainIdx, loc.segIdx);
          vehicleFirstFailLoc.set(vt, {
            chainId: loc.chainId,
            segIdx: loc.segIdx,
            x: pt?.x ?? null,
            y: pt?.y ?? null,
            kind: 'width_shortage',
          });
        }
      }
      if (b.minRadiusM < spec.minRadiusM) {
        failedReasons.push(`R不足(${b.minRadiusM.toFixed(0)}m < ${spec.minRadiusM}m)`);
        if (!vehicleFirstFailLoc.has(vt)) {
          const rSample = chainAlignments[loc.chainIdx]?.samples.find(
            (s) => s.segmentIndex === loc.segIdx && s.radiusM < spec.minRadiusM,
          );
          const pt = rSample ? { x: rSample.x, y: rSample.y } : getSegMidPoint(loc.chainIdx, loc.segIdx);
          vehicleFirstFailLoc.set(vt, {
            chainId: loc.chainId,
            segIdx: loc.segIdx,
            x: pt?.x ?? null,
            y: pt?.y ?? null,
            kind: 'radius_shortage',
          });
        }
      }
      if (b.maxAbsGradePct > spec.maxGradePct) {
        failedReasons.push(`勾配超過(${b.maxAbsGradePct.toFixed(1)}% > ${spec.maxGradePct}%)`);
        if (!vehicleFirstFailLoc.has(vt)) {
          const gSample = chainAlignments[loc.chainIdx]?.samples.find(
            (s) => s.segmentIndex === loc.segIdx && Math.abs(s.gradePct) > spec.maxGradePct,
          );
          const pt = gSample ? { x: gSample.x, y: gSample.y } : getSegMidPoint(loc.chainIdx, loc.segIdx);
          vehicleFirstFailLoc.set(vt, {
            chainId: loc.chainId,
            segIdx: loc.segIdx,
            x: pt?.x ?? null,
            y: pt?.y ?? null,
            kind: 'grade_exceeded',
          });
        }
      }
    }
    let repTime = Infinity;
    if (generalConnected) {
      const sumRouteVehTime = (edgesOnRoute: DirectedEdge[]) => {
        const fwd = edgesOnRoute
          .filter((e) => e.fromV < e.toV || e.isOneWay)
          .reduce((s, e) => s + e.vehicleTimeMin[vt], 0);
        const rev = edgesOnRoute
          .filter((e) => e.fromV > e.toV || e.isOneWay)
          .reduce((s, e) => s + e.vehicleTimeMin[vt], 0);
        return Math.max(fwd, rev);
      };
      const byVehicle = sumRouteVehTime(generalRoute.usedEdges);
      repTime = byVehicle > 0 ? byVehicle : Math.max(generalRoute.forwardTimeMin, generalRoute.reverseTimeMin);
    }
    return {
      vehicleType: vt,
      passable: failedReasons.length === 0,
      travelTimeMin: repTime,
      avgSpeedKmh: repTime > 0 && Number.isFinite(repTime) ? (totalLengthM / 1000) / (repTime / 60) : 0,
      failedReasons: [...new Set(failedReasons)],
    };
  });

  const requiredVehiclesPass =
    isConnected &&
    effStage.requiredVehicles.every(
      (vt) => vehicleResults.find((r) => r.vehicleType === vt)?.passable ?? false,
    );

  if (isConnected && !requiredVehiclesPass) {
    for (const vt of effStage.requiredVehicles) {
      const vr = vehicleResults.find((r) => r.vehicleType === vt);
      if (vr && !vr.passable) {
        const failLoc = vehicleFirstFailLoc.get(vt);
        violations.push({
          id: `veh-${vt}`,
          kind: failLoc?.kind ?? 'grade_exceeded',
          severity: 'error',
          chainId: failLoc?.chainId ?? null,
          segmentIndex: failLoc?.segIdx ?? null,
          stationM: null,
          x: failLoc?.x ?? null,
          y: failLoc?.y ?? null,
          vehicleType: vt,
          message: `${VEHICLE_SPECS[vt].shortLabel}: ${vr.failedReasons.slice(0, 2).join(' / ')}`,
        });
      }
    }
  }

  // 交通容量：一般道＋高速道路の合算
  const capacityVehPerHour =
    (generalConnected ? generalRoute.totalCapacityVehPerHour : 0) +
    (expRoute?.connectedBothWays ? expRoute.totalCapacityVehPerHour : 0);
  const capacityPass = isConnected && capacityVehPerHour >= effStage.demandVehPerHour;
  if (isConnected && !capacityPass) {
    // 最小容量のボトルネック区間を特定して地図位置を付与
    let bottleneck: LocatedBreakdown | null = null;
    for (const loc of activeLocated) {
      if (
        !bottleneck ||
        loc.breakdown.capacityVehPerHour < bottleneck.breakdown.capacityVehPerHour
      ) {
        bottleneck = loc;
      }
    }
    const bPt = bottleneck ? getSegMidPoint(bottleneck.chainIdx, bottleneck.segIdx) : null;
    violations.push({
      id: 'capacity-shortage',
      kind: 'capacity_shortage',
      severity: 'error',
      chainId: bottleneck?.chainId ?? null,
      segmentIndex: bottleneck?.segIdx ?? null,
      stationM: null,
      x: bPt?.x ?? null,
      y: bPt?.y ?? null,
      message: `交通容量不足（${capacityVehPerHour} / 需要 ${effStage.demandVehPerHour} 台/h）`,
    });
  }

  // 代表通過時間（必須車種のうち最も遅い車種を基準に評価）
  const reqVehResults = vehicleResults.filter((v) => effStage.requiredVehicles.includes(v.vehicleType));
  const slowestReqTime =
    reqVehResults.length > 0 && reqVehResults.every((v) => Number.isFinite(v.travelTimeMin))
      ? Math.max(...reqVehResults.map((v) => v.travelTimeMin))
      : Infinity;
  const genTimeMin = generalConnected
    ? Number.isFinite(slowestReqTime)
      ? slowestReqTime
      : Math.max(generalRoute.forwardTimeMin, generalRoute.reverseTimeMin)
    : Infinity;
  const expTimeMin =
    expRoute && expRoute.connectedBothWays
      ? Math.max(expRoute.forwardTimeMin, expRoute.reverseTimeMin)
      : Infinity;
  const representativeTravelTimeMin =
    endpoints.expressway && Number.isFinite(expTimeMin) ? expTimeMin : genTimeMin;

  const expTargetMin = phase?.expresswayEndpoints?.targetTravelTimeMin ?? effStage.targetTravelTimeMin;
  const genTimePass = genTimeMin <= effStage.targetTravelTimeMin;
  const expTimePass = !endpoints.expressway || expTimeMin <= expTargetMin;
  const travelTimePass = isConnected && genTimePass && expTimePass;
  if (isConnected && !travelTimePass) {
    if (!genTimePass) {
      violations.push({
        id: 'travel-time-exceeded-gen',
        kind: 'travel_time_exceeded',
        severity: 'error',
        segmentIndex: null,
        stationM: null,
        x: null,
        y: null,
        message: endpoints.expressway
          ? `一般道の通過時間超過（${genTimeMin.toFixed(1)}分 / 目標 ${effStage.targetTravelTimeMin.toFixed(1)}分以内）`
          : `通過時間超過（${genTimeMin.toFixed(1)}分 / 目標 ${effStage.targetTravelTimeMin.toFixed(1)}分以内）`,
      });
    }
    if (endpoints.expressway && !expTimePass) {
      violations.push({
        id: 'travel-time-exceeded-exp',
        kind: 'travel_time_exceeded',
        severity: 'error',
        segmentIndex: null,
        stationM: null,
        x: null,
        y: null,
        message: `高速道路の通過時間超過（${expTimeMin.toFixed(1)}分 / 目標 ${expTargetMin.toFixed(1)}分以内）`,
      });
    }
  }

  const noInterferencePass = !anyCurveInterference;
  const earthworkHeightPass = !anyEarthworkHeightExceeded;

  // 予算上限チェック（初期建設費／第2期以降は差分建設費）
  const budgetLimitM = effStage.budgetLimitM;
  const budgetPass =
    budgetLimitM === undefined || totalConstructionCostM <= budgetLimitM + 1e-6;
  if (!budgetPass && budgetLimitM !== undefined) {
    violations.push({
      id: 'budget-exceeded',
      kind: 'budget_exceeded',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: `予算超過（初期費 ${totalConstructionCostM.toFixed(0)} / 上限 ${budgetLimitM.toFixed(0)}百万円）`,
    });
  }

  // 想定需要ベースの30年便益と B/C（evaluation.ts と同一計算式・1.00以上必須）
  const totalCostM = totalConstructionCostM + totalMaintenanceCost30yM;
  const { timeSavingBenefitM, economicBenefitM, totalBenefitM } = isConnected
    ? computeNeedBasedBenefits(effStage, representativeTravelTimeMin)
    : { timeSavingBenefitM: 0, economicBenefitM: 0, totalBenefitM: 0 };
  const benefitCostRatio =
    isConnected && totalCostM > 1e-6 ? totalBenefitM / totalCostM : 0;
  const bcPass = isConnected && benefitCostRatio >= 1.0 - 1e-6;
  if (isConnected && !bcPass) {
    violations.push({
      id: 'bc-below-one',
      kind: 'bc_below_one',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: `費用便益比が不足しています（B/C ${benefitCostRatio.toFixed(2)} / 1.00以上必要）`,
    });
  }

  const allRequirementsMet =
    isConnected &&
    requiredVehiclesPass &&
    capacityPass &&
    travelTimePass &&
    budgetPass &&
    bcPass &&
    noInterferencePass &&
    earthworkHeightPass &&
    crossingsPass;

  let rank: Rank = 'FAIL';
  if (allRequirementsMet) {
    rank = EVALUATION_PARAMS.belowOneRank;
    for (const th of EVALUATION_PARAMS.rankThresholds) {
      if (benefitCostRatio >= th.minBC) {
        rank = th.rank;
        break;
      }
    }
  }

  return {
    evaluation: {
      segmentBreakdowns: allBreakdowns,
      vehicleResults,
      violations,
      totalLengthM,
      totalConstructionCostM,
      totalMaintenanceCost30yM,
      totalCostM,
      timeSavingBenefitM,
      economicBenefitM,
      totalBenefitM,
      benefitCostRatio,
      capacityVehPerHour,
      representativeTravelTimeMin: Number.isFinite(representativeTravelTimeMin)
        ? representativeTravelTimeMin
        : 0,
      requiredVehiclesPass,
      capacityPass,
      travelTimePass,
      budgetLimitM,
      budgetPass,
      bcPass,
      noInterferencePass,
      earthworkHeightPass,
      crossingsPass,
      crossings,
      allRequirementsMet,
      rank,
    },
    isConnected,
    generalConnected,
    expresswayConnected,
    primaryAlignment: chainAlignments[0] ?? null,
    crossings,
  };
}
