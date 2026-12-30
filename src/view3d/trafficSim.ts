import * as THREE from 'three';
import { LANE_SPECS, VEHICLE_SPECS, VIEW3D_PARAMS } from '../config/parameters';
import type {
  AlignmentResult,
  GeologyType,
  LaneSpecId,
  SegmentConfig,
  StageDefinition,
  StructureType,
  VehicleType,
} from '../core/types';

export type DriveDirection = 'forward' | 'reverse';

export type TrafficLaneId = 'main' | 'climbing' | 'passing';

export interface DrivePoint {
  stationM: number;
  x: number;
  y: number;
  elevationM: number;
  tangentX: number;
  tangentY: number;
  gradePct: number;
  radiusM: number;
  targetSpeedKmh: number;
  speedKmh: number;
  lateralG: number;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  geology: GeologyType;
  /** 走行レーン識別子（同一レーンの前走車追従・別レーンの追い越し判定に使用） */
  laneId: TrafficLaneId;
  /** 左側通行での道路中心線からの左側オフセット (m) */
  laneOffsetM: number;
}

export interface DriveProfile {
  vehicleType: VehicleType;
  direction: DriveDirection;
  totalLengthM: number;
  estimatedTimeSec: number;
  points: DrivePoint[];
}

export interface SampledDriveState {
  distanceM: number;
  x: number;
  y: number;
  elevationM: number;
  tangentX: number;
  tangentY: number;
  gradePct: number;
  speedKmh: number;
  lateralG: number;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  geology: GeologyType;
  laneId: TrafficLaneId;
  laneOffsetM: number;
}

export interface TrafficCarState {
  id: string;
  vehicleType: VehicleType;
  direction: DriveDirection;
  profile: DriveProfile;
  distanceM: number;
  currentSpeedKmh: number;
  isFollowing: boolean;
  isPlayer?: boolean;
}

const GRAVITY = 9.80665;

/**
 * 車線規格・車種・上り区間かどうかに応じて走行レーンと道路中心線からの左側オフセット (m) を決定する。
 * 中型・大型車は登坂車線がある上り区間で左端の登坂車線を優先使用する。
 */
export function resolveLanePlacement(
  laneSpec: LaneSpecId,
  vehicleType: VehicleType,
  isUphillForVehicle: boolean,
  structureType?: StructureType,
): { laneId: TrafficLaneId; laneOffsetM: number } {
  const width = LANE_SPECS[laneSpec].widthM;
  const isHeavy = vehicleType === 'medium' || vehicleType === 'large';
  const isTwinTunnel = structureType === 'tunnel';

  switch (laneSpec) {
    case 'one_half_lane':
      return { laneId: 'main', laneOffsetM: width * 0.22 };
    case 'two_lane':
    case 'exp_two_lane':
      return { laneId: 'main', laneOffsetM: width * 0.25 };
    case 'three_lane_climbing':
    case 'exp_three_lane_climbing': {
      const median = laneSpec === 'exp_three_lane_climbing' ? 1.6 : 0;
      const laneW = width / 3;
      if (isUphillForVehicle) {
        // 上り側が 2 車線：中型・大型は左端の登坂車線、普通車は中央線寄りの本線
        return isHeavy
          ? { laneId: 'climbing', laneOffsetM: median + laneW * 1.5 }
          : { laneId: 'main', laneOffsetM: median + laneW * 0.5 };
      }
      // 下り側は 1 車線
      return { laneId: 'main', laneOffsetM: median + laneW * 0.5 };
    }
    case 'four_lane':
    case 'exp_four_lane': {
      if (isTwinTunnel) {
        // 双設トンネル（中心 8.0m・半幅 3.6m・2車線）
        return isHeavy
          ? { laneId: 'main', laneOffsetM: 9.8 }
          : { laneId: 'passing', laneOffsetM: 6.2 };
      }
      const median = laneSpec === 'exp_four_lane' ? 1.6 : 0;
      const laneW = width / 4;
      return isHeavy
        ? { laneId: 'main', laneOffsetM: median + laneW * 1.5 }
        : { laneId: 'passing', laneOffsetM: median + laneW * 0.5 };
    }
    case 'oneway_two_lane':
    case 'exp_oneway_two_lane': {
      const laneW = width / 2;
      return isHeavy
        ? { laneId: 'main', laneOffsetM: laneW * 0.5 }
        : { laneId: 'passing', laneOffsetM: -laneW * 0.5 };
    }
    case 'oneway_three_lane_climbing':
    case 'exp_oneway_three_lane_climbing': {
      const laneW = width / 3;
      return isHeavy
        ? { laneId: 'climbing', laneOffsetM: laneW }
        : { laneId: 'passing', laneOffsetM: -laneW };
    }
    case 'exp_five_lane_climbing': {
      if (isTwinTunnel) {
        if (isUphillForVehicle) {
          // 上り3車線チューブ（中心 9.0m・半幅 5.25m）
          return isHeavy
            ? { laneId: 'climbing', laneOffsetM: 12.5 }
            : { laneId: 'passing', laneOffsetM: 5.5 };
        }
        // 下り2車線チューブ（中心 7.5m・半幅 3.6m）
        return isHeavy
          ? { laneId: 'main', laneOffsetM: 9.3 }
          : { laneId: 'passing', laneOffsetM: 5.7 };
      }
      const median = 1.6;
      const laneW = width / 5;
      if (isUphillForVehicle) {
        // 上り側が 3 車線：中型・大型は最左端の登坂車線、普通車は右側本線
        return isHeavy
          ? { laneId: 'climbing', laneOffsetM: median + laneW * 2.5 }
          : { laneId: 'passing', laneOffsetM: median + laneW * 0.5 };
      }
      // 下り側は 2 車線
      return isHeavy
        ? { laneId: 'main', laneOffsetM: median + laneW * 1.5 }
        : { laneId: 'passing', laneOffsetM: median + laneW * 0.5 };
    }
  }
}

/**
 * 指定測点での目標上限速度 (km/h) を速度規制・車種上限・カーブ半径・勾配から算出する。
 */
export function computeTargetSpeedKmh(
  vehicleType: VehicleType,
  laneSpec: LaneSpecId,
  radiusM: number,
  gradePct: number,
  _stationM: number,
  segmentDesignSpeedKmh?: number,
): { speedKmh: number } {
  const vSpec = VEHICLE_SPECS[vehicleType];
  const lSpec = LANE_SPECS[laneSpec];

  // 道路の速度規制・設定設計速度と車種別上限の低い方を厳密に上限とする
  const roadSpeedLimit =
    segmentDesignSpeedKmh !== undefined && segmentDesignSpeedKmh > 0
      ? Math.min(lSpec.designSpeedKmh, segmentDesignSpeedKmh)
      : lSpec.designSpeedKmh;
  let speed = Math.min(vSpec.baseSpeedKmh, roadSpeedLimit);

  // 曲線半径による横加速度制限: v = sqrt(a_lat * R)
  if (Number.isFinite(radiusM) && radiusM > 0 && radiusM < 10000) {
    const curveSpeedKmh = Math.sqrt(vSpec.maxComfortLatAccel * radiusM) * 3.6;
    speed = Math.min(speed, curveSpeedKmh);
  }

  // 縦断勾配による減速（上り勾配のみ適用。下り勾配では勾配速度上限をかけない）
  if (gradePct > 0) {
    const climbingBonus =
      lSpec.hasClimbingLane &&
      lSpec.climbingLaneGradeThresholdPct !== null &&
      gradePct > lSpec.climbingLaneGradeThresholdPct
        ? vehicleType === 'large'
          ? 0.9
          : 0.55
        : 1.0;

    const normalPart = Math.min(gradePct, vSpec.steepGradeThresholdPct);
    const steepPart = Math.max(0, gradePct - vSpec.steepGradeThresholdPct);
    const penalty =
      (normalPart * vSpec.uphillPenaltyPerPct + steepPart * vSpec.steepUphillPenaltyPerPct) *
      climbingBonus;
    speed *= Math.max(0.25, 1 - penalty);
  }

  return {
    speedKmh: Math.max(vSpec.minSpeedKmh, speed),
  };
}

/**
 * ルートのセグメント構成から許可される走行方向を返す。
 * 一方通行区間を含む場合は許可された単方向のみ返す（逆走防止）。
 */
export function getAllowedDirections(segments: SegmentConfig[]): DriveDirection[] {
  let hasForwardOnly = false;
  let hasReverseOnly = false;
  for (const seg of segments) {
    if (!LANE_SPECS[seg.laneSpec].isOneWay) continue;
    if (seg.oneWayReversed) {
      hasReverseOnly = true;
    } else {
      hasForwardOnly = true;
    }
  }
  if (hasForwardOnly && !hasReverseOnly) return ['forward'];
  if (hasReverseOnly && !hasForwardOnly) return ['reverse'];
  if (hasForwardOnly && hasReverseOnly) return ['forward'];
  return ['forward', 'reverse'];
}

/**
 * 測点列と区間設定から、加減速（物理制限）を反映した滑らかな走行プロファイルを生成する。
 */
export function buildDriveProfile(
  alignment: AlignmentResult,
  segments: SegmentConfig[],
  vehicleType: VehicleType,
  direction: DriveDirection = 'forward',
): DriveProfile {
  const rawSamples = alignment.samples;
  if (rawSamples.length < 2) {
    return {
      vehicleType,
      direction,
      totalLengthM: 0,
      estimatedTimeSec: 0,
      points: [],
    };
  }

  // 各セグメントの順方向 (A->B) が上りかどうかを事前計算（道路メッシュの登坂車線側と一致させる）
  const segUphillForward = new Map<number, boolean>();
  const segElevBounds = new Map<number, { first: number; last: number }>();
  for (const s of rawSamples) {
    const cur = segElevBounds.get(s.segmentIndex);
    if (!cur) {
      segElevBounds.set(s.segmentIndex, {
        first: s.designElevationM,
        last: s.designElevationM,
      });
    } else {
      cur.last = s.designElevationM;
    }
  }
  for (const [idx, b] of segElevBounds.entries()) {
    segUphillForward.set(idx, b.last >= b.first);
  }

  const totalLengthM = alignment.totalLengthM;
  const ordered = direction === 'forward' ? rawSamples : [...rawSamples].reverse();
  const points: DrivePoint[] = [];

  // 各セグメントの走行順での開始・終了測点・基準 laneOffsetM・構造種別を事前計算（道幅テーパーと同期させる）
  const segStationBounds = new Map<
    number,
    { startM: number; endM: number; laneOffsetM: number; laneSpec: LaneSpecId; structureType: StructureType }
  >();
  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i];
    const stM = direction === 'forward' ? s.stationM : totalLengthM - s.stationM;
    const seg = segments[s.segmentIndex] ?? segments[segments.length - 1];
    const laneSpec: LaneSpecId = seg?.laneSpec ?? 'two_lane';
    const structureType: StructureType = seg?.structureType ?? 'earthwork';
    const fwdUp = segUphillForward.get(s.segmentIndex) ?? true;
    const isUphillForVehicle = direction === 'forward' ? fwdUp : !fwdUp;
    const baseOffset = resolveLanePlacement(
      laneSpec,
      vehicleType,
      isUphillForVehicle,
      structureType,
    ).laneOffsetM;

    const cur = segStationBounds.get(s.segmentIndex);
    if (!cur) {
      segStationBounds.set(s.segmentIndex, {
        startM: stM,
        endM: stM,
        laneOffsetM: baseOffset,
        laneSpec,
        structureType,
      });
    } else {
      cur.endM = stM;
    }
  }

  const isTwinTunnelSeg = (b?: { laneSpec: LaneSpecId; structureType: StructureType }) =>
    Boolean(
      b &&
        b.structureType === 'tunnel' &&
        (b.laneSpec === 'four_lane' ||
          b.laneSpec === 'exp_four_lane' ||
          b.laneSpec === 'exp_five_lane_climbing'),
    );

  const smoothstep = (t: number): number => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i];
    const prev = ordered[Math.max(0, i - 1)];
    const next = ordered[Math.min(ordered.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;

    const stationM = direction === 'forward' ? s.stationM : totalLengthM - s.stationM;
    const gradePct = direction === 'forward' ? s.gradePct : -s.gradePct;
    const seg = segments[s.segmentIndex] ?? segments[segments.length - 1];
    const laneSpec: LaneSpecId = seg?.laneSpec ?? 'two_lane';
    const structureType: StructureType = seg?.structureType ?? 'earthwork';

    const fwdUp = segUphillForward.get(s.segmentIndex) ?? true;
    const isUphillForVehicle = direction === 'forward' ? fwdUp : !fwdUp;
    const placement = resolveLanePlacement(
      laneSpec,
      vehicleType,
      isUphillForVehicle,
      structureType,
    );

    // 道幅変化テーパー（taperLen = min(42m, segLen*0.28)）と完全同期してシームレスに車線移動
    // 双設トンネルの坑口では非トンネル側 35m の間で 100% 遷移させ、中壁へのめり込みを防止
    let laneOffsetM = placement.laneOffsetM;
    const bounds = segStationBounds.get(s.segmentIndex);
    if (bounds) {
      const segLen = Math.max(1, bounds.endM - bounds.startM);
      const dFromStart = stationM - bounds.startM;
      const dFromEnd = bounds.endM - stationM;

      const prevSegIdx = direction === 'forward' ? s.segmentIndex - 1 : s.segmentIndex + 1;
      const nextSegIdx = direction === 'forward' ? s.segmentIndex + 1 : s.segmentIndex - 1;
      const prevBounds = segStationBounds.get(prevSegIdx);
      const nextBounds = segStationBounds.get(nextSegIdx);
      const curIsTwin = isTwinTunnelSeg(bounds);
      const prevIsTwin = isTwinTunnelSeg(prevBounds);
      const nextIsTwin = isTwinTunnelSeg(nextBounds);

      if (prevBounds && Math.abs(prevBounds.laneOffsetM - bounds.laneOffsetM) > 0.05) {
        if (prevIsTwin && !curIsTwin && dFromStart < 35) {
          const t = smoothstep(dFromStart / 35);
          laneOffsetM = prevBounds.laneOffsetM + (bounds.laneOffsetM - prevBounds.laneOffsetM) * t;
        } else if (!prevIsTwin && !curIsTwin) {
          const taperLen = Math.min(42, segLen * 0.28);
          if (dFromStart < taperLen) {
            const t = smoothstep(dFromStart / Math.max(1, taperLen));
            const mid = (prevBounds.laneOffsetM + bounds.laneOffsetM) * 0.5;
            laneOffsetM = mid + (bounds.laneOffsetM - mid) * t;
          }
        }
      }
      if (nextBounds && Math.abs(nextBounds.laneOffsetM - bounds.laneOffsetM) > 0.05) {
        if (nextIsTwin && !curIsTwin && dFromEnd < 35) {
          const t = smoothstep(1 - dFromEnd / 35);
          laneOffsetM = bounds.laneOffsetM + (nextBounds.laneOffsetM - bounds.laneOffsetM) * t;
        } else if (!nextIsTwin && !curIsTwin) {
          const taperLen = Math.min(42, segLen * 0.28);
          if (dFromEnd < taperLen) {
            const t = smoothstep(dFromEnd / Math.max(1, taperLen));
            const mid = (nextBounds.laneOffsetM + bounds.laneOffsetM) * 0.5;
            laneOffsetM = mid + (bounds.laneOffsetM - mid) * t;
          }
        }
      }
    }

    const { speedKmh: targetSpeedKmh } = computeTargetSpeedKmh(
      vehicleType,
      laneSpec,
      s.radiusM,
      gradePct,
      stationM,
      seg?.designSpeedKmh,
    );

    points.push({
      stationM,
      x: s.x,
      y: s.y,
      elevationM: s.designElevationM,
      tangentX: dx / len,
      tangentY: dy / len,
      gradePct,
      radiusM: s.radiusM,
      targetSpeedKmh,
      speedKmh: targetSpeedKmh,
      lateralG: 0,
      laneSpec,
      structureType,
      geology: s.geology,
      laneId: placement.laneId,
      laneOffsetM,
    });
  }

  // 前向きパス（加速度制限）
  const maxAccel = VIEW3D_PARAMS.vehicleMaxAccelMps2;
  for (let i = 1; i < points.length; i++) {
    const ds = Math.max(0.1, points[i].stationM - points[i - 1].stationM);
    const vPrev = points[i - 1].speedKmh / 3.6;
    const vMax = Math.sqrt(vPrev * vPrev + 2 * maxAccel * ds) * 3.6;
    points[i].speedKmh = Math.min(points[i].speedKmh, vMax);
  }

  // 後ろ向きパス（コーナー手前のブレーキング）
  const maxDecel = VIEW3D_PARAMS.vehicleMaxDecelMps2;
  for (let i = points.length - 2; i >= 0; i--) {
    const ds = Math.max(0.1, points[i + 1].stationM - points[i].stationM);
    const vNext = points[i + 1].speedKmh / 3.6;
    const vMax = Math.sqrt(vNext * vNext + 2 * maxDecel * ds) * 3.6;
    points[i].speedKmh = Math.min(points[i].speedKmh, vMax);
  }

  // 横Gと総通過時間算出
  let estimatedTimeSec = 0;
  for (let i = 0; i < points.length; i++) {
    const vMps = points[i].speedKmh / 3.6;
    points[i].lateralG =
      Number.isFinite(points[i].radiusM) && points[i].radiusM > 1
        ? (vMps * vMps) / (points[i].radiusM * GRAVITY)
        : 0;
    if (i > 0) {
      const ds = Math.max(0, points[i].stationM - points[i - 1].stationM);
      const avgV = Math.max(1, ((points[i].speedKmh + points[i - 1].speedKmh) * 0.5) / 3.6);
      estimatedTimeSec += ds / avgV;
    }
  }

  return {
    vehicleType,
    direction,
    totalLengthM,
    estimatedTimeSec,
    points,
  };
}

/**
 * 任意距離 distanceM における車両の補間状態を返す。
 */
export function sampleDriveState(profile: DriveProfile, distanceM: number): SampledDriveState | null {
  const pts = profile.points;
  if (pts.length === 0) return null;
  if (pts.length === 1 || distanceM <= pts[0].stationM) {
    const p = pts[0];
    return { distanceM: p.stationM, ...p };
  }
  const last = pts[pts.length - 1];
  if (distanceM >= last.stationM) {
    return { distanceM: last.stationM, ...last };
  }

  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].stationM <= distanceM) lo = mid;
    else hi = mid;
  }

  const a = pts[lo];
  const b = pts[hi];
  const span = Math.max(1e-4, b.stationM - a.stationM);
  const t = (distanceM - a.stationM) / span;

  const tx = a.tangentX + (b.tangentX - a.tangentX) * t;
  const ty = a.tangentY + (b.tangentY - a.tangentY) * t;
  const tLen = Math.hypot(tx, ty) || 1;

  return {
    distanceM,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    elevationM: a.elevationM + (b.elevationM - a.elevationM) * t,
    tangentX: tx / tLen,
    tangentY: ty / tLen,
    gradePct: a.gradePct + (b.gradePct - a.gradePct) * t,
    speedKmh: a.speedKmh + (b.speedKmh - a.speedKmh) * t,
    lateralG: a.lateralG + (b.lateralG - a.lateralG) * t,
    laneSpec: t < 0.5 ? a.laneSpec : b.laneSpec,
    structureType: t < 0.5 ? a.structureType : b.structureType,
    geology: t < 0.5 ? a.geology : b.geology,
    laneId: t < 0.5 ? a.laneId : b.laneId,
    laneOffsetM: a.laneOffsetM + (b.laneOffsetM - a.laneOffsetM) * t,
  };
}

/**
 * ステージの交通需要・必須車種に応じて 3D 走行車両の台数と車種構成を決定する。
 * allowedDirections が単方向（一方通行）の場合はその方向のみ生成する。
 */
export function buildTrafficRoster(
  stage: Pick<StageDefinition, 'demandVehPerHour' | 'requiredVehicles'>,
  allowedDirections: DriveDirection[] = ['forward', 'reverse'],
): Array<{ vehicleType: VehicleType; direction: DriveDirection }> {
  const dirs: DriveDirection[] =
    allowedDirections.length > 0 ? allowedDirections : ['forward', 'reverse'];
  const count = Math.max(6, Math.min(20, Math.round(stage.demandVehPerHour / 100) + 4));
  const hasLarge = stage.requiredVehicles.includes('large');
  const hasMedium = stage.requiredVehicles.includes('medium');

  // ステージの通行要件に含まれる車種のみを 3D 交通流に出現させる
  const pool: VehicleType[] =
    hasLarge && hasMedium
      ? ['standard', 'standard', 'medium', 'large', 'standard', 'large']
      : hasLarge
        ? ['standard', 'standard', 'large', 'standard', 'large']
        : hasMedium
          ? ['standard', 'standard', 'medium', 'standard', 'medium']
          : ['standard'];

  const roster: Array<{ vehicleType: VehicleType; direction: DriveDirection }> = [];
  for (let i = 0; i < count; i++) {
    roster.push({
      vehicleType: pool[i % pool.length],
      direction: dirs[i % dirs.length],
    });
  }
  return roster;
}

/**
 * 全車両を dt 秒進め、同一方向・同一レーンの前走車に詰まった場合は安全車間を保って追従させる。
 * 別レーン（登坂車線 vs 本線、走行車線 vs 追い越し車線）にいる車両は追い越し可能。
 */
export function stepTrafficCars(cars: TrafficCarState[], dtSec: number): void {
  if (dtSec <= 0 || cars.length === 0) return;

  // まず全車の現在測点状態をサンプリング
  const states = cars.map((car) => sampleDriveState(car.profile, car.distanceM));

  const nextSpeeds = new Array<number>(cars.length);
  const followingFlags = new Array<boolean>(cars.length).fill(false);

  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const st = states[i];
    if (!st || car.profile.totalLengthM <= 1) {
      nextSpeeds[i] = car.currentSpeedKmh;
      continue;
    }

    const totalLen = car.profile.totalLengthM;
    let desiredKmh = st.speedKmh;
    const lenSelf = VIEW3D_PARAMS.vehicleLengthM[car.vehicleType];
    const curMps = car.currentSpeedKmh / 3.6;

    // 同一方向・同一レーンの最寄り前走車を探す
    let nearestGap = Infinity;
    let nearestAheadIdx = -1;

    for (let j = 0; j < cars.length; j++) {
      if (i === j) continue;
      const other = cars[j];
      if (other.direction !== car.direction) continue;
      const otherSt = states[j];
      if (!otherSt) continue;

      // 異なるレーン（例：大型が登坂車線、普通車が本線）なら追い越し可能
      if (otherSt.laneId !== st.laneId) continue;

      let gap = other.distanceM - car.distanceM;
      if (gap <= 0) gap += totalLen;
      if (gap < nearestGap) {
        nearestGap = gap;
        nearestAheadIdx = j;
      }
    }

    if (nearestAheadIdx >= 0) {
      const ahead = cars[nearestAheadIdx];
      const lenAhead = VIEW3D_PARAMS.vehicleLengthM[ahead.vehicleType];
      const bodyHalfSum = (lenSelf + lenAhead) * 0.5;
      const bumperGap = Math.max(0, nearestGap - bodyHalfSum);
      const safeGap = VIEW3D_PARAMS.minStandstillGapM + curMps * VIEW3D_PARAMS.minHeadwaySec;

      if (bumperGap < safeGap * 2.4 && desiredKmh > ahead.currentSpeedKmh) {
        if (bumperGap <= safeGap) {
          const factor = Math.max(0.2, bumperGap / Math.max(1, safeGap));
          desiredKmh = Math.min(desiredKmh, ahead.currentSpeedKmh * factor);
          followingFlags[i] = true;
        } else {
          const blend = (bumperGap - safeGap) / (safeGap * 1.4);
          desiredKmh = ahead.currentSpeedKmh + (desiredKmh - ahead.currentSpeedKmh) * blend;
          if (desiredKmh < st.speedKmh - 1.5) {
            followingFlags[i] = true;
          }
        }
      }
    }

    // 加速度・減速度制限を適用して滑らかに速度更新
    const curKmh = car.currentSpeedKmh;
    if (desiredKmh > curKmh) {
      const maxUp = VIEW3D_PARAMS.vehicleMaxAccelMps2 * 3.6 * dtSec;
      nextSpeeds[i] = Math.min(desiredKmh, curKmh + maxUp);
    } else {
      const maxDown = VIEW3D_PARAMS.vehicleMaxDecelMps2 * 3.6 * dtSec;
      nextSpeeds[i] = Math.max(desiredKmh, curKmh - maxDown);
    }
  }

  // 距離と速度を一括反映
  const prevDist = cars.map((c) => c.distanceM);
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    if (car.profile.totalLengthM <= 1) continue;
    car.currentSpeedKmh = Math.max(4, nextSpeeds[i]);
    car.isFollowing = followingFlags[i];
    car.distanceM += (car.currentSpeedKmh / 3.6) * dtSec;
    if (car.distanceM >= car.profile.totalLengthM) {
      car.distanceM -= car.profile.totalLengthM;
    }
  }

  // 最終衝突ガード：同一方向・同一レーンの前走車を追い抜いたりめり込んだりしないよう距離をクランプ
  const minClearanceM = 1.5;
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const st = states[i];
    if (!st || car.profile.totalLengthM <= 1) continue;
    const totalLen = car.profile.totalLengthM;
    const lenSelf = VIEW3D_PARAMS.vehicleLengthM[car.vehicleType];

    for (let j = 0; j < cars.length; j++) {
      if (i === j) continue;
      const ahead = cars[j];
      if (ahead.direction !== car.direction) continue;
      const aheadSt = states[j];
      if (!aheadSt || aheadSt.laneId !== st.laneId) continue;

      let prevGap = prevDist[j] - prevDist[i];
      if (prevGap <= 0) prevGap += totalLen;
      // 元々十分後方にいた車だけをチェック（ラップ直前の誤判定防止）
      if (prevGap > totalLen * 0.5) continue;

      const minCenterDist = (lenSelf + VIEW3D_PARAMS.vehicleLengthM[ahead.vehicleType]) * 0.5 + minClearanceM;
      let newGap = ahead.distanceM - car.distanceM;
      if (newGap < -totalLen * 0.5) newGap += totalLen;

      if (newGap < minCenterDist) {
        let clampedDist = ahead.distanceM - minCenterDist;
        while (clampedDist < 0) clampedDist += totalLen;
        while (clampedDist >= totalLen) clampedDist -= totalLen;
        car.distanceM = clampedDist;
        car.currentSpeedKmh = Math.min(car.currentSpeedKmh, ahead.currentSpeedKmh);
        car.isFollowing = true;
      }
    }
  }
}

/**
 * ローポリのデフォルメ車両メッシュ（実車比率幅・+Z を進行方向として構築）
 * 普通車: 幅1.75m×長4.3m / 中型: 幅2.15m×長6.5m / 大型: 幅2.45m×長9.2m
 */
export function createVehicleMesh(
  vehicleType: VehicleType,
  accentColor?: string,
): THREE.Group {
  const group = new THREE.Group();
  const wheelMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.9 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#93c5fd', roughness: 0.25 });
  const headMat = new THREE.MeshBasicMaterial({ color: '#fef08a' });
  const tailMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });

  if (vehicleType === 'standard') {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: accentColor ?? '#ef4444',
      roughness: 0.45,
    });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.72, 4.3), bodyMat);
    lower.position.y = 0.72;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.62, 2.2), glassMat);
    cabin.position.set(0, 1.32, -0.18);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.14, 2.0), bodyMat);
    roof.position.set(0, 1.68, -0.18);
    const frontLight = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 0.1), headMat);
    frontLight.position.set(0, 0.78, 2.16);
    const rearLight = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.22, 0.1), tailMat);
    rearLight.position.set(0, 0.78, -2.16);
    group.add(lower, cabin, roof, frontLight, rearLight);

    for (const wz of [-1.3, 1.3]) {
      const axle = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.56, 0.56), wheelMat);
      axle.position.set(0, 0.28, wz);
      group.add(axle);
    }
  } else if (vehicleType === 'medium') {
    const cabMat = new THREE.MeshStandardMaterial({
      color: accentColor ?? '#2563eb',
      roughness: 0.5,
    });
    const cargoMat = new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.7 });
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.75, 1.85), cabMat);
    cab.position.set(0, 1.32, 2.25);
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.68, 0.12), glassMat);
    windshield.position.set(0, 1.72, 3.18);
    const cargo = new THREE.Mesh(new THREE.BoxGeometry(2.15, 2.15, 4.5), cargoMat);
    cargo.position.set(0, 1.6, -1.0);
    const frontLight = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.25, 0.1), headMat);
    frontLight.position.set(0, 0.82, 3.18);
    const rearLight = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.25, 0.1), tailMat);
    rearLight.position.set(0, 0.82, -3.26);
    group.add(cab, windshield, cargo, frontLight, rearLight);

    for (const wz of [-2.0, 2.0]) {
      const axle = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.65, 0.65), wheelMat);
      axle.position.set(0, 0.34, wz);
      group.add(axle);
    }
  } else {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: accentColor ?? '#f59e0b',
      roughness: 0.5,
    });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.45, 2.45, 9.2), bodyMat);
    hull.position.set(0, 1.75, 0);
    const windowStrip = new THREE.Mesh(new THREE.BoxGeometry(2.48, 0.88, 7.9), glassMat);
    windowStrip.position.set(0, 2.12, 0.35);
    const frontLight = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.28, 0.12), headMat);
    frontLight.position.set(0, 0.9, 4.62);
    const rearLight = new THREE.Mesh(new THREE.BoxGeometry(1.95, 0.28, 0.12), tailMat);
    rearLight.position.set(0, 0.9, -4.62);
    group.add(hull, windowStrip, frontLight, rearLight);

    for (const wz of [-3.0, 3.0]) {
      const axle = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.72, 0.72), wheelMat);
      axle.position.set(0, 0.36, wz);
      group.add(axle);
    }
  }

  return group;
}
