import { ALIGNMENT_PARAMS } from '../config/parameters';
import type { DraftSegmentGeometry } from './types';

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * 起点 p0（接線 tangent0）から終点 p1（進入接線 tangent1・任意）までの道路形状を提案する。
 * - forceStraight が true、または両端とも接線なしの場合は直線。
 * - 両端接線がある場合は、始点・終点ともに接線一致かつ曲率 κ=0（G2 連続）の
 *   5 次エルミート緩和曲線で滑らかに接続する（単曲線・S字どちらにも対応）。
 */
export function proposeRoadSegment(
  p0: { x: number; y: number },
  tangent0: { x: number; y: number } | null,
  p1: { x: number; y: number },
  forceStraight: boolean,
  tangent1: { x: number; y: number } | null = null,
): DraftSegmentGeometry {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chordLen = Math.hypot(dx, dy);

  if (chordLen < 1e-3) {
    const tx = tangent0 ? tangent0.x : tangent1 ? tangent1.x : 1;
    const ty = tangent0 ? tangent0.y : tangent1 ? tangent1.y : 0;
    const tn = Math.hypot(tx, ty) || 1;
    return {
      mode: 'straight',
      startTangentX: tx / tn,
      startTangentY: ty / tn,
      endTangentX: tx / tn,
      endTangentY: ty / tn,
      minRadiusM: Infinity,
      arcLengthM: 0,
      points: [
        { x: p0.x, y: p0.y, radiusM: Infinity },
        { x: p1.x, y: p1.y, radiusM: Infinity },
      ],
      isSharpWarning: false,
    };
  }

  const chordUx = dx / chordLen;
  const chordUy = dy / chordLen;
  const chordAngle = Math.atan2(chordUy, chordUx);

  const hasT0 = tangent0 !== null && Math.hypot(tangent0.x, tangent0.y) > 1e-6;
  const hasT1 = tangent1 !== null && Math.hypot(tangent1.x, tangent1.y) > 1e-6;

  let u0x = chordUx;
  let u0y = chordUy;
  let u1x = chordUx;
  let u1y = chordUy;
  let alpha0 = 0;
  let alpha1 = 0;
  let useStraight = forceStraight || (!hasT0 && !hasT1);

  if (!useStraight) {
    if (hasT0 && hasT1 && tangent0 && tangent1) {
      // 両端接線が指定されている場合（未接続チェーン同士の滑らか接続）
      const n0 = Math.hypot(tangent0.x, tangent0.y);
      const n1 = Math.hypot(tangent1.x, tangent1.y);
      u0x = tangent0.x / n0;
      u0y = tangent0.y / n0;
      u1x = tangent1.x / n1;
      u1y = tangent1.y / n1;
      alpha0 = normalizeAngle(chordAngle - Math.atan2(u0y, u0x));
      alpha1 = normalizeAngle(Math.atan2(u1y, u1x) - chordAngle);
      if (Math.abs(alpha0) < 0.025 && Math.abs(alpha1) < 0.025) {
        useStraight = true;
      }
    } else if (hasT0 && tangent0) {
      // 始点接線のみ（通常の連続敷設）
      const n0 = Math.hypot(tangent0.x, tangent0.y);
      u0x = tangent0.x / n0;
      u0y = tangent0.y / n0;
      alpha0 = normalizeAngle(chordAngle - Math.atan2(u0y, u0x));
      if (Math.abs(alpha0) < 0.025) {
        useStraight = true;
      } else {
        const clampedAlpha = Math.max(-Math.PI * 0.78, Math.min(Math.PI * 0.78, alpha0));
        alpha1 = clampedAlpha;
        const endAngle = chordAngle + clampedAlpha;
        u1x = Math.cos(endAngle);
        u1y = Math.sin(endAngle);
      }
    } else if (hasT1 && tangent1) {
      // 終点接線のみ（フリー起点・A/Bから既存チェーン端点へ接続）
      const n1 = Math.hypot(tangent1.x, tangent1.y);
      u1x = tangent1.x / n1;
      u1y = tangent1.y / n1;
      alpha1 = normalizeAngle(Math.atan2(u1y, u1x) - chordAngle);
      if (Math.abs(alpha1) < 0.025) {
        useStraight = true;
      } else {
        const clampedAlpha = Math.max(-Math.PI * 0.78, Math.min(Math.PI * 0.78, alpha1));
        alpha0 = clampedAlpha;
        const startAngle = chordAngle - clampedAlpha;
        u0x = Math.cos(startAngle);
        u0y = Math.sin(startAngle);
      }
    }
  }

  if (useStraight) {
    // 起点接線がある場合は、必ずその接線上にまっすぐ延長する直線に拘束（折れ防止）
    let endX = p1.x;
    let endY = p1.y;
    let ux = chordUx;
    let uy = chordUy;
    let len = chordLen;

    if (forceStraight && hasT0 && tangent0) {
      const n0 = Math.hypot(tangent0.x, tangent0.y);
      ux = tangent0.x / n0;
      uy = tangent0.y / n0;
      const proj = dx * ux + dy * uy;
      len = Math.max(0, proj);
      endX = p0.x + ux * len;
      endY = p0.y + uy * len;
    }

    const step = ALIGNMENT_PARAMS.samplingIntervalM;
    const count = Math.max(2, Math.ceil(len / step));
    const points: Array<{ x: number; y: number; radiusM: number }> = [];
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      points.push({
        x: p0.x + (endX - p0.x) * t,
        y: p0.y + (endY - p0.y) * t,
        radiusM: Infinity,
      });
    }
    return {
      mode: 'straight',
      startTangentX: ux,
      startTangentY: uy,
      endTangentX: ux,
      endTangentY: uy,
      minRadiusM: Infinity,
      arcLengthM: len,
      points,
      isSharpWarning: false,
    };
  }

  // 5次エルミートによる G2 曲率連続（緩和曲線近似）カーブ
  const transitionScale = 1 + ALIGNMENT_PARAMS.clothoidTransitionRatio * 0.25;
  const bendFactor = Math.min(1, (Math.abs(alpha0) + Math.abs(alpha1)) / Math.PI);
  const m = chordLen * transitionScale * (0.95 + 0.25 * bendFactor);
  const v0x = u0x * m;
  const v0y = u0y * m;
  const v1x = u1x * m;
  const v1y = u1y * m;

  const estSteps = Math.max(
    20,
    Math.min(180, Math.ceil((chordLen * 1.45) / Math.max(6, ALIGNMENT_PARAMS.samplingIntervalM * 0.6))),
  );

  const points: Array<{ x: number; y: number; radiusM: number }> = [];
  let minRadiusM = Infinity;
  let arcLengthM = 0;

  for (let i = 0; i <= estSteps; i++) {
    const u = i / estSteps;
    const u2 = u * u;
    const u3 = u2 * u;
    const u4 = u3 * u;
    const u5 = u4 * u;

    const h00 = 1 - 10 * u3 + 15 * u4 - 6 * u5;
    const h10 = u - 6 * u3 + 8 * u4 - 3 * u5;
    const h01 = 10 * u3 - 15 * u4 + 6 * u5;
    const h11 = -4 * u3 + 7 * u4 - 3 * u5;

    const x =
      i === 0 ? p0.x : i === estSteps ? p1.x : h00 * p0.x + h10 * v0x + h01 * p1.x + h11 * v1x;
    const y =
      i === 0 ? p0.y : i === estSteps ? p1.y : h00 * p0.y + h10 * v0y + h01 * p1.y + h11 * v1y;

    const d00 = -30 * u2 + 60 * u3 - 30 * u4;
    const d10 = 1 - 18 * u2 + 32 * u3 - 15 * u4;
    const d01 = -d00;
    const d11 = -12 * u2 + 28 * u3 - 15 * u4;
    const dxu = d00 * p0.x + d10 * v0x + d01 * p1.x + d11 * v1x;
    const dyu = d00 * p0.y + d10 * v0y + d01 * p1.y + d11 * v1y;

    const dd00 = -60 * u + 180 * u2 - 120 * u3;
    const dd10 = -36 * u + 96 * u2 - 60 * u3;
    const dd01 = -dd00;
    const dd11 = -24 * u + 84 * u2 - 60 * u3;
    const ddxu = dd00 * p0.x + dd10 * v0x + dd01 * p1.x + dd11 * v1x;
    const ddyu = dd00 * p0.y + dd10 * v0y + dd01 * p1.y + dd11 * v1y;

    const speedSq = dxu * dxu + dyu * dyu;
    const cross = Math.abs(dxu * ddyu - dyu * ddxu);
    let radiusM = Infinity;
    if (speedSq > 1e-6 && cross > 1e-6) {
      radiusM = Math.pow(speedSq, 1.5) / cross;
      if (radiusM < minRadiusM) minRadiusM = radiusM;
    }

    if (i > 0) {
      const prev = points[i - 1];
      arcLengthM += Math.hypot(x - prev.x, y - prev.y);
    }

    points.push({ x, y, radiusM });
  }

  return {
    mode: 'clothoid',
    startTangentX: u0x,
    startTangentY: u0y,
    endTangentX: u1x,
    endTangentY: u1y,
    minRadiusM,
    arcLengthM,
    points,
    isSharpWarning: Number.isFinite(minRadiusM) && minRadiusM < ALIGNMENT_PARAMS.minRadiusM,
  };
}

/**
 * 既存セグメントの点列・接線ベクトルを逆向き（終点→始点）に反転する。
 */
export function reverseDraftGeometry(geom: DraftSegmentGeometry): DraftSegmentGeometry {
  return {
    ...geom,
    startTangentX: -geom.endTangentX,
    startTangentY: -geom.endTangentY,
    endTangentX: -geom.startTangentX,
    endTangentY: -geom.startTangentY,
    points: [...geom.points].reverse(),
  };
}
