import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALIGNMENT_PARAMS,
  GEOLOGY_PARAMS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
  UI_PARAMS,
} from '../config/parameters';
import { proposeRoadSegment } from '../core/clothoid';
import { checkDraftPlacementConstraints } from '../core/draftConstraints';
import {
  findSnapTarget,
  getNodeTangentInChain,
  moveNodeInChain,
  projectPointFractionOnSegment,
  rotateNodeTangentInChain,
  type ChainAnchor,
  type StageEndpoints,
} from '../core/draftNetwork';
import { sampleTerrain } from '../core/terrain';
import type {
  DesignSpeedId,
  DraftSegmentGeometry,
  LaneSpecId,
  RoadChain,
  RoadCrossingInfo,
  StructureType,
  TerrainGrid,
  Violation,
} from '../core/types';

interface MapCanvas2DProps {
  terrain: TerrainGrid;
  stageEndpoints: StageEndpoints;
  chains: RoadChain[];
  activeAnchor: ChainAnchor | null;
  defaultDesignSpeed: DesignSpeedId;
  defaultLaneSpec: LaneSpecId;
  defaultStructureType: StructureType;
  selectedChainId: string | null;
  selectedSegmentIndices: number[];
  selectedNodeId: string | null;
  splitMarker?: { x: number; y: number } | null;
  crossings?: RoadCrossingInfo[];
  highlightedViolation: Violation | null;
  showContours: boolean;
  showGeology: boolean;
  showSlope: boolean;
  onSetAnchor: (anchor: ChainAnchor | null) => void;
  onCommitSegment: (
    anchor: ChainAnchor,
    targetPoint: { x: number; y: number },
    geometry: DraftSegmentGeometry,
    targetElevationOffsetM: number,
    endSnap: ChainAnchor | null,
  ) => void;
  onSelectSegment: (
    chainId: string,
    segIdx: number,
    mode: 'single' | 'range' | 'toggle',
    clientPos: { x: number; y: number },
    splitFraction: number,
  ) => void;
  onSelectNode: (chainId: string, nodeId: string) => void;
  onMoveNode: (chainId: string, nodeId: string, newX: number, newY: number) => void;
  onRotateNodeTangent: (chainId: string, nodeId: string, angleRad: number | undefined) => void;
  onClearSelection: () => void;
  onClearAllDesign: () => void;
}

const MIN_ZOOM = 1.0;
const DEFAULT_MAX_ZOOM = 5.0;

interface LaneMarking {
  /** 道路中心（対向境界）からの左側法線オフセット（レーン幅単位、左が正・右が負） */
  offsetLanes: number;
  kind: 'center_dash' | 'center_solid' | 'center_orange' | 'lane_dash';
}

interface SegmentRoadProfile {
  leftLanes: number;
  rightLanes: number;
  surfaceColor: string;
  markings: LaneMarking[];
}

function getSegmentRoadProfile(
  laneSpecId: LaneSpecId,
  isUphillForward: boolean,
): SegmentRoadProfile {
  const lane = LANE_SPECS[laneSpecId];
  const surfaceColor =
    laneSpecId === 'one_half_lane'
      ? '#94a3b8' // 中央線なし：明るい灰色
      : lane.isExpressway
        ? '#15803d' // 高速道路：高速グリーン
        : '#475569'; // 一般道：アスファルト色

  switch (laneSpecId) {
    case 'one_half_lane':
      return {
        leftLanes: 1.0,
        rightLanes: 1.0,
        surfaceColor,
        markings: [],
      };
    case 'two_lane':
    case 'exp_two_lane':
      return {
        leftLanes: 1.0,
        rightLanes: 1.0,
        surfaceColor,
        markings: [{ offsetLanes: 0, kind: 'center_orange' }],
      };
    case 'three_lane_climbing':
    case 'exp_three_lane_climbing':
      // 日本の左側通行：上り方向（isUphillForward なら左側、下りなら右側）に登坂車線を追加
      return isUphillForward
        ? {
            leftLanes: 2.0,
            rightLanes: 1.0,
            surfaceColor,
            markings: [
              { offsetLanes: 0, kind: 'center_orange' },
              { offsetLanes: 1.0, kind: 'lane_dash' },
            ],
          }
        : {
            leftLanes: 1.0,
            rightLanes: 2.0,
            surfaceColor,
            markings: [
              { offsetLanes: 0, kind: 'center_orange' },
              { offsetLanes: -1.0, kind: 'lane_dash' },
            ],
          };
    case 'four_lane':
    case 'exp_four_lane':
      return {
        leftLanes: 2.0,
        rightLanes: 2.0,
        surfaceColor,
        markings: [
          { offsetLanes: 0, kind: 'center_solid' },
          { offsetLanes: 1.0, kind: 'lane_dash' },
          { offsetLanes: -1.0, kind: 'lane_dash' },
        ],
      };
    case 'oneway_two_lane':
    case 'exp_oneway_two_lane':
      return {
        leftLanes: 1.0,
        rightLanes: 1.0,
        surfaceColor,
        markings: [{ offsetLanes: 0, kind: 'lane_dash' }],
      };
    case 'oneway_three_lane_climbing':
    case 'exp_oneway_three_lane_climbing':
      return {
        leftLanes: 1.5,
        rightLanes: 1.5,
        surfaceColor,
        markings: [
          { offsetLanes: 0.5, kind: 'lane_dash' },
          { offsetLanes: -0.5, kind: 'lane_dash' },
        ],
      };
    case 'exp_five_lane_climbing':
      return isUphillForward
        ? {
            leftLanes: 3.0,
            rightLanes: 2.0,
            surfaceColor,
            markings: [
              { offsetLanes: 0, kind: 'center_solid' },
              { offsetLanes: 1.0, kind: 'lane_dash' },
              { offsetLanes: 2.0, kind: 'lane_dash' },
              { offsetLanes: -1.0, kind: 'lane_dash' },
            ],
          }
        : {
            leftLanes: 2.0,
            rightLanes: 3.0,
            surfaceColor,
            markings: [
              { offsetLanes: 0, kind: 'center_solid' },
              { offsetLanes: 1.0, kind: 'lane_dash' },
              { offsetLanes: -1.0, kind: 'lane_dash' },
              { offsetLanes: -2.0, kind: 'lane_dash' },
            ],
          };
  }
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function hypsometricColor(t: number): [number, number, number] {
  if (t < 0.25) {
    const k = t / 0.25;
    return [216 - k * 14, 234 - k * 8, 200 - k * 24];
  }
  if (t < 0.55) {
    const k = (t - 0.25) / 0.3;
    return [202 + k * 30, 226 - k * 12, 176 - k * 30];
  }
  if (t < 0.8) {
    const k = (t - 0.55) / 0.25;
    return [232 - k * 16, 214 - k * 34, 146 - k * 22];
  }
  const k = (t - 0.8) / 0.2;
  return [216 - k * 12, 180 - k * 10, 124 + k * 18];
}

interface ContourLabelCandidate {
  x: number;
  y: number;
  angle: number;
  text: string;
}

function drawContourSegments(
  ctx: CanvasRenderingContext2D,
  terrain: TerrainGrid,
  level: number,
  scaleX: number,
  scaleY: number,
  collectLabelText?: string,
  candidatesOut?: ContourLabelCandidate[],
) {
  const { cols, rows, elevation, cellSizeM } = terrain;
  ctx.beginPath();

  const interp = (v1: number, v2: number) => {
    const d = v2 - v1;
    if (Math.abs(d) < 1e-6) return 0.5;
    return (level - v1) / d;
  };

  for (let ry = 0; ry < rows - 1; ry++) {
    for (let rx = 0; rx < cols - 1; rx++) {
      if (
        terrain.isSea &&
        (terrain.isSea[ry * cols + rx] === 1 ||
          terrain.isSea[ry * cols + rx + 1] === 1 ||
          terrain.isSea[(ry + 1) * cols + rx] === 1 ||
          terrain.isSea[(ry + 1) * cols + rx + 1] === 1)
      ) {
        continue;
      }
      const a = elevation[ry * cols + rx];
      const b = elevation[ry * cols + rx + 1];
      const c = elevation[(ry + 1) * cols + rx + 1];
      const d = elevation[(ry + 1) * cols + rx];

      let mask = 0;
      if (a >= level) mask |= 8;
      if (b >= level) mask |= 4;
      if (c >= level) mask |= 2;
      if (d >= level) mask |= 1;
      if (mask === 0 || mask === 15) continue;

      const x0 = rx * cellSizeM * scaleX;
      const y0 = ry * cellSizeM * scaleY;
      const cw = cellSizeM * scaleX;
      const ch = cellSizeM * scaleY;

      const top: [number, number] = [x0 + cw * interp(a, b), y0];
      const right: [number, number] = [x0 + cw, y0 + ch * interp(b, c)];
      const bottom: [number, number] = [x0 + cw * interp(d, c), y0 + ch];
      const left: [number, number] = [x0, y0 + ch * interp(a, d)];

      const line = (p1: [number, number], p2: [number, number]) => {
        ctx.moveTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        if (collectLabelText && candidatesOut && (rx + ry) % 3 === 0) {
          let ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
          if (ang > Math.PI / 2) ang -= Math.PI;
          if (ang < -Math.PI / 2) ang += Math.PI;
          candidatesOut.push({
            x: (p1[0] + p2[0]) * 0.5,
            y: (p1[1] + p2[1]) * 0.5,
            angle: ang,
            text: collectLabelText,
          });
        }
      };

      switch (mask) {
        case 1:
        case 14:
          line(left, bottom);
          break;
        case 2:
        case 13:
          line(bottom, right);
          break;
        case 3:
        case 12:
          line(left, right);
          break;
        case 4:
        case 11:
          line(top, right);
          break;
        case 5:
          line(left, top);
          line(bottom, right);
          break;
        case 6:
        case 9:
          line(top, bottom);
          break;
        case 7:
        case 8:
          line(left, top);
          break;
        case 10:
          line(left, bottom);
          line(top, right);
          break;
      }
    }
  }
  ctx.stroke();
}

export const MapCanvas2D: React.FC<MapCanvas2DProps> = ({
  terrain,
  stageEndpoints,
  chains,
  activeAnchor,
  defaultDesignSpeed,
  defaultLaneSpec,
  defaultStructureType,
  selectedChainId,
  selectedSegmentIndices,
  selectedNodeId,
  splitMarker = null,
  crossings = [],
  highlightedViolation,
  showContours,
  showGeology,
  showSlope,
  onSetAnchor,
  onCommitSegment,
  onSelectSegment,
  onSelectNode,
  onMoveNode,
  onRotateNodeTangent,
  onClearSelection,
  onClearAllDesign,
}) => {
  const innerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverWorld, setHoverWorld] = useState<{ x: number; y: number } | null>(null);
  const [shiftDown, setShiftDown] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 450 });
  const [camera, setCamera] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [targetElevOffsetM, setTargetElevOffsetM] = useState(0);
  const activeAnchorRef = useRef<ChainAnchor | null>(null);
  activeAnchorRef.current = activeAnchor;
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    button: number;
    moved: boolean;
  } | null>(null);
  const suppressContextMenuRef = useRef(false);
  const [isPanning, setIsPanning] = useState(false);
  const nodeDragRef = useRef<{
    chainId: string;
    nodeId: string;
    startClientX: number;
    startClientY: number;
    moved: boolean;
    lastX: number;
    lastY: number;
  } | null>(null);
  const tangentDragRef = useRef<{
    chainId: string;
    nodeId: string;
    nodeX: number;
    nodeY: number;
    side: 1 | -1;
    moved: boolean;
    lastAngleRad: number;
  } | null>(null);
  const [dragPreviewChain, setDragPreviewChain] = useState<RoadChain | null>(null);

  // 起点解除時は高さオフセットを 0m に戻す
  useEffect(() => {
    if (!activeAnchor) {
      setTargetElevOffsetM(0);
    }
  }, [activeAnchor]);

  // Shift / Space / 十字キー ↑↓（次点の標高オフセット調整：通常1m / Ctrl 5m / Shift 10m）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (e.key === 'Shift') setShiftDown(true);
      if (e.code === 'Space' && !inInput) {
        setSpaceDown(true);
      }
      if (!inInput && activeAnchorRef.current) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const step = e.shiftKey ? 10 : e.ctrlKey || e.metaKey ? 5 : 1;
          const delta = e.key === 'ArrowUp' ? step : -step;
          setTargetElevOffsetM((prev) =>
            Math.max(
              ALIGNMENT_PARAMS.minElevationOffsetM,
              Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, prev + delta),
            ),
          );
        } else if (e.key === '0') {
          setTargetElevOffsetM(0);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftDown(false);
      if (e.code === 'Space') {
        setSpaceDown(false);
        panDragRef.current = null;
        setIsPanning(false);
      }
    };
    const onBlur = () => {
      setShiftDown(false);
      setSpaceDown(false);
      panDragRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // ステージ切替時はカメラリセット
  useEffect(() => {
    setCamera({ zoom: 1, panX: 0, panY: 0 });
  }, [terrain.seed, terrain.widthM, terrain.heightM]);

  // コンテナ幅・高さ全面にキャンバスをフィット（左右空白をなくす）
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const update = () => {
      setCanvasSize({
        width: Math.max(300, Math.floor(el.clientWidth)),
        height: Math.max(200, Math.floor(el.clientHeight)),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ベース地形・等高線オフスクリーン（固定解像度で1回だけ生成しズーム60fps維持）
  const baseCanvas = useMemo(() => {
    const texW = Math.min(2000, Math.max(1200, Math.round(terrain.widthM / 4)));
    const texH = Math.max(200, Math.round(texW * (terrain.heightM / terrain.widthM)));
    const off = document.createElement('canvas');
    off.width = texW;
    off.height = texH;
    const ctx = off.getContext('2d');
    if (!ctx) return off;

    const img = ctx.createImageData(texW, texH);
    const data = img.data;
    const elevRange = Math.max(1, terrain.maxElevationM - terrain.minElevationM);

    for (let py = 0; py < texH; py++) {
      const wy = (py / Math.max(1, texH - 1)) * terrain.heightM;
      const ry = Math.min(terrain.rows - 1, Math.round(wy / terrain.cellSizeM));

      for (let px = 0; px < texW; px++) {
        const wx = (px / Math.max(1, texW - 1)) * terrain.widthM;
        const rx = Math.min(terrain.cols - 1, Math.round(wx / terrain.cellSizeM));

        const idx = ry * terrain.cols + rx;
        const elev = terrain.elevation[idx];
        const isSeaCell = terrain.isSea ? terrain.isSea[idx] === 1 : false;
        const t = Math.max(0, Math.min(1, (elev - terrain.minElevationM) / elevRange));
        let [r, g, b] = isSeaCell ? [112, 178, 224] : hypsometricColor(t);

        if (!isSeaCell && showGeology) {
          const geo = terrain.geology[idx];
          if (geo === 'fracture_zone') {
            r = r * 0.48 + 220 * 0.52;
            g = g * 0.48 + 38 * 0.52;
            b = b * 0.48 + 38 * 0.52;
          } else if (geo === 'soft_ground') {
            r = r * 0.58 + 245 * 0.42;
            g = g * 0.58 + 158 * 0.42;
            b = b * 0.58 + 11 * 0.42;
          } else if (geo === 'hard_rock') {
            r = r * 0.6 + 100 * 0.4;
            g = g * 0.6 + 116 * 0.4;
            b = b * 0.6 + 139 * 0.4;
          } else {
            r = r * 0.78 + 180 * 0.22;
            g = g * 0.78 + 175 * 0.22;
            b = b * 0.78 + 110 * 0.22;
          }
        }

        if (!isSeaCell && showSlope) {
          const slope = terrain.slopeDeg[idx];
          if (slope > 35) {
            r = r * 0.4 + 220 * 0.6;
            g = g * 0.4 + 38 * 0.6;
            b = b * 0.4 + 38 * 0.6;
          } else if (slope > 25) {
            r = r * 0.48 + 249 * 0.52;
            g = g * 0.48 + 115 * 0.52;
            b = b * 0.48 + 22 * 0.52;
          } else if (slope > 15) {
            r = r * 0.6 + 234 * 0.4;
            g = g * 0.6 + 179 * 0.4;
            b = b * 0.6 + 8 * 0.4;
          }
        }

        const p = (py * texW + px) * 4;
        data[p] = Math.max(0, Math.min(255, r));
        data[p + 1] = Math.max(0, Math.min(255, g));
        data[p + 2] = Math.max(0, Math.min(255, b));
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // 標高メッシュ格子 (100m)
    const sx = texW / terrain.widthM;
    const sy = texH / terrain.heightM;
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.08)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const gridStep = terrain.cellSizeM * 4;
    for (let x = gridStep; x < terrain.widthM; x += gridStep) {
      ctx.moveTo(x * sx, 0);
      ctx.lineTo(x * sx, texH);
    }
    for (let y = gridStep; y < terrain.heightM; y += gridStep) {
      ctx.moveTo(0, y * sy);
      ctx.lineTo(texW, y * sy);
    }
    ctx.stroke();

    // 等高線＋標高数字ラベル（地形図風の計曲線・中間等高線表記）
    if (showContours) {
      const minL =
        Math.ceil(terrain.minElevationM / UI_PARAMS.contourMinorIntervalM) *
        UI_PARAMS.contourMinorIntervalM;
      const maxL =
        Math.floor(terrain.maxElevationM / UI_PARAMS.contourMinorIntervalM) *
        UI_PARAMS.contourMinorIntervalM;

      // 標高差に応じてラベル間隔を自動調整（100mごと、起伏が緩やかなら60mごと）
      const labelStep = elevRange < 220 ? 60 : UI_PARAMS.contourMajorIntervalM;
      const labelCandidates: ContourLabelCandidate[] = [];

      for (let lv = minL; lv <= maxL; lv += UI_PARAMS.contourMinorIntervalM) {
        const isMajor = lv % UI_PARAMS.contourMajorIntervalM === 0;
        const wantLabel = lv % labelStep === 0;
        ctx.strokeStyle = isMajor ? 'rgba(92, 64, 38, 0.68)' : 'rgba(110, 82, 52, 0.32)';
        ctx.lineWidth = isMajor ? 1.8 : 0.9;
        drawContourSegments(
          ctx,
          terrain,
          lv,
          sx,
          sy,
          wantLabel ? `${lv}m` : undefined,
          wantLabel ? labelCandidates : undefined,
        );
      }

      // ラベル同士が重ならないよう間引きながら等高線に沿って描画（約1/3のすっきり密度）
      const placed: Array<{ x: number; y: number }> = [];
      const minSpacingPx = 210;
      const marginPx = 56;
      ctx.save();
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const cand of labelCandidates) {
        if (
          cand.x < marginPx ||
          cand.x > texW - marginPx ||
          cand.y < marginPx ||
          cand.y > texH - marginPx
        ) {
          continue;
        }
        let tooClose = false;
        for (const p of placed) {
          if (Math.hypot(p.x - cand.x, p.y - cand.y) < minSpacingPx) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;
        placed.push({ x: cand.x, y: cand.y });

        ctx.save();
        ctx.translate(cand.x, cand.y);
        ctx.rotate(cand.angle);
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.strokeText(cand.text, 0, 0);
        ctx.fillStyle = '#4a3219';
        ctx.fillText(cand.text, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    return off;
  }, [terrain, showContours, showGeology, showSlope]);

  // 座標変換（ベースフィット + ズーム・パン）
  const transform = useMemo(() => {
    const baseScale = Math.min(
      canvasSize.width / terrain.widthM,
      canvasSize.height / terrain.heightM,
    );
    const scale = baseScale * camera.zoom;
    const drawW = terrain.widthM * scale;
    const drawH = terrain.heightM * scale;
    const originX = (canvasSize.width - drawW) / 2 + camera.panX;
    const originY = (canvasSize.height - drawH) / 2 + camera.panY;
    return { baseScale, scale, drawW, drawH, originX, originY };
  }, [canvasSize, terrain.widthM, terrain.heightM, camera]);

  const worldToScreen = useCallback(
    (wx: number, wy: number) => ({
      x: transform.originX + wx * transform.scale,
      y: transform.originY + wy * transform.scale,
    }),
    [transform],
  );

  const screenToWorld = useCallback(
    (sx: number, sy: number) => ({
      x: Math.max(0, Math.min(terrain.widthM, (sx - transform.originX) / transform.scale)),
      y: Math.max(0, Math.min(terrain.heightM, (sy - transform.originY) / transform.scale)),
    }),
    [transform, terrain.widthM, terrain.heightM],
  );

  // マウスホイールによるカーソル中心ズーム（passive: false）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;

      setCamera((prev) => {
        const dynMaxZoom = Math.max(DEFAULT_MAX_ZOOM, Math.min(18.0, terrain.widthM / 500));
        const nextZoom = Math.max(MIN_ZOOM, Math.min(dynMaxZoom, prev.zoom * zoomFactor));
        if (Math.abs(nextZoom - prev.zoom) < 1e-4) return prev;
        const baseScale = Math.min(
          canvasSize.width / terrain.widthM,
          canvasSize.height / terrain.heightM,
        );
        const oldScale = baseScale * prev.zoom;
        const newScale = baseScale * nextZoom;
        const oldOriginX = (canvasSize.width - terrain.widthM * oldScale) / 2 + prev.panX;
        const oldOriginY = (canvasSize.height - terrain.heightM * oldScale) / 2 + prev.panY;
        const wx = (mx - oldOriginX) / oldScale;
        const wy = (my - oldOriginY) / oldScale;
        const newPanX = mx - wx * newScale - (canvasSize.width - terrain.widthM * newScale) / 2;
        const newPanY = my - wy * newScale - (canvasSize.height - terrain.heightM * newScale) / 2;
        return { zoom: nextZoom, panX: newPanX, panY: newPanY };
      });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [canvasSize, terrain.widthM, terrain.heightM]);

  // 警告クリック時に拡大表示中なら該当座標を画面中央へ自動パン
  useEffect(() => {
    if (
      !highlightedViolation ||
      highlightedViolation.x === null ||
      highlightedViolation.y === null
    ) {
      return;
    }
    const targetX = highlightedViolation.x;
    const targetY = highlightedViolation.y;
    setCamera((prev) => {
      if (prev.zoom <= 1.01) return prev;
      const baseScale = Math.min(
        canvasSize.width / terrain.widthM,
        canvasSize.height / terrain.heightM,
      );
      const scale = baseScale * prev.zoom;
      const rawPanX = (terrain.widthM * 0.5 - targetX) * scale;
      const rawPanY = (terrain.heightM * 0.5 - targetY) * scale;
      const maxPanX = canvasSize.width * prev.zoom * 0.65;
      const maxPanY = canvasSize.height * prev.zoom * 0.65;
      return {
        zoom: prev.zoom,
        panX: Math.max(-maxPanX, Math.min(maxPanX, rawPanX)),
        panY: Math.max(-maxPanY, Math.min(maxPanY, rawPanY)),
      };
    });
  }, [highlightedViolation, canvasSize.width, canvasSize.height, terrain.widthM, terrain.heightM]);

  const zoomByButton = (factor: number) => {
    setCamera((prev) => {
      const dynMaxZoom = Math.max(DEFAULT_MAX_ZOOM, Math.min(18.0, terrain.widthM / 500));
      const nextZoom = Math.max(MIN_ZOOM, Math.min(dynMaxZoom, prev.zoom * factor));
      if (nextZoom === MIN_ZOOM) return { zoom: 1, panX: 0, panY: 0 };
      const ratio = nextZoom / prev.zoom;
      return { zoom: nextZoom, panX: prev.panX * ratio, panY: prev.panY * ratio };
    });
  };

  const snapRadiusM = ALIGNMENT_PARAMS.snapRadiusPx / Math.max(1e-4, transform.scale);

  // スナップ候補
  const hoverSnap = useMemo(() => {
    if (!hoverWorld) return null;
    const exclude =
      activeAnchor?.chainId && (activeAnchor.endpoint === 'start' || activeAnchor.endpoint === 'end')
        ? { chainId: activeAnchor.chainId, endpoint: activeAnchor.endpoint }
        : undefined;
    return findSnapTarget(
      hoverWorld,
      chains,
      stageEndpoints,
      snapRadiusM,
      exclude,
      activeAnchor !== null,
    );
  }, [hoverWorld, chains, stageEndpoints, snapRadiusM, activeAnchor]);

  // プレビュー提案線形（起点・終点・途中ノードとも既存道路と接線一致で滑らかに分岐・合流、Shift押下で直線）
  const previewGeometry = useMemo(() => {
    if (!activeAnchor || !hoverWorld) return null;
    const target = hoverSnap ? { x: hoverSnap.x, y: hoverSnap.y } : hoverWorld;
    const dx = target.x - activeAnchor.x;
    const dy = target.y - activeAnchor.y;

    let tan0: { x: number; y: number } | null = null;
    if (activeAnchor.tangentX !== null && activeAnchor.tangentY !== null) {
      if (activeAnchor.endpoint === 'branch') {
        const dot = activeAnchor.tangentX * dx + activeAnchor.tangentY * dy;
        tan0 =
          dot >= 0
            ? { x: activeAnchor.tangentX, y: activeAnchor.tangentY }
            : { x: -activeAnchor.tangentX, y: -activeAnchor.tangentY };
      } else {
        tan0 = { x: activeAnchor.tangentX, y: activeAnchor.tangentY };
      }
    }

    let tan1: { x: number; y: number } | null = null;
    if (
      !shiftDown &&
      hoverSnap &&
      (hoverSnap.chainId || hoverSnap.stageEndpoint) &&
      hoverSnap.tangentX !== null &&
      hoverSnap.tangentY !== null
    ) {
      if (hoverSnap.endpoint === 'branch') {
        const dot = hoverSnap.tangentX * dx + hoverSnap.tangentY * dy;
        tan1 =
          dot >= 0
            ? { x: hoverSnap.tangentX, y: hoverSnap.tangentY }
            : { x: -hoverSnap.tangentX, y: -hoverSnap.tangentY };
      } else {
        tan1 = { x: -hoverSnap.tangentX, y: -hoverSnap.tangentY };
      }
    }

    return proposeRoadSegment(
      { x: activeAnchor.x, y: activeAnchor.y },
      tan0,
      target,
      shiftDown,
      tan1,
    );
  }, [activeAnchor, hoverWorld, hoverSnap, shiftDown]);

  // メイン描画
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = canvasSize;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#dde5ee';
    ctx.fillRect(0, 0, width, height);

    ctx.drawImage(
      baseCanvas,
      transform.originX,
      transform.originY,
      transform.drawW,
      transform.drawH,
    );

    // A（西麓）・B（東麓）および高速道路起点・終点の既存アプローチ道路をフェーズ規格で描画
    const drawExistingRoad = (
      from: { x: number; y: number },
      to: { x: number; y: number },
      laneSpec: LaneSpecId,
    ) => {
      const p0 = worldToScreen(from.x, from.y);
      const p1 = worldToScreen(to.x, to.y);
      const spec = LANE_SPECS[laneSpec];
      const roadW = Math.max(5.5, Math.min(13, spec.widthM * 0.72));
      const color =
        laneSpec === 'one_half_lane'
          ? '#94a3b8'
          : spec.isExpressway
            ? '#15803d'
            : '#475569';
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = roadW + 3.4;
      ctx.lineCap = 'butt';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = roadW;
      ctx.stroke();

      if (laneSpec !== 'one_half_lane') {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.strokeStyle = spec.isExpressway ? '#f8fafc' : 'rgba(248, 250, 252, 0.9)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([]);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawExistingRoad(
      stageEndpoints.startApproachFrom,
      stageEndpoints.start,
      stageEndpoints.approachLaneSpec,
    );
    drawExistingRoad(
      stageEndpoints.end,
      stageEndpoints.endApproachTo,
      stageEndpoints.approachLaneSpec,
    );
    if (stageEndpoints.expressway) {
      drawExistingRoad(
        stageEndpoints.expressway.startApproachFrom,
        stageEndpoints.expressway.start,
        stageEndpoints.expressway.approachLaneSpec,
      );
      drawExistingRoad(
        stageEndpoints.expressway.end,
        stageEndpoints.expressway.endApproachTo,
        stageEndpoints.expressway.approachLaneSpec,
      );
    }

    // 既存チェーン群（路面色＝規格、中央線揃え、登坂方向自動判定、テーパー接続、地図記号風構造表現）
    const selSet = new Set(selectedSegmentIndices);
    const zoomBoost = 1 + (camera.zoom - 1) * 0.3;
    const lanePx = 3.2 * zoomBoost;
    const displayChains = dragPreviewChain
      ? chains.map((c) => (c.id === dragPreviewChain.id ? dragPreviewChain : c))
      : chains;

    for (const chain of displayChains) {
      const isChainSelected = chain.id === selectedChainId;
      // 各区間のプロファイル（勾配方向・左右幅・色・車線）を事前算出
      const profiles: SegmentRoadProfile[] = chain.segments.map((seg, i) => {
        const n0 = chain.nodes[i];
        const n1 = chain.nodes[i + 1];
        const e0 = n0
          ? sampleTerrain(terrain, n0.x, n0.y).elevationM + n0.elevationOffsetM
          : 0;
        const e1 = n1
          ? sampleTerrain(terrain, n1.x, n1.y).elevationM + n1.elevationOffsetM
          : 0;
        return getSegmentRoadProfile(seg.laneSpec, e1 >= e0);
      });

      for (let i = 0; i < chain.segments.length; i++) {
        const seg = chain.segments[i];
        const pts = seg.geometry?.points;
        const n0 = chain.nodes[i];
        const n1 = chain.nodes[i + 1];
        const drawPts =
          pts && pts.length >= 2
            ? pts
            : n0 && n1
              ? [
                  { x: n0.x, y: n0.y, radiusM: Infinity },
                  { x: n1.x, y: n1.y, radiusM: Infinity },
                ]
              : [];
        if (drawPts.length < 2) continue;

        const isSelected = isChainSelected && selSet.has(i);
        const isSharp = Boolean(seg.geometry?.isSharpWarning);
        const isChainReversed =
          chain.nodes.length >= 2 && chain.nodes[0].x > chain.nodes[chain.nodes.length - 1].x;
        const evalSegIdx = isChainReversed ? chain.segments.length - 1 - i : i;
        const isWarnSeg =
          highlightedViolation !== null &&
          highlightedViolation.segmentIndex !== null &&
          (highlightedViolation.chainId
            ? chain.id === highlightedViolation.chainId &&
              highlightedViolation.segmentIndex === i
            : highlightedViolation.segmentIndex === evalSegIdx);
        const prof = profiles[i];
        const prevProf = i > 0 ? profiles[i - 1] : null;
        const nextProf = i < profiles.length - 1 ? profiles[i + 1] : null;

        // 累積距離（ワールド m）
        const cumM: number[] = [0];
        for (let k = 1; k < drawPts.length; k++) {
          cumM.push(
            cumM[k - 1] + Math.hypot(drawPts[k].x - drawPts[k - 1].x, drawPts[k].y - drawPts[k - 1].y),
          );
        }
        const totalLenM = Math.max(1, cumM[cumM.length - 1]);
        const maxTaperM = Math.min(42, totalLenM * 0.28);

        const startWidthDiffers =
          prevProf !== null &&
          (Math.abs(prevProf.leftLanes - prof.leftLanes) > 0.01 ||
            Math.abs(prevProf.rightLanes - prof.rightLanes) > 0.01);
        const endWidthDiffers =
          nextProf !== null &&
          (Math.abs(nextProf.leftLanes - prof.leftLanes) > 0.01 ||
            Math.abs(nextProf.rightLanes - prof.rightLanes) > 0.01);
        const startMidLeft = prevProf ? (prevProf.leftLanes + prof.leftLanes) * 0.5 : prof.leftLanes;
        const startMidRight = prevProf ? (prevProf.rightLanes + prof.rightLanes) * 0.5 : prof.rightLanes;
        const endMidLeft = nextProf ? (nextProf.leftLanes + prof.leftLanes) * 0.5 : prof.leftLanes;
        const endMidRight = nextProf ? (nextProf.rightLanes + prof.rightLanes) * 0.5 : prof.rightLanes;

        const screenPts = drawPts.map((pt) => worldToScreen(pt.x, pt.y));
        const leftNormals: Array<{ x: number; y: number }> = [];
        const leftWidthsPx: number[] = [];
        const rightWidthsPx: number[] = [];
        const inTaper: boolean[] = [];

        for (let k = 0; k < screenPts.length; k++) {
          const prev = screenPts[Math.max(0, k - 1)];
          const next = screenPts[Math.min(screenPts.length - 1, k + 1)];
          const dx = next.x - prev.x;
          const dy = next.y - prev.y;
          const len = Math.hypot(dx, dy) || 1;
          // スクリーン座標（Y下向き）での進行方向左側法線 = (dy/len, -dx/len)
          leftNormals.push({ x: dy / len, y: -dx / len });

          const d = cumM[k];
          const dEnd = totalLenM - d;
          let lLanes = prof.leftLanes;
          let rLanes = prof.rightLanes;
          let taper = false;

          if (startWidthDiffers && d < maxTaperM) {
            const s = smoothstep(d / maxTaperM);
            lLanes = startMidLeft + (prof.leftLanes - startMidLeft) * s;
            rLanes = startMidRight + (prof.rightLanes - startMidRight) * s;
            taper = true;
          } else if (endWidthDiffers && dEnd < maxTaperM) {
            const s = smoothstep(dEnd / maxTaperM);
            lLanes = endMidLeft + (prof.leftLanes - endMidLeft) * s;
            rLanes = endMidRight + (prof.rightLanes - endMidRight) * s;
            taper = true;
          }
          leftWidthsPx.push(lLanes * lanePx);
          rightWidthsPx.push(rLanes * lanePx);
          inTaper.push(taper);
        }

        const buildBandPolygon = (extraPx: number) => {
          ctx.beginPath();
          for (let k = 0; k < screenPts.length; k++) {
            const p = screenPts[k];
            const n = leftNormals[k];
            const w = leftWidthsPx[k] + extraPx;
            const x = p.x + n.x * w;
            const y = p.y + n.y * w;
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          for (let k = screenPts.length - 1; k >= 0; k--) {
            const p = screenPts[k];
            const n = leftNormals[k];
            const w = rightWidthsPx[k] + extraPx;
            ctx.lineTo(p.x - n.x * w, p.y - n.y * w);
          }
          ctx.closePath();
        };

        const traceEdge = (side: 'left' | 'right', extraPx: number) => {
          ctx.beginPath();
          for (let k = 0; k < screenPts.length; k++) {
            const p = screenPts[k];
            const n = leftNormals[k];
            const sign = side === 'left' ? 1 : -1;
            const w = (side === 'left' ? leftWidthsPx[k] : rightWidthsPx[k]) + extraPx;
            const x = p.x + n.x * w * sign;
            const y = p.y + n.y * w * sign;
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        };

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'butt';

        // 1. 警告ハイライト（区間全体を赤枠で囲む）または選択ハイライト（外側黄色帯）
        if (isWarnSeg) {
          buildBandPolygon(7.5);
          ctx.fillStyle = 'rgba(220, 38, 38, 0.28)';
          ctx.fill();
          ctx.setLineDash([]);
          ctx.strokeStyle = '#dc2626';
          ctx.lineWidth = 3.0;
          ctx.stroke();
        } else if (isSelected) {
          buildBandPolygon(4.5);
          ctx.fillStyle = 'rgba(250, 204, 21, 0.85)';
          ctx.fill();
        }

        // 2. 路面ポリゴン（トンネルは半透明にして地中感を出す）
        ctx.save();
        if (seg.structureType === 'tunnel') {
          ctx.globalAlpha = 0.42;
        }
        buildBandPolygon(0);
        ctx.fillStyle = prof.surfaceColor;
        ctx.fill();
        ctx.restore();

        // 3. 車線区画線（テーパー遷移区間は中央線のみ残し、外側車線線は非表示）
        ctx.save();
        if (seg.structureType === 'tunnel') {
          ctx.globalAlpha = 0.55;
        }
        for (const m of prof.markings) {
          const offPx = m.offsetLanes * lanePx;
          ctx.beginPath();
          let penDown = false;
          for (let k = 0; k < screenPts.length; k++) {
            if (inTaper[k] && m.offsetLanes !== 0) {
              penDown = false;
              continue;
            }
            const p = screenPts[k];
            const n = leftNormals[k];
            const x = p.x + n.x * offPx;
            const y = p.y + n.y * offPx;
            if (!penDown) {
              ctx.moveTo(x, y);
              penDown = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
          if (m.kind === 'center_solid') {
            ctx.setLineDash([]);
            ctx.strokeStyle = 'rgba(255,255,255,0.95)';
            ctx.lineWidth = Math.max(1.3, 0.44 * lanePx);
          } else if (m.kind === 'center_orange') {
            ctx.setLineDash([]);
            ctx.strokeStyle = '#f97316';
            ctx.lineWidth = Math.max(1.3, 0.4 * lanePx);
          } else if (m.kind === 'center_dash') {
            ctx.setLineDash([5 * zoomBoost, 4 * zoomBoost]);
            ctx.strokeStyle = 'rgba(255,255,255,0.92)';
            ctx.lineWidth = Math.max(1.0, 0.32 * lanePx);
          } else {
            ctx.setLineDash([4 * zoomBoost, 4 * zoomBoost]);
            ctx.strokeStyle = 'rgba(255,255,255,0.85)';
            ctx.lineWidth = Math.max(0.9, 0.26 * lanePx);
          }
          ctx.stroke();
        }

        // 一方通行の進行方向矢印（路面上に一定間隔で描画）
        if (LANE_SPECS[seg.laneSpec].isOneWay && screenPts.length >= 2) {
          const dirSign = seg.oneWayReversed ? -1 : 1;
          const arrowStepPx = Math.max(32, 54 * zoomBoost);
          let accPx = arrowStepPx * 0.5;
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          for (let k = 1; k < screenPts.length; k++) {
            const pA = screenPts[k - 1];
            const pB = screenPts[k];
            const dPx = Math.hypot(pB.x - pA.x, pB.y - pA.y);
            if (dPx < 1e-3) continue;
            accPx += dPx;
            if (accPx >= arrowStepPx) {
              accPx = 0;
              const mx = (pA.x + pB.x) * 0.5;
              const my = (pA.y + pB.y) * 0.5;
              const ang = Math.atan2((pB.y - pA.y) * dirSign, (pB.x - pA.x) * dirSign);
              const sz = Math.max(4.5, 1.55 * lanePx);
              ctx.save();
              ctx.translate(mx, my);
              ctx.rotate(ang);
              ctx.beginPath();
              ctx.moveTo(sz, 0);
              ctx.lineTo(-sz * 0.7, -sz * 0.65);
              ctx.lineTo(-sz * 0.35, 0);
              ctx.lineTo(-sz * 0.7, sz * 0.65);
              ctx.closePath();
              ctx.fill();
              ctx.restore();
            }
          }
        }
        ctx.restore();

        // 4. 地図記号風の構造表現（側面線・点線・坑口・橋梁欄干）
        if (seg.structureType === 'earthwork') {
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(255,255,255,0.88)';
          ctx.lineWidth = 1.2;
          traceEdge('left', 0.4);
          ctx.stroke();
          traceEdge('right', 0.4);
          ctx.stroke();
        } else if (seg.structureType === 'bridge') {
          // 橋梁：両側面の高欄（濃い二重実線）＋両端の「ハの字」ウィング
          ctx.setLineDash([]);
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 3.4;
          traceEdge('left', 1.6);
          ctx.stroke();
          traceEdge('right', 1.6);
          ctx.stroke();

          ctx.strokeStyle = '#0f766e';
          ctx.lineWidth = 2.0;
          traceEdge('left', 1.6);
          ctx.stroke();
          traceEdge('right', 1.6);
          ctx.stroke();

          // 両端の橋台ウィング（ハの字）
          const drawBridgeEnd = (idx: number, dirSign: 1 | -1) => {
            const p = screenPts[idx];
            const n = leftNormals[idx];
            // 進行方向接線 t = (-n.y, n.x)
            const tx = -n.y * dirSign;
            const ty = n.x * dirSign;
            const wing = 5.5 * Math.min(1.3, zoomBoost);
            const lw = leftWidthsPx[idx] + 1.6;
            const rw = rightWidthsPx[idx] + 1.6;
            const lx = p.x + n.x * lw;
            const ly = p.y + n.y * lw;
            const rx = p.x - n.x * rw;
            const ry = p.y - n.y * rw;
            ctx.beginPath();
            ctx.moveTo(lx, ly);
            ctx.lineTo(lx + (tx * 0.7 + n.x * 0.7) * wing, ly + (ty * 0.7 + n.y * 0.7) * wing);
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx + (tx * 0.7 - n.x * 0.7) * wing, ry + (ty * 0.7 - n.y * 0.7) * wing);
            ctx.stroke();
          };
          const prevSeg = i > 0 ? chain.segments[i - 1] : null;
          const nextSeg = i < chain.segments.length - 1 ? chain.segments[i + 1] : null;
          if (prevSeg?.structureType !== 'bridge') drawBridgeEnd(0, -1);
          if (nextSeg?.structureType !== 'bridge') drawBridgeEnd(screenPts.length - 1, 1);
        } else if (seg.structureType === 'tunnel') {
          // トンネル：両側破線＋両端に坑口マーク（] [）
          ctx.strokeStyle = '#1e293b';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([5, 4]);
          traceEdge('left', 0.8);
          ctx.stroke();
          traceEdge('right', 0.8);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.lineWidth = 2.2;
          const drawPortal = (idx: number, dirSign: 1 | -1) => {
            const p = screenPts[idx];
            const n = leftNormals[idx];
            const tx = -n.y * dirSign;
            const ty = n.x * dirSign;
            const lw = leftWidthsPx[idx] + 2.6;
            const rw = rightWidthsPx[idx] + 2.6;
            const lip = 4.2 * Math.min(1.3, zoomBoost);
            const lx = p.x + n.x * lw;
            const ly = p.y + n.y * lw;
            const rx = p.x - n.x * rw;
            const ry = p.y - n.y * rw;
            ctx.beginPath();
            ctx.moveTo(lx + tx * lip, ly + ty * lip);
            ctx.lineTo(lx, ly);
            ctx.lineTo(rx, ry);
            ctx.lineTo(rx + tx * lip, ry + ty * lip);
            ctx.stroke();
          };
          const prevSeg = i > 0 ? chain.segments[i - 1] : null;
          const nextSeg = i < chain.segments.length - 1 ? chain.segments[i + 1] : null;
          if (prevSeg?.structureType !== 'tunnel') drawPortal(0, -1);
          if (nextSeg?.structureType !== 'tunnel') drawPortal(screenPts.length - 1, 1);
        }

        // 5. 急カーブ警告（赤い縁取り）
        if (isSharp) {
          ctx.setLineDash([]);
          ctx.strokeStyle = '#dc2626';
          ctx.lineWidth = 2.6;
          traceEdge('left', 1.4);
          ctx.stroke();
          traceEdge('right', 1.4);
          ctx.stroke();
        }

        // 6. 区間番号バッジ（中点に控えめに表示）
        const midPt = screenPts[Math.floor(screenPts.length / 2)];
        if (midPt) {
          const label = String(evalSegIdx + 1);
          const r = isSelected || isWarnSeg ? 9.5 : 8;
          ctx.beginPath();
          ctx.arc(midPt.x, midPt.y, r, 0, Math.PI * 2);
          ctx.fillStyle = isWarnSeg
            ? '#dc2626'
            : isSelected
              ? '#ca8a04'
              : 'rgba(15, 23, 42, 0.78)';
          ctx.fill();
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, midPt.x, midPt.y + 0.5);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
        }

        ctx.restore();
      }

      for (let i = 0; i < chain.nodes.length; i++) {
        const node = chain.nodes[i];
        const isEndpoint = i === 0 || i === chain.nodes.length - 1;
        const isNodeSelected = isChainSelected && selectedNodeId === node.id;
        const p = worldToScreen(node.x, node.y);
        ctx.beginPath();
        ctx.arc(p.x, p.y, isNodeSelected ? 7.5 : isEndpoint ? 6 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isNodeSelected ? '#facc15' : isEndpoint ? '#0284c7' : '#0f172a';
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    // 選択中の警告地点マーカー（区間警告・点警告とも目立つターゲットリング＋吹き出しを表示）
    if (
      highlightedViolation &&
      highlightedViolation.x !== null &&
      highlightedViolation.y !== null
    ) {
      const hp = worldToScreen(highlightedViolation.x, highlightedViolation.y);
      ctx.save();
      // 外側ハローリング
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 26, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.16)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ef4444';
      ctx.stroke();

      // 内側ターゲットリング＋白縁中心点
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 13, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 11.5, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#dc2626';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // 短い警告吹き出しラベル（画面内に収まるようクランプ）
      const rawMsg = highlightedViolation.message;
      const label = rawMsg.length > 26 ? `${rawMsg.slice(0, 26)}…` : rawMsg;
      ctx.font = '700 11px sans-serif';
      const tw = ctx.measureText(label).width;
      const boxW = tw + 16;
      const boxH = 22;
      const bx = Math.max(8, Math.min(width - boxW - 8, hp.x - boxW * 0.5));
      const by = hp.y - 42 >= 8 ? hp.y - 42 - boxH : Math.min(height - boxH - 8, hp.y + 32);

      // 引き出し線
      ctx.beginPath();
      ctx.moveTo(hp.x, hp.y - (by < hp.y ? 26 : -26));
      ctx.lineTo(Math.max(bx + 8, Math.min(bx + boxW - 8, hp.x)), by < hp.y ? by + boxH : by);
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = 'rgba(153, 27, 27, 0.94)';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 8, by + boxH * 0.5);
      ctx.restore();
    }

    // プレビュー提案曲線
    if (activeAnchor && previewGeometry && previewGeometry.points.length >= 2) {
      const pts = previewGeometry.points;
      const startChain = activeAnchor.chainId
        ? chains.find((c) => c.id === activeAnchor.chainId)
        : null;
      const startNodeOffset =
        startChain && startChain.nodes.length > 0
          ? activeAnchor.endpoint === 'start'
            ? startChain.nodes[0].elevationOffsetM
            : startChain.nodes[startChain.nodes.length - 1].elevationOffsetM
          : 0;
      const constraint = checkDraftPlacementConstraints({
        designSpeedId: defaultDesignSpeed,
        laneSpecId: defaultLaneSpec,
        structureType: defaultStructureType,
        geometry: previewGeometry,
        terrain,
        startElevOffsetM: startNodeOffset,
        endElevOffsetM: targetElevOffsetM,
      });
      const isBlocked = !constraint.allowed;
      const isRedPreview = isBlocked || previewGeometry.isSharpWarning;

      const p0 = worldToScreen(pts[0].x, pts[0].y);
      const lastPt = pts[pts.length - 1];
      const lp = worldToScreen(lastPt.x, lastPt.y);

      // 曲線設計時の接線補助点線（始点・終点の接線ガイドと交点PI）
      if (previewGeometry.mode === 'clothoid') {
        const sx = pts[0].x;
        const sy = pts[0].y;
        const ex = lastPt.x;
        const ey = lastPt.y;
        const stx = previewGeometry.startTangentX;
        const sty = previewGeometry.startTangentY;
        const etx = previewGeometry.endTangentX;
        const ety = previewGeometry.endTangentY;
        const chord = Math.hypot(ex - sx, ey - sy);

        // 始点接線 (s + t1 * st) と終点逆接線 (e - t2 * et) の交点PIを算出
        const det = stx * ety - sty * etx;
        let piX: number | null = null;
        let piY: number | null = null;
        if (Math.abs(det) > 0.05 && chord > 10) {
          const dx = ex - sx;
          const dy = ey - sy;
          const t1 = (dx * ety - dy * etx) / det;
          const t2 = (dx * sty - dy * stx) / det;
          const maxLeg = chord * 1.45;
          if (t1 > 8 && t2 > 8 && t1 < maxLeg && t2 < maxLeg) {
            piX = sx + stx * t1;
            piY = sy + sty * t1;
          }
        }

        ctx.save();
        ctx.strokeStyle = isRedPreview
          ? 'rgba(220, 38, 38, 0.55)'
          : 'rgba(14, 165, 233, 0.72)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 4]);
        ctx.lineCap = 'butt';

        if (piX !== null && piY !== null) {
          const piScr = worldToScreen(piX, piY);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(piScr.x, piScr.y);
          ctx.lineTo(lp.x, lp.y);
          ctx.stroke();

          ctx.setLineDash([]);
          ctx.fillStyle = isRedPreview
            ? 'rgba(220, 38, 38, 0.75)'
            : 'rgba(14, 165, 233, 0.85)';
          ctx.beginPath();
          ctx.arc(piScr.x, piScr.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // 交点が出ない（S字・ほぼ平行）場合は始点接線と終点逆接線をそれぞれ補助点線で表示
          const guideLen = Math.max(60, Math.min(chord * 0.55, 320));
          const g1 = worldToScreen(sx + stx * guideLen, sy + sty * guideLen);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(g1.x, g1.y);
          ctx.stroke();

          const g2 = worldToScreen(ex - etx * guideLen, ey - ety * guideLen);
          ctx.beginPath();
          ctx.moveTo(lp.x, lp.y);
          ctx.lineTo(g2.x, g2.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      for (let k = 1; k < pts.length; k++) {
        const pk = worldToScreen(pts[k].x, pts[k].y);
        ctx.lineTo(pk.x, pk.y);
      }
      ctx.strokeStyle = isRedPreview ? '#dc2626' : '#0284c7';
      ctx.lineWidth = isBlocked ? 5 : 4;
      ctx.setLineDash([9, 6]);
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      const ap = worldToScreen(activeAnchor.x, activeAnchor.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(ap.x, ap.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = isBlocked ? '#dc2626' : '#0ea5e9';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();

      const gradePct = constraint.avgGradePct;
      const rText = Number.isFinite(previewGeometry.minRadiusM)
        ? `R${Math.round(previewGeometry.minRadiusM)}m`
        : '直線';
      const parts = [`${Math.round(previewGeometry.arcLengthM)}m`, rText];
      if (targetElevOffsetM !== 0) {
        parts.push(`${targetElevOffsetM > 0 ? '+' : ''}${targetElevOffsetM}m`);
      }
      parts.push(`${gradePct.toFixed(1)}%`);
      const info = parts.join(' / ');

      ctx.save();
      ctx.font = 'bold 13px system-ui, sans-serif';
      const lines = isBlocked ? [info, ...constraint.reasons] : [info];
      const maxTw = Math.max(...lines.map((line) => ctx.measureText(line).width));
      const boxW = maxTw + 16;
      const lineH = 19;
      const boxH = lines.length * lineH + 8;
      const lx = Math.min(width - boxW - 8, Math.max(8, lp.x + 12));
      const ly = Math.max(boxH + 8, lp.y - 12);
      ctx.fillStyle = isRedPreview
        ? 'rgba(185, 28, 28, 0.94)'
        : 'rgba(15, 23, 42, 0.9)';
      ctx.fillRect(lx, ly - boxH, boxW, boxH);
      ctx.fillStyle = '#ffffff';
      for (let li = 0; li < lines.length; li++) {
        ctx.font = li === 0 ? 'bold 13px system-ui, sans-serif' : 'bold 12px system-ui, sans-serif';
        ctx.fillText(lines[li], lx + 8, ly - boxH + 17 + li * lineH);
      }
      ctx.restore();
    }

    // スナップ候補リング
    if (hoverSnap) {
      const sp = worldToScreen(hoverSnap.x, hoverSnap.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 13, 0, Math.PI * 2);
      ctx.strokeStyle = '#0ea5e9';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    // 固定端点 A / B
    const drawEndpoint = (ep: typeof stageEndpoints.start, color: string) => {
      const p = worldToScreen(ep.x, ep.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.font = 'bold 14px system-ui, sans-serif';
      const tw = ctx.measureText(ep.label).width;
      const lx = Math.max(6, Math.min(width - tw - 14, p.x + 12));
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillRect(lx, p.y - 21, tw + 10, 21);
      ctx.fillStyle = '#0f172a';
      ctx.fillText(ep.label, lx + 5, p.y - 5);
      ctx.restore();
    };
    drawEndpoint(stageEndpoints.start, '#16a34a');
    drawEndpoint(stageEndpoints.end, '#ea580c');

    // 道路同士の立体交差・干渉マーカー
    for (const cr of crossings) {
      const cp = worldToScreen(cr.x, cr.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = cr.isConflict ? 'rgba(220, 38, 38, 0.92)' : 'rgba(22, 163, 74, 0.88)';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cr.isConflict ? '×' : '立', cp.x, cp.y + 0.5);
      ctx.restore();
    }

    // 第3期：高速道路用の起点・終点マーカー
    if (stageEndpoints.expressway) {
      for (const ep of [stageEndpoints.expressway.start, stageEndpoints.expressway.end]) {
        const sp = worldToScreen(ep.x, ep.y);
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2);
        ctx.fillStyle = '#15803d';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.font = 'bold 12px system-ui, sans-serif';
        const tw = ctx.measureText(ep.label).width;
        const bx = Math.max(6, Math.min(width - tw - 14, sp.x - tw * 0.5 - 4));
        const by = Math.max(20, sp.y - 14);
        ctx.fillStyle = 'rgba(21, 128, 61, 0.92)';
        ctx.fillRect(bx, by - 14, tw + 10, 18);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(ep.label, bx + 5, by - 1);
        ctx.restore();
      }
    }

    // 分割予定マーカー（単一区間クリック地点）
    if (splitMarker) {
      const sp = worldToScreen(splitMarker.x, splitMarker.y);
      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(8, 0);
      ctx.lineTo(0, 8);
      ctx.lineTo(-8, 0);
      ctx.closePath();
      ctx.fillStyle = '#f97316';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    }

    // 選択中の中間ノードに接線回転ハンドルを表示
    if (selectedChainId && selectedNodeId) {
      const selChain = displayChains.find((c) => c.id === selectedChainId);
      const nodeIdx = selChain ? selChain.nodes.findIndex((n) => n.id === selectedNodeId) : -1;
      if (
        selChain &&
        nodeIdx > 0 &&
        nodeIdx < selChain.nodes.length - 1 &&
        !selChain.nodes[nodeIdx].fixed
      ) {
        const node = selChain.nodes[nodeIdx];
        const tan = getNodeTangentInChain(selChain, nodeIdx);
        if (tan) {
          const handleWorldLen = 46 / Math.max(1e-4, transform.scale);
          const pFwd = worldToScreen(
            node.x + tan.x * handleWorldLen,
            node.y + tan.y * handleWorldLen,
          );
          const pBwd = worldToScreen(
            node.x - tan.x * handleWorldLen,
            node.y - tan.y * handleWorldLen,
          );
          ctx.save();
          ctx.strokeStyle = '#0284c7';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(pBwd.x, pBwd.y);
          ctx.lineTo(pFwd.x, pFwd.y);
          ctx.stroke();
          ctx.setLineDash([]);

          for (const hp of [pBwd, pFwd]) {
            ctx.beginPath();
            ctx.arc(hp.x, hp.y, 6, 0, Math.PI * 2);
            ctx.fillStyle = '#0ea5e9';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    // 北方位マーク（↑N）
    ctx.save();
    const nx = width - 26;
    const ny = 58;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(nx, ny, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(nx, ny - 10);
    ctx.lineTo(nx + 4, ny + 1);
    ctx.lineTo(nx, ny - 1);
    ctx.lineTo(nx - 4, ny + 1);
    ctx.closePath();
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', nx, ny + 12);
    ctx.restore();

    // 動的スケールバー（独立した beginPath / save / restore で他要素と干渉しない）
    const scaleCandidates = [50, 100, 200, 500, 1000, 2000];
    const barDistM =
      scaleCandidates.find((d) => d * transform.scale >= 60) ??
      scaleCandidates[scaleCandidates.length - 1];
    const barPx = barDistM * transform.scale;
    const barLabel = barDistM >= 1000 ? `${barDistM / 1000} km` : `${barDistM} m`;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillRect(10, height - 32, Math.max(barPx + 16, 68), 22);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(18, height - 15);
    ctx.lineTo(18 + barPx, height - 15);
    ctx.moveTo(18, height - 19);
    ctx.lineTo(18, height - 12);
    ctx.moveTo(18 + barPx, height - 19);
    ctx.lineTo(18 + barPx, height - 12);
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(barLabel, 18 + barPx / 2, height - 19);
    ctx.restore();
  }, [
    baseCanvas,
    canvasSize,
    transform,
    worldToScreen,
    terrain,
    stageEndpoints,
    chains,
    dragPreviewChain,
    activeAnchor,
    defaultDesignSpeed,
    defaultLaneSpec,
    defaultStructureType,
    selectedChainId,
    selectedSegmentIndices,
    selectedNodeId,
    splitMarker,
    crossings,
    highlightedViolation,
    previewGeometry,
    hoverSnap,
    targetElevOffsetM,
  ]);

  const toWorld = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
  };

  const findSegmentHit = (wx: number, wy: number): { chainId: string; segIdx: number } | null => {
    const hitDistM = 11 / Math.max(1e-4, transform.scale);
    let best: { chainId: string; segIdx: number; dist: number } | null = null;
    for (const chain of chains) {
      for (let i = 0; i < chain.segments.length; i++) {
        const pts = chain.segments[i].geometry?.points ?? [chain.nodes[i], chain.nodes[i + 1]];
        for (let k = 1; k < pts.length; k++) {
          const p0 = pts[k - 1];
          const p1 = pts[k];
          if (!p0 || !p1) continue;
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const lenSq = dx * dx + dy * dy;
          const t =
            lenSq < 1e-6
              ? 0
              : Math.max(0, Math.min(1, ((wx - p0.x) * dx + (wy - p0.y) * dy) / lenSq));
          const d = Math.hypot(wx - (p0.x + t * dx), wy - (p0.y + t * dy));
          if (d < hitDistM && (!best || d < best.dist)) {
            best = { chainId: chain.id, segIdx: i, dist: d };
          }
        }
      }
    }
    return best ? { chainId: best.chainId, segIdx: best.segIdx } : null;
  };

  const findTangentHandleHit = (
    wx: number,
    wy: number,
  ): { chainId: string; nodeId: string; nodeX: number; nodeY: number; side: 1 | -1 } | null => {
    if (!selectedChainId || !selectedNodeId) return null;
    const selChain = chains.find((c) => c.id === selectedChainId);
    if (!selChain) return null;
    const nodeIdx = selChain.nodes.findIndex((n) => n.id === selectedNodeId);
    if (nodeIdx <= 0 || nodeIdx >= selChain.nodes.length - 1 || selChain.nodes[nodeIdx].fixed) {
      return null;
    }
    const node = selChain.nodes[nodeIdx];
    const tan = getNodeTangentInChain(selChain, nodeIdx);
    if (!tan) return null;

    const handleWorldLen = 46 / Math.max(1e-4, transform.scale);
    const hitDistM = 12 / Math.max(1e-4, transform.scale);
    const fwdX = node.x + tan.x * handleWorldLen;
    const fwdY = node.y + tan.y * handleWorldLen;
    if (Math.hypot(fwdX - wx, fwdY - wy) <= hitDistM) {
      return { chainId: selChain.id, nodeId: node.id, nodeX: node.x, nodeY: node.y, side: 1 };
    }
    const bwdX = node.x - tan.x * handleWorldLen;
    const bwdY = node.y - tan.y * handleWorldLen;
    if (Math.hypot(bwdX - wx, bwdY - wy) <= hitDistM) {
      return { chainId: selChain.id, nodeId: node.id, nodeX: node.x, nodeY: node.y, side: -1 };
    }
    return null;
  };

  const findNodeHit = (
    wx: number,
    wy: number,
  ): { chainId: string; nodeId: string; draggable: boolean } | null => {
    const hitDistM = 12 / Math.max(1e-4, transform.scale);
    for (const chain of chains) {
      for (let i = 0; i < chain.nodes.length; i++) {
        const node = chain.nodes[i];
        if (Math.hypot(node.x - wx, node.y - wy) <= hitDistM) {
          const draggable = i > 0 && i < chain.nodes.length - 1 && !node.fixed;
          return { chainId: chain.id, nodeId: node.id, draggable };
        }
      }
    }
    return null;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // 右クリックドラッグ・中ボタンドラッグ・Space+左ドラッグで地図移動（パン）
    if (e.button === 2 || e.button === 1 || (e.button === 0 && spaceDown)) {
      if (e.button !== 2) e.preventDefault();
      panDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origPanX: camera.panX,
        origPanY: camera.panY,
        button: e.button,
        moved: false,
      };
      if (e.button !== 2) setIsPanning(true);
      return;
    }
    const w = toWorld(e);

    if (activeAnchor) {
      const target = hoverSnap ? { x: hoverSnap.x, y: hoverSnap.y } : w;
      const isBranchMerge = hoverSnap?.endpoint === 'branch';
      const dx = target.x - activeAnchor.x;
      const dy = target.y - activeAnchor.y;
      const useStraight = e.shiftKey || shiftDown;

      let tan0: { x: number; y: number } | null = null;
      if (activeAnchor.tangentX !== null && activeAnchor.tangentY !== null) {
        if (activeAnchor.endpoint === 'branch') {
          const dot = activeAnchor.tangentX * dx + activeAnchor.tangentY * dy;
          tan0 =
            dot >= 0
              ? { x: activeAnchor.tangentX, y: activeAnchor.tangentY }
              : { x: -activeAnchor.tangentX, y: -activeAnchor.tangentY };
        } else {
          tan0 = { x: activeAnchor.tangentX, y: activeAnchor.tangentY };
        }
      }

      let tan1: { x: number; y: number } | null = null;
      if (
        !useStraight &&
        hoverSnap &&
        (hoverSnap.chainId || hoverSnap.stageEndpoint) &&
        hoverSnap.tangentX !== null &&
        hoverSnap.tangentY !== null
      ) {
        if (hoverSnap.endpoint === 'branch') {
          const dot = hoverSnap.tangentX * dx + hoverSnap.tangentY * dy;
          tan1 =
            dot >= 0
              ? { x: hoverSnap.tangentX, y: hoverSnap.tangentY }
              : { x: -hoverSnap.tangentX, y: -hoverSnap.tangentY };
        } else {
          tan1 = { x: -hoverSnap.tangentX, y: -hoverSnap.tangentY };
        }
      }

      const geom = proposeRoadSegment(
        { x: activeAnchor.x, y: activeAnchor.y },
        tan0,
        target,
        useStraight,
        tan1,
      );
      if (geom.arcLengthM >= 8) {
        const startChain = activeAnchor.chainId
          ? chains.find((c) => c.id === activeAnchor.chainId)
          : null;
        const startNodeOffset =
          activeAnchor.elevationOffsetM !== undefined
            ? activeAnchor.elevationOffsetM
            : startChain && startChain.nodes.length > 0
              ? activeAnchor.endpoint === 'start'
                ? startChain.nodes[0].elevationOffsetM
                : startChain.nodes[startChain.nodes.length - 1].elevationOffsetM
              : 0;
        const resolvedEndOffset =
          isBranchMerge && hoverSnap?.elevationOffsetM !== undefined
            ? hoverSnap.elevationOffsetM
            : targetElevOffsetM;
        const constraint = checkDraftPlacementConstraints({
          designSpeedId: defaultDesignSpeed,
          laneSpecId: defaultLaneSpec,
          structureType: defaultStructureType,
          geometry: geom,
          terrain,
          startElevOffsetM: startNodeOffset,
          endElevOffsetM: resolvedEndOffset,
        });
        if (!constraint.allowed) {
          return;
        }
        const lastPt = geom.points[geom.points.length - 1];
        onCommitSegment(
          activeAnchor,
          { x: lastPt.x, y: lastPt.y },
          geom,
          resolvedEndOffset,
          hoverSnap,
        );
        setTargetElevOffsetM(0);
      }
      return;
    }

    // 選択中ノードの接線ハンドルドラッグを最優先
    const tanHit = findTangentHandleHit(w.x, w.y);
    if (tanHit) {
      const initAngle =
        tanHit.side === 1
          ? Math.atan2(w.y - tanHit.nodeY, w.x - tanHit.nodeX)
          : Math.atan2(tanHit.nodeY - w.y, tanHit.nodeX - w.x);
      tangentDragRef.current = {
        ...tanHit,
        moved: false,
        lastAngleRad: initAngle,
      };
      return;
    }

    const snap = findSnapTarget(w, chains, stageEndpoints, snapRadiusM);
    if (snap) {
      onClearSelection();
      onSetAnchor(snap);
      return;
    }

    // 中間ノード（区間境界）のドラッグ移動・選択を区間クリックより優先
    const nodeHit = findNodeHit(w.x, w.y);
    if (nodeHit && nodeHit.draggable) {
      nodeDragRef.current = {
        chainId: nodeHit.chainId,
        nodeId: nodeHit.nodeId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
        lastX: w.x,
        lastY: w.y,
      };
      return;
    }

    const segHit = findSegmentHit(w.x, w.y);
    if (segHit) {
      const selectMode = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single';
      const hitChain = chains.find((c) => c.id === segHit.chainId);
      const splitFraction = hitChain
        ? projectPointFractionOnSegment(hitChain, segHit.segIdx, w.x, w.y)
        : 0.5;
      onSelectSegment(
        segHit.chainId,
        segHit.segIdx,
        selectMode,
        {
          x: e.clientX,
          y: e.clientY,
        },
        splitFraction,
      );
      return;
    }

    if (nodeHit) {
      onSelectNode(nodeHit.chainId, nodeHit.nodeId);
      return;
    }

    onClearSelection();
    onSetAnchor({ x: w.x, y: w.y, tangentX: null, tangentY: null });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tangentDragRef.current) {
      const drag = tangentDragRef.current;
      const w = toWorld(e);
      const dx = drag.side === 1 ? w.x - drag.nodeX : drag.nodeX - w.x;
      const dy = drag.side === 1 ? w.y - drag.nodeY : drag.nodeY - w.y;
      if (Math.hypot(dx, dy) > 2) {
        drag.moved = true;
        drag.lastAngleRad = Math.atan2(dy, dx);
        const targetChain = chains.find((c) => c.id === drag.chainId);
        if (targetChain) {
          const rotated = rotateNodeTangentInChain(
            targetChain,
            drag.nodeId,
            drag.lastAngleRad,
            stageEndpoints,
          );
          if (rotated) setDragPreviewChain(rotated);
        }
      }
      return;
    }
    if (nodeDragRef.current) {
      const drag = nodeDragRef.current;
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (!drag.moved && Math.hypot(dx, dy) >= 4) {
        drag.moved = true;
      }
      if (drag.moved) {
        const w = toWorld(e);
        drag.lastX = w.x;
        drag.lastY = w.y;
        const targetChain = chains.find((c) => c.id === drag.chainId);
        if (targetChain) {
          const movedChain = moveNodeInChain(
            targetChain,
            drag.nodeId,
            w.x,
            w.y,
            stageEndpoints,
            { widthM: terrain.widthM, heightM: terrain.heightM },
          );
          if (movedChain) setDragPreviewChain(movedChain);
        }
      }
      return;
    }
    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      if (!panDragRef.current.moved && Math.hypot(dx, dy) >= 4) {
        panDragRef.current.moved = true;
        setIsPanning(true);
      }
      if (panDragRef.current.moved) {
        const origPanX = panDragRef.current.origPanX;
        const origPanY = panDragRef.current.origPanY;
        setCamera((prev) => {
          const maxPanX = canvasSize.width * prev.zoom * 0.65;
          const maxPanY = canvasSize.height * prev.zoom * 0.65;
          return {
            ...prev,
            panX: Math.max(-maxPanX, Math.min(maxPanX, origPanX + dx)),
            panY: Math.max(-maxPanY, Math.min(maxPanY, origPanY + dy)),
          };
        });
        return;
      }
    }
    setHoverWorld(toWorld(e));
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tangentDragRef.current) {
      const drag = tangentDragRef.current;
      tangentDragRef.current = null;
      setDragPreviewChain(null);
      if (drag.moved) {
        onRotateNodeTangent(drag.chainId, drag.nodeId, drag.lastAngleRad);
      }
      return;
    }
    if (nodeDragRef.current) {
      const drag = nodeDragRef.current;
      nodeDragRef.current = null;
      setDragPreviewChain(null);
      if (drag.moved) {
        onMoveNode(drag.chainId, drag.nodeId, drag.lastX, drag.lastY);
      } else {
        onSelectNode(drag.chainId, drag.nodeId);
      }
      return;
    }
    if (panDragRef.current && panDragRef.current.button === 2 && panDragRef.current.moved) {
      suppressContextMenuRef.current = true;
    }
    if (e.button === 2 && panDragRef.current && !panDragRef.current.moved) {
      suppressContextMenuRef.current = false;
    }
    panDragRef.current = null;
    setIsPanning(false);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (suppressContextMenuRef.current) {
      suppressContextMenuRef.current = false;
      return;
    }
    onSetAnchor(null);
    onClearSelection();
  };

  const hoverInfo = useMemo(() => {
    if (!hoverWorld) return null;
    const s = sampleTerrain(terrain, hoverWorld.x, hoverWorld.y);
    // ホバー中の道路区間があれば規格・構造を取得
    let segLabel: string | null = null;
    const hitDistM = 12 / Math.max(1e-4, transform.scale);
    let bestDist = hitDistM;
    for (const chain of chains) {
      for (let i = 0; i < chain.segments.length; i++) {
        const pts = chain.segments[i].geometry?.points ?? [chain.nodes[i], chain.nodes[i + 1]];
        for (let k = 1; k < pts.length; k++) {
          const p0 = pts[k - 1];
          const p1 = pts[k];
          if (!p0 || !p1) continue;
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const lenSq = dx * dx + dy * dy;
          const t =
            lenSq < 1e-6
              ? 0
              : Math.max(0, Math.min(1, ((hoverWorld.x - p0.x) * dx + (hoverWorld.y - p0.y) * dy) / lenSq));
          const d = Math.hypot(hoverWorld.x - (p0.x + t * dx), hoverWorld.y - (p0.y + t * dy));
          if (d < bestDist) {
            bestDist = d;
            const seg = chain.segments[i];
            segLabel = `区間${i + 1}: ${LANE_SPECS[seg.laneSpec].shortLabel}・${STRUCTURE_PARAMS.labels[seg.structureType]}`;
          }
        }
      }
    }
    return {
      x: hoverWorld.x,
      y: hoverWorld.y,
      elevationM: s.elevationM,
      slopeDeg: s.slopeDeg,
      isSea: Boolean(s.isSea),
      geologyLabel: GEOLOGY_PARAMS[s.geology].shortLabel,
      segLabel,
    };
  }, [terrain, hoverWorld, chains, transform.scale]);

  return (
    <div className="map-canvas-wrap">
      <div ref={innerRef} className="map-canvas-inner">
        <canvas
          ref={canvasRef}
          width={canvasSize.width}
          height={canvasSize.height}
          className={`map-canvas ${isPanning ? 'panning' : spaceDown ? 'can-pan' : ''}`}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => {
            setHoverWorld(null);
            panDragRef.current = null;
            nodeDragRef.current = null;
            tangentDragRef.current = null;
            setDragPreviewChain(null);
            setIsPanning(false);
          }}
          onContextMenu={handleContextMenu}
        />
        <button
          type="button"
          className="map-clear-btn"
          onClick={onClearAllDesign}
          disabled={chains.length === 0 && activeAnchor === null}
          title="設計をリセット"
          aria-label="設計削除"
        >
          ×
        </button>
        <div className="map-zoom-controls">
          <button type="button" onClick={() => zoomByButton(1.25)} title="拡大">
            ＋
          </button>
          <span className="zoom-label">{Math.round(camera.zoom * 100)}%</span>
          <button type="button" onClick={() => zoomByButton(1 / 1.25)} title="縮小">
            －
          </button>
          <button
            type="button"
            onClick={() => setCamera({ zoom: 1, panX: 0, panY: 0 })}
            title="全体表示に戻す"
          >
            全体
          </button>
        </div>
        {terrain.sourceAttribution && (
          <div className="map-attribution">
            <a
              href="https://maps.gsi.go.jp/development/ichiran.html"
              target="_blank"
              rel="noopener noreferrer"
            >
              {terrain.sourceAttribution}
            </a>
          </div>
        )}
      </div>
      <div className="map-legend">
        {showGeology && (
          <div className="legend-group">
            {Object.values(GEOLOGY_PARAMS).map((g) => (
              <span key={g.id} className="legend-item">
                <i className="swatch" style={{ background: g.color }} />
                {g.shortLabel}
              </span>
            ))}
          </div>
        )}
        <div className="legend-group">
          <span className="legend-item">
            <i className="swatch-line" style={{ background: '#94a3b8' }} />
            1.5車線
          </span>
          <span className="legend-item">
            <i className="swatch-line" style={{ background: '#475569' }} />
            一般道
          </span>
          <span className="legend-item">
            <i className="swatch-line" style={{ background: '#15803d' }} />
            高速
          </span>
          <span className="legend-item">
            <i className="swatch-sym sym-bridge" />
            橋梁
          </span>
          <span className="legend-item">
            <i className="swatch-sym sym-tunnel" />
            トンネル
          </span>
        </div>
        <span className="legend-coord">
          Shift:直線 / ↑↓:高さ / 境界ドラッグ:移動 / 右ドラッグ:地図移動
          {hoverInfo?.segLabel
            ? ` ｜ ${hoverInfo.segLabel}`
            : hoverInfo
              ? hoverInfo.isSea
                ? ' ｜ 海上'
                : ` ｜ ${hoverInfo.elevationM.toFixed(0)}m / ${hoverInfo.slopeDeg.toFixed(1)}°`
              : ''}
        </span>
      </div>
    </div>
  );
};
