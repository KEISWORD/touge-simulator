import { DESIGN_SPEED_SPECS, LANE_SPECS } from '../config/parameters';
import { sampleTerrain } from './terrain';
import type {
  DesignSpeedId,
  DraftSegmentGeometry,
  LaneSpecId,
  StructureType,
  TerrainGrid,
} from './types';

export interface DraftConstraintCheck {
  /** 設置可能か（違反ゼロ） */
  allowed: boolean;
  /** 違反メッセージ一覧（優先順） */
  reasons: string[];
  /** 仮設区間の始点→終点平均勾配 (%) */
  avgGradePct: number;
  /** 仮設区間内の最大絶対勾配 (%)（判定対象勾配） */
  checkedMaxGradePct: number;
  /** 海上を通過する場合の注意メッセージ */
  seaWarning?: string;
}

/**
 * 仮設道路の敷設可否を、選択中の設計速度・車線規格・構造種別・地形に対してリアルタイム判定する。
 * 道路構造令ベースの基準に反する場合は設置不可（赤警告）とする。
 */
export function checkDraftPlacementConstraints(params: {
  designSpeedId: DesignSpeedId;
  laneSpecId: LaneSpecId;
  structureType: StructureType;
  geometry: DraftSegmentGeometry;
  terrain: TerrainGrid;
  startElevOffsetM: number;
  endElevOffsetM: number;
}): DraftConstraintCheck {
  const {
    designSpeedId,
    laneSpecId,
    geometry,
    terrain,
    startElevOffsetM,
    endElevOffsetM,
  } = params;

  const pts = geometry.points;
  const firstPt = pts[0];
  const lastPt = pts[pts.length - 1];
  const e0 = firstPt ? sampleTerrain(terrain, firstPt.x, firstPt.y).elevationM + startElevOffsetM : 0;
  const e1 = lastPt ? sampleTerrain(terrain, lastPt.x, lastPt.y).elevationM + endElevOffsetM : 0;
  const avgGradePct =
    geometry.arcLengthM > 1 ? ((e1 - e0) / geometry.arcLengthM) * 100 : 0;

  // 構造種別を事前選択せずに引けるよう、敷設時の勾配判定は常に始点〜終点の平均勾配（一定勾配想定）で行う
  // 途中の地形起伏による局所急勾配や切盛超過は、敷設後に警告に従って橋梁・トンネル・再設計で修正する
  const checkedMaxGradePct = Math.abs(avgGradePct);

  const hasSea = pts.some((pt) => Boolean(sampleTerrain(terrain, pt.x, pt.y).isSea));
  const seaWarning = hasSea
    ? '海上を通過しています（敷設後に橋梁または海底トンネルへ変更してください）'
    : undefined;

  const speedSpec = DESIGN_SPEED_SPECS[designSpeedId];
  if (speedSpec.speedKmh === null) {
    return {
      allowed: true,
      reasons: [],
      avgGradePct,
      checkedMaxGradePct,
      ...(seaWarning ? { seaWarning } : {}),
    };
  }

  const laneSpec = LANE_SPECS[laneSpecId];
  const reasons: string[] = [];

  // 1. 車線規格チェック
  if (laneSpec.designSpeedKmh < speedSpec.speedKmh) {
    reasons.push(`車線規格が低すぎます！（必要: ${speedSpec.minLaneLabel}）`);
  }

  // 2. 最小曲線半径チェック
  if (
    speedSpec.minRadiusM !== null &&
    Number.isFinite(geometry.minRadiusM) &&
    geometry.minRadiusM < speedSpec.minRadiusM
  ) {
    reasons.push(
      `カーブがきつすぎます！（R${Math.round(geometry.minRadiusM)}m / 最小R${speedSpec.minRadiusM}m）`,
    );
  }

  // 3. 最大縦断勾配チェック
  if (
    speedSpec.maxGradePct !== null &&
    checkedMaxGradePct > speedSpec.maxGradePct + 0.05
  ) {
    reasons.push(
      `勾配がきつすぎます！（${checkedMaxGradePct.toFixed(1)}% / 上限${speedSpec.maxGradePct}%）`,
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    avgGradePct,
    checkedMaxGradePct,
    ...(seaWarning ? { seaWarning } : {}),
  };
}
