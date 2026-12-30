import { ALIGNMENT_PARAMS, DESIGN_SPEED_ORDER, UI_PARAMS } from '../config/parameters';
import type {
  CurveMode,
  DesignSpeedId,
  DraftSegmentGeometry,
  GradeMode,
  IPNode,
  LaneSpecId,
  RoadChain,
  SegmentConfig,
  StructureType,
} from './types';

export type SaveDifficulty = 'easy' | 'normal' | 'hard';

export interface DesignSaveData {
  version: 1;
  mode: 'preset' | 'random';
  stageId: string;
  seed: string;
  difficulty?: SaveDifficulty;
  ips: IPNode[];
  segments: SegmentConfig[];
}

const VALID_LANES = new Set<string>(UI_PARAMS.laneOrder);
const VALID_STRUCTURES = new Set<string>(UI_PARAMS.structureOrder);
const VALID_DIFFICULTIES = new Set<string>(['easy', 'normal', 'hard']);
const VALID_DESIGN_SPEEDS = new Set<string>(DESIGN_SPEED_ORDER);

function parseRadiusOrInfinity(v: unknown): number {
  if (v === null || v === undefined) return Infinity;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  return Infinity;
}

function parseDraftGeometry(raw: unknown): DraftSegmentGeometry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const g = raw as Record<string, unknown>;
  if (
    (g.mode !== 'clothoid' && g.mode !== 'straight') ||
    typeof g.startTangentX !== 'number' ||
    !Number.isFinite(g.startTangentX) ||
    typeof g.startTangentY !== 'number' ||
    !Number.isFinite(g.startTangentY) ||
    typeof g.endTangentX !== 'number' ||
    !Number.isFinite(g.endTangentX) ||
    typeof g.endTangentY !== 'number' ||
    !Number.isFinite(g.endTangentY) ||
    typeof g.arcLengthM !== 'number' ||
    !Number.isFinite(g.arcLengthM) ||
    !Array.isArray(g.points) ||
    g.points.length < 2
  ) {
    return undefined;
  }

  const points: Array<{ x: number; y: number; radiusM: number }> = [];
  for (const pt of g.points) {
    if (!pt || typeof pt !== 'object') return undefined;
    const p = pt as Record<string, unknown>;
    if (
      typeof p.x !== 'number' ||
      !Number.isFinite(p.x) ||
      typeof p.y !== 'number' ||
      !Number.isFinite(p.y)
    ) {
      return undefined;
    }
    points.push({
      x: p.x,
      y: p.y,
      radiusM: parseRadiusOrInfinity(p.radiusM),
    });
  }

  return {
    mode: g.mode,
    startTangentX: g.startTangentX,
    startTangentY: g.startTangentY,
    endTangentX: g.endTangentX,
    endTangentY: g.endTangentY,
    minRadiusM: parseRadiusOrInfinity(g.minRadiusM),
    arcLengthM: g.arcLengthM,
    points,
    isSharpWarning: Boolean(g.isSharpWarning),
  };
}

export function exportDesignJson(data: DesignSaveData): string {
  return JSON.stringify(data, null, 2);
}

export type ImportDesignResult =
  | { ok: true; data: DesignSaveData }
  | { ok: false; error: string };

export function importDesignJson(jsonText: string): ImportDesignResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'JSON の構文が正しくありません。' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: '設計データの形式が不正です。' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    return { ok: false, error: '未対応の設計データバージョンです（version: 1 のみ対応）。' };
  }

  if (obj.mode !== 'preset' && obj.mode !== 'random') {
    return { ok: false, error: 'mode は "preset" または "random" である必要があります。' };
  }

  if (typeof obj.stageId !== 'string' || typeof obj.seed !== 'string' || !obj.seed.trim()) {
    return { ok: false, error: 'stageId または seed が不正です。' };
  }

  if (obj.difficulty !== undefined && (typeof obj.difficulty !== 'string' || !VALID_DIFFICULTIES.has(obj.difficulty))) {
    return { ok: false, error: 'difficulty の値が不正です。' };
  }

  if (!Array.isArray(obj.ips) || obj.ips.length < 2) {
    return { ok: false, error: 'IP 点列は 2 点以上必要です。' };
  }

  const ips: IPNode[] = [];
  for (let i = 0; i < obj.ips.length; i++) {
    const raw = obj.ips[i] as Record<string, unknown>;
    if (
      !raw ||
      typeof raw.id !== 'string' ||
      typeof raw.label !== 'string' ||
      typeof raw.x !== 'number' ||
      !Number.isFinite(raw.x) ||
      typeof raw.y !== 'number' ||
      !Number.isFinite(raw.y) ||
      typeof raw.radiusM !== 'number' ||
      !Number.isFinite(raw.radiusM) ||
      typeof raw.elevationOffsetM !== 'number' ||
      !Number.isFinite(raw.elevationOffsetM)
    ) {
      return { ok: false, error: `IP[${i}] のデータ項目が不正です。` };
    }
    const ipNode: IPNode = {
      id: raw.id,
      label: raw.label,
      x: raw.x,
      y: raw.y,
      radiusM: Math.max(
        ALIGNMENT_PARAMS.minRadiusM,
        Math.min(ALIGNMENT_PARAMS.maxRadiusM, raw.radiusM),
      ),
      elevationOffsetM: Math.max(
        ALIGNMENT_PARAMS.minElevationOffsetM,
        Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, raw.elevationOffsetM),
      ),
    };
    if (i === 0 || i === obj.ips.length - 1) {
      ipNode.fixed = true;
    } else if (raw.fixed !== undefined) {
      ipNode.fixed = Boolean(raw.fixed);
    }
    ips.push(ipNode);
  }

  if (!Array.isArray(obj.segments) || obj.segments.length !== ips.length - 1) {
    return { ok: false, error: '区間設定の数（segments）が IP 数 - 1 と一致しません。' };
  }

  const segments: SegmentConfig[] = [];
  for (let i = 0; i < obj.segments.length; i++) {
    const raw = obj.segments[i] as Record<string, unknown>;
    const rawLane = raw?.laneSpec === 'one_lane' ? 'one_half_lane' : raw?.laneSpec;
    const rawStruct =
      raw?.structureType === 'retaining' ? 'earthwork' : raw?.structureType;
    if (
      !raw ||
      typeof rawLane !== 'string' ||
      !VALID_LANES.has(rawLane) ||
      typeof rawStruct !== 'string' ||
      !VALID_STRUCTURES.has(rawStruct)
    ) {
      return { ok: false, error: `区間設定[${i}] の車線規格または構造種別が不正です。` };
    }
    const seg: SegmentConfig = {
      segmentIndex: i,
      laneSpec: rawLane as LaneSpecId,
      structureType: rawStruct as StructureType,
    };
    if (raw.curveMode === 'clothoid' || raw.curveMode === 'straight') {
      seg.curveMode = raw.curveMode as CurveMode;
    }
    if (raw.gradeMode === 'terrain' || raw.gradeMode === 'constant') {
      seg.gradeMode = raw.gradeMode as GradeMode;
    }
    const geom = parseDraftGeometry(raw.geometry);
    if (geom) {
      seg.geometry = geom;
    }
    if (typeof raw.designSpeedKmh === 'number' && Number.isFinite(raw.designSpeedKmh) && raw.designSpeedKmh > 0) {
      seg.designSpeedKmh = raw.designSpeedKmh;
    }
    segments.push(seg);
  }

  const data: DesignSaveData = {
    version: 1,
    mode: obj.mode,
    stageId: obj.stageId,
    seed: obj.seed,
    ips,
    segments,
  };
  if (obj.difficulty !== undefined) {
    data.difficulty = obj.difficulty as SaveDifficulty;
  }

  return {
    ok: true,
    data,
  };
}

export interface WorkspaceAutosaveData {
  version: 1;
  mode: 'preset' | 'random';
  selectedPresetId: string;
  phaseIndex?: number;
  randomSeed: string;
  difficulty: SaveDifficulty;
  chains: RoadChain[];
  defaultLaneSpec: LaneSpecId;
  defaultStructureType: StructureType;
  defaultDesignSpeed?: DesignSpeedId;
  viewMode: '2d' | '3d';
}

function parseSingleNode(raw: unknown): IPNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const n = raw as Record<string, unknown>;
  if (
    typeof n.id !== 'string' ||
    typeof n.label !== 'string' ||
    typeof n.x !== 'number' ||
    !Number.isFinite(n.x) ||
    typeof n.y !== 'number' ||
    !Number.isFinite(n.y) ||
    typeof n.radiusM !== 'number' ||
    !Number.isFinite(n.radiusM) ||
    typeof n.elevationOffsetM !== 'number' ||
    !Number.isFinite(n.elevationOffsetM)
  ) {
    return null;
  }
  const node: IPNode = {
    id: n.id,
    label: n.label,
    x: n.x,
    y: n.y,
    radiusM: Math.max(
      ALIGNMENT_PARAMS.minRadiusM,
      Math.min(ALIGNMENT_PARAMS.maxRadiusM, n.radiusM),
    ),
    elevationOffsetM: Math.max(
      ALIGNMENT_PARAMS.minElevationOffsetM,
      Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, n.elevationOffsetM),
    ),
  };
  if (n.fixed !== undefined) {
    node.fixed = Boolean(n.fixed);
  }
  if (typeof n.tangentAngleRad === 'number' && Number.isFinite(n.tangentAngleRad)) {
    node.tangentAngleRad = n.tangentAngleRad;
  }
  return node;
}

function parseSingleSegment(raw: unknown, idx: number): SegmentConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const rawLane = s.laneSpec === 'one_lane' ? 'one_half_lane' : s.laneSpec;
  const rawStruct = s.structureType === 'retaining' ? 'earthwork' : s.structureType;
  if (
    typeof rawLane !== 'string' ||
    !VALID_LANES.has(rawLane) ||
    typeof rawStruct !== 'string' ||
    !VALID_STRUCTURES.has(rawStruct)
  ) {
    return null;
  }
  const seg: SegmentConfig = {
    segmentIndex: idx,
    laneSpec: rawLane as LaneSpecId,
    structureType: rawStruct as StructureType,
  };
  if (s.curveMode === 'clothoid' || s.curveMode === 'straight') {
    seg.curveMode = s.curveMode as CurveMode;
  }
  if (s.gradeMode === 'terrain' || s.gradeMode === 'constant') {
    seg.gradeMode = s.gradeMode as GradeMode;
  }
  const geom = parseDraftGeometry(s.geometry);
  if (geom) {
    seg.geometry = geom;
  }
  if (typeof s.designSpeedKmh === 'number' && Number.isFinite(s.designSpeedKmh) && s.designSpeedKmh > 0) {
    seg.designSpeedKmh = s.designSpeedKmh;
  }
  if (typeof s.oneWayReversed === 'boolean') {
    seg.oneWayReversed = s.oneWayReversed;
  }
  if (typeof s.isExisting === 'boolean') {
    seg.isExisting = s.isExisting;
  }
  if (typeof s.existingLaneSpec === 'string' && VALID_LANES.has(s.existingLaneSpec)) {
    seg.existingLaneSpec = s.existingLaneSpec as LaneSpecId;
  }
  if (typeof s.existingStructureType === 'string' && VALID_STRUCTURES.has(s.existingStructureType)) {
    seg.existingStructureType = s.existingStructureType as StructureType;
  }
  return seg;
}

export function serializeWorkspaceAutosave(data: WorkspaceAutosaveData): string {
  return JSON.stringify(data);
}

export function deserializeWorkspaceAutosave(jsonText: string): WorkspaceAutosaveData | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (obj.mode !== 'preset' && obj.mode !== 'random') return null;
  if (typeof obj.selectedPresetId !== 'string' || typeof obj.randomSeed !== 'string') return null;
  if (typeof obj.difficulty !== 'string' || !VALID_DIFFICULTIES.has(obj.difficulty)) return null;
  if (!Array.isArray(obj.chains)) return null;

  const chains: RoadChain[] = [];
  for (const rawChain of obj.chains) {
    if (!rawChain || typeof rawChain !== 'object') return null;
    const c = rawChain as Record<string, unknown>;
    if (typeof c.id !== 'string' || !Array.isArray(c.nodes) || !Array.isArray(c.segments)) {
      return null;
    }
    if (c.nodes.length < 2 || c.segments.length !== c.nodes.length - 1) return null;

    const nodes: IPNode[] = [];
    for (const rn of c.nodes) {
      const node = parseSingleNode(rn);
      if (!node) return null;
      nodes.push(node);
    }
    const segments: SegmentConfig[] = [];
    for (let i = 0; i < c.segments.length; i++) {
      const seg = parseSingleSegment(c.segments[i], i);
      if (!seg) return null;
      segments.push(seg);
    }
    chains.push({ id: c.id, nodes, segments });
  }

  const defaultLaneSpec: LaneSpecId =
    typeof obj.defaultLaneSpec === 'string' && VALID_LANES.has(obj.defaultLaneSpec)
      ? (obj.defaultLaneSpec as LaneSpecId)
      : 'one_half_lane';
  const rawDefaultStruct =
    obj.defaultStructureType === 'retaining' ? 'earthwork' : obj.defaultStructureType;
  const defaultStructureType: StructureType =
    typeof rawDefaultStruct === 'string' && VALID_STRUCTURES.has(rawDefaultStruct)
      ? (rawDefaultStruct as StructureType)
      : 'earthwork';
  const viewMode: '2d' | '3d' = obj.viewMode === '3d' ? '3d' : '2d';
  const result: WorkspaceAutosaveData = {
    version: 1,
    mode: obj.mode,
    selectedPresetId: obj.selectedPresetId,
    phaseIndex:
      typeof obj.phaseIndex === 'number' && Number.isInteger(obj.phaseIndex) && obj.phaseIndex >= 0
        ? obj.phaseIndex
        : 0,
    randomSeed: obj.randomSeed,
    difficulty: obj.difficulty as SaveDifficulty,
    chains,
    defaultLaneSpec,
    defaultStructureType,
    viewMode,
  };
  if (
    typeof obj.defaultDesignSpeed === 'string' &&
    VALID_DESIGN_SPEEDS.has(obj.defaultDesignSpeed)
  ) {
    result.defaultDesignSpeed = obj.defaultDesignSpeed as DesignSpeedId;
  }
  return result;
}
