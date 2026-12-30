import { ALIGNMENT_PARAMS } from '../config/parameters';
import { sampleTerrain } from './terrain';
import type {
  AlignmentResult,
  AlignmentSample,
  IPCalcResult,
  IPNode,
  TerrainGrid,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

interface RawIPGeometry {
  deflectionRad: number;
  tanHalfDelta: number;
  desiredRadiusM: number;
  desiredTangentM: number;
  uInX: number;
  uInY: number;
  uOutX: number;
  uOutY: number;
  turnSign: number;
}

export interface VerticalBoundaryInfo {
  stationM: number;
  prevSegLenM: number;
  nextSegLenM: number;
}

/**
 * 区間境界（PVI）前後に 2 次放物線の縦断曲線（緩和勾配）を適用する。
 * 元の最大勾配を超えず（オーバーシュートなし）、位置・勾配とも C1 連続で滑らかに接続する。
 */
export function applyVerticalTransitionCurves(
  samples: AlignmentSample[],
  boundaries: VerticalBoundaryInfo[],
): void {
  if (samples.length < 3 || boundaries.length === 0) return;

  const baseElevs = samples.map((s) => s.designElevationM);
  const sampleBaseElevAt = (st: number): number => {
    if (st <= samples[0].stationM) return baseElevs[0];
    const lastIdx = samples.length - 1;
    if (st >= samples[lastIdx].stationM) return baseElevs[lastIdx];
    let lo = 0;
    let hi = lastIdx;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].stationM <= st) lo = mid;
      else hi = mid;
    }
    const span = Math.max(1e-6, samples[hi].stationM - samples[lo].stationM);
    const t = (st - samples[lo].stationM) / span;
    return baseElevs[lo] + (baseElevs[hi] - baseElevs[lo]) * t;
  };

  for (const b of boundaries) {
    const halfLen = Math.min(
      ALIGNMENT_PARAMS.verticalCurveHalfLengthM,
      b.prevSegLenM * 0.35,
      b.nextSegLenM * 0.35,
    );
    if (halfLen < 3) continue;

    const z0 = sampleBaseElevAt(b.stationM);
    const zPrev = sampleBaseElevAt(b.stationM - halfLen);
    const zNext = sampleBaseElevAt(b.stationM + halfLen);
    const g1 = (z0 - zPrev) / halfLen;
    const g2 = (zNext - z0) / halfLen;
    const dg = g2 - g1;
    if (Math.abs(dg) < 1e-4) continue;

    const coeff = dg / (4 * halfLen);
    for (let k = 0; k < samples.length; k++) {
      const d = Math.abs(samples[k].stationM - b.stationM);
      if (d >= halfLen) continue;
      const rem = halfLen - d;
      const deltaZ = coeff * rem * rem;
      samples[k].designElevationM += deltaZ;
      samples[k].clearanceM = samples[k].designElevationM - samples[k].groundElevationM;
    }
  }
}

/**
 * 地形追従区間（gradeMode === 'terrain'）の内部測点に対し、
 * 最小縦断曲線半径（Rv = terrainMinVerticalCurveRadiusM）のルールに基づく緩和勾配を適用する。
 * 緩やかな地形では地表に追従し、急な折れ角（曲率超過箇所）だけを滑らかに丸める。
 */
export function applyTerrainVerticalSmoothing(
  samples: AlignmentSample[],
  isTerrainSegment: boolean[],
): void {
  if (samples.length < 3) return;
  const minRv = ALIGNMENT_PARAMS.terrainMinVerticalCurveRadiusM;
  if (minRv <= 0) return;
  const maxCurvature = 1 / minRv;

  // 区間境界・チェーン端点は固定し、地形追従区間の内部測点のみ緩和する
  const movable = new Array<boolean>(samples.length).fill(false);
  for (let k = 1; k < samples.length - 1; k++) {
    const segIdx = samples[k].segmentIndex;
    if (!isTerrainSegment[segIdx]) continue;
    // 前後どちらかが別区間なら区間境界ノードなので固定
    if (samples[k - 1].segmentIndex !== segIdx || samples[k + 1].segmentIndex !== segIdx) {
      continue;
    }
    movable[k] = true;
  }

  const maxIter = 80;
  for (let iter = 0; iter < maxIter; iter++) {
    let maxExcess = 0;
    const nextZ = samples.map((s) => s.designElevationM);

    for (let k = 1; k < samples.length - 1; k++) {
      if (!movable[k]) continue;
      const d1 = Math.max(0.5, samples[k].stationM - samples[k - 1].stationM);
      const d2 = Math.max(0.5, samples[k + 1].stationM - samples[k].stationM);
      const g1 = (samples[k].designElevationM - samples[k - 1].designElevationM) / d1;
      const g2 = (samples[k + 1].designElevationM - samples[k].designElevationM) / d2;
      const span = 0.5 * (d1 + d2);
      const curvature = (g2 - g1) / span;
      const absCurv = Math.abs(curvature);
      if (absCurv <= maxCurvature) continue;

      const excess = absCurv - maxCurvature;
      if (excess > maxExcess) maxExcess = excess;

      // 許容曲率内に収まる目標標高へ緩和移動（オーバーシュート防止のため係数 0.45）
      const targetCurv = Math.sign(curvature) * maxCurvature;
      const linearZ =
        (samples[k - 1].designElevationM * d2 + samples[k + 1].designElevationM * d1) / (d1 + d2);
      const allowedDev = -targetCurv * 0.5 * d1 * d2;
      const targetZ = linearZ + allowedDev;
      nextZ[k] = samples[k].designElevationM + (targetZ - samples[k].designElevationM) * 0.45;
    }

    for (let k = 1; k < samples.length - 1; k++) {
      if (movable[k]) {
        samples[k].designElevationM = nextZ[k];
      }
    }
    if (maxExcess < maxCurvature * 0.02) break;
  }

  for (let k = 0; k < samples.length; k++) {
    samples[k].clearanceM = samples[k].designElevationM - samples[k].groundElevationM;
  }
}

/**
 * IP法により平面線形・曲線干渉クランプ・縦断線形を算出する。
 * 隣接カーブの接線長 T1 + T2 が区間長 L を超える場合、
 * 操作を止めずに最大許容 R へ自動クランプし警告フラグを返す。
 */
export function computeAlignment(ips: IPNode[], terrain: TerrainGrid): AlignmentResult {
  const n = ips.length;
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

  const segmentLengthsM: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = ips[i + 1].x - ips[i].x;
    const dy = ips[i + 1].y - ips[i].y;
    segmentLengthsM.push(Math.hypot(dx, dy));
  }

  // 各 IP の偏角・希望接線長 T = R * tan(Δ/2) を計算
  const raw: RawIPGeometry[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) {
      raw.push({
        deflectionRad: 0,
        tanHalfDelta: 0,
        desiredRadiusM: 0,
        desiredTangentM: 0,
        uInX: 0,
        uInY: 0,
        uOutX: 0,
        uOutY: 0,
        turnSign: 0,
      });
      continue;
    }

    const prev = ips[i - 1];
    const curr = ips[i];
    const next = ips[i + 1];
    const lIn = Math.max(1e-6, segmentLengthsM[i - 1]);
    const lOut = Math.max(1e-6, segmentLengthsM[i]);

    const uInX = (curr.x - prev.x) / lIn;
    const uInY = (curr.y - prev.y) / lIn;
    const uOutX = (next.x - curr.x) / lOut;
    const uOutY = (next.y - curr.y) / lOut;

    const dot = clamp(uInX * uOutX + uInY * uOutY, -1, 1);
    const deflectionRad = Math.acos(dot);
    const cross = uInX * uOutY - uInY * uOutX;
    const turnSign = Math.abs(cross) < 1e-6 ? 0 : cross > 0 ? 1 : -1;

    const desiredRadiusM = clamp(
      curr.radiusM,
      ALIGNMENT_PARAMS.minRadiusM,
      ALIGNMENT_PARAMS.maxRadiusM,
    );

    if (deflectionRad < ALIGNMENT_PARAMS.straightAngleEpsilonRad || turnSign === 0) {
      raw.push({
        deflectionRad: 0,
        tanHalfDelta: 0,
        desiredRadiusM,
        desiredTangentM: 0,
        uInX,
        uInY,
        uOutX,
        uOutY,
        turnSign: 0,
      });
    } else {
      const tanHalfDelta = Math.tan(Math.min(deflectionRad, Math.PI * 0.96) / 2);
      raw.push({
        deflectionRad,
        tanHalfDelta,
        desiredRadiusM,
        desiredTangentM: desiredRadiusM * tanHalfDelta,
        uInX,
        uInY,
        uOutX,
        uOutY,
        turnSign,
      });
    }
  }

  // 隣接カーブ接線長干渉の自動クランプ
  const scales = new Array<number>(n).fill(1);
  const interferingSet = new Set<number>();

  for (let i = 0; i < n - 1; i++) {
    const tStart = raw[i].desiredTangentM;
    const tEnd = raw[i + 1].desiredTangentM;
    const sumT = tStart + tEnd;
    const maxAllowed = segmentLengthsM[i] * ALIGNMENT_PARAMS.tangentClampMargin;
    if (sumT > maxAllowed && sumT > 0) {
      interferingSet.add(i);
      const ratio = Math.max(0, maxAllowed / sumT);
      if (tStart > 0) scales[i] = Math.min(scales[i], ratio);
      if (tEnd > 0) scales[i + 1] = Math.min(scales[i + 1], ratio);
    }
  }

  // IP 計算結果の確定
  const ipResults: IPCalcResult[] = [];
  for (let i = 0; i < n; i++) {
    const ip = ips[i];
    const g = raw[i];
    const terrainSample = sampleTerrain(terrain, ip.x, ip.y);
    const offset = clamp(
      ip.elevationOffsetM,
      ALIGNMENT_PARAMS.minElevationOffsetM,
      ALIGNMENT_PARAMS.maxElevationOffsetM,
    );
    const designElevationM = terrainSample.elevationM + offset;

    if (i === 0 || i === n - 1 || g.desiredTangentM === 0 || g.tanHalfDelta === 0) {
      ipResults.push({
        id: ip.id,
        label: ip.label,
        x: ip.x,
        y: ip.y,
        groundElevationM: terrainSample.elevationM,
        designElevationM,
        deflectionAngleRad: g.deflectionRad,
        desiredRadiusM: g.desiredRadiusM,
        effectiveRadiusM: g.desiredRadiusM,
        desiredTangentM: 0,
        effectiveTangentM: 0,
        clamped: false,
        bcX: ip.x,
        bcY: ip.y,
        ecX: ip.x,
        ecY: ip.y,
        arcCenterX: null,
        arcCenterY: null,
        turnSign: 0,
      });
      continue;
    }

    const scale = scales[i];
    const clamped = scale < 0.9999;
    const effectiveTangentM = g.desiredTangentM * scale;
    const effectiveRadiusM = effectiveTangentM / g.tanHalfDelta;

    const bcX = ip.x - g.uInX * effectiveTangentM;
    const bcY = ip.y - g.uInY * effectiveTangentM;
    const ecX = ip.x + g.uOutX * effectiveTangentM;
    const ecY = ip.y + g.uOutY * effectiveTangentM;

    // 左回り (+1) なら uIn の左法線 (-uInY, uInX)、右回り (-1) なら右法線
    const normalX = -g.uInY * g.turnSign;
    const normalY = g.uInX * g.turnSign;
    const arcCenterX = bcX + normalX * effectiveRadiusM;
    const arcCenterY = bcY + normalY * effectiveRadiusM;

    ipResults.push({
      id: ip.id,
      label: ip.label,
      x: ip.x,
      y: ip.y,
      groundElevationM: terrainSample.elevationM,
      designElevationM,
      deflectionAngleRad: g.deflectionRad,
      desiredRadiusM: g.desiredRadiusM,
      effectiveRadiusM,
      desiredTangentM: g.desiredTangentM,
      effectiveTangentM,
      clamped,
      bcX,
      bcY,
      ecX,
      ecY,
      arcCenterX,
      arcCenterY,
      turnSign: g.turnSign,
    });
  }

  // 直線部＋円弧部をサンプリング
  interface RawPathPoint {
    x: number;
    y: number;
    segmentIndex: number;
    radiusM: number;
    isInterfering: boolean;
  }

  const rawPoints: RawPathPoint[] = [];
  const step = ALIGNMENT_PARAMS.samplingIntervalM;

  const pushPoint = (pt: RawPathPoint) => {
    const last = rawPoints[rawPoints.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.05) return;
    rawPoints.push(pt);
  };

  for (let i = 0; i < n - 1; i++) {
    const startIP = ipResults[i];
    const endIP = ipResults[i + 1];
    const sx = i === 0 ? startIP.x : startIP.ecX;
    const sy = i === 0 ? startIP.y : startIP.ecY;
    const ex = i === n - 2 ? endIP.x : endIP.bcX;
    const ey = i === n - 2 ? endIP.y : endIP.bcY;
    const segLen = Math.hypot(ex - sx, ey - sy);
    const isInterfering = interferingSet.has(i);
    const count = Math.max(1, Math.ceil(segLen / step));

    for (let k = 0; k <= count; k++) {
      const t = k / count;
      pushPoint({
        x: sx + (ex - sx) * t,
        y: sy + (ey - sy) * t,
        segmentIndex: i,
        radiusM: Infinity,
        isInterfering,
      });
    }

    // 中間 IP の円弧部（前半は i 側、後半は i+1 側の区間として帰属）
    if (i + 1 < n - 1 && endIP.arcCenterX !== null && endIP.arcCenterY !== null && endIP.effectiveRadiusM > 0) {
      const cx = endIP.arcCenterX;
      const cy = endIP.arcCenterY;
      const r = endIP.effectiveRadiusM;
      const startAngle = Math.atan2(endIP.bcY - cy, endIP.bcX - cx);
      const sweep = endIP.deflectionAngleRad * endIP.turnSign;
      const arcLen = Math.abs(sweep) * r;
      const arcCount = Math.max(4, Math.ceil(arcLen / step));
      const arcInterfering = interferingSet.has(i) || interferingSet.has(i + 1);

      for (let k = 1; k <= arcCount; k++) {
        const t = k / arcCount;
        const ang = startAngle + sweep * t;
        pushPoint({
          x: cx + Math.cos(ang) * r,
          y: cy + Math.sin(ang) * r,
          segmentIndex: t < 0.5 ? i : i + 1,
          radiusM: r,
          isInterfering: arcInterfering,
        });
      }
    }
  }

  // 累積距離と縦断計画標高（IP 計画標高を区間内距離比で線形補間）
  const stations: number[] = [0];
  for (let k = 1; k < rawPoints.length; k++) {
    const d = Math.hypot(
      rawPoints[k].x - rawPoints[k - 1].x,
      rawPoints[k].y - rawPoints[k - 1].y,
    );
    stations.push(stations[k - 1] + d);
  }
  const totalLengthM = stations[stations.length - 1] ?? 0;

  // 各 IP 付近の代表駅（station）を求める
  const ipStations: number[] = new Array(n).fill(0);
  ipStations[0] = 0;
  ipStations[n - 1] = totalLengthM;
  for (let i = 1; i < n - 1; i++) {
    const ip = ipResults[i];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let k = 0; k < rawPoints.length; k++) {
      const d = Math.hypot(rawPoints[k].x - ip.x, rawPoints[k].y - ip.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = k;
      }
    }
    ipStations[i] = stations[bestIdx];
  }

  const samples: AlignmentSample[] = [];
  for (let k = 0; k < rawPoints.length; k++) {
    const pt = rawPoints[k];
    const st = stations[k];
    const terrainSample = sampleTerrain(terrain, pt.x, pt.y);

    // 縦断標高補間の区間インデックスを決定
    let segIdx = 0;
    for (let i = 0; i < n - 1; i++) {
      if (st >= ipStations[i] - 1e-6 && st <= ipStations[i + 1] + 1e-6) {
        segIdx = i;
        break;
      }
      if (st > ipStations[i + 1]) segIdx = i;
    }
    const s0 = ipStations[segIdx];
    const s1 = ipStations[segIdx + 1];
    const span = Math.max(1e-6, s1 - s0);
    const ratio = clamp((st - s0) / span, 0, 1);
    const designElevationM =
      ipResults[segIdx].designElevationM * (1 - ratio) +
      ipResults[segIdx + 1].designElevationM * ratio;

    samples.push({
      stationM: st,
      x: pt.x,
      y: pt.y,
      segmentIndex: pt.segmentIndex,
      groundElevationM: terrainSample.elevationM,
      designElevationM,
      clearanceM: designElevationM - terrainSample.elevationM,
      gradePct: 0,
      radiusM: pt.radiusM,
      slopeDeg: terrainSample.slopeDeg,
      geology: terrainSample.geology,
      isSea: terrainSample.isSea ?? false,
      isInterfering: pt.isInterfering,
    });
  }

  // 区間境界に縦断曲線（緩和勾配）を適用
  const verticalBoundaries: VerticalBoundaryInfo[] = [];
  for (let i = 1; i < n - 1; i++) {
    verticalBoundaries.push({
      stationM: ipStations[i],
      prevSegLenM: ipStations[i] - ipStations[i - 1],
      nextSegLenM: ipStations[i + 1] - ipStations[i],
    });
  }
  applyVerticalTransitionCurves(samples, verticalBoundaries);

  // 縦断勾配 (%) を算出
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
    totalLengthM,
    segmentLengthsM,
    interferingSegments,
    hasCurveInterference: interferingSegments.length > 0,
  };
}
