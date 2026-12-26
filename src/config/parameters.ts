import type {
  DesignSpeedId,
  GeologyType,
  LaneSpecId,
  Rank,
  StructureType,
  VehicleType,
} from '../core/types';

/**
 * 峠越えシミュレーション 全調整用パラメータ
 * 日本の道路構造令（昭和45年政令第320号）・道路土工指針に基づく基準値を集約する。
 */

export const ALIGNMENT_PARAMS = {
  /** 測点サンプリング間隔 (m) */
  samplingIntervalM: 15,
  /** 曲線半径 R の許容最小値 (m) */
  minRadiusM: 15,
  /** 曲線半径 R の許容最大値 (m) */
  maxRadiusM: 800,
  /** 新規 IP の既定曲線半径 (m) */
  defaultRadiusM: 80,
  /** 計画標高オフセットの最小値 (m)（実在高山・雁坂峠等の長大トンネル貫通に対応） */
  minElevationOffsetM: -600,
  /** 計画標高オフセットの最大値 (m) */
  maxElevationOffsetM: 120,
  /** 隣接カーブ接線長干渉クランプの安全率 */
  tangentClampMargin: 0.99,
  /** これ以下の偏角 (rad) は直線扱い */
  straightAngleEpsilonRad: 1e-3,
  /** 勾配計算時の最小水平距離 (m) */
  minGradeDeltaM: 1.0,
  /** 緩和曲線（クロソイド近似）の両端遷移割合 */
  clothoidTransitionRatio: 0.25,
  /** 縦断曲線（緩和勾配）の片側長さ (m)（境界前後 ±35m、区間長の35%上限） */
  verticalCurveHalfLengthM: 35,
  /** 地形追従時の最小縦断曲線半径 (m)（道路構造令の縦断曲線ルールに基づき急な折れ角を緩和） */
  terrainMinVerticalCurveRadiusM: 450,
  /** 端点・区間境界スナップ半径 (px) */
  snapRadiusPx: 9,
} as const;

export interface GeologyParam {
  id: GeologyType;
  label: string;
  shortLabel: string;
  color: string;
  overlayColor: string;
  cutCostFactor: number;
  fillCostFactor: number;
  bridgeFoundationFactor: number;
  tunnelCostFactor: number;
  maintenanceFactor: number;
  slopeRiskFactor: number;
}

/**
 * 地質パラメータ（現在は UI 非表示・全倍率 1.0 で影響無効化中。将来の再導入用にデータ構造を保持）
 */
export const GEOLOGY_PARAMS: Record<GeologyType, GeologyParam> = {
  hard_rock: {
    id: 'hard_rock',
    label: '硬岩',
    shortLabel: '硬岩',
    color: '#6b7280',
    overlayColor: 'rgba(100, 116, 139, 0.48)',
    cutCostFactor: 1.0,
    fillCostFactor: 1.0,
    bridgeFoundationFactor: 1.0,
    tunnelCostFactor: 1.0,
    maintenanceFactor: 1.0,
    slopeRiskFactor: 1.0,
  },
  soft_rock: {
    id: 'soft_rock',
    label: '軟岩・堆積岩',
    shortLabel: '軟岩',
    color: '#a3a375',
    overlayColor: 'rgba(180, 175, 110, 0.42)',
    cutCostFactor: 1.0,
    fillCostFactor: 1.0,
    bridgeFoundationFactor: 1.0,
    tunnelCostFactor: 1.0,
    maintenanceFactor: 1.0,
    slopeRiskFactor: 1.0,
  },
  fracture_zone: {
    id: 'fracture_zone',
    label: '破砕帯・断層帯',
    shortLabel: '破砕帯',
    color: '#b91c1c',
    overlayColor: 'rgba(220, 38, 38, 0.52)',
    cutCostFactor: 1.0,
    fillCostFactor: 1.0,
    bridgeFoundationFactor: 1.0,
    tunnelCostFactor: 1.0,
    maintenanceFactor: 1.0,
    slopeRiskFactor: 1.0,
  },
  soft_ground: {
    id: 'soft_ground',
    label: '軟弱地盤・崖錐',
    shortLabel: '軟弱',
    color: '#d97706',
    overlayColor: 'rgba(245, 158, 11, 0.48)',
    cutCostFactor: 1.0,
    fillCostFactor: 1.0,
    bridgeFoundationFactor: 1.0,
    tunnelCostFactor: 1.0,
    maintenanceFactor: 1.0,
    slopeRiskFactor: 1.0,
  },
};

export interface LaneSpecParam {
  id: LaneSpecId;
  label: string;
  shortLabel: string;
  widthM: number;
  designSpeedKmh: number;
  /** 道路構造令（特例値）最小曲線半径 (m) */
  minRadiusM: number;
  /** 道路構造令（特例値）最急縦断勾配 (%) */
  maxGradePct: number;
  baseCapacityVehPerHour: number;
  costWidthMultiplier: number;
  hasClimbingLane: boolean;
  /** 登坂車線が効き始める上り勾配閾値 (%)（道路構造令第21条：一般5%超、高速3%超） */
  climbingLaneGradeThresholdPct: number | null;
  isExpressway: boolean;
  /** 一方通行規格か（別線建設用） */
  isOneWay?: boolean;
}

export const LANE_SPECS: Record<LaneSpecId, LaneSpecParam> = {
  one_half_lane: {
    id: 'one_half_lane',
    label: '1.5車線 (5.5m / 30km/h)',
    shortLabel: '1.5車線',
    widthM: 5.5,
    designSpeedKmh: 30,
    minRadiusM: 50,
    maxGradePct: 10,
    baseCapacityVehPerHour: 650,
    costWidthMultiplier: 1.35,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: false,
  },
  two_lane: {
    id: 'two_lane',
    label: '2車線・一般 (7.5m / 60km/h)',
    shortLabel: '2車線',
    widthM: 7.5,
    designSpeedKmh: 60,
    minRadiusM: 80,
    maxGradePct: 9,
    baseCapacityVehPerHour: 1400,
    costWidthMultiplier: 1.85,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: false,
  },
  three_lane_climbing: {
    id: 'three_lane_climbing',
    label: '3車線・一般 (2+登坂 / 10.5m / 60km/h)',
    shortLabel: '3車線(登坂)',
    widthM: 10.5,
    designSpeedKmh: 60,
    minRadiusM: 120,
    maxGradePct: 8,
    baseCapacityVehPerHour: 1900,
    costWidthMultiplier: 2.45,
    hasClimbingLane: true,
    climbingLaneGradeThresholdPct: 5,
    isExpressway: false,
  },
  four_lane: {
    id: 'four_lane',
    label: '4車線・一般 (17.25m / 60km/h)',
    shortLabel: '4車線',
    widthM: 17.25,
    designSpeedKmh: 60,
    minRadiusM: 120,
    maxGradePct: 8,
    baseCapacityVehPerHour: 3600,
    costWidthMultiplier: 3.6,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: false,
  },
  oneway_two_lane: {
    id: 'oneway_two_lane',
    label: '2車線一方通行・一般 (8.5m / 60km/h)',
    shortLabel: '一方2車線',
    widthM: 8.5,
    designSpeedKmh: 60,
    minRadiusM: 80,
    maxGradePct: 9,
    baseCapacityVehPerHour: 2000,
    costWidthMultiplier: 1.95,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: false,
    isOneWay: true,
  },
  oneway_three_lane_climbing: {
    id: 'oneway_three_lane_climbing',
    label: '3車線一方通行・一般 (登坂付 / 11.5m / 60km/h)',
    shortLabel: '一方3車線',
    widthM: 11.5,
    designSpeedKmh: 60,
    minRadiusM: 120,
    maxGradePct: 8,
    baseCapacityVehPerHour: 2600,
    costWidthMultiplier: 2.55,
    hasClimbingLane: true,
    climbingLaneGradeThresholdPct: 5,
    isExpressway: false,
    isOneWay: true,
  },
  exp_two_lane: {
    id: 'exp_two_lane',
    label: '2車線・高速 (10.5m / 80km/h)',
    shortLabel: '高速2車線',
    widthM: 10.5,
    designSpeedKmh: 80,
    minRadiusM: 230,
    maxGradePct: 7,
    baseCapacityVehPerHour: 1800,
    costWidthMultiplier: 2.85,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: true,
  },
  exp_three_lane_climbing: {
    id: 'exp_three_lane_climbing',
    label: '3車線・高速 (登坂付 / 13.5m / 80km/h)',
    shortLabel: '高速3車線',
    widthM: 13.5,
    designSpeedKmh: 80,
    minRadiusM: 230,
    maxGradePct: 7,
    baseCapacityVehPerHour: 2400,
    costWidthMultiplier: 3.45,
    hasClimbingLane: true,
    climbingLaneGradeThresholdPct: 3,
    isExpressway: true,
  },
  exp_four_lane: {
    id: 'exp_four_lane',
    label: '4車線・高速 (20.5m / 100km/h)',
    shortLabel: '高速4車線',
    widthM: 20.5,
    designSpeedKmh: 100,
    minRadiusM: 380,
    maxGradePct: 6,
    baseCapacityVehPerHour: 5200,
    costWidthMultiplier: 4.9,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: true,
  },
  exp_five_lane_climbing: {
    id: 'exp_five_lane_climbing',
    label: '5車線・高速 (登坂付 / 23.5m / 100km/h)',
    shortLabel: '高速5車線',
    widthM: 23.5,
    designSpeedKmh: 100,
    minRadiusM: 380,
    maxGradePct: 6,
    baseCapacityVehPerHour: 6200,
    costWidthMultiplier: 5.5,
    hasClimbingLane: true,
    climbingLaneGradeThresholdPct: 3,
    isExpressway: true,
  },
  exp_oneway_two_lane: {
    id: 'exp_oneway_two_lane',
    label: '2車線一方通行・高速 (10.0m / 100km/h)',
    shortLabel: '高速一方2車線',
    widthM: 10.0,
    designSpeedKmh: 100,
    minRadiusM: 380,
    maxGradePct: 6,
    baseCapacityVehPerHour: 2800,
    costWidthMultiplier: 2.75,
    hasClimbingLane: false,
    climbingLaneGradeThresholdPct: null,
    isExpressway: true,
    isOneWay: true,
  },
  exp_oneway_three_lane_climbing: {
    id: 'exp_oneway_three_lane_climbing',
    label: '3車線一方通行・高速 (登坂付 / 13.0m / 100km/h)',
    shortLabel: '高速一方3車線',
    widthM: 13.0,
    designSpeedKmh: 100,
    minRadiusM: 380,
    maxGradePct: 6,
    baseCapacityVehPerHour: 3500,
    costWidthMultiplier: 3.35,
    hasClimbingLane: true,
    climbingLaneGradeThresholdPct: 3,
    isExpressway: true,
    isOneWay: true,
  },
};

export const STRUCTURE_PARAMS = {
  labels: {
    earthwork: '土工（切盛）',
    bridge: '橋梁',
    tunnel: 'トンネル',
  } as Record<StructureType, string>,
  colors: {
    earthwork: '#2563eb',
    bridge: '#0d9488',
    tunnel: '#334155',
  } as Record<StructureType, string>,
  /** 土工の舗装・基礎延長単価 (百万円/m) */
  earthworkBaseCostPerM: 0.14,
  /** 切土単価 (百万円/m3) */
  cutUnitCostPerM3: 0.00085,
  /** 盛土単価 (百万円/m3) */
  fillUnitCostPerM3: 0.00065,
  /** 標準法面勾配 (水平:垂直) */
  slopeRatio: 1.2,
  /** 急斜面リスク判定閾値 (度) */
  steepSlopeThresholdDeg: 28,
  /** 急斜面1度あたりの追加リスク係数 (土工) */
  earthworkSlopeRiskPerDeg: 0.045,
  /** 橋梁の基本延長単価 (百万円/m) */
  bridgeBaseCostPerM: 1.25,
  /** 橋脚高 1m あたりの追加係数 (百万円/m/m_height) */
  bridgePierCostPerMHeight: 0.032,
  /** トンネルの基本延長単価 (百万円/m) */
  tunnelBaseCostPerM: 1.95,
  /** トンネル坑口設備費 (両坑口計・百万円) */
  tunnelPortalFixedCostM: 180,
  /** 長大トンネル判定閾値 (m) */
  tunnelLongThresholdM: 500,
  /** 長大トンネル超過部分の換気・防災費加算倍率 */
  tunnelLongExtraFactor: 0.35,
  /** 高盛土・要安定計算開始高さ (m)（道路土工指針） */
  warnEarthworkFillM: 10,
  /** 長大のり面・要対策開始深さ (m)（道路土工指針） */
  warnEarthworkCutM: 15,
  /** 高盛土/長大のり面の超過 1m あたりの対策費割増率 */
  excessEarthworkSurchargePerM: 0.03,
  /** 土工の最大許容盛土高さ (m)（超過で建設不可エラー） */
  maxEarthworkFillM: 20,
  /** 土工の最大許容切通し深さ (m)（超過で建設不可エラー） */
  maxEarthworkCutM: 25,
  /** 構造整合チェック: 橋梁が地表より大きく低い場合の警告閾値 (m) */
  bridgeBelowGroundWarnM: -4,
  /** 構造整合チェック: トンネルが地表より高い場合の警告閾値 (m) */
  tunnelAboveGroundWarnM: 4,
  /** 構造整合チェック: 土工で過大な切土/盛土になる警告閾値 (m) */
  earthworkExcessHeightWarnM: 15,
  /** 各構造の年間維持管理費率 (初期建設費比) */
  annualMaintenanceRate: {
    earthwork: 0.018,
    bridge: 0.016,
    tunnel: 0.015,
  } as Record<StructureType, number>,
  /** 急斜面崩壊リスクが年間維持管理費に乗る割合 */
  slopeRiskMaintenanceMultiplier: 0.035,
  /** 一定勾配再設計時：橋梁許可で自動橋梁化する盛土高閾値 (m)（±5m以内は土工） */
  autoBridgeFillThresholdM: 5,
  /** 一定勾配再設計時：トンネル許可で自動トンネル化する切土深閾値 (m)（アーチ+坑口面壁が山肌から突き出ない最小土被り基準） */
  autoTunnelCutThresholdM: 11,
  /** 自動構造分割時の最小サブ区間長 (m)（細切れ防止） */
  autoSplitMinLengthM: 25,
} as const;

export interface VehicleSpecParam {
  id: VehicleType;
  label: string;
  shortLabel: string;
  minWidthM: number;
  minRadiusM: number;
  maxGradePct: number;
  baseSpeedKmh: number;
  /** 急カーブ時の横加速度目安 (m/s2) */
  maxComfortLatAccel: number;
  /** 通常の上り勾配1%あたりの速度低下係数 */
  uphillPenaltyPerPct: number;
  /** 強い減速が始まる上り勾配閾値 (%) */
  steepGradeThresholdPct: number;
  /** 閾値超過分 1% あたりの強い速度低下係数 */
  steepUphillPenaltyPerPct: number;
  /** 下り急勾配時の安全速度低下係数 (閾値超過分) */
  downhillSafeGradePct: number;
  downhillPenaltyPerPct: number;
  /** 最低速度 (km/h) */
  minSpeedKmh: number;
}

export const VEHICLE_SPECS: Record<VehicleType, VehicleSpecParam> = {
  standard: {
    id: 'standard',
    label: '普通車',
    shortLabel: '普通',
    minWidthM: 4.0,
    minRadiusM: 15,
    maxGradePct: 20,
    baseSpeedKmh: 100,
    maxComfortLatAccel: 4.2,
    uphillPenaltyPerPct: 0.008,
    steepGradeThresholdPct: 10,
    steepUphillPenaltyPerPct: 0.068,
    downhillSafeGradePct: 8,
    downhillPenaltyPerPct: 0.035,
    minSpeedKmh: 12,
  },
  medium: {
    id: 'medium',
    label: '中型トラック',
    shortLabel: '中型',
    minWidthM: 5.0,
    minRadiusM: 30,
    maxGradePct: 14,
    baseSpeedKmh: 85,
    maxComfortLatAccel: 3.1,
    uphillPenaltyPerPct: 0.022,
    steepGradeThresholdPct: 7,
    steepUphillPenaltyPerPct: 0.052,
    downhillSafeGradePct: 6,
    downhillPenaltyPerPct: 0.05,
    minSpeedKmh: 10,
  },
  large: {
    id: 'large',
    label: '大型トラック・バス',
    shortLabel: '大型',
    minWidthM: 6.0,
    minRadiusM: 45,
    maxGradePct: 10,
    baseSpeedKmh: 80,
    maxComfortLatAccel: 2.5,
    uphillPenaltyPerPct: 0.032,
    steepGradeThresholdPct: 6,
    steepUphillPenaltyPerPct: 0.062,
    downhillSafeGradePct: 5,
    downhillPenaltyPerPct: 0.065,
    minSpeedKmh: 10,
  },
};

export const VEHICLE_ORDER: VehicleType[] = ['standard', 'medium', 'large'];

export const EVALUATION_PARAMS = {
  /** B/C 評価期間 (年) */
  evaluationYears: 30,
  /** 30年評価の割引現在価値換算係数（社会的割引率4%/年相当・簡易モデル） */
  presentValueYears: 17.3,
  /** 時間価値 (円/分・台) */
  timeValueYenPerVehMin: 56,
  /** 輸送・地域経済便益の係数 (時間短縮便益に対する比率) */
  economicBenefitRatio: 0.55,
  /** 目標通過時間を上回る過剰な速度短縮分の便益評価重み（過剰規格での便益頭打ち） */
  excessSpeedSavingWeight: 0.25,
  /** ランク判定閾値 (B/C) */
  rankThresholds: [
    { rank: 'S' as Rank, minBC: 2.0 },
    { rank: 'A' as Rank, minBC: 1.5 },
    { rank: 'B' as Rank, minBC: 1.2 },
    { rank: 'C' as Rank, minBC: 1.0 },
  ],
  /** 必須要件は満たすが B/C < 1.0 の場合の表示ランク */
  belowOneRank: 'C' as Rank,
} as const;

export interface DesignSpeedParam {
  id: DesignSpeedId;
  label: string;
  shortLabel: string;
  /** 設計速度 (km/h)、フリーは null */
  speedKmh: number | null;
  /** 道路構造令（特例値）最小曲線半径 (m)、フリーは null */
  minRadiusM: number | null;
  /** 道路構造令（特例値）最大縦断勾配 (%)、フリーは null */
  maxGradePct: number | null;
  /** 必要な最低車線規格の表示名 */
  minLaneLabel: string;
}

/**
 * 道路構造令（第1種〜第3種・山岳部特例値）に基づく設計速度別基準。
 */
export const DESIGN_SPEED_SPECS: Record<DesignSpeedId, DesignSpeedParam> = {
  free: {
    id: 'free',
    label: 'フリー（制限なし）',
    shortLabel: 'フリー',
    speedKmh: null,
    minRadiusM: null,
    maxGradePct: null,
    minLaneLabel: '全規格',
  },
  '30': {
    id: '30',
    label: '30 km/h（R30m / 11%）',
    shortLabel: '30km/h',
    speedKmh: 30,
    minRadiusM: 30,
    maxGradePct: 11,
    minLaneLabel: '1.5車線以上',
  },
  '40': {
    id: '40',
    label: '40 km/h（R50m / 10%）',
    shortLabel: '40km/h',
    speedKmh: 40,
    minRadiusM: 50,
    maxGradePct: 10,
    minLaneLabel: '2車線以上',
  },
  '50': {
    id: '50',
    label: '50 km/h（R80m / 9%）',
    shortLabel: '50km/h',
    speedKmh: 50,
    minRadiusM: 80,
    maxGradePct: 9,
    minLaneLabel: '2車線以上',
  },
  '60': {
    id: '60',
    label: '60 km/h（R120m / 8%）',
    shortLabel: '60km/h',
    speedKmh: 60,
    minRadiusM: 120,
    maxGradePct: 8,
    minLaneLabel: '2車線以上',
  },
  '80': {
    id: '80',
    label: '80 km/h（R230m / 7%）',
    shortLabel: '80km/h',
    speedKmh: 80,
    minRadiusM: 230,
    maxGradePct: 7,
    minLaneLabel: '高速2車線以上',
  },
  '100': {
    id: '100',
    label: '100 km/h（R380m / 6%）',
    shortLabel: '100km/h',
    speedKmh: 100,
    minRadiusM: 380,
    maxGradePct: 6,
    minLaneLabel: '高速4車線以上',
  },
};

export const DESIGN_SPEED_ORDER: DesignSpeedId[] = [
  'free',
  '30',
  '40',
  '50',
  '60',
  '80',
  '100',
];

export const UI_PARAMS = {
  contourMinorIntervalM: 20,
  contourMajorIntervalM: 100,
  laneOrder: [
    'one_half_lane',
    'two_lane',
    'three_lane_climbing',
    'four_lane',
    'oneway_two_lane',
    'oneway_three_lane_climbing',
    'exp_two_lane',
    'exp_three_lane_climbing',
    'exp_four_lane',
    'exp_five_lane_climbing',
    'exp_oneway_two_lane',
    'exp_oneway_three_lane_climbing',
  ] as LaneSpecId[],
  structureOrder: ['earthwork', 'bridge', 'tunnel'] as StructureType[],
} as const;

export const VIEW3D_PARAMS = {
  /** 3D 描画の最大デバイスピクセル比（軽量化） */
  maxPixelRatio: 2,
  /** 3D 地形メッシュの細分化倍率（3 = 25m -> 約8.3m間隔） */
  terrainSubdivision: 3,
  /** 空視点カメラの左ドラッグ回転感度（小さいほど繊細） */
  orbitRotateSpeed: 0.18,
  /** 空視点カメラの右ドラッグ移動感度（大きいほど速く移動） */
  orbitPanSpeed: 4.2,
  /** ローポリ樹木配置の上限本数 */
  maxTreeCount: 650,
  /** 樹木を配置する最大斜度 (度) */
  treeMaxSlopeDeg: 32,
  /** 道路＋法面幅に追加する木・家などの除外マージン (m) */
  objectRoadMarginM: 18,
  /** 橋脚の配置間隔 (m) */
  bridgePierIntervalM: 42,
  /** 橋桁の厚み (m) */
  bridgeDeckThicknessM: 1.8,
  /** トンネル内空のアーチ高さ (m) */
  tunnelArchHeightM: 6.4,
  /** トンネル両脇ナトリウムランプの配置間隔 (m) */
  tunnelLightIntervalM: 22,
  /** 路面と車線区画線の浮かせ量 (m) */
  roadSurfaceLiftM: 0.25,
  markingLiftM: 0.08,
  /** 車両加減速パラメータ (m/s2) */
  vehicleMaxAccelMps2: 1.8,
  vehicleMaxDecelMps2: 3.0,
  /** 車列追従の安全車間時間 (秒) と停止時最小車間 (m) */
  minHeadwaySec: 1.4,
  minStandstillGapM: 7.5,
  /** 車種別全長 (m) */
  vehicleLengthM: {
    standard: 4.3,
    medium: 6.5,
    large: 9.2,
  } as Record<VehicleType, number>,
  /** 車載視点の視点高さオフセット (m) */
  cockpitEyeHeightM: {
    standard: 1.45,
    medium: 2.25,
    large: 2.65,
  } as Record<VehicleType, number>,
} as const;
