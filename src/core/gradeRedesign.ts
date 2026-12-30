import { ALIGNMENT_PARAMS, STRUCTURE_PARAMS } from '../config/parameters';
import { computeChainAlignment } from './draftNetwork';
import { sampleTerrain } from './terrain';
import type {
  DraftSegmentGeometry,
  GradeRedesignOptions,
  IPNode,
  RoadChain,
  SegmentConfig,
  StructureType,
  TerrainGrid,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function groupContiguousIndices(indices: number[], maxSegIdx: number): Array<[number, number]> {
  const unique = Array.from(
    new Set(indices.filter((i) => i >= 0 && i <= maxSegIdx)),
  ).sort((a, b) => a - b);
  const blocks: Array<[number, number]> = [];
  for (const idx of unique) {
    const last = blocks[blocks.length - 1];
    if (last && idx === last[1] + 1) {
      last[1] = idx;
    } else {
      blocks.push([idx, idx]);
    }
  }
  return blocks;
}

interface PolySample {
  x: number;
  y: number;
  radiusM: number;
  cumM: number;
  designZ: number;
  groundZ: number;
  clearanceM: number;
  isSea: boolean;
}

interface StructureRun {
  startIdx: number;
  endIdx: number;
  structure: StructureType;
  lengthM: number;
}

function classifyClearance(
  clearanceM: number,
  isSea: boolean,
  options: GradeRedesignOptions,
): StructureType {
  if (isSea) {
    if (options.allowTunnel && clearanceM < -STRUCTURE_PARAMS.autoTunnelCutThresholdM) {
      return 'tunnel';
    }
    if (options.allowBridge) {
      return 'bridge';
    }
    return 'earthwork';
  }
  if (options.allowBridge && clearanceM > STRUCTURE_PARAMS.autoBridgeFillThresholdM) {
    return 'bridge';
  }
  if (options.allowTunnel && clearanceM < -STRUCTURE_PARAMS.autoTunnelCutThresholdM) {
    return 'tunnel';
  }
  return 'earthwork';
}

function buildSubGeometry(
  pts: Array<{ x: number; y: number; radiusM: number }>,
  baseSeg: SegmentConfig,
): DraftSegmentGeometry {
  let arcLengthM = 0;
  let minRadiusM = Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      arcLengthM += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    if (Number.isFinite(pts[i].radiusM) && pts[i].radiusM > 0 && pts[i].radiusM < minRadiusM) {
      minRadiusM = pts[i].radiusM;
    }
  }
  const p0 = pts[0];
  const p1 = pts[Math.min(1, pts.length - 1)];
  const sdx = p1.x - p0.x;
  const sdy = p1.y - p0.y;
  const slen = Math.hypot(sdx, sdy) || 1;

  const pe0 = pts[Math.max(0, pts.length - 2)];
  const pe1 = pts[pts.length - 1];
  const edx = pe1.x - pe0.x;
  const edy = pe1.y - pe0.y;
  const elen = Math.hypot(edx, edy) || 1;

  const isStraight = baseSeg.curveMode === 'straight' || !Number.isFinite(minRadiusM);
  return {
    mode: isStraight ? 'straight' : 'clothoid',
    startTangentX: sdx / slen,
    startTangentY: sdy / slen,
    endTangentX: edx / elen,
    endTangentY: edy / elen,
    minRadiusM: isStraight ? Infinity : minRadiusM,
    arcLengthM,
    points: pts.map((p) => ({ ...p })),
    isSharpWarning: !isStraight && minRadiusM < ALIGNMENT_PARAMS.minRadiusM,
  };
}

function splitSegmentByStructure(
  n0: IPNode,
  n1: IPNode,
  seg: SegmentConfig,
  z0: number,
  z1: number,
  options: GradeRedesignOptions,
  terrain: TerrainGrid,
  nodeIdSeed: { value: number },
): { innerNodes: IPNode[]; segments: SegmentConfig[] } {
  // 橋梁もトンネルも不許可なら分割不要（土工のみ）
  if (!options.allowBridge && !options.allowTunnel) {
    return {
      innerNodes: [],
      segments: [{ ...seg, gradeMode: 'constant', structureType: 'earthwork' }],
    };
  }

  // 1. 区間の点列を用意（geometry がない直線区間は 15m 間隔で細分化）
  let rawPts: Array<{ x: number; y: number; radiusM: number }>;
  if (seg.geometry && seg.geometry.points.length >= 2) {
    rawPts = seg.geometry.points.map((p) => ({ ...p }));
  } else {
    const dist = Math.hypot(n1.x - n0.x, n1.y - n0.y);
    const steps = Math.max(2, Math.ceil(dist / ALIGNMENT_PARAMS.samplingIntervalM));
    rawPts = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      rawPts.push({
        x: n0.x + (n1.x - n0.x) * t,
        y: n0.y + (n1.y - n0.y) * t,
        radiusM: Infinity,
      });
    }
  }

  // 2. 各点の累積距離・計画標高・地表標高・クリアランスを計算
  const cumRaw: number[] = [0];
  for (let i = 1; i < rawPts.length; i++) {
    cumRaw.push(
      cumRaw[i - 1] + Math.hypot(rawPts[i].x - rawPts[i - 1].x, rawPts[i].y - rawPts[i - 1].y),
    );
  }
  const totalLen = Math.max(1e-6, cumRaw[cumRaw.length - 1]);

  const baseSamples: PolySample[] = rawPts.map((p, i) => {
    const t = cumRaw[i] / totalLen;
    const designZ = z0 + (z1 - z0) * t;
    const ts = sampleTerrain(terrain, p.x, p.y);
    return {
      x: p.x,
      y: p.y,
      radiusM: p.radiusM,
      cumM: cumRaw[i],
      designZ,
      groundZ: ts.elevationM,
      clearanceM: designZ - ts.elevationM,
      isSea: Boolean(ts.isSea),
    };
  });

  // 3. ±5m 閾値を跨ぐ正確な交点を点列に挿入
  const thresholds: number[] = [];
  if (options.allowBridge) thresholds.push(STRUCTURE_PARAMS.autoBridgeFillThresholdM);
  if (options.allowTunnel) thresholds.push(-STRUCTURE_PARAMS.autoTunnelCutThresholdM);

  const refined: PolySample[] = [baseSamples[0]];
  for (let i = 1; i < baseSamples.length; i++) {
    const a = baseSamples[i - 1];
    const b = baseSamples[i];
    const crossings: number[] = [];
    for (const th of thresholds) {
      const da = a.clearanceM - th;
      const db = b.clearanceM - th;
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
        const ratio = Math.abs(da) / Math.max(1e-6, Math.abs(da) + Math.abs(db));
        if (ratio > 0.02 && ratio < 0.98) {
          crossings.push(ratio);
        }
      }
    }
    // 海岸線境界（陸⇄海）の分割点を挿入
    if (a.isSea !== b.isSea) {
      crossings.push(0.5);
    }
    crossings.sort((u, v) => u - v);
    for (const ratio of crossings) {
      const ix = a.x + (b.x - a.x) * ratio;
      const iy = a.y + (b.y - a.y) * ratio;
      const icum = a.cumM + (b.cumM - a.cumM) * ratio;
      const idesign = a.designZ + (b.designZ - a.designZ) * ratio;
      const its = sampleTerrain(terrain, ix, iy);
      const irad =
        Number.isFinite(a.radiusM) && Number.isFinite(b.radiusM)
          ? a.radiusM + (b.radiusM - a.radiusM) * ratio
          : Number.isFinite(a.radiusM)
            ? a.radiusM
            : b.radiusM;
      refined.push({
        x: ix,
        y: iy,
        radiusM: irad,
        cumM: icum,
        designZ: idesign,
        groundZ: its.elevationM,
        clearanceM: idesign - its.elevationM,
        isSea: Boolean(its.isSea),
      });
    }
    refined.push(b);
  }

  // 4. 各エッジを構造分類し連続ランに統合
  let runs: StructureRun[] = [];
  for (let i = 1; i < refined.length; i++) {
    const midCl = (refined[i - 1].clearanceM + refined[i].clearanceM) * 0.5;
    const midSea = refined[i - 1].isSea || refined[i].isSea;
    const st = classifyClearance(midCl, midSea, options);
    const edgeLen = refined[i].cumM - refined[i - 1].cumM;
    const last = runs[runs.length - 1];
    if (last && last.structure === st) {
      last.endIdx = i;
      last.lengthM += edgeLen;
    } else {
      runs.push({ startIdx: i - 1, endIdx: i, structure: st, lengthM: edgeLen });
    }
  }

  // 5. 極端に短いノイズ区間を隣接ランへ吸収（細切れ防止）
  const minSplitLen = STRUCTURE_PARAMS.autoSplitMinLengthM;
  let changed = true;
  while (changed && runs.length > 1) {
    changed = false;
    for (let i = 0; i < runs.length; i++) {
      if (runs[i].lengthM < minSplitLen) {
        const curHasSea = refined
          .slice(runs[i].startIdx, runs[i].endIdx + 1)
          .some((s) => s.isSea);
        const prev = i > 0 ? runs[i - 1] : null;
        const next = i < runs.length - 1 ? runs[i + 1] : null;
        const canMergePrev = Boolean(prev && !(curHasSea && prev.structure === 'earthwork'));
        const canMergeNext = Boolean(next && !(curHasSea && next.structure === 'earthwork'));
        if (!canMergePrev && !canMergeNext) continue;
        if (canMergePrev && prev && (!canMergeNext || !next || prev.lengthM >= next.lengthM)) {
          prev.endIdx = runs[i].endIdx;
          prev.lengthM += runs[i].lengthM;
          runs.splice(i, 1);
        } else if (canMergeNext && next) {
          next.startIdx = runs[i].startIdx;
          next.lengthM += runs[i].lengthM;
          runs.splice(i, 1);
        }
        // 同種構造が隣り合ったら統合
        const merged: StructureRun[] = [];
        for (const r of runs) {
          const last = merged[merged.length - 1];
          if (last && last.structure === r.structure) {
            last.endIdx = r.endIdx;
            last.lengthM += r.lengthM;
          } else {
            merged.push({ ...r });
          }
        }
        runs = merged;
        changed = true;
        break;
      }
    }
  }

  // 6. 分割が不要な場合（1ランのみ）
  if (runs.length <= 1) {
    return {
      innerNodes: [],
      segments: [
        {
          ...seg,
          gradeMode: 'constant',
          structureType: runs[0]?.structure ?? 'earthwork',
        },
      ],
    };
  }

  // 7. 複数ランを独立した区間と境界ノードに分割
  const innerNodes: IPNode[] = [];
  const segments: SegmentConfig[] = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    const subSamples = refined.slice(run.startIdx, run.endIdx + 1);
    const subPts = subSamples.map((s) => ({ x: s.x, y: s.y, radiusM: s.radiusM }));
    const subGeom = buildSubGeometry(subPts, seg);

    segments.push({
      segmentIndex: 0,
      laneSpec: seg.laneSpec,
      structureType: run.structure,
      curveMode: subGeom.mode,
      gradeMode: 'constant',
      geometry: subGeom,
      ...(seg.designSpeedKmh !== undefined ? { designSpeedKmh: seg.designSpeedKmh } : {}),
      ...(seg.oneWayReversed !== undefined ? { oneWayReversed: seg.oneWayReversed } : {}),
      ...(seg.isExisting !== undefined ? { isExisting: seg.isExisting } : {}),
      ...(seg.existingLaneSpec !== undefined ? { existingLaneSpec: seg.existingLaneSpec } : {}),
      ...(seg.existingStructureType !== undefined
        ? { existingStructureType: seg.existingStructureType }
        : {}),
    });

    if (r < runs.length - 1) {
      const boundary = refined[run.endIdx];
      const offset = clamp(
        boundary.designZ - boundary.groundZ,
        ALIGNMENT_PARAMS.minElevationOffsetM,
        ALIGNMENT_PARAMS.maxElevationOffsetM,
      );
      nodeIdSeed.value += 1;
      innerNodes.push({
        id: `node-split-${Date.now()}-${nodeIdSeed.value}`,
        label: `P${nodeIdSeed.value}`,
        x: boundary.x,
        y: boundary.y,
        radiusM: ALIGNMENT_PARAMS.defaultRadiusM,
        elevationOffsetM: offset,
      });
    }
  }

  return { innerNodes, segments };
}

/**
 * 選択区間群を一定勾配化した場合の「現在の最大勾配」と「再設計後の勾配（%）」を予測する。
 */
export function previewConstantGradePct(
  chain: RoadChain,
  selectedSegmentIndices: number[],
  terrain: TerrainGrid,
): { currentMaxGradePct: number; targetMaxGradePct: number; blockCount: number } {
  if (chain.segments.length === 0 || selectedSegmentIndices.length === 0) {
    return { currentMaxGradePct: 0, targetMaxGradePct: 0, blockCount: 0 };
  }
  const alignment = computeChainAlignment(chain, terrain);
  const blocks = groupContiguousIndices(selectedSegmentIndices, chain.segments.length - 1);

  let currentMaxGradePct = 0;
  let targetMaxGradePct = 0;

  const selSet = new Set(selectedSegmentIndices);
  for (const s of alignment.samples) {
    if (selSet.has(s.segmentIndex)) {
      currentMaxGradePct = Math.max(currentMaxGradePct, Math.abs(s.gradePct));
    }
  }

  for (const [firstSeg, lastSeg] of blocks) {
    let totalLen = 0;
    for (let i = firstSeg; i <= lastSeg; i++) {
      totalLen += alignment.segmentLengthsM[i] ?? 0;
    }
    const zStart = alignment.ips[firstSeg]?.designElevationM ?? 0;
    const zEnd = alignment.ips[lastSeg + 1]?.designElevationM ?? zStart;
    if (totalLen > 1e-6) {
      targetMaxGradePct = Math.max(targetMaxGradePct, Math.abs(((zEnd - zStart) / totalLen) * 100));
    }
  }

  return { currentMaxGradePct, targetMaxGradePct, blockCount: blocks.length };
}

/**
 * 選択された連続区間ブロックごとに始端〜終端を一直線（一定勾配）に結び直し、
 * 地表との高低差が ±5m 以内は自動で土工、それ以上の箇所のみ許可に応じて
 * 橋梁・トンネル区間へ自動分割して割り当てる。
 */
export function redesignConstantGrade(
  chain: RoadChain,
  selectedSegmentIndices: number[],
  options: GradeRedesignOptions,
  terrain: TerrainGrid,
): RoadChain {
  if (chain.segments.length === 0 || selectedSegmentIndices.length === 0) {
    return chain;
  }

  const baseAlignment = computeChainAlignment(chain, terrain);
  const blocks = groupContiguousIndices(selectedSegmentIndices, chain.segments.length - 1);
  if (blocks.length === 0) return chain;

  const nextNodes = chain.nodes.map((n) => ({ ...n }));
  const nextSegments = chain.segments.map((s) => ({ ...s }));

  // 1. 各連続ブロック内の中間ノード標高を一定勾配（水平距離比）に揃える
  for (const [firstSeg, lastSeg] of blocks) {
    const zStart = baseAlignment.ips[firstSeg].designElevationM;
    const zEnd = baseAlignment.ips[lastSeg + 1].designElevationM;

    const cumDist: number[] = [0];
    for (let i = firstSeg; i <= lastSeg; i++) {
      cumDist.push(cumDist[cumDist.length - 1] + (baseAlignment.segmentLengthsM[i] ?? 0));
    }
    const totalLen = Math.max(1e-6, cumDist[cumDist.length - 1]);

    for (let nodeIdx = firstSeg + 1; nodeIdx <= lastSeg; nodeIdx++) {
      const distFromStart = cumDist[nodeIdx - firstSeg];
      const t = distFromStart / totalLen;
      const targetElev = zStart * (1 - t) + zEnd * t;
      const groundElev = baseAlignment.ips[nodeIdx].groundElevationM;
      const offset = clamp(
        targetElev - groundElev,
        ALIGNMENT_PARAMS.minElevationOffsetM,
        ALIGNMENT_PARAMS.maxElevationOffsetM,
      );
      nextNodes[nodeIdx].elevationOffsetM = offset;
    }
  }

  // 2. 各ノードの計画標高を確定したうえで、選択区間を ±5m 境界で構造別に自動分割
  const selectedSet = new Set(selectedSegmentIndices);
  const nodeDesignElevs = nextNodes.map(
    (n) => sampleTerrain(terrain, n.x, n.y).elevationM + n.elevationOffsetM,
  );

  const finalNodes: IPNode[] = [nextNodes[0]];
  const finalSegments: SegmentConfig[] = [];
  const nodeIdSeed = { value: nextNodes.length };

  for (let segIdx = 0; segIdx < nextSegments.length; segIdx++) {
    const seg = nextSegments[segIdx];
    const n0 = nextNodes[segIdx];
    const n1 = nextNodes[segIdx + 1];

    if (!selectedSet.has(segIdx)) {
      finalSegments.push({ ...seg });
      finalNodes.push(n1);
      continue;
    }

    const { innerNodes, segments } = splitSegmentByStructure(
      n0,
      n1,
      seg,
      nodeDesignElevs[segIdx],
      nodeDesignElevs[segIdx + 1],
      options,
      terrain,
      nodeIdSeed,
    );

    finalNodes.push(...innerNodes, n1);
    finalSegments.push(...segments);
  }

  return {
    id: chain.id,
    nodes: finalNodes,
    segments: finalSegments.map((s, idx) => ({ ...s, segmentIndex: idx })),
  };
}
