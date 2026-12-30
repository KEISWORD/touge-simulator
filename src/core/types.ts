export type GeologyType =
  | 'hard_rock'
  | 'soft_rock'
  | 'fracture_zone'
  | 'soft_ground';

export type LaneSpecId =
  | 'one_half_lane'
  | 'two_lane'
  | 'three_lane_climbing'
  | 'four_lane'
  | 'oneway_two_lane'
  | 'oneway_three_lane_climbing'
  | 'exp_two_lane'
  | 'exp_three_lane_climbing'
  | 'exp_four_lane'
  | 'exp_five_lane_climbing'
  | 'exp_oneway_two_lane'
  | 'exp_oneway_three_lane_climbing';

export type StructureType = 'earthwork' | 'bridge' | 'tunnel';

export type DesignSpeedId = 'free' | '30' | '40' | '50' | '60' | '80' | '100';

export interface TerrainProfile {
  /** ベース標高 (m) */
  baseElevationM?: number;
  /** 西麓→東麓の標高差 (m)（例：いろは坂の段差斜面） */
  eastRiseM?: number;
  /** 段差の急峻度（0=線形、>0=中央に急崖ステップ） */
  stepSteepness?: number;
  /** 主稜線の高さ (m) */
  ridgeHeightM?: number;
  /** 主稜線の中心X割合 (0..1) */
  ridgeCenterX?: number;
  /** 鞍部のY割合 (0..1) と掘り下げ深さ (m) */
  saddleY?: number;
  saddleDepthM?: number;
  /** 南北ピークの高さ (m) */
  northPeakM?: number;
  southPeakM?: number;
  /** 渓谷の深さ (m) とY位置割合 */
  valleyAmpM?: number;
  valleyCenterY?: number;
  /** 大起伏ノイズ振幅 (m) */
  macroNoiseM?: number;
  /** 破砕帯の幅係数（0でほぼ無し、1で標準、>1で厚い） */
  faultWidthScale?: number;
  /** 第2破砕帯を追加するか */
  secondaryFault?: boolean;
}

export type VehicleType = 'standard' | 'medium' | 'large';

export type Rank = 'S' | 'A' | 'B' | 'C' | 'FAIL';

export interface TerrainGrid {
  seed: string;
  widthM: number;
  heightM: number;
  cellSizeM: number;
  cols: number;
  rows: number;
  /** Row-major (y * cols + x) elevation in meters */
  elevation: Float32Array;
  /** Row-major slope angle in degrees */
  slopeDeg: Float32Array;
  /** Row-major geology classification */
  geology: GeologyType[];
  minElevationM: number;
  maxElevationM: number;
  /** Row-major sea mask (1 = sea, 0 = land) */
  isSea?: Uint8Array;
  /** Optional data attribution (e.g. GSI DEM tiles) */
  sourceAttribution?: string;
}

export interface TerrainSample {
  elevationM: number;
  slopeDeg: number;
  geology: GeologyType;
  isSea?: boolean;
}

export interface IPNode {
  id: string;
  label: string;
  x: number;
  y: number;
  /** Desired horizontal curve radius in meters (ignored on endpoints) */
  radiusM: number;
  /** Vertical offset relative to ground elevation at IP in meters */
  elevationOffsetM: number;
  /** 手動指定の通過接線角 (rad)。未指定時は前後区間から自動算出 */
  tangentAngleRad?: number;
  /** Start / end nodes cannot be moved or deleted */
  fixed?: boolean;
}

export type CurveMode = 'clothoid' | 'straight';

export type GradeMode = 'terrain' | 'constant';

export interface DraftSegmentGeometry {
  mode: CurveMode;
  startTangentX: number;
  startTangentY: number;
  endTangentX: number;
  endTangentY: number;
  minRadiusM: number;
  arcLengthM: number;
  points: Array<{ x: number; y: number; radiusM: number }>;
  isSharpWarning: boolean;
}

export interface SegmentConfig {
  /** Segment index i connects ips[i] -> ips[i + 1] */
  segmentIndex: number;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  /** Optional curve mode for sequentially placed segments */
  curveMode?: CurveMode;
  /** Optional grade mode: 'terrain' follows ground until constant-grade redesign */
  gradeMode?: GradeMode;
  /** Optional exact geometry for clothoid / straight preview & evaluation */
  geometry?: DraftSegmentGeometry;
  /** Optional design speed limit (km/h) chosen when placing the segment */
  designSpeedKmh?: number;
  /** 一方通行規格の進行方向をチェーン向きと逆にするか */
  oneWayReversed?: boolean;
  /** 前フェーズで建設済みの既設区間か（差分コスト評価用） */
  isExisting?: boolean;
  /** 既設時の車線規格（拡幅差分コスト算出用） */
  existingLaneSpec?: LaneSpecId;
  /** 既設時の構造種別（構造変更差分コスト算出用） */
  existingStructureType?: StructureType;
}

export interface RoadChain {
  id: string;
  nodes: IPNode[];
  segments: SegmentConfig[];
}

export interface GradeRedesignOptions {
  allowBridge: boolean;
  allowTunnel: boolean;
}

export interface IPCalcResult {
  id: string;
  label: string;
  x: number;
  y: number;
  groundElevationM: number;
  designElevationM: number;
  deflectionAngleRad: number;
  desiredRadiusM: number;
  effectiveRadiusM: number;
  desiredTangentM: number;
  effectiveTangentM: number;
  clamped: boolean;
  /** Start of curve point (BC) */
  bcX: number;
  bcY: number;
  /** End of curve point (EC) */
  ecX: number;
  ecY: number;
  /** Center of horizontal arc (if curved) */
  arcCenterX: number | null;
  arcCenterY: number | null;
  /** Signed turn direction (+1 left/CCW, -1 right/CW, 0 straight) */
  turnSign: number;
}

export interface AlignmentSample {
  /** Cumulative distance from start in meters */
  stationM: number;
  x: number;
  y: number;
  /** Segment index (0 .. ips.length - 2) */
  segmentIndex: number;
  /** Ground elevation at this point (m) */
  groundElevationM: number;
  /** Planned road surface elevation (m) */
  designElevationM: number;
  /** designElevationM - groundElevationM (positive = fill/bridge, negative = cut/tunnel) */
  clearanceM: number;
  /** Longitudinal grade in percent (positive = uphill) */
  gradePct: number;
  /** Horizontal curve radius in meters (Infinity on tangent/straight) */
  radiusM: number;
  /** Transverse ground slope in degrees */
  slopeDeg: number;
  /** Geology at this point */
  geology: GeologyType;
  /** True if over sea */
  isSea?: boolean;
  /** True if inside a clamped/interfering tangent segment */
  isInterfering: boolean;
}

export interface AlignmentResult {
  ips: IPCalcResult[];
  samples: AlignmentSample[];
  totalLengthM: number;
  segmentLengthsM: number[];
  interferingSegments: number[];
  hasCurveInterference: boolean;
}

export interface SegmentCostBreakdown {
  /** Optional owning chain id for multi-chain evaluations */
  chainId?: string;
  segmentIndex: number;
  fromLabel: string;
  toLabel: string;
  lengthM: number;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  dominantGeology: GeologyType;
  geologyCounts: Record<GeologyType, number>;
  minRadiusM: number;
  maxAbsGradePct: number;
  avgSlopeDeg: number;
  cutVolumeM3: number;
  fillVolumeM3: number;
  /** Initial construction cost (million JPY) */
  constructionCostM: number;
  /** 30-year maintenance & disaster risk cost (million JPY) */
  maintenanceCost30yM: number;
  /** Portion attributable to steep slope / disaster risk (million JPY) */
  slopeRiskCostM: number;
  /** Total lifecycle cost (million JPY) */
  totalCostM: number;
  /** Capacity of this segment (veh/h) */
  capacityVehPerHour: number;
  /** Estimated representative travel speed (km/h) */
  avgSpeedKmh: number;
  /** Max clearance (bridge height, m) */
  maxFillClearanceM: number;
  /** Max depth below ground (tunnel overburden / cut depth, m) */
  maxCutDepthM: number;
  /** True if at least one sample lies over sea */
  hasSeaSample?: boolean;
}

export type ViolationSeverity = 'error' | 'warning';

export type ViolationKind =
  | 'curve_interference'
  | 'width_shortage'
  | 'radius_shortage'
  | 'grade_exceeded'
  | 'capacity_shortage'
  | 'travel_time_exceeded'
  | 'budget_exceeded'
  | 'bc_below_one'
  | 'earthwork_height_exceeded'
  | 'sea_earthwork_forbidden'
  | 'sea_tunnel_cover_shortage'
  | 'road_crossing_conflict'
  | 'oneway_disconnected'
  | 'expressway_disconnected'
  | 'road_standard_warning'
  | 'structure_mismatch';

export interface RoadCrossingInfo {
  x: number;
  y: number;
  upperElevM: number;
  lowerElevM: number;
  clearanceM: number;
  requiredClearanceM: number;
  upperStructure: StructureType;
  lowerStructure: StructureType;
  isConflict: boolean;
  reason: string;
}

export interface Violation {
  id: string;
  kind: ViolationKind;
  severity: ViolationSeverity;
  chainId?: string | null;
  segmentIndex: number | null;
  stationM: number | null;
  x: number | null;
  y: number | null;
  vehicleType?: VehicleType;
  message: string;
}

export interface VehiclePassResult {
  vehicleType: VehicleType;
  passable: boolean;
  travelTimeMin: number;
  avgSpeedKmh: number;
  failedReasons: string[];
}

export interface StagePhaseDefinition {
  phaseNumber: number;
  label: string;
  requiredVehicles: VehicleType[];
  demandVehPerHour: number;
  annualTrafficThousand: number;
  detourTimeMin: number;
  targetTravelTimeMin: number;
  /** この期の初期建設費予算上限（百万円・第2期以降は差分建設費で判定） */
  budgetLimitM?: number;
  /** 両端A・Bの既存接続道路の規格 */
  approachLaneSpec: LaneSpecId;
  /** 高速道路フェーズで新たに出現する高速道路用起点・終点 */
  expresswayEndpoints?: {
    start: IPNode;
    end: IPNode;
    approachLaneSpec: LaneSpecId;
    targetTravelTimeMin: number;
    /** マップ境界から高速起点・終点へ進入する実在道路の方向単位ベクトル（画面座標系 x=東+, y=南+） */
    approachTangents?: {
      start: { x: number; y: number };
      end: { x: number; y: number };
    };
  };
}

export interface StageDefinition {
  id: string;
  name: string;
  description: string;
  seed: string;
  widthM: number;
  heightM: number;
  cellSizeM: number;
  /** Optional stage-specific terrain shape profile */
  terrainProfile?: TerrainProfile;
  /** Optional key into realPassesDem.json (GSI 10m DEM) */
  demKey?: string;
  /** Vehicles that MUST pass all segments */
  requiredVehicles: VehicleType[];
  /** Peak hourly traffic demand (veh/h) */
  demandVehPerHour: number;
  /** Annual traffic volume used in B/C benefit calculation (thousand veh/year) */
  annualTrafficThousand: number;
  /** Reference detour travel time without the new road (min) */
  detourTimeMin: number;
  /** Target max travel time for the required vehicle (min) */
  targetTravelTimeMin: number;
  /** Initial construction budget limit (million JPY) */
  budgetLimitM?: number;
  /** Initial IP nodes (start, intermediates, end) */
  initialIPs: IPNode[];
  /** マップ境界から起点・終点へ進入する実在道路の方向単位ベクトル（画面座標系 x=東+, y=南+） */
  approachTangents?: {
    start: { x: number; y: number };
    end: { x: number; y: number };
  };
  /** Initial segment settings */
  initialSegments: SegmentConfig[];
  /** 段階的改良フェーズ定義（第1期〜第3期） */
  phases?: StagePhaseDefinition[];
}

export interface EvaluationResult {
  segmentBreakdowns: SegmentCostBreakdown[];
  vehicleResults: VehiclePassResult[];
  violations: Violation[];
  totalLengthM: number;
  totalConstructionCostM: number;
  totalMaintenanceCost30yM: number;
  totalCostM: number;
  /** Time-saving benefit (million JPY, 30y) */
  timeSavingBenefitM: number;
  /** Transport / regional economic benefit (million JPY, 30y) */
  economicBenefitM: number;
  totalBenefitM: number;
  benefitCostRatio: number;
  capacityVehPerHour: number;
  representativeTravelTimeMin: number;
  requiredVehiclesPass: boolean;
  capacityPass: boolean;
  travelTimePass: boolean;
  budgetLimitM?: number;
  budgetPass: boolean;
  bcPass?: boolean;
  noInterferencePass: boolean;
  earthworkHeightPass: boolean;
  crossingsPass?: boolean;
  crossings?: RoadCrossingInfo[];
  allRequirementsMet: boolean;
  rank: Rank;
}
