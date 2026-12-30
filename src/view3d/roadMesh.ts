import * as THREE from 'three';
import { LANE_SPECS, VIEW3D_PARAMS } from '../config/parameters';
import { computeChainAlignment, type StageEndpoints } from '../core/draftNetwork';
import { sampleTerrain } from '../core/terrain';
import type {
  AlignmentResult,
  AlignmentSample,
  LaneSpecId,
  RoadChain,
  StructureType,
  TerrainGrid,
} from '../core/types';
import { worldToScene } from './terrainMesh';

function getCachedAlignment(
  chain: RoadChain,
  terrain: TerrainGrid,
  cache?: Map<string, AlignmentResult>,
): AlignmentResult {
  const hit = cache?.get(chain.id);
  if (hit) return hit;
  const al = computeChainAlignment(chain, terrain);
  cache?.set(chain.id, al);
  return al;
}

interface MaterialPool {
  std(
    color: string,
    opts?: {
      roughness?: number;
      metalness?: number;
      flatShading?: boolean;
      side?: THREE.Side;
      emissive?: string;
      emissiveIntensity?: number;
    },
  ): THREE.MeshStandardMaterial;
  basic(color: string, side?: THREE.Side): THREE.MeshBasicMaterial;
  roadStopMat(): THREE.MeshBasicMaterial;
  stopSignMat(): THREE.MeshStandardMaterial;
}

function createMaterialPool(): MaterialPool {
  const stdMap = new Map<string, THREE.MeshStandardMaterial>();
  const basicMap = new Map<string, THREE.MeshBasicMaterial>();
  let roadStop: THREE.MeshBasicMaterial | null = null;
  let stopSign: THREE.MeshStandardMaterial | null = null;

  return {
    std(color, opts = {}) {
      const roughness = opts.roughness ?? 0.85;
      const metalness = opts.metalness ?? 0;
      const flatShading = opts.flatShading ?? false;
      const side = opts.side ?? THREE.FrontSide;
      const emissive = opts.emissive ?? '';
      const emissiveIntensity = opts.emissiveIntensity ?? 0;
      const key = `${color}|${roughness}|${metalness}|${flatShading}|${side}|${emissive}|${emissiveIntensity}`;
      let mat = stdMap.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color,
          roughness,
          metalness,
          flatShading,
          side,
          ...(emissive ? { emissive: new THREE.Color(emissive), emissiveIntensity } : {}),
        });
        stdMap.set(key, mat);
      }
      return mat;
    },
    basic(color, side = THREE.FrontSide) {
      const key = `${color}|${side}`;
      let mat = basicMap.get(key);
      if (!mat) {
        mat = new THREE.MeshBasicMaterial({ color, side });
        basicMap.set(key, mat);
      }
      return mat;
    },
    roadStopMat() {
      if (roadStop) return roadStop;
      if (typeof document === 'undefined') {
        roadStop = new THREE.MeshBasicMaterial({ color: '#f8fafc', side: THREE.DoubleSide });
        return roadStop;
      }
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '900 66px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('止', 64, 48);
        ctx.fillText('ま', 64, 128);
        ctx.fillText('れ', 64, 208);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      roadStop = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      return roadStop;
    },
    stopSignMat() {
      if (stopSign) return stopSign;
      if (typeof document === 'undefined') {
        stopSign = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.4 });
        return stopSign;
      }
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, 256, 256);
        ctx.beginPath();
        ctx.moveTo(16, 28);
        ctx.lineTo(240, 28);
        ctx.lineTo(128, 232);
        ctx.closePath();
        ctx.fillStyle = '#dc2626';
        ctx.fill();
        ctx.lineWidth = 14;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(32, 40);
        ctx.lineTo(224, 40);
        ctx.lineTo(128, 214);
        ctx.closePath();
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#dc2626';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = '900 44px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('止まれ', 128, 96);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      stopSign = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.2,
        roughness: 0.4,
        side: THREE.DoubleSide,
      });
      return stopSign;
    },
  };
}

export interface TunnelPortalOpening {
  /** 坑口中心の 2D ワールド座標 */
  x: number;
  y: number;
  /** 坑口路面の設計標高 (m) */
  designElev: number;
  /** トンネル内側へ向かう 2D 単位ベクトル */
  inDirX: number;
  inDirY: number;
  /** 坑口開口の片側幅 (m) */
  halfWidthM: number;
  /** トンネルアーチ高さ (m) */
  archHeightM: number;
}

export interface RoadFootprint {
  x: number;
  y: number;
  designElev: number;
  groundElev: number;
  halfWidthM: number;
  slopeFootM: number;
  structureType: StructureType;
  /** 地形を切り下げる対象か（土工・アプローチ・トンネル坑口直前） */
  carveTerrain: boolean;
  /** 急勾配で切り下げるか */
  steepCut: boolean;
}

interface LaneHalfProfile {
  leftM: number;
  rightM: number;
  leftLanes: number;
  rightLanes: number;
}

interface RoadFrame {
  pos: THREE.Vector3;
  worldX: number;
  worldY: number;
  groundElev: number;
  designElev: number;
  leftVec: THREE.Vector3; // XZ 平面の進行方向左側単位ベクトル
  forwardVec: THREE.Vector3;
  leftWidthM: number;
  rightWidthM: number;
  leftLanes: number;
  rightLanes: number;
  inTransition: boolean;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  stationM: number;
  /** 交差点スロープ馴染ませによる左側法線方向 1m あたりの標高変化 (m/m) */
  crossSlopeYPerM?: number;
  /** 交差点内部の白線・法面トリム対象か */
  inJunction?: boolean;
  /** 交差点＋横断歩道帯の中央線・車線線トリム対象か */
  inCrosswalk?: boolean;
  /** 交差点盤面内側での滑らかな沈み込み量 (m, 負値) */
  junctionSinkM?: number;
  /** 双設トンネル坑口テーパー対応の中央分離帯片側幅 (m) */
  medianHalfM?: number;
}

function getRoadSurfaceColor(laneSpec: LaneSpecId): string {
  if (laneSpec === 'one_half_lane') return '#7c8798';
  // 3Dでは高速道路も一般道と同じアスファルト色とする
  return '#3f4854';
}

/** 高速道路3車線以上の中央分離帯片側幅 (m) */
export function getExpresswayMedianHalfM(laneSpec: LaneSpecId): number {
  if (
    laneSpec === 'exp_three_lane_climbing' ||
    laneSpec === 'exp_four_lane' ||
    laneSpec === 'exp_five_lane_climbing'
  ) {
    return 1.6;
  }
  return 0;
}

/** 4〜5車線トンネルは上下線別の双設トンネル（2車線または3車線×2本）として分離 */
export function isTwinTunnelSpec(laneSpec: LaneSpecId): boolean {
  return (
    laneSpec === 'four_lane' ||
    laneSpec === 'exp_four_lane' ||
    laneSpec === 'exp_five_lane_climbing'
  );
}

/** 双設トンネルの上下線チューブ中心の片側オフセット基準 (m) */
export const TWIN_TUNNEL_HALF_SEP_M = 8.0;

export interface TwinTunnelLayout {
  /** 左チューブ中心の道路中心からのオフセット (+leftVec 方向, m) */
  leftCenterM: number;
  /** 右チューブ中心の道路中心からのオフセット (-leftVec 方向, 正値, m) */
  rightCenterM: number;
  /** 左チューブ路面半幅 (m) */
  leftTubeHalfW: number;
  /** 右チューブ路面半幅 (m) */
  rightTubeHalfW: number;
  leftLanes: number;
  rightLanes: number;
}

/**
 * 4〜5車線双設トンネルの左右チューブ中心位置・路面半幅を返す。
 * 2本の内壁間に 7m 以上の岩盤柱を確保し、坑口面壁やマウンドが互いに干渉しない配置とする。
 */
export function getTwinTunnelLayout(
  laneSpec: LaneSpecId,
  isUphillForward: boolean,
): TwinTunnelLayout {
  if (laneSpec === 'exp_five_lane_climbing') {
    if (isUphillForward) {
      return {
        leftCenterM: 9.0,
        rightCenterM: 7.5,
        leftTubeHalfW: 5.25,
        rightTubeHalfW: 3.6,
        leftLanes: 3,
        rightLanes: 2,
      };
    }
    return {
      leftCenterM: 7.5,
      rightCenterM: 9.0,
      leftTubeHalfW: 3.6,
      rightTubeHalfW: 5.25,
      leftLanes: 2,
      rightLanes: 3,
    };
  }
  return {
    leftCenterM: 8.0,
    rightCenterM: 8.0,
    leftTubeHalfW: 3.6,
    rightTubeHalfW: 3.6,
    leftLanes: 2,
    rightLanes: 2,
  };
}

function getLaneProfile(laneSpec: LaneSpecId, isUphillForward: boolean): LaneHalfProfile {
  const halfTotal = LANE_SPECS[laneSpec].widthM / 2;
  switch (laneSpec) {
    case 'one_half_lane':
      return { leftM: halfTotal, rightM: halfTotal, leftLanes: 1, rightLanes: 1 };
    case 'two_lane':
    case 'exp_two_lane':
      return { leftM: halfTotal, rightM: halfTotal, leftLanes: 1, rightLanes: 1 };
    case 'three_lane_climbing':
    case 'exp_three_lane_climbing': {
      // 上り側に 1 車線多く配分（日本の左側通行：上りなら左、下りなら右）
      const wide = (LANE_SPECS[laneSpec].widthM * 2) / 3;
      const narrow = LANE_SPECS[laneSpec].widthM / 3;
      return isUphillForward
        ? { leftM: wide, rightM: narrow, leftLanes: 2, rightLanes: 1 }
        : { leftM: narrow, rightM: wide, leftLanes: 1, rightLanes: 2 };
    }
    case 'four_lane':
    case 'exp_four_lane':
      return { leftM: halfTotal, rightM: halfTotal, leftLanes: 2, rightLanes: 2 };
    case 'oneway_two_lane':
    case 'exp_oneway_two_lane':
      return { leftM: halfTotal, rightM: halfTotal, leftLanes: 1, rightLanes: 1 };
    case 'oneway_three_lane_climbing':
    case 'exp_oneway_three_lane_climbing':
      return { leftM: halfTotal, rightM: halfTotal, leftLanes: 2, rightLanes: 1 };
    case 'exp_five_lane_climbing': {
      const wide = (LANE_SPECS[laneSpec].widthM * 3) / 5;
      const narrow = (LANE_SPECS[laneSpec].widthM * 2) / 5;
      return isUphillForward
        ? { leftM: wide, rightM: narrow, leftLanes: 3, rightLanes: 2 }
        : { leftM: narrow, rightM: wide, leftLanes: 2, rightLanes: 3 };
    }
  }
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * 2 点列 (leftEdge, rightEdge) を結ぶリボン BufferGeometry を作成
 */
function buildRibbonGeometry(
  leftPts: THREE.Vector3[],
  rightPts: THREE.Vector3[],
): THREE.BufferGeometry {
  const n = leftPts.length;
  const positions = new Float32Array(n * 2 * 3);
  const indices: number[] = [];

  for (let i = 0; i < n; i++) {
    const lp = leftPts[i];
    const rp = rightPts[i];
    positions[i * 6] = lp.x;
    positions[i * 6 + 1] = lp.y;
    positions[i * 6 + 2] = lp.z;
    positions[i * 6 + 3] = rp.x;
    positions[i * 6 + 4] = rp.y;
    positions[i * 6 + 5] = rp.z;

    if (i < n - 1) {
      const a = i * 2;
      const b = i * 2 + 1;
      const c = (i + 1) * 2;
      const d = (i + 1) * 2 + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * 路面上の任意オフセット（中央線・車線線・路肩線）に細い線を敷く
 */
function buildMarkingMesh(
  frames: RoadFrame[],
  offsetFn: (f: RoadFrame) => number | null,
  lineWidthM: number,
  color: string,
  dashed: boolean,
  trimInCrosswalk = false,
): THREE.Mesh | null {
  const positions: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;
  const lift = VIEW3D_PARAMS.roadSurfaceLiftM + VIEW3D_PARAMS.markingLiftM;

  for (let i = 0; i < frames.length - 1; i++) {
    const f0 = frames[i];
    const f1 = frames[i + 1];
    if (f0.inJunction || f1.inJunction) continue;
    if (trimInCrosswalk && (f0.inCrosswalk || f1.inCrosswalk)) continue;
    const o0 = offsetFn(f0);
    const o1 = offsetFn(f1);
    if (o0 === null || o1 === null) continue;

    // 破線は距離ベースで 10m 描画 / 10m 空白
    if (dashed) {
      const midStation = (f0.stationM + f1.stationM) * 0.5;
      if (Math.floor(midStation / 12) % 2 === 1) continue;
    }

    const hw = lineWidthM * 0.5;
    const cs0 = f0.crossSlopeYPerM ?? 0;
    const cs1 = f1.crossSlopeYPerM ?? 0;
    const p0L = f0.pos.clone().addScaledVector(f0.leftVec, o0 + hw);
    const p0R = f0.pos.clone().addScaledVector(f0.leftVec, o0 - hw);
    const p1L = f1.pos.clone().addScaledVector(f1.leftVec, o1 + hw);
    const p1R = f1.pos.clone().addScaledVector(f1.leftVec, o1 - hw);
    p0L.y += lift + (o0 + hw) * cs0;
    p0R.y += lift + (o0 - hw) * cs0;
    p1L.y += lift + (o1 + hw) * cs1;
    p1R.y += lift + (o1 - hw) * cs1;

    positions.push(
      p0L.x, p0L.y, p0L.z,
      p0R.x, p0R.y, p0R.z,
      p1L.x, p1L.y, p1L.z,
      p1R.x, p1R.y, p1R.z,
    );
    indices.push(
      vertCount, vertCount + 1, vertCount + 2,
      vertCount + 1, vertCount + 3, vertCount + 2,
    );
    vertCount += 4;
  }

  if (vertCount === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  return new THREE.Mesh(geom, mat);
}

/**
 * 土工（切土・盛土）の側面メッシュを生成。
 * - 内縁を路面端よりわずかに内側 (-0.12m)・下 (-0.02m) に重ね、道と法面の隙間を完全ゼロにする。
 * - 盛土側：水平な路肩天端 (+1.5m) から一定勾配 (1:1.5) で地表下まで下ろす台形断面。
 * - 切土側：路肩 (+0.8m) から掘削外縁を越える自然地形へ同じ法面色 (#73855d) で直接貫入させ、
 *   不自然な天端キャップや背後の溝・ねじれをなくす。
 */
function buildSideSlopeMesh(
  frames: RoadFrame[],
  terrain: TerrainGrid,
  side: 'left' | 'right',
): THREE.Group {
  const group = new THREE.Group();
  const sign = side === 'left' ? 1 : -1;

  // 交差点内部（inJunction）は他道路と干渉するため法面を分割してスキップする
  const runs: RoadFrame[][] = [];
  let curRun: RoadFrame[] = [];
  for (const f of frames) {
    if (f.inJunction) {
      if (curRun.length >= 2) runs.push(curRun);
      curRun = [];
    } else {
      curRun.push(f);
    }
  }
  if (curRun.length >= 2) runs.push(curRun);

  for (const runFrames of runs) {
    group.add(buildSideSlopeRun(runFrames, terrain, side, sign));
  }
  return group;
}

function buildSideSlopeRun(
  frames: RoadFrame[],
  terrain: TerrainGrid,
  side: 'left' | 'right',
  sign: number,
): THREE.Group {
  const group = new THREE.Group();
  const innerPts: THREE.Vector3[] = [];
  const shoulderPts: THREE.Vector3[] = [];
  const outerPts: THREE.Vector3[] = [];

  for (const f of frames) {
    const halfW = side === 'left' ? f.leftWidthM : f.rightWidthM;
    const cs = f.crossSlopeYPerM ?? 0;
    const edgeSlopeDy = sign * halfW * cs;
    // 路面端より 0.12m 内側に重ねて隙間を完全に防ぐ
    const innerOffset = Math.max(0.1, halfW - 0.12);
    const roadEdge = f.pos.clone().addScaledVector(f.leftVec, sign * innerOffset);
    roadEdge.y += VIEW3D_PARAMS.roadSurfaceLiftM - 0.02 + sign * innerOffset * cs;

    const edgeWX = f.worldX + f.leftVec.x * sign * halfW;
    const edgeWY = f.worldY + f.leftVec.z * sign * halfW;
    const edgeGround = sampleTerrain(terrain, edgeWX, edgeWY).elevationM;
    const edgeDesignElev = f.designElev + edgeSlopeDy;
    const cutDepth = edgeGround - edgeDesignElev;

    if (cutDepth > 0.35) {
      // 切土側：狭い路肩平場 (+0.8m) から掘削外縁の自然地形へ法面をそのまま接続
      const shoulderPt = f.pos.clone().addScaledVector(f.leftVec, sign * (halfW + 0.8));
      shoulderPt.y += VIEW3D_PARAMS.roadSurfaceLiftM - 0.05 + edgeSlopeDy;

      // 地形掘削の底幅 (halfW + 4.2m)＋立ち上がり (cutDepth * 0.85) を越えて自然地形へ確実に刺す
      const topDist = halfW + 4.2 + Math.max(1.5, cutDepth * 0.85) + 2.5;
      const topWX = f.worldX + f.leftVec.x * sign * topDist;
      const topWY = f.worldY + f.leftVec.z * sign * topDist;
      const topGround = sampleTerrain(terrain, topWX, topWY).elevationM;
      const topElev = Math.max(edgeDesignElev + 0.5, topGround - 0.35);

      innerPts.push(roadEdge);
      shoulderPts.push(shoulderPt);
      outerPts.push(worldToScene(terrain, topWX, topWY, topElev));
    } else {
      // 盛土側：水平な路肩天端 (+1.5m) → 一定勾配 (1:1.5) の法面で台形断面を形成
      const shoulderWidth = 1.5;
      const shoulderPt = f.pos.clone().addScaledVector(f.leftVec, sign * (halfW + shoulderWidth));
      shoulderPt.y += VIEW3D_PARAMS.roadSurfaceLiftM - 0.02 + edgeSlopeDy;

      const fillH = Math.max(1.2, edgeDesignElev - edgeGround);
      const slopeRatio = 1.5;
      const slopeRun = Math.min(32, (fillH + 2.2) * slopeRatio);
      const footWX = f.worldX + f.leftVec.x * sign * (halfW + shoulderWidth + slopeRun);
      const footWY = f.worldY + f.leftVec.z * sign * (halfW + shoulderWidth + slopeRun);
      const footGround = sampleTerrain(terrain, footWX, footWY).elevationM;
      // 一定勾配 1:1.5 に沿いつつ地表下へ確実に貫入させる
      const footElev = Math.min(footGround - 2.5, edgeDesignElev - slopeRun / slopeRatio);

      innerPts.push(roadEdge);
      shoulderPts.push(shoulderPt);
      outerPts.push(worldToScene(terrain, footWX, footWY, footElev));
    }
  }

  // 路肩天端リボン（台形の上底を際立たせるやや明るい土色）
  const shoulderGeom =
    side === 'left'
      ? buildRibbonGeometry(shoulderPts, innerPts)
      : buildRibbonGeometry(innerPts, shoulderPts);
  const shoulderMat = new THREE.MeshStandardMaterial({
    color: '#889474',
    roughness: 0.94,
    transparent: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  group.add(new THREE.Mesh(shoulderGeom, shoulderMat));

  // 主法面リボン（切土・盛土ともに同じ法面色 #73855d で統一）
  const slopeGeom =
    side === 'left'
      ? buildRibbonGeometry(outerPts, shoulderPts)
      : buildRibbonGeometry(shoulderPts, outerPts);
  const slopeMat = new THREE.MeshStandardMaterial({
    color: '#73855d',
    roughness: 0.92,
    transparent: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  group.add(new THREE.Mesh(slopeGeom, slopeMat));

  return group;
}

/**
 * 高速道路2車線（対面通行）の中央センターポール（ポストコーン）を配置
 */
function buildCenterPoles(frames: RoadFrame[]): THREE.Group {
  const group = new THREE.Group();
  if (frames.length < 2) return group;

  const poleGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.9, 6);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.5 });
  const bandGeo = new THREE.CylinderGeometry(0.125, 0.125, 0.16, 6);
  const bandMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#ffffff',
    emissiveIntensity: 0.18,
    roughness: 0.35,
  });

  const positions: THREE.Vector3[] = [];
  let nextSt = frames[0].stationM + 6;
  for (let i = 1; i < frames.length; i++) {
    const f0 = frames[i - 1];
    const f1 = frames[i];
    if (f0.inJunction || f1.inJunction) {
      while (nextSt <= f1.stationM) nextSt += 12;
      continue;
    }
    while (nextSt <= f1.stationM) {
      const span = Math.max(1e-4, f1.stationM - f0.stationM);
      const t = Math.max(0, Math.min(1, (nextSt - f0.stationM) / span));
      const p = f0.pos.clone().lerp(f1.pos, t);
      p.y += VIEW3D_PARAMS.roadSurfaceLiftM + 0.45;
      positions.push(p);
      nextSt += 12;
    }
  }
  if (positions.length === 0) return group;

  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, positions.length);
  const bandInst = new THREE.InstancedMesh(bandGeo, bandMat, positions.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < positions.length; i++) {
    dummy.position.copy(positions[i]);
    dummy.updateMatrix();
    poleInst.setMatrixAt(i, dummy.matrix);
    dummy.position.y += 0.18;
    dummy.updateMatrix();
    bandInst.setMatrixAt(i, dummy.matrix);
  }
  poleInst.instanceMatrix.needsUpdate = true;
  bandInst.instanceMatrix.needsUpdate = true;
  group.add(poleInst);
  group.add(bandInst);
  return group;
}

/**
 * 高速道路3車線以上の中央分離帯（および双設トンネル坑口手前の中壁テーパー）を生成。
 * 交差点内部はスキップし、横断勾配を反映する。
 */
function buildMedianStrip(
  frames: RoadFrame[],
  baseMedianHalfM: number,
  pool: MaterialPool,
): THREE.Group {
  const group = new THREE.Group();
  if (frames.length < 2) return group;

  const lift = VIEW3D_PARAMS.roadSurfaceLiftM;
  const topH = 0.52;
  const concreteMat = pool.std('#cbd5e1', { roughness: 0.85, side: THREE.DoubleSide });
  const topMat = pool.std('#94a3b8', { roughness: 0.9, side: THREE.DoubleSide });

  let i = 0;
  while (i < frames.length - 1) {
    // 交差点・分離帯幅0以下の区間をスキップして連続サブランに分割
    const m0 = frames[i].medianHalfM ?? baseMedianHalfM;
    const m1 = frames[i + 1].medianHalfM ?? baseMedianHalfM;
    if (frames[i].inJunction || frames[i + 1].inJunction || (m0 <= 0.1 && m1 <= 0.1)) {
      i++;
      continue;
    }
    const run: RoadFrame[] = [frames[i]];
    let j = i + 1;
    while (j < frames.length) {
      if (frames[j].inJunction) break;
      const mj = frames[j].medianHalfM ?? baseMedianHalfM;
      run.push(frames[j]);
      if (mj <= 0.1) break;
      j++;
    }
    i = j;

    if (run.length < 2) continue;
    const topL: THREE.Vector3[] = [];
    const topR: THREE.Vector3[] = [];
    const botL: THREE.Vector3[] = [];
    const botR: THREE.Vector3[] = [];
    for (const f of run) {
      const mHalf = Math.max(0.08, f.medianHalfM ?? baseMedianHalfM);
      const curbW = Math.max(0.05, mHalf - 0.15);
      const cs = f.crossSlopeYPerM ?? 0;
      topL.push(
        f.pos
          .clone()
          .addScaledVector(f.leftVec, curbW)
          .add(new THREE.Vector3(0, lift + topH + curbW * cs, 0)),
      );
      topR.push(
        f.pos
          .clone()
          .addScaledVector(f.leftVec, -curbW)
          .add(new THREE.Vector3(0, lift + topH - curbW * cs, 0)),
      );
      botL.push(
        f.pos
          .clone()
          .addScaledVector(f.leftVec, mHalf)
          .add(new THREE.Vector3(0, lift + mHalf * cs, 0)),
      );
      botR.push(
        f.pos
          .clone()
          .addScaledVector(f.leftVec, -mHalf)
          .add(new THREE.Vector3(0, lift - mHalf * cs, 0)),
      );
    }

    group.add(new THREE.Mesh(buildRibbonGeometry(topL, topR), topMat));
    group.add(new THREE.Mesh(buildRibbonGeometry(botL, topL), concreteMat));
    group.add(new THREE.Mesh(buildRibbonGeometry(topR, botR), concreteMat));
  }
  return group;
}

export interface RoadPierObstacle {
  chainId: string;
  x: number;
  y: number;
  designElev: number;
  halfWidthM: number;
}

export interface PortalPierLayout {
  isPortal: boolean;
  /** 横断方向（leftVec正＝左）の左柱中心オフセット (m) */
  leftColLat: number;
  /** 横断方向（leftVec正＝左）の右柱中心オフセット (m) */
  rightColLat: number;
  /** 横梁の全長 (m) */
  beamWidthM: number;
  /** 横梁の中心オフセット (m) */
  beamCenterLat: number;
}

/**
 * 橋脚予定位置が下の他道路と干渉するか判定し、干渉時は下の道路を左右から跨ぐ
 * 門型橋脚（二股ラーメン橋脚）の柱位置と横梁スパンを算出する。
 */
export function computePortalPierLayout(
  pier: {
    x: number;
    y: number;
    designElev: number;
    leftVecX: number;
    leftVecY: number;
    forwardVecX: number;
    forwardVecY: number;
    leftWidthM: number;
    rightWidthM: number;
    deckThicknessM: number;
  },
  obstacles: RoadPierObstacle[],
  selfChainId: string,
): PortalPierLayout {
  const pierHalfDepth = 2.4; // 橋脚の縦方向厚みマージン
  const defaultHalfW = Math.max(1.4, (pier.leftWidthM + pier.rightWidthM) * 0.275);
  const defaultCenter = (pier.leftWidthM - pier.rightWidthM) * 0.5;

  let hit = false;
  let minLat = Infinity;
  let maxLat = -Infinity;

  // 2パス探索：最初に干渉を検出し、門型柱を広げた位置にも下の道路があればさらに外側へ逃がす
  const checkMargin = 2.0; // 下の道路端からの建築限界安全マージン (m)
  const colHalfW = 1.1; // 門型柱の半幅 (m)
  const beamBottomElev = pier.designElev - pier.deckThicknessM;

  for (const ob of obstacles) {
    if (ob.chainId === selfChainId) continue;
    // 下を通る道路のみ対象（橋桁底面より 1.2m 以上低い道路）
    if (ob.designElev > beamBottomElev - 1.2) continue;

    const dx = ob.x - pier.x;
    const dy = ob.y - pier.y;
    // 縦方向距離（橋脚中心線からの前後距離）
    const fwdDist = Math.abs(dx * pier.forwardVecX + dy * pier.forwardVecY);
    if (fwdDist > ob.halfWidthM + pierHalfDepth + checkMargin) continue;

    // 横断方向オフセット（leftVec 正＝左）
    const lat = dx * pier.leftVecX + dy * pier.leftVecY;
    const obSpan = ob.halfWidthM + checkMargin;
    const obMin = lat - obSpan;
    const obMax = lat + obSpan;

    // 単柱橋脚または橋桁幅の範囲に下の道路が掛かるかチェック
    if (obMax >= defaultCenter - defaultHalfW - 1.5 && obMin <= defaultCenter + defaultHalfW + 1.5) {
      hit = true;
      if (obMin < minLat) minLat = obMin;
      if (obMax > maxLat) maxLat = obMax;
    }
  }

  if (!hit) {
    return {
      isPortal: false,
      leftColLat: defaultCenter,
      rightColLat: defaultCenter,
      beamWidthM: defaultHalfW * 2,
      beamCenterLat: defaultCenter,
    };
  }

  // 広げた柱位置にさらに隣接サンプルが干渉する場合も吸収する
  let leftColLat = Math.max(pier.leftWidthM * 0.55, maxLat + colHalfW);
  let rightColLat = Math.min(-pier.rightWidthM * 0.55, minLat - colHalfW);

  for (const ob of obstacles) {
    if (ob.chainId === selfChainId) continue;
    if (ob.designElev > beamBottomElev - 1.2) continue;
    const dx = ob.x - pier.x;
    const dy = ob.y - pier.y;
    const fwdDist = Math.abs(dx * pier.forwardVecX + dy * pier.forwardVecY);
    if (fwdDist > ob.halfWidthM + pierHalfDepth + checkMargin) continue;

    const lat = dx * pier.leftVecX + dy * pier.leftVecY;
    const obSpan = ob.halfWidthM + checkMargin;
    if (Math.abs(lat - leftColLat) < obSpan + colHalfW) {
      leftColLat = Math.max(leftColLat, lat + obSpan + colHalfW);
    }
    if (Math.abs(lat - rightColLat) < obSpan + colHalfW) {
      rightColLat = Math.min(rightColLat, lat - obSpan - colHalfW);
    }
  }

  const beamCenterLat = (leftColLat + rightColLat) * 0.5;
  const beamWidthM = leftColLat - rightColLat + colHalfW * 2 + 0.4;
  return {
    isPortal: true,
    leftColLat,
    rightColLat,
    beamWidthM,
    beamCenterLat,
  };
}

/**
 * 橋梁の桁・高欄・橋脚を生成（下の道路と干渉する箇所は自動で門型橋脚へ切替、交差点は高欄スキップ）
 */
function buildBridgeStructures(
  frames: RoadFrame[],
  terrain: TerrainGrid,
  pierObstacles: RoadPierObstacle[],
  selfChainId: string,
  pool: MaterialPool,
): THREE.Group {
  const group = new THREE.Group();
  const deckH = VIEW3D_PARAMS.bridgeDeckThicknessM;

  const concreteMat = pool.std('#cbd5e1', { roughness: 0.85, side: THREE.DoubleSide });
  const railMat = pool.std('#0f766e', { roughness: 0.65, side: THREE.DoubleSide });

  // 橋桁底面＆側面（交差点付近は横断勾配を反映し、高欄は交差点内側をスキップ）
  const leftTop: THREE.Vector3[] = [];
  const leftBot: THREE.Vector3[] = [];
  const rightTop: THREE.Vector3[] = [];
  const rightBot: THREE.Vector3[] = [];

  for (const f of frames) {
    const cs = f.crossSlopeYPerM ?? 0;
    const sink = f.junctionSinkM ?? 0;
    const lT = f.pos.clone().addScaledVector(f.leftVec, f.leftWidthM);
    lT.y += VIEW3D_PARAMS.roadSurfaceLiftM + f.leftWidthM * cs + sink;
    const rT = f.pos.clone().addScaledVector(f.leftVec, -f.rightWidthM);
    rT.y += VIEW3D_PARAMS.roadSurfaceLiftM - f.rightWidthM * cs + sink;

    leftTop.push(lT);
    rightTop.push(rT);
    leftBot.push(lT.clone().setY(lT.y - deckH));
    rightBot.push(rT.clone().setY(rT.y - deckH));
  }

  group.add(new THREE.Mesh(buildRibbonGeometry(leftBot, leftTop), concreteMat));
  group.add(new THREE.Mesh(buildRibbonGeometry(rightTop, rightBot), concreteMat));
  group.add(new THREE.Mesh(buildRibbonGeometry(rightBot, leftBot), concreteMat));

  // 高欄（交差点内部 inJunction は貫通防止のためスキップして分割生成）
  let ri = 0;
  while (ri < frames.length - 1) {
    if (frames[ri].inJunction || frames[ri + 1].inJunction) {
      ri++;
      continue;
    }
    const rStart = ri;
    let rEnd = ri + 1;
    while (rEnd < frames.length - 1 && !frames[rEnd].inJunction && !frames[rEnd + 1].inJunction) {
      rEnd++;
    }
    const lRailBot = leftTop.slice(rStart, rEnd + 1);
    const lRailTop = lRailBot.map((p) => p.clone().setY(p.y + 1.2));
    const rRailBot = rightTop.slice(rStart, rEnd + 1);
    const rRailTop = rRailBot.map((p) => p.clone().setY(p.y + 1.2));
    group.add(new THREE.Mesh(buildRibbonGeometry(lRailBot, lRailTop), railMat));
    group.add(new THREE.Mesh(buildRibbonGeometry(rRailTop, rRailBot), railMat));
    ri = rEnd + 1;
  }

  // 一定間隔の橋脚（下の道路と干渉する箇所は門型橋脚へ自動切替、地表 -4m まで貫入させて浮きゼロ）
  const pierMat = pool.std('#94a3b8', { roughness: 0.9 });
  let nextPierStation = frames[0].stationM + VIEW3D_PARAMS.bridgePierIntervalM * 0.5;
  const endStation = frames[frames.length - 1].stationM - 12;

  for (const f of frames) {
    if (f.stationM < nextPierStation || f.stationM > endStation) continue;
    nextPierStation = f.stationM + VIEW3D_PARAMS.bridgePierIntervalM;

    const topY = f.designElev - deckH;
    const width = Math.max(2.8, (f.leftWidthM + f.rightWidthM) * 0.55);
    const centerOffset = (f.leftWidthM - f.rightWidthM) * 0.5;
    const gLeft = sampleTerrain(
      terrain,
      f.worldX + f.leftVec.x * (centerOffset + width * 0.5),
      f.worldY + f.leftVec.z * (centerOffset + width * 0.5),
    ).elevationM;
    const gRight = sampleTerrain(
      terrain,
      f.worldX + f.leftVec.x * (centerOffset - width * 0.5),
      f.worldY + f.leftVec.z * (centerOffset - width * 0.5),
    ).elevationM;
    const groundY = Math.min(f.groundElev, gLeft, gRight) - 4;
    const h = topY - groundY;
    if (h <= 1.5) continue;

    const yaw = Math.atan2(f.forwardVec.x, f.forwardVec.z);
    const portal = computePortalPierLayout(
      {
        x: f.worldX,
        y: f.worldY,
        designElev: f.designElev,
        leftVecX: f.leftVec.x,
        leftVecY: f.leftVec.z,
        forwardVecX: f.forwardVec.x,
        forwardVecY: f.forwardVec.z,
        leftWidthM: f.leftWidthM,
        rightWidthM: f.rightWidthM,
        deckThicknessM: deckH,
      },
      pierObstacles,
      selfChainId,
    );

    if (portal.isPortal) {
      // 門型橋脚（二股ラーメン橋脚）：上部の横梁（クロスビーム）＋左右2本の柱
      const beamH = 2.0;
      const beamGeo = new THREE.BoxGeometry(portal.beamWidthM, beamH, 2.6);
      const beam = new THREE.Mesh(beamGeo, pierMat);
      beam.position.copy(f.pos).addScaledVector(f.leftVec, portal.beamCenterLat);
      beam.position.y = topY - beamH * 0.5;
      beam.rotation.y = yaw;
      group.add(beam);

      for (const colLat of [portal.leftColLat, portal.rightColLat]) {
        const colWX = f.worldX + f.leftVec.x * colLat;
        const colWY = f.worldY + f.leftVec.z * colLat;
        const colGround = sampleTerrain(terrain, colWX, colWY).elevationM - 4;
        const colTop = topY - beamH + 0.2;
        const colH = colTop - colGround;
        if (colH <= 0.5) continue;
        const colGeo = new THREE.BoxGeometry(2.1, colH, 2.4);
        const col = new THREE.Mesh(colGeo, pierMat);
        col.position.copy(f.pos).addScaledVector(f.leftVec, colLat);
        col.position.y = colGround + colH * 0.5;
        col.rotation.y = yaw;
        group.add(col);
      }
    } else {
      const pierGeo = new THREE.BoxGeometry(width, h, 2.4);
      const pier = new THREE.Mesh(pierGeo, pierMat);
      pier.position.copy(f.pos).addScaledVector(f.leftVec, centerOffset);
      pier.position.y = groundY + h * 0.5;
      pier.rotation.y = yaw;
      group.add(pier);
    }
  }

  return group;
}

/**
 * 日本の山岳トンネル（馬蹄形覆工アーチ＋白系内装板＋両脇監査廊＋両脇ナトリウムランプ＋表層マウンド＋アーチ面壁坑口）を生成
 */
function buildTunnelStructures(frames: RoadFrame[], terrain: TerrainGrid): THREE.Group {
  const group = new THREE.Group();
  if (frames.length < 2) return group;

  const archH = VIEW3D_PARAMS.tunnelArchHeightM;
  const sideWallH = 2.1; // 路面から内装板上端までの垂直側壁高さ
  const archRadiusH = Math.max(2.2, archH - sideWallH);
  const archCurveSteps = 10; // 上部半円アーチの分割数
  // 断面プロファイル点数：右脚下端 -> 右側壁上端 -> 半円アーチ -> 左側壁上端 -> 左脚下端
  const profileCount = archCurveSteps + 3;

  // 1. 覆工アーチ（下部＝白系内装板、上部＝コンクリート覆工、ほんのりナトリウム暖色）
  const rings: Array<{ pt: THREE.Vector3; isLowerWall: boolean }[]> = [];
  for (const f of frames) {
    // 高速道路の狭い非常用歩道（幅約 0.28m）の外側に壁を配置し、縁石と完全に噛み合わせる
    const halfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.28;
    const centerShift = (f.leftWidthM - f.rightWidthM) * 0.5;
    const baseElev = VIEW3D_PARAMS.roadSurfaceLiftM;
    const ring: Array<{ pt: THREE.Vector3; isLowerWall: boolean }> = [];

    const makePt = (lat: number, up: number) => {
      const p = f.pos.clone().addScaledVector(f.leftVec, lat + centerShift);
      p.y += baseElev + up;
      return p;
    };

    // 右脚下端（路面下に 0.5m 貫入させて隙間ゼロ）
    ring.push({ pt: makePt(-halfW, -0.5), isLowerWall: true });
    // 上部アーチ（右 0 -> 左 PI）
    for (let s = 0; s <= archCurveSteps; s++) {
      const ang = (s / archCurveSteps) * Math.PI;
      const lat = -Math.cos(ang) * halfW;
      const up = sideWallH + Math.sin(ang) * archRadiusH;
      ring.push({ pt: makePt(lat, up), isLowerWall: s === 0 || s === archCurveSteps });
    }
    // 左脚下端（路面下に 0.5m 貫入）
    ring.push({ pt: makePt(halfW, -0.5), isLowerWall: true });
    rings.push(ring);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const lowerWallCol = new THREE.Color('#d8dee9'); // 白系タイル内装板
  const upperArchCol = new THREE.Color('#7a8490'); // コンクリート覆工

  for (let i = 0; i < rings.length; i++) {
    for (let s = 0; s < profileCount; s++) {
      const { pt, isLowerWall } = rings[i][s];
      positions.push(pt.x, pt.y, pt.z);
      const col = isLowerWall ? lowerWallCol : upperArchCol;
      colors.push(col.r, col.g, col.b);
    }
    if (i < rings.length - 1) {
      for (let s = 0; s < profileCount - 1; s++) {
        const a = i * profileCount + s;
        const b = i * profileCount + s + 1;
        const c = (i + 1) * profileCount + s;
        const d = (i + 1) * profileCount + s + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const archGeo = new THREE.BufferGeometry();
  archGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  archGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  archGeo.setIndex(indices);
  archGeo.computeVertexNormals();

  const archMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    emissive: new THREE.Color('#3b1f05'),
    emissiveIntensity: 0.42,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(archGeo, archMat));

  // 2. 両脇の非常用歩道（高速道路の狭い監査廊・縁石）で路面端と壁の隙間を完全に埋める
  const curbH = 0.24;
  const curbFaceMat = new THREE.MeshStandardMaterial({
    color: '#cbd5e1',
    roughness: 0.85,
    emissive: new THREE.Color('#2a1504'),
    emissiveIntensity: 0.3,
    side: THREE.DoubleSide,
  });
  const curbTopMat = new THREE.MeshStandardMaterial({
    color: '#94a3b8',
    roughness: 0.9,
    emissive: new THREE.Color('#2a1504'),
    emissiveIntensity: 0.3,
    side: THREE.DoubleSide,
  });

  for (const side of ['left', 'right'] as const) {
    const sign = side === 'left' ? 1 : -1;
    const innerBot: THREE.Vector3[] = [];
    const innerTop: THREE.Vector3[] = [];
    const outerTop: THREE.Vector3[] = [];

    for (const f of frames) {
      const edgeW = side === 'left' ? f.leftWidthM : f.rightWidthM;
      const wallHalfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.42;
      const centerShift = (f.leftWidthM - f.rightWidthM) * 0.5;
      const innerLat = sign * Math.max(0.1, edgeW - 0.14);
      const outerLat = sign * wallHalfW + centerShift;

      const pBot = f.pos.clone().addScaledVector(f.leftVec, innerLat);
      pBot.y += VIEW3D_PARAMS.roadSurfaceLiftM - 0.12;
      const pTopIn = f.pos.clone().addScaledVector(f.leftVec, innerLat);
      pTopIn.y += VIEW3D_PARAMS.roadSurfaceLiftM + curbH;
      const pTopOut = f.pos.clone().addScaledVector(f.leftVec, outerLat);
      pTopOut.y += VIEW3D_PARAMS.roadSurfaceLiftM + curbH;

      innerBot.push(pBot);
      innerTop.push(pTopIn);
      outerTop.push(pTopOut);
    }

    const faceGeo =
      side === 'left'
        ? buildRibbonGeometry(innerTop, innerBot)
        : buildRibbonGeometry(innerBot, innerTop);
    const topGeo =
      side === 'left'
        ? buildRibbonGeometry(outerTop, innerTop)
        : buildRibbonGeometry(innerTop, outerTop);
    group.add(new THREE.Mesh(faceGeo, curbFaceMat));
    group.add(new THREE.Mesh(topGeo, curbTopMat));
  }

  // 3. 両脇のオレンジ色ナトリウムランプ（シンプルな発光バーをアーチ左右の肩部に 2 列配置）
  const sodiumBulbMat = new THREE.MeshBasicMaterial({ color: '#ff9d2e' });
  const bulbGeo = new THREE.BoxGeometry(0.28, 0.16, 1.8);

  let nextLightStation = frames[0].stationM + Math.min(10, VIEW3D_PARAMS.tunnelLightIntervalM * 0.45);
  const lastLightStation = frames[frames.length - 1].stationM - 6;

  for (const f of frames) {
    if (f.stationM < nextLightStation || f.stationM > lastLightStation) continue;
    nextLightStation = f.stationM + VIEW3D_PARAMS.tunnelLightIntervalM;

    const halfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.28;
    const centerShift = (f.leftWidthM - f.rightWidthM) * 0.5;
    const yaw = Math.atan2(f.forwardVec.x, f.forwardVec.z);

    // アーチ肩部（左右 35° / 145°）に路面側へ向けたシンプルな発光バーを配置
    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? 1 : -1;
      const shoulderAng = 0.62;
      const lat = sign * Math.cos(shoulderAng) * (halfW - 0.22) + centerShift;
      const up =
        VIEW3D_PARAMS.roadSurfaceLiftM + sideWallH + Math.sin(shoulderAng) * (archRadiusH - 0.22);

      const lamp = new THREE.Mesh(bulbGeo, sodiumBulbMat);
      lamp.position.copy(f.pos).addScaledVector(f.leftVec, lat);
      lamp.position.y += up;
      lamp.rotation.order = 'YXZ';
      lamp.rotation.y = yaw;
      // 左(+X)の下面(-Y)を路面(-X)側へ向けるため -sign で傾ける
      lamp.rotation.z = -sign * 0.55;
      group.add(lamp);
    }
  }

  // 4. 両端の日本の山岳トンネル坑口ポータル（アーチ開口くり抜きコンクリート面壁＋銘板）
  const portalMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.85 });
  const portalTrimMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.8 });
  const plaqueMat = new THREE.MeshStandardMaterial({ color: '#14532d', roughness: 0.5 });

  const portalConfigs = [
    { frame: frames[0], adj: frames[1], outSign: -1 },
    { frame: frames[frames.length - 1], adj: frames[frames.length - 2], outSign: 1 },
  ];

  for (const { frame: pf, adj, outSign } of portalConfigs) {
    const innerHalfW = Math.max(pf.leftWidthM, pf.rightWidthM) + 0.28;
    const centerShift = (pf.leftWidthM - pf.rightWidthM) * 0.5;
    const outerHalfW = innerHalfW + 10.0;
    const outerTopY = archH + 2.6;
    const outerBotY = -10.0;
    const holeBotY = -1.3; // 縦断勾配のある坂でも面壁基礎が路面から飛び出ないよう余裕を持たせて下げる
    // 外側 2.75m〜トンネル内側 5.25m（計 8.0m）まで深く延ばし、開口三角形の背後からチューブ外側が見えるのを防ぐ
    const frontExtent = 2.75;
    const backExtent = 5.25;
    const wallDepth = frontExtent + backExtent;
    const wallCenterZ = -outSign * ((backExtent - frontExtent) * 0.5);

    // 縦断勾配ピッチ角（入口側: pf -> adj、出口側: adj -> pf が進行方向）
    const pFrom = outSign === -1 ? pf : adj;
    const pTo = outSign === -1 ? adj : pf;
    const horizDist = Math.max(0.1, Math.hypot(pTo.worldX - pFrom.worldX, pTo.worldY - pFrom.worldY));
    const pitch = -Math.atan2(pTo.designElev - pFrom.designElev, horizDist);

    // 外枠コンクリート面壁（中央を馬蹄形アーチでくり抜き）
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-outerHalfW, outerBotY);
    wallShape.lineTo(outerHalfW, outerBotY);
    wallShape.lineTo(outerHalfW, outerTopY - 1.2);
    wallShape.lineTo(outerHalfW - 2.2, outerTopY);
    wallShape.lineTo(-(outerHalfW - 2.2), outerTopY);
    wallShape.lineTo(-outerHalfW, outerTopY - 1.2);
    wallShape.closePath();

    const holePath = new THREE.Path();
    holePath.moveTo(-innerHalfW, holeBotY);
    holePath.lineTo(-innerHalfW, sideWallH);
    for (let s = 1; s <= 16; s++) {
      const ang = Math.PI - (s / 16) * Math.PI; // 左 -> 右
      holePath.lineTo(Math.cos(ang) * innerHalfW, sideWallH + Math.sin(ang) * archRadiusH);
    }
    holePath.lineTo(innerHalfW, holeBotY);
    holePath.closePath();
    wallShape.holes.push(holePath);

    const wallGeo = new THREE.ExtrudeGeometry(wallShape, {
      depth: wallDepth,
      bevelEnabled: false,
    });
    wallGeo.translate(0, 0, -wallDepth * 0.5);

    const portalGroup = new THREE.Group();
    portalGroup.position.copy(pf.pos).addScaledVector(pf.leftVec, centerShift);
    portalGroup.position.y += VIEW3D_PARAMS.roadSurfaceLiftM;
    portalGroup.rotation.order = 'YXZ';
    portalGroup.rotation.y = Math.atan2(pf.forwardVec.x, pf.forwardVec.z);
    portalGroup.rotation.x = pitch;

    const wallMesh = new THREE.Mesh(wallGeo, portalMat);
    wallMesh.position.z = wallCenterZ;
    portalGroup.add(wallMesh);

    // 坑口上部の笠木（天端トリム）
    const capGeo = new THREE.BoxGeometry(outerHalfW * 2 - 3.6, 0.55, wallDepth + 0.6);
    const capMesh = new THREE.Mesh(capGeo, portalTrimMat);
    capMesh.position.set(0, outerTopY + 0.2, wallCenterZ);
    portalGroup.add(capMesh);

    // 坑口正面の緑色トンネル銘板（扁額プレート）
    const plaqueGeo = new THREE.BoxGeometry(Math.min(4.8, innerHalfW * 1.05), 0.85, 0.25);
    const plaqueMesh = new THREE.Mesh(plaqueGeo, plaqueMat);
    plaqueMesh.position.set(0, archH + 1.15, outSign * (frontExtent + 0.14));
    portalGroup.add(plaqueMesh);

    group.add(portalGroup);
  }

  // 5. トンネル表層マウンド（山肌被覆シェル）
  // 地形グリッドとの重なりを許容しつつ覆工外側〜左右法面を地中深くまで覆い、隙間・奈落見えを完全に防ぐ
  const moundCols = 7;
  const moundPos: number[] = [];
  const moundIdx: number[] = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const halfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.28;
    const centerShift = (f.leftWidthM - f.rightWidthM) * 0.5;
    const isPortalEnd = i === 0 || i === frames.length - 1;
    // 坑口端は面壁幅 (halfW + 10.0m) を超えないよう揃え、空洞断面の露出を防止する
    const outerSpread = isPortalEnd ? halfW + 9.6 : halfW + 16.0;
    const midSpread = isPortalEnd ? halfW + 6.5 : halfW + 9.0;
    const shoulderSpread = halfW + 3.2;

    const leftFootWX = f.worldX + f.leftVec.x * (outerSpread + centerShift);
    const leftFootWY = f.worldY + f.leftVec.z * (outerSpread + centerShift);
    const leftFootGround = sampleTerrain(terrain, leftFootWX, leftFootWY).elevationM;
    const leftFootElev = isPortalEnd
      ? f.designElev - 8.5
      : Math.min(leftFootGround - 8.0, f.designElev - 12.0);

    const rightFootWX = f.worldX + f.leftVec.x * (-outerSpread + centerShift);
    const rightFootWY = f.worldY + f.leftVec.z * (-outerSpread + centerShift);
    const rightFootGround = sampleTerrain(terrain, rightFootWX, rightFootWY).elevationM;
    const rightFootElev = isPortalEnd
      ? f.designElev - 8.5
      : Math.min(rightFootGround - 8.0, f.designElev - 12.0);

    const profilePts: Array<[number, number]> = [
      [-outerSpread, rightFootElev - f.designElev],
      [-midSpread, sideWallH + 0.2],
      [-shoulderSpread, archH + 1.8],
      [0, archH + 2.8],
      [shoulderSpread, archH + 1.8],
      [midSpread, sideWallH + 0.2],
      [outerSpread, leftFootElev - f.designElev],
    ];

    for (let s = 0; s < moundCols; s++) {
      const [lat, up] = profilePts[s];
      const pt = f.pos.clone().addScaledVector(f.leftVec, lat + centerShift);
      pt.y += VIEW3D_PARAMS.roadSurfaceLiftM + up;
      moundPos.push(pt.x, pt.y, pt.z);
    }

    if (i < frames.length - 1) {
      for (let s = 0; s < moundCols - 1; s++) {
        const a = i * moundCols + s;
        const b = i * moundCols + s + 1;
        const c = (i + 1) * moundCols + s;
        const d = (i + 1) * moundCols + s + 1;
        moundIdx.push(a, b, c, b, d, c);
      }
    }
  }

  const moundGeo = new THREE.BufferGeometry();
  moundGeo.setAttribute('position', new THREE.Float32BufferAttribute(moundPos, 3));
  moundGeo.setIndex(moundIdx);
  const flatMoundGeo = moundGeo.toNonIndexed();
  moundGeo.dispose();
  flatMoundGeo.computeVertexNormals();

  const moundMat = new THREE.MeshStandardMaterial({
    color: '#647c4f',
    roughness: 0.94,
    metalness: 0.02,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  const moundMesh = new THREE.Mesh(flatMoundGeo, moundMat);
  group.add(moundMesh);

  return group;
}

/**
 * トンネル 1 本分の内部構造（覆工アーチ＋非常用歩道＋ナトリウムランプ）のみを生成（双設トンネル用）
 */
function buildTunnelTubeInterior(frames: RoadFrame[]): THREE.Group {
  const group = new THREE.Group();
  if (frames.length < 2) return group;

  const archH = VIEW3D_PARAMS.tunnelArchHeightM;
  const sideWallH = 2.1;
  const archRadiusH = Math.max(2.2, archH - sideWallH);
  const archCurveSteps = 10;
  const profileCount = archCurveSteps + 3;

  // 1. 覆工アーチ
  const rings: Array<{ pt: THREE.Vector3; isLowerWall: boolean }[]> = [];
  for (const f of frames) {
    const halfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.28;
    const baseElev = VIEW3D_PARAMS.roadSurfaceLiftM;
    const ring: Array<{ pt: THREE.Vector3; isLowerWall: boolean }> = [];
    const makePt = (lat: number, up: number) => {
      const p = f.pos.clone().addScaledVector(f.leftVec, lat);
      p.y += baseElev + up;
      return p;
    };
    ring.push({ pt: makePt(-halfW, -0.5), isLowerWall: true });
    for (let s = 0; s <= archCurveSteps; s++) {
      const ang = (s / archCurveSteps) * Math.PI;
      const lat = -Math.cos(ang) * halfW;
      const up = sideWallH + Math.sin(ang) * archRadiusH;
      ring.push({ pt: makePt(lat, up), isLowerWall: s === 0 || s === archCurveSteps });
    }
    ring.push({ pt: makePt(halfW, -0.5), isLowerWall: true });
    rings.push(ring);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const lowerWallCol = new THREE.Color('#d8dee9');
  const upperArchCol = new THREE.Color('#7a8490');
  for (let i = 0; i < rings.length; i++) {
    for (let s = 0; s < profileCount; s++) {
      const { pt, isLowerWall } = rings[i][s];
      positions.push(pt.x, pt.y, pt.z);
      const col = isLowerWall ? lowerWallCol : upperArchCol;
      colors.push(col.r, col.g, col.b);
    }
    if (i < rings.length - 1) {
      for (let s = 0; s < profileCount - 1; s++) {
        const a = i * profileCount + s;
        const b = i * profileCount + s + 1;
        const c = (i + 1) * profileCount + s;
        const d = (i + 1) * profileCount + s + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }
  const archGeo = new THREE.BufferGeometry();
  archGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  archGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  archGeo.setIndex(indices);
  archGeo.computeVertexNormals();
  const archMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    emissive: new THREE.Color('#3b1f05'),
    emissiveIntensity: 0.42,
    side: THREE.DoubleSide,
  });
  group.add(new THREE.Mesh(archGeo, archMat));

  // 2. 両脇の非常用歩道
  const curbH = 0.24;
  const curbFaceMat = new THREE.MeshStandardMaterial({
    color: '#cbd5e1',
    roughness: 0.85,
    emissive: new THREE.Color('#2a1504'),
    emissiveIntensity: 0.3,
    side: THREE.DoubleSide,
  });
  const curbTopMat = new THREE.MeshStandardMaterial({
    color: '#94a3b8',
    roughness: 0.9,
    emissive: new THREE.Color('#2a1504'),
    emissiveIntensity: 0.3,
    side: THREE.DoubleSide,
  });
  for (const side of ['left', 'right'] as const) {
    const sign = side === 'left' ? 1 : -1;
    const innerBot: THREE.Vector3[] = [];
    const innerTop: THREE.Vector3[] = [];
    const outerTop: THREE.Vector3[] = [];
    for (const f of frames) {
      const edgeW = side === 'left' ? f.leftWidthM : f.rightWidthM;
      const wallHalfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.42;
      const innerLat = sign * Math.max(0.1, edgeW - 0.14);
      const outerLat = sign * wallHalfW;
      const pBot = f.pos.clone().addScaledVector(f.leftVec, innerLat);
      pBot.y += VIEW3D_PARAMS.roadSurfaceLiftM - 0.12;
      const pTopIn = f.pos.clone().addScaledVector(f.leftVec, innerLat);
      pTopIn.y += VIEW3D_PARAMS.roadSurfaceLiftM + curbH;
      const pTopOut = f.pos.clone().addScaledVector(f.leftVec, outerLat);
      pTopOut.y += VIEW3D_PARAMS.roadSurfaceLiftM + curbH;
      innerBot.push(pBot);
      innerTop.push(pTopIn);
      outerTop.push(pTopOut);
    }
    group.add(
      new THREE.Mesh(
        side === 'left'
          ? buildRibbonGeometry(innerTop, innerBot)
          : buildRibbonGeometry(innerBot, innerTop),
        curbFaceMat,
      ),
    );
    group.add(
      new THREE.Mesh(
        side === 'left'
          ? buildRibbonGeometry(outerTop, innerTop)
          : buildRibbonGeometry(innerTop, outerTop),
        curbTopMat,
      ),
    );
  }

  // 3. ナトリウムランプ
  const sodiumBulbMat = new THREE.MeshBasicMaterial({ color: '#ff9d2e' });
  const bulbGeo = new THREE.BoxGeometry(0.28, 0.16, 1.8);
  let nextLightStation = frames[0].stationM + Math.min(10, VIEW3D_PARAMS.tunnelLightIntervalM * 0.45);
  const lastLightStation = frames[frames.length - 1].stationM - 6;
  for (const f of frames) {
    if (f.stationM < nextLightStation || f.stationM > lastLightStation) continue;
    nextLightStation = f.stationM + VIEW3D_PARAMS.tunnelLightIntervalM;
    const halfW = Math.max(f.leftWidthM, f.rightWidthM) + 0.28;
    const yaw = Math.atan2(f.forwardVec.x, f.forwardVec.z);
    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? 1 : -1;
      const shoulderAng = 0.62;
      const lat = sign * Math.cos(shoulderAng) * (halfW - 0.22);
      const up =
        VIEW3D_PARAMS.roadSurfaceLiftM + sideWallH + Math.sin(shoulderAng) * (archRadiusH - 0.22);
      const lamp = new THREE.Mesh(bulbGeo, sodiumBulbMat);
      lamp.position.copy(f.pos).addScaledVector(f.leftVec, lat);
      lamp.position.y += up;
      lamp.rotation.order = 'YXZ';
      lamp.rotation.y = yaw;
      lamp.rotation.z = -sign * 0.55;
      group.add(lamp);
    }
  }

  return group;
}

/**
 * 4〜5車線用「双設トンネル」の統合構造物（左右独立アーチ＋2穴一体型坑口ポータル＋一体型表層マウンド）を生成する。
 */
function buildTwinTunnelStructures(
  baseFrames: RoadFrame[],
  leftFrames: RoadFrame[],
  rightFrames: RoadFrame[],
  layout: TwinTunnelLayout,
  terrain: TerrainGrid,
): THREE.Group {
  const group = new THREE.Group();
  if (baseFrames.length < 2) return group;

  // 1. 左右チューブの内部構造（アーチ・歩道・照明）
  group.add(buildTunnelTubeInterior(leftFrames));
  group.add(buildTunnelTubeInterior(rightFrames));

  // 2. 両端の「2穴一体型」坑口ポータル（1枚のコンクリート面壁から2つの馬蹄形アーチを同時にくり抜く）
  const archH = VIEW3D_PARAMS.tunnelArchHeightM;
  const sideWallH = 2.1;
  const archRadiusH = Math.max(2.2, archH - sideWallH);
  const portalMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.85 });
  const portalTrimMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.8 });
  const plaqueMat = new THREE.MeshStandardMaterial({ color: '#14532d', roughness: 0.5 });

  const leftInnerHW = layout.leftTubeHalfW + 0.28;
  const rightInnerHW = layout.rightTubeHalfW + 0.28;
  const leftOuterX = layout.leftCenterM + leftInnerHW + 9.0;
  const rightOuterX = layout.rightCenterM + rightInnerHW + 9.0;
  const outerTopY = archH + 2.8;
  const outerBotY = -10.0;
  const holeBotY = -1.3;
  const frontExtent = 2.75;
  const backExtent = 5.25;
  const wallDepth = frontExtent + backExtent;

  const portalConfigs = [
    { frame: baseFrames[0], adj: baseFrames[1], outSign: -1 },
    { frame: baseFrames[baseFrames.length - 1], adj: baseFrames[baseFrames.length - 2], outSign: 1 },
  ];

  for (const { frame: pf, adj, outSign } of portalConfigs) {
    const wallCenterZ = -outSign * ((backExtent - frontExtent) * 0.5);
    const pFrom = outSign === -1 ? pf : adj;
    const pTo = outSign === -1 ? adj : pf;
    const horizDist = Math.max(0.1, Math.hypot(pTo.worldX - pFrom.worldX, pTo.worldY - pFrom.worldY));
    const pitch = -Math.atan2(pTo.designElev - pFrom.designElev, horizDist);

    const wallShape = new THREE.Shape();
    wallShape.moveTo(-rightOuterX, outerBotY);
    wallShape.lineTo(leftOuterX, outerBotY);
    wallShape.lineTo(leftOuterX, outerTopY - 1.2);
    wallShape.lineTo(leftOuterX - 2.2, outerTopY);
    wallShape.lineTo(-(rightOuterX - 2.2), outerTopY);
    wallShape.lineTo(-rightOuterX, outerTopY - 1.2);
    wallShape.closePath();

    const addArchHole = (cx: number, hw: number) => {
      const hole = new THREE.Path();
      hole.moveTo(cx - hw, holeBotY);
      hole.lineTo(cx - hw, sideWallH);
      for (let s = 1; s <= 16; s++) {
        const ang = Math.PI - (s / 16) * Math.PI;
        hole.lineTo(cx + Math.cos(ang) * hw, sideWallH + Math.sin(ang) * archRadiusH);
      }
      hole.lineTo(cx + hw, holeBotY);
      hole.closePath();
      wallShape.holes.push(hole);
    };

    // ローカル +X = leftVec、-X = -leftVec
    addArchHole(layout.leftCenterM, leftInnerHW);
    addArchHole(-layout.rightCenterM, rightInnerHW);

    const wallGeo = new THREE.ExtrudeGeometry(wallShape, {
      depth: wallDepth,
      bevelEnabled: false,
    });
    wallGeo.translate(0, 0, -wallDepth * 0.5);

    const portalGroup = new THREE.Group();
    portalGroup.position.copy(pf.pos);
    portalGroup.position.y += VIEW3D_PARAMS.roadSurfaceLiftM;
    portalGroup.rotation.order = 'YXZ';
    portalGroup.rotation.y = Math.atan2(pf.forwardVec.x, pf.forwardVec.z);
    portalGroup.rotation.x = pitch;

    const wallMesh = new THREE.Mesh(wallGeo, portalMat);
    wallMesh.position.z = wallCenterZ;
    portalGroup.add(wallMesh);

    const totalTopW = leftOuterX + rightOuterX - 3.6;
    const capCenterX = (leftOuterX - rightOuterX) * 0.5;
    const capGeo = new THREE.BoxGeometry(totalTopW, 0.55, wallDepth + 0.6);
    const capMesh = new THREE.Mesh(capGeo, portalTrimMat);
    capMesh.position.set(capCenterX, outerTopY + 0.2, wallCenterZ);
    portalGroup.add(capMesh);

    // 左右それぞれの坑口上に銘板プレートを配置
    for (const [cx, hw] of [
      [layout.leftCenterM, leftInnerHW],
      [-layout.rightCenterM, rightInnerHW],
    ] as const) {
      const plaqueGeo = new THREE.BoxGeometry(Math.min(4.6, hw * 1.0), 0.82, 0.25);
      const plaqueMesh = new THREE.Mesh(plaqueGeo, plaqueMat);
      plaqueMesh.position.set(cx, archH + 1.15, outSign * (frontExtent + 0.14));
      portalGroup.add(plaqueMesh);
    }

    group.add(portalGroup);
  }

  // 3. 双設一体型表層マウンド（左外側法尻〜左天端〜中央鞍部〜右天端〜右外側法尻を1枚で覆う）
  const moundCols = 9;
  const moundPos: number[] = [];
  const moundIdx: number[] = [];
  const leftOuterSpread = layout.leftCenterM + leftInnerHW + 18.0;
  const rightOuterSpread = layout.rightCenterM + rightInnerHW + 18.0;

  for (let i = 0; i < baseFrames.length; i++) {
    const f = baseFrames[i];
    const isPortalEnd = i === 0 || i === baseFrames.length - 1;
    const effLeftOuter = isPortalEnd ? leftOuterX - 0.4 : leftOuterSpread;
    const effRightOuter = isPortalEnd ? rightOuterX - 0.4 : rightOuterSpread;

    const leftFootWX = f.worldX + f.leftVec.x * effLeftOuter;
    const leftFootWY = f.worldY + f.leftVec.z * effLeftOuter;
    const leftFootGround = sampleTerrain(terrain, leftFootWX, leftFootWY).elevationM;
    const leftFootElev = isPortalEnd
      ? f.designElev - 8.5
      : Math.min(leftFootGround - 8.0, f.designElev - 12.0);

    const rightFootWX = f.worldX - f.leftVec.x * effRightOuter;
    const rightFootWY = f.worldY - f.leftVec.z * effRightOuter;
    const rightFootGround = sampleTerrain(terrain, rightFootWX, rightFootWY).elevationM;
    const rightFootElev = isPortalEnd
      ? f.designElev - 8.5
      : Math.min(rightFootGround - 8.0, f.designElev - 12.0);

    const profilePts: Array<[number, number]> = [
      [-effRightOuter, rightFootElev - f.designElev],
      [-(layout.rightCenterM + rightInnerHW + (isPortalEnd ? 4.8 : 8.0)), sideWallH + 0.4],
      [-(layout.rightCenterM + rightInnerHW + 2.5), archH + 1.8],
      [-layout.rightCenterM, archH + 2.9],
      [0, archH + 1.6],
      [layout.leftCenterM, archH + 2.9],
      [layout.leftCenterM + leftInnerHW + 2.5, archH + 1.8],
      [layout.leftCenterM + leftInnerHW + (isPortalEnd ? 4.8 : 8.0), sideWallH + 0.4],
      [effLeftOuter, leftFootElev - f.designElev],
    ];

    for (let s = 0; s < moundCols; s++) {
      const [lat, up] = profilePts[s];
      const pt = f.pos.clone().addScaledVector(f.leftVec, lat);
      pt.y += VIEW3D_PARAMS.roadSurfaceLiftM + up;
      moundPos.push(pt.x, pt.y, pt.z);
    }

    if (i < baseFrames.length - 1) {
      for (let s = 0; s < moundCols - 1; s++) {
        const a = i * moundCols + s;
        const b = i * moundCols + s + 1;
        const c = (i + 1) * moundCols + s;
        const d = (i + 1) * moundCols + s + 1;
        moundIdx.push(a, b, c, b, d, c);
      }
    }
  }

  const moundGeo = new THREE.BufferGeometry();
  moundGeo.setAttribute('position', new THREE.Float32BufferAttribute(moundPos, 3));
  moundGeo.setIndex(moundIdx);
  const flatMoundGeo = moundGeo.toNonIndexed();
  moundGeo.dispose();
  flatMoundGeo.computeVertexNormals();

  const moundMat = new THREE.MeshStandardMaterial({
    color: '#647c4f',
    roughness: 0.94,
    metalness: 0.02,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  const moundMesh = new THREE.Mesh(flatMoundGeo, moundMat);
  group.add(moundMesh);

  return group;
}

/**
 * 1 つのチェーンの 3D 道路メッシュ群を構築
 */
function buildSingleChain3D(
  chain: RoadChain,
  terrain: TerrainGrid,
  pierObstacles: RoadPierObstacle[],
  junctions: Junction3D[],
  pool: MaterialPool,
  alignmentCache?: Map<string, AlignmentResult>,
): THREE.Group {
  const group = new THREE.Group();
  const alignment = getCachedAlignment(chain, terrain, alignmentCache);
  if (alignment.samples.length < 2) return group;

  // セグメントごとの測点リストとプロファイル
  const segSamplesMap = new Map<number, AlignmentSample[]>();
  for (const s of alignment.samples) {
    let arr = segSamplesMap.get(s.segmentIndex);
    if (!arr) {
      arr = [];
      segSamplesMap.set(s.segmentIndex, arr);
    }
    arr.push(s);
  }

  const segProfiles = chain.segments.map((seg, idx) => {
    const list = segSamplesMap.get(idx) ?? [];
    const isUphill =
      list.length >= 2
        ? list[list.length - 1].designElevationM >= list[0].designElevationM
        : true;
    return getLaneProfile(seg.laneSpec, isUphill);
  });

  // 全測点分の RoadFrame を生成（規格切替テーパー込み）
  const allFrames: RoadFrame[] = [];
  const samples = alignment.samples;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const seg = chain.segments[s.segmentIndex] ?? chain.segments[chain.segments.length - 1];
    if (!seg) continue;

    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const forwardVec = new THREE.Vector3(dx / len, 0, dy / len);
    // 左側法線 = up × forward = (tz, 0, -tx)
    const leftVec = new THREE.Vector3(forwardVec.z, 0, -forwardVec.x);

    const prof = segProfiles[s.segmentIndex] ?? getLaneProfile(seg.laneSpec, true);
    let leftWidthM = prof.leftM;
    let rightWidthM = prof.rightM;
    let inTransition = false;

    const segList = segSamplesMap.get(s.segmentIndex) ?? [];
    if (segList.length >= 2) {
      const segStart = segList[0].stationM;
      const segEnd = segList[segList.length - 1].stationM;
      const segLen = Math.max(1, segEnd - segStart);
      const taperLen = Math.min(42, segLen * 0.28);

      const dFromStart = s.stationM - segStart;
      const dFromEnd = segEnd - s.stationM;

      const prevProf = s.segmentIndex > 0 ? segProfiles[s.segmentIndex - 1] : null;
      const nextProf =
        s.segmentIndex < segProfiles.length - 1 ? segProfiles[s.segmentIndex + 1] : null;

      if (
        prevProf &&
        (prevProf.leftM !== prof.leftM || prevProf.rightM !== prof.rightM) &&
        dFromStart < taperLen
      ) {
        const t = smoothstep(dFromStart / Math.max(1, taperLen));
        const midL = (prevProf.leftM + prof.leftM) * 0.5;
        const midR = (prevProf.rightM + prof.rightM) * 0.5;
        leftWidthM = midL + (prof.leftM - midL) * t;
        rightWidthM = midR + (prof.rightM - midR) * t;
        inTransition = true;
      } else if (
        nextProf &&
        (nextProf.leftM !== prof.leftM || nextProf.rightM !== prof.rightM) &&
        dFromEnd < taperLen
      ) {
        const t = smoothstep(dFromEnd / Math.max(1, taperLen));
        const midL = (nextProf.leftM + prof.leftM) * 0.5;
        const midR = (nextProf.rightM + prof.rightM) * 0.5;
        leftWidthM = midL + (prof.leftM - midL) * t;
        rightWidthM = midR + (prof.rightM - midR) * t;
        inTransition = true;
      }
    }

    allFrames.push({
      pos: worldToScene(terrain, s.x, s.y, s.designElevationM),
      worldX: s.x,
      worldY: s.y,
      groundElev: s.groundElevationM,
      designElev: s.designElevationM,
      leftVec,
      forwardVec,
      leftWidthM,
      rightWidthM,
      leftLanes: prof.leftLanes,
      rightLanes: prof.rightLanes,
      inTransition,
      laneSpec: seg.laneSpec,
      structureType: seg.structureType,
      stationM: s.stationM,
    });
  }

  // 交差点スロープ馴染ませ（通過側の基準傾斜平面へ交差側の標高・横断勾配を滑らかにブレンド＆内側白線トリム）
  if (junctions.length > 0) {
    for (const f of allFrames) {
      if (f.structureType === 'tunnel') continue;
      for (const j of junctions) {
        const dx = f.worldX - j.x;
        const dy = f.worldY - j.y;
        const dist = Math.hypot(dx, dy);
        const coreR = j.patchRadiusM + 6.0;
        const blendSpan = 16.0;
        const blendR = coreR + blendSpan;
        if (dist >= blendR) continue;
        if (Math.abs(f.designElev - evalJunctionPlaneElev(j, f.worldX, f.worldY)) > 4.5) {
          continue;
        }
        const planeElev = evalJunctionPlaneElev(j, f.worldX, f.worldY);
        const w =
          dist <= coreR ? 1.0 : 1.0 - smoothstep((dist - coreR) / blendSpan);
        f.designElev = f.designElev * (1 - w) + planeElev * w;
        f.pos.y = f.designElev;
        const targetCrossSlope = j.slopeX * f.leftVec.x + j.slopeY * f.leftVec.z;
        f.crossSlopeYPerM = (f.crossSlopeYPerM ?? 0) * (1 - w) + targetCrossSlope * w;
        if (dist <= j.patchRadiusM + 0.8) {
          f.inJunction = true;
        }
        // 交差点盤面外縁の段差・Zファイティングを防ぐため内側へ滑らかに沈める
        const sinkOuterR = j.patchRadiusM + 0.8;
        const sinkInnerR = Math.max(0, j.patchRadiusM - 2.2);
        if (dist < sinkOuterR) {
          const sw =
            dist <= sinkInnerR
              ? 1.0
              : 1.0 - smoothstep((dist - sinkInnerR) / Math.max(0.5, sinkOuterR - sinkInnerR));
          f.junctionSinkM = Math.min(f.junctionSinkM ?? 0, -0.05 * sw);
        }
        const cwTrimR =
          j.junctionType === 'signalized' ? j.patchRadiusM + 4.4 : j.patchRadiusM + 1.6;
        if (dist <= cwTrimR) {
          f.inCrosswalk = true;
        }
      }
    }
  }

  // 連続する (laneSpec, structureType) ランを事前収集（双設トンネル隣接テーパーの上り判定を本体と完全一致させる）
  interface FrameRun {
    start: number;
    end: number;
    laneSpec: LaneSpecId;
    structureType: StructureType;
    isUphill: boolean;
  }
  const runs: FrameRun[] = [];
  {
    let rs = 0;
    while (rs < allFrames.length - 1) {
      const h = allFrames[rs];
      let re = rs + 1;
      while (
        re < allFrames.length - 1 &&
        allFrames[re].laneSpec === h.laneSpec &&
        allFrames[re].structureType === h.structureType
      ) {
        re++;
      }
      runs.push({
        start: rs,
        end: re,
        laneSpec: h.laneSpec,
        structureType: h.structureType,
        isUphill: allFrames[re].designElev >= allFrames[rs].designElev,
      });
      rs = re;
    }
  }

  // 連続ランごとにメッシュを構築
  for (let runIdx = 0; runIdx < runs.length; runIdx++) {
    const run = runs[runIdx];
    const subFrames = allFrames.slice(run.start, run.end + 1);
    if (subFrames.length < 2) continue;

    const head = run;
    const medianHalfM = getExpresswayMedianHalfM(head.laneSpec);
    const isTwinTunnel = head.structureType === 'tunnel' && isTwinTunnelSpec(head.laneSpec);

    // 4〜5車線トンネルは上下線別の双設トンネル（2穴一体型ポータル＋一体型マウンド）として描画
    if (isTwinTunnel) {
      const layout = getTwinTunnelLayout(head.laneSpec, run.isUphill);

      const makeTubeFrames = (side: 'left' | 'right'): RoadFrame[] => {
        const centerM = side === 'left' ? layout.leftCenterM : -layout.rightCenterM;
        const tubeHW = side === 'left' ? layout.leftTubeHalfW : layout.rightTubeHalfW;
        return subFrames.map((f) => ({
          ...f,
          pos: f.pos.clone().addScaledVector(f.leftVec, centerM),
          worldX: f.worldX + f.leftVec.x * centerM,
          worldY: f.worldY + f.leftVec.z * centerM,
          leftWidthM: tubeHW,
          rightWidthM: tubeHW,
        }));
      };

      const leftTubeFrames = makeTubeFrames('left');
      const rightTubeFrames = makeTubeFrames('right');

      const addTubeSurface = (tubeFrames: RoadFrame[], lanes: number) => {
        const tLeftPts: THREE.Vector3[] = [];
        const tRightPts: THREE.Vector3[] = [];
        for (const tf of tubeFrames) {
          const lp = tf.pos.clone().addScaledVector(tf.leftVec, tf.leftWidthM);
          const rp = tf.pos.clone().addScaledVector(tf.leftVec, -tf.rightWidthM);
          lp.y += VIEW3D_PARAMS.roadSurfaceLiftM;
          rp.y += VIEW3D_PARAMS.roadSurfaceLiftM;
          tLeftPts.push(lp);
          tRightPts.push(rp);
        }
        const surfaceMat = pool.std(getRoadSurfaceColor(head.laneSpec), {
          roughness: 0.82,
          side: THREE.DoubleSide,
        });
        group.add(new THREE.Mesh(buildRibbonGeometry(tLeftPts, tRightPts), surfaceMat));

        const lEdge = buildMarkingMesh(tubeFrames, (f) => f.leftWidthM - 0.25, 0.2, '#f8fafc', false);
        const rEdge = buildMarkingMesh(tubeFrames, (f) => -(f.rightWidthM - 0.25), 0.2, '#f8fafc', false);
        if (lEdge) group.add(lEdge);
        if (rEdge) group.add(rEdge);

        for (let k = 1; k < lanes; k++) {
          const ratio = -1 + (2 * k) / lanes;
          const dash = buildMarkingMesh(
            tubeFrames,
            (f) => f.leftWidthM * ratio,
            0.2,
            '#f8fafc',
            true,
          );
          if (dash) group.add(dash);
        }
      };

      addTubeSurface(leftTubeFrames, layout.leftLanes);
      addTubeSurface(rightTubeFrames, layout.rightLanes);
      group.add(buildTwinTunnelStructures(subFrames, leftTubeFrames, rightTubeFrames, layout, terrain));
      continue;
    }

    // 双設トンネルに隣接する非トンネル区間は坑口前後 35m で滑らかに幅・中央分離帯を中壁へ合わせる
    const prevRun = runIdx > 0 ? runs[runIdx - 1] : null;
    const nextRun = runIdx < runs.length - 1 ? runs[runIdx + 1] : null;
    const touchesTwinStart = Boolean(
      prevRun && prevRun.structureType === 'tunnel' && isTwinTunnelSpec(prevRun.laneSpec),
    );
    const touchesTwinEnd = Boolean(
      nextRun && nextRun.structureType === 'tunnel' && isTwinTunnelSpec(nextRun.laneSpec),
    );

    const effFrames: RoadFrame[] = subFrames.map((f) => {
      let extraL = medianHalfM;
      let extraR = medianHalfM;
      let effMedianHalf = medianHalfM;
      const taperDist = 35;
      if (touchesTwinStart && prevRun) {
        const d = f.stationM - subFrames[0].stationM;
        if (d < taperDist) {
          const u = 1 - smoothstep(d / taperDist);
          const layout = getTwinTunnelLayout(prevRun.laneSpec, prevRun.isUphill);
          const targetL = layout.leftCenterM + layout.leftTubeHalfW;
          const targetR = layout.rightCenterM + layout.rightTubeHalfW;
          const targetWallHalf = Math.max(
            0.5,
            Math.min(layout.leftCenterM - layout.leftTubeHalfW, layout.rightCenterM - layout.rightTubeHalfW),
          );
          extraL += Math.max(0, targetL - (f.leftWidthM + medianHalfM)) * u;
          extraR += Math.max(0, targetR - (f.rightWidthM + medianHalfM)) * u;
          effMedianHalf = Math.max(effMedianHalf, medianHalfM + (targetWallHalf - medianHalfM) * u);
        }
      }
      if (touchesTwinEnd && nextRun) {
        const d = subFrames[subFrames.length - 1].stationM - f.stationM;
        if (d < taperDist) {
          const u = 1 - smoothstep(d / taperDist);
          const layout = getTwinTunnelLayout(nextRun.laneSpec, nextRun.isUphill);
          const targetL = layout.leftCenterM + layout.leftTubeHalfW;
          const targetR = layout.rightCenterM + layout.rightTubeHalfW;
          const targetWallHalf = Math.max(
            0.5,
            Math.min(layout.leftCenterM - layout.leftTubeHalfW, layout.rightCenterM - layout.rightTubeHalfW),
          );
          extraL += Math.max(0, targetL - (f.leftWidthM + medianHalfM)) * u;
          extraR += Math.max(0, targetR - (f.rightWidthM + medianHalfM)) * u;
          effMedianHalf = Math.max(effMedianHalf, medianHalfM + (targetWallHalf - medianHalfM) * u);
        }
      }
      return {
        ...f,
        leftWidthM: f.leftWidthM + extraL,
        rightWidthM: f.rightWidthM + extraR,
        medianHalfM: effMedianHalf,
      };
    });

    const hasAnyMedian = effFrames.some((f) => (f.medianHalfM ?? 0) > 0.1);

    // 1. 路面リボン（交差点付近は通過側傾斜平面の横断勾配を反映し、盤面内側は滑らかに沈めて重なりを防止）
    const leftPts: THREE.Vector3[] = [];
    const rightPts: THREE.Vector3[] = [];
    for (const f of effFrames) {
      const cs = f.crossSlopeYPerM ?? 0;
      const junctionSink = f.junctionSinkM ?? 0;
      const lp = f.pos.clone().addScaledVector(f.leftVec, f.leftWidthM);
      const rp = f.pos.clone().addScaledVector(f.leftVec, -f.rightWidthM);
      lp.y += VIEW3D_PARAMS.roadSurfaceLiftM + f.leftWidthM * cs + junctionSink;
      rp.y += VIEW3D_PARAMS.roadSurfaceLiftM - f.rightWidthM * cs + junctionSink;
      leftPts.push(lp);
      rightPts.push(rp);
    }
    const surfaceMat = pool.std(getRoadSurfaceColor(head.laneSpec), {
      roughness: 0.82,
      side: THREE.DoubleSide,
    });
    group.add(new THREE.Mesh(buildRibbonGeometry(leftPts, rightPts), surfaceMat));

    // 2. 路肩線・中央線・中央分離帯・センターポール・車線線
    const leftEdgeLine = buildMarkingMesh(
      effFrames,
      (f) => f.leftWidthM - 0.28,
      0.22,
      '#f8fafc',
      false,
    );
    const rightEdgeLine = buildMarkingMesh(
      effFrames,
      (f) => -(f.rightWidthM - 0.28),
      0.22,
      '#f8fafc',
      false,
    );
    if (leftEdgeLine) group.add(leftEdgeLine);
    if (rightEdgeLine) group.add(rightEdgeLine);

    if (hasAnyMedian) {
      // 高速3車線以上または双設トンネル坑口テーパー：中央分離帯スペース＋内側白線
      group.add(buildMedianStrip(effFrames, medianHalfM, pool));
      const innerL = buildMarkingMesh(
        effFrames,
        (f) => ((f.medianHalfM ?? 0) > 0.1 ? (f.medianHalfM ?? 0) + 0.16 : null),
        0.2,
        '#f8fafc',
        false,
        true,
      );
      const innerR = buildMarkingMesh(
        effFrames,
        (f) => ((f.medianHalfM ?? 0) > 0.1 ? -((f.medianHalfM ?? 0) + 0.16) : null),
        0.2,
        '#f8fafc',
        false,
        true,
      );
      if (innerL) group.add(innerL);
      if (innerR) group.add(innerR);

      const maxLeft = Math.max(...effFrames.map((f) => f.leftLanes));
      for (let k = 1; k < maxLeft; k++) {
        const line = buildMarkingMesh(
          effFrames,
          (f) => {
            if (f.inTransition || k >= f.leftLanes) return null;
            const mH = f.medianHalfM ?? medianHalfM;
            return mH + ((f.leftWidthM - mH) * k) / f.leftLanes;
          },
          0.2,
          '#f8fafc',
          true,
          true,
        );
        if (line) group.add(line);
      }
      const maxRight = Math.max(...effFrames.map((f) => f.rightLanes));
      for (let k = 1; k < maxRight; k++) {
        const line = buildMarkingMesh(
          effFrames,
          (f) => {
            if (f.inTransition || k >= f.rightLanes) return null;
            const mH = f.medianHalfM ?? medianHalfM;
            return -(mH + ((f.rightWidthM - mH) * k) / f.rightLanes);
          },
          0.2,
          '#f8fafc',
          true,
          true,
        );
        if (line) group.add(line);
      }
    } else if (LANE_SPECS[head.laneSpec].isOneWay) {
      // 一方通行（2〜3車線）：中央線なし・全幅を均等白破線で区切る
      const totalLanes =
        head.laneSpec === 'oneway_three_lane_climbing' ||
        head.laneSpec === 'exp_oneway_three_lane_climbing'
          ? 3
          : 2;
      for (let k = 1; k < totalLanes; k++) {
        const line = buildMarkingMesh(
          effFrames,
          (f) =>
            !f.inTransition
              ? -f.rightWidthM + ((f.leftWidthM + f.rightWidthM) * k) / totalLanes
              : null,
          0.2,
          '#f8fafc',
          true,
          true,
        );
        if (line) group.add(line);
      }
    } else if (head.laneSpec !== 'one_half_lane') {
      const isOrangeCenter =
        head.laneSpec === 'two_lane' ||
        head.laneSpec === 'three_lane_climbing' ||
        head.laneSpec === 'exp_two_lane';
      const centerColor = isOrangeCenter ? '#f97316' : '#f8fafc';
      const centerLine = buildMarkingMesh(
        effFrames,
        () => 0,
        isOrangeCenter ? 0.3 : 0.26,
        centerColor,
        false,
        true,
      );
      if (centerLine) group.add(centerLine);

      // 高速2車線（対面通行）は中央にセンターポールを配置
      if (head.laneSpec === 'exp_two_lane') {
        group.add(buildCenterPoles(effFrames));
      }

      // 複数車線側の白破線（遷移区間・横断歩道は省略）
      const maxLeft = Math.max(...effFrames.map((f) => f.leftLanes));
      for (let k = 1; k < maxLeft; k++) {
        const line = buildMarkingMesh(
          effFrames,
          (f) => (!f.inTransition && k < f.leftLanes ? (f.leftWidthM * k) / f.leftLanes : null),
          0.2,
          '#f8fafc',
          true,
          true,
        );
        if (line) group.add(line);
      }
      const maxRight = Math.max(...effFrames.map((f) => f.rightLanes));
      for (let k = 1; k < maxRight; k++) {
        const line = buildMarkingMesh(
          effFrames,
          (f) => (!f.inTransition && k < f.rightLanes ? -(f.rightWidthM * k) / f.rightLanes : null),
          0.2,
          '#f8fafc',
          true,
          true,
        );
        if (line) group.add(line);
      }
    }

    // 3. 構造別の立体造形（土工の切土は擁壁風・盛土は不透明、道と法面は隙間ゼロ）
    if (head.structureType === 'earthwork') {
      group.add(buildSideSlopeMesh(effFrames, terrain, 'left'));
      group.add(buildSideSlopeMesh(effFrames, terrain, 'right'));
    } else if (head.structureType === 'bridge') {
      group.add(buildBridgeStructures(effFrames, terrain, pierObstacles, chain.id, pool));
    } else if (head.structureType === 'tunnel') {
      group.add(buildTunnelStructures(effFrames, terrain));
    }
  }

  return group;
}

/**
 * A / B の既存アプローチ道路を 3D 描画
 */
function buildApproachRoad(
  from: { x: number; y: number },
  to: { x: number; y: number },
  terrain: TerrainGrid,
  laneSpec: LaneSpecId = 'two_lane',
): THREE.Mesh {
  const steps = 16;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const leftVec = new THREE.Vector3(dy / len, 0, -dx / len);
  const halfW = LANE_SPECS[laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(laneSpec);

  const leftPts: THREE.Vector3[] = [];
  const rightPts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const wx = from.x + dx * t;
    const wy = from.y + dy * t;
    const elev = sampleTerrain(terrain, wx, wy).elevationM + VIEW3D_PARAMS.roadSurfaceLiftM;
    const c = worldToScene(terrain, wx, wy, elev);
    leftPts.push(c.clone().addScaledVector(leftVec, halfW));
    rightPts.push(c.clone().addScaledVector(leftVec, -halfW));
  }

  const mat = new THREE.MeshStandardMaterial({
    color: '#64748b',
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  return new THREE.Mesh(buildRibbonGeometry(leftPts, rightPts), mat);
}

/**
 * 地形の切土掘削および木・家の回避判定に使う道路フットプリント点列を収集する。
 */
export function collectRoadFootprints(
  chains: RoadChain[],
  terrain: TerrainGrid,
  endpoints: StageEndpoints,
  alignmentCache?: Map<string, AlignmentResult>,
): RoadFootprint[] {
  const footprints: RoadFootprint[] = [];

  // 既存アプローチ道路（A側・B側・高速道路）を実幅ベースで追加
  const approaches: Array<{
    from: { x: number; y: number };
    to: { x: number; y: number };
    laneSpec: LaneSpecId;
  }> = [
    { from: endpoints.startApproachFrom, to: endpoints.start, laneSpec: endpoints.approachLaneSpec },
    { from: endpoints.end, to: endpoints.endApproachTo, laneSpec: endpoints.approachLaneSpec },
  ];
  if (endpoints.expressway) {
    approaches.push(
      {
        from: endpoints.expressway.startApproachFrom,
        to: endpoints.expressway.start,
        laneSpec: endpoints.expressway.approachLaneSpec,
      },
      {
        from: endpoints.expressway.end,
        to: endpoints.expressway.endApproachTo,
        laneSpec: endpoints.expressway.approachLaneSpec,
      },
    );
  }
  for (const ap of approaches) {
    const dist = Math.hypot(ap.to.x - ap.from.x, ap.to.y - ap.from.y);
    const steps = Math.max(4, Math.ceil(dist / 8));
    const halfWidthM =
      LANE_SPECS[ap.laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(ap.laneSpec);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const wx = ap.from.x + (ap.to.x - ap.from.x) * t;
      const wy = ap.from.y + (ap.to.y - ap.from.y) * t;
      const elev = sampleTerrain(terrain, wx, wy).elevationM;
      footprints.push({
        x: wx,
        y: wy,
        designElev: elev,
        groundElev: elev,
        halfWidthM,
        slopeFootM: 8,
        structureType: 'earthwork',
        carveTerrain: true,
        steepCut: false,
      });
    }
  }

  // 全設計チェーン
  for (const chain of chains) {
    if (chain.nodes.length < 2 || chain.segments.length < 1) continue;
    const alignment = getCachedAlignment(chain, terrain, alignmentCache);
    const samples = alignment.samples;
    if (samples.length < 2) continue;

    // セグメントごとの上り/下り判定と左右非対称幅（登坂車線対応）を算出
    const segSamplesMap = new Map<number, AlignmentSample[]>();
    for (const s of samples) {
      let arr = segSamplesMap.get(s.segmentIndex);
      if (!arr) {
        arr = [];
        segSamplesMap.set(s.segmentIndex, arr);
      }
      arr.push(s);
    }
    const segProfiles = chain.segments.map((seg, idx) => {
      const list = segSamplesMap.get(idx) ?? [];
      const isUphill =
        list.length >= 2
          ? list[list.length - 1].designElevationM >= list[0].designElevationM
          : true;
      return getLaneProfile(seg.laneSpec, isUphill);
    });

    // 連続するトンネル区間を把握し、坑口直前のみ回避マージンを調整
    const isTunnelArr = samples.map((s) => {
      const seg = chain.segments[s.segmentIndex] ?? chain.segments[chain.segments.length - 1];
      return seg?.structureType === 'tunnel';
    });

    const pushPoint = (
      x: number,
      y: number,
      leftX: number,
      leftY: number,
      designElev: number,
      groundElev: number,
      prof: LaneHalfProfile,
      structureType: StructureType,
      nearPortal: boolean,
      medianHalfM = 0,
    ) => {
      // 登坂車線の左右非対称幅を実際の路面中心へシフトして反映
      const centerShift = (prof.leftM - prof.rightM) * 0.5;
      const cx = x + leftX * centerShift;
      const cy = y + leftY * centerShift;
      const halfW = (prof.leftM + prof.rightM) * 0.5 + medianHalfM;

      const cutDepth = Math.max(0, groundElev - designElev);
      const fillHeight = Math.max(0, designElev - groundElev);
      const isEarth = structureType === 'earthwork';
      const isBridge = structureType === 'bridge';
      // 土工および橋梁（片切土・橋台付近の突き出し防止）を地形掘削対象とする
      const carveTerrain = isEarth || isBridge;
      const slopeFootM = isEarth
        ? Math.min(34, Math.max(8, Math.max(cutDepth * 0.85, fillHeight * 1.5) + 5))
        : isBridge
          ? Math.min(28, Math.max(8, cutDepth * 0.85 + 5))
          : structureType === 'tunnel' && nearPortal
            ? 12
            : 6;

      footprints.push({
        x: cx,
        y: cy,
        designElev,
        groundElev,
        halfWidthM: halfW,
        slopeFootM,
        structureType,
        carveTerrain,
        steepCut: isEarth || isBridge,
      });
    };

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const seg = chain.segments[s.segmentIndex] ?? chain.segments[chain.segments.length - 1];
      if (!seg) continue;

      const prev = samples[Math.max(0, i - 1)];
      const nextPt = samples[Math.min(samples.length - 1, i + 1)];
      const tdx = nextPt.x - prev.x;
      const tdy = nextPt.y - prev.y;
      const tlen = Math.hypot(tdx, tdy) || 1;
      const leftX = tdy / tlen;
      const leftY = -tdx / tlen;
      const prof = segProfiles[s.segmentIndex] ?? getLaneProfile(seg.laneSpec, true);

      // 坑口（非トンネルと隣接する境界から 18m 以内）判定
      let nearPortal = false;
      if (isTunnelArr[i]) {
        for (let k = Math.max(0, i - 2); k <= Math.min(samples.length - 1, i + 2); k++) {
          if (!isTunnelArr[k] && Math.abs(samples[k].stationM - s.stationM) <= 22) {
            nearPortal = true;
            break;
          }
        }
      }

      const pushSampleFootprints = (
        px: number,
        py: number,
        dElev: number,
        gElev: number,
      ) => {
        if (seg.structureType === 'tunnel' && isTwinTunnelSpec(seg.laneSpec)) {
          const list = segSamplesMap.get(s.segmentIndex) ?? [];
          const isUp =
            list.length >= 2
              ? list[list.length - 1].designElevationM >= list[0].designElevationM
              : true;
          const layout = getTwinTunnelLayout(seg.laneSpec, isUp);
          pushPoint(
            px + leftX * layout.leftCenterM,
            py + leftY * layout.leftCenterM,
            leftX,
            leftY,
            dElev,
            gElev,
            {
              leftM: layout.leftTubeHalfW,
              rightM: layout.leftTubeHalfW,
              leftLanes: layout.leftLanes,
              rightLanes: layout.leftLanes,
            },
            seg.structureType,
            nearPortal,
          );
          pushPoint(
            px - leftX * layout.rightCenterM,
            py - leftY * layout.rightCenterM,
            leftX,
            leftY,
            dElev,
            gElev,
            {
              leftM: layout.rightTubeHalfW,
              rightM: layout.rightTubeHalfW,
              leftLanes: layout.rightLanes,
              rightLanes: layout.rightLanes,
            },
            seg.structureType,
            nearPortal,
          );
        } else {
          pushPoint(
            px,
            py,
            leftX,
            leftY,
            dElev,
            gElev,
            prof,
            seg.structureType,
            nearPortal,
            seg.structureType === 'tunnel' ? 0 : getExpresswayMedianHalfM(seg.laneSpec),
          );
        }
      };

      pushSampleFootprints(s.x, s.y, s.designElevationM, s.groundElevationM);

      // 細分化地形 (約8.3m) で隙間が出ないよう中間点も追加
      if (i < samples.length - 1) {
        const next = samples[i + 1];
        pushSampleFootprints(
          (s.x + next.x) * 0.5,
          (s.y + next.y) * 0.5,
          (s.designElevationM + next.designElevationM) * 0.5,
          (s.groundElevationM + next.groundElevationM) * 0.5,
        );
      }
    }
  }

  return footprints;
}

/**
 * トンネル両端の坑口開口情報を収集する（地形メッシュの入口三角形を綺麗に開口するため）。
 */
export function collectTunnelPortals(
  chains: RoadChain[],
  terrain: TerrainGrid,
  alignmentCache?: Map<string, AlignmentResult>,
): TunnelPortalOpening[] {
  const portals: TunnelPortalOpening[] = [];

  for (const chain of chains) {
    if (chain.nodes.length < 2 || chain.segments.length < 1) continue;
    const alignment = getCachedAlignment(chain, terrain, alignmentCache);
    const samples = alignment.samples;
    if (samples.length < 2) continue;

    let idx = 0;
    while (idx < samples.length) {
      const seg = chain.segments[samples[idx].segmentIndex] ?? chain.segments[chain.segments.length - 1];
      if (!seg || seg.structureType !== 'tunnel') {
        idx++;
        continue;
      }
      const startIdx = idx;
      while (idx < samples.length) {
        const s2 = chain.segments[samples[idx].segmentIndex] ?? chain.segments[chain.segments.length - 1];
        if (!s2 || s2.structureType !== 'tunnel') break;
        idx++;
      }
      // buildSingleChain3D の slice(runStart, runEnd + 1) と一致させ出口開口ズレをなくす
      const endIdx = Math.min(samples.length - 1, idx);
      if (endIdx <= startIdx) continue;

      const isUp = samples[endIdx].designElevationM >= samples[startIdx].designElevationM;

      const startSample = samples[startIdx];
      const startNext = samples[Math.min(samples.length - 1, startIdx + 1)];
      const sdx = startNext.x - startSample.x;
      const sdy = startNext.y - startSample.y;
      const slen = Math.hypot(sdx, sdy) || 1;
      const startSeg = chain.segments[startSample.segmentIndex] ?? seg;
      const sInX = sdx / slen;
      const sInY = sdy / slen;
      const sLeftX = sInY;
      const sLeftY = -sInX;
      if (isTwinTunnelSpec(startSeg.laneSpec)) {
        const layout = getTwinTunnelLayout(startSeg.laneSpec, isUp);
        portals.push({
          x: startSample.x + sLeftX * layout.leftCenterM,
          y: startSample.y + sLeftY * layout.leftCenterM,
          designElev: startSample.designElevationM,
          inDirX: sInX,
          inDirY: sInY,
          halfWidthM: layout.leftTubeHalfW + 0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
        portals.push({
          x: startSample.x - sLeftX * layout.rightCenterM,
          y: startSample.y - sLeftY * layout.rightCenterM,
          designElev: startSample.designElevationM,
          inDirX: sInX,
          inDirY: sInY,
          halfWidthM: layout.rightTubeHalfW + 0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
      } else {
        const startProf = getLaneProfile(startSeg.laneSpec, isUp);
        const startShift = (startProf.leftM - startProf.rightM) * 0.5;
        portals.push({
          x: startSample.x + sLeftX * startShift,
          y: startSample.y + sLeftY * startShift,
          designElev: startSample.designElevationM,
          inDirX: sInX,
          inDirY: sInY,
          halfWidthM:
            Math.max(startProf.leftM, startProf.rightM) +
            getExpresswayMedianHalfM(startSeg.laneSpec) +
            0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
      }

      const endSample = samples[endIdx];
      const endPrev = samples[Math.max(0, endIdx - 1)];
      const edx = endPrev.x - endSample.x;
      const edy = endPrev.y - endSample.y;
      const elen = Math.hypot(edx, edy) || 1;
      const endSeg = chain.segments[Math.max(0, endIdx - 1 >= startIdx ? samples[endIdx - 1].segmentIndex : samples[startIdx].segmentIndex)] ?? seg;
      const eInX = edx / elen;
      const eInY = edy / elen;
      const eLeftX = eInY;
      const eLeftY = -eInX;
      if (isTwinTunnelSpec(endSeg.laneSpec)) {
        const layout = getTwinTunnelLayout(endSeg.laneSpec, isUp);
        // 出口側では eIn はトンネル内側向きなので、道路進行方向の左ベクトルは (-eLeftX, -eLeftY)
        portals.push({
          x: endSample.x - eLeftX * layout.leftCenterM,
          y: endSample.y - eLeftY * layout.leftCenterM,
          designElev: endSample.designElevationM,
          inDirX: eInX,
          inDirY: eInY,
          halfWidthM: layout.leftTubeHalfW + 0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
        portals.push({
          x: endSample.x + eLeftX * layout.rightCenterM,
          y: endSample.y + eLeftY * layout.rightCenterM,
          designElev: endSample.designElevationM,
          inDirX: eInX,
          inDirY: eInY,
          halfWidthM: layout.rightTubeHalfW + 0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
      } else {
        const endProf = getLaneProfile(endSeg.laneSpec, isUp);
        const endShift = (endProf.leftM - endProf.rightM) * 0.5;
        portals.push({
          x: endSample.x - eLeftX * endShift,
          y: endSample.y - eLeftY * endShift,
          designElev: endSample.designElevationM,
          inDirX: eInX,
          inDirY: eInY,
          halfWidthM:
            Math.max(endProf.leftM, endProf.rightM) +
            getExpresswayMedianHalfM(endSeg.laneSpec) +
            0.28,
          archHeightM: VIEW3D_PARAMS.tunnelArchHeightM,
        });
      }
    }
  }

  return portals;
}

/**
 * 全設計チェーン＋既存アプローチ道路の 3D グループを生成
 */
export function buildRoadsGroup(
  chains: RoadChain[],
  terrain: TerrainGrid,
  endpoints: StageEndpoints,
  alignmentCache?: Map<string, AlignmentResult>,
): THREE.Group {
  const group = new THREE.Group();
  const pool = createMaterialPool();
  group.add(
    buildApproachRoad(
      endpoints.startApproachFrom,
      endpoints.start,
      terrain,
      endpoints.approachLaneSpec,
    ),
  );
  group.add(
    buildApproachRoad(
      endpoints.end,
      endpoints.endApproachTo,
      terrain,
      endpoints.approachLaneSpec,
    ),
  );
  if (endpoints.expressway) {
    group.add(
      buildApproachRoad(
        endpoints.expressway.startApproachFrom,
        endpoints.expressway.start,
        terrain,
        endpoints.expressway.approachLaneSpec,
      ),
    );
    group.add(
      buildApproachRoad(
        endpoints.expressway.end,
        endpoints.expressway.endApproachTo,
        terrain,
        endpoints.expressway.approachLaneSpec,
      ),
    );
  }

  // 立体交差時の門型橋脚判定用に、全チェーンおよびアプローチ道路の路面位置を事前収集
  const pierObstacles: RoadPierObstacle[] = [];
  const addApproachObstacles = (
    from: { x: number; y: number },
    to: { x: number; y: number },
    laneSpec: LaneSpecId,
  ) => {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(4, Math.ceil(dist / 10));
    const halfWidthM = LANE_SPECS[laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(laneSpec);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const wx = from.x + (to.x - from.x) * t;
      const wy = from.y + (to.y - from.y) * t;
      pierObstacles.push({
        chainId: '__approach__',
        x: wx,
        y: wy,
        designElev: sampleTerrain(terrain, wx, wy).elevationM,
        halfWidthM,
      });
    }
  };
  addApproachObstacles(endpoints.startApproachFrom, endpoints.start, endpoints.approachLaneSpec);
  addApproachObstacles(endpoints.end, endpoints.endApproachTo, endpoints.approachLaneSpec);
  if (endpoints.expressway) {
    addApproachObstacles(
      endpoints.expressway.startApproachFrom,
      endpoints.expressway.start,
      endpoints.expressway.approachLaneSpec,
    );
    addApproachObstacles(
      endpoints.expressway.end,
      endpoints.expressway.endApproachTo,
      endpoints.expressway.approachLaneSpec,
    );
  }
  for (const chain of chains) {
    if (chain.nodes.length < 2 || chain.segments.length < 1) continue;
    const al = getCachedAlignment(chain, terrain, alignmentCache);
    for (const s of al.samples) {
      const seg = chain.segments[s.segmentIndex] ?? chain.segments[chain.segments.length - 1];
      if (!seg) continue;
      const halfWidthM =
        LANE_SPECS[seg.laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(seg.laneSpec);
      pierObstacles.push({
        chainId: chain.id,
        x: s.x,
        y: s.y,
        designElev: s.designElevationM,
        halfWidthM,
      });
    }
  }

  // 複数チェーン合流・交差点を事前検出し、道路メッシュのスロープ馴染ませ＆交差点ディテール生成に使用
  const junctions = detectJunctions3D(chains, terrain, alignmentCache, endpoints);

  for (const chain of chains) {
    if (chain.nodes.length >= 2 && chain.segments.length >= 1) {
      group.add(buildSingleChain3D(chain, terrain, pierObstacles, junctions, pool, alignmentCache));
    }
  }

  for (const junction of junctions) {
    group.add(buildJunction3D(junction, terrain, pool));
  }

  return group;
}

export type JunctionType3D = 'signalized' | 'expressway_ramp' | 'unsignalized_stop';

export interface JunctionArm3D {
  /** 交差点中心から外側へ向かう2D単位ベクトル */
  dirX: number;
  dirY: number;
  /** 交差点中心から外側へ向かう縦断勾配 (m/m) */
  outGrade: number;
  halfWidthM: number;
  laneSpec: LaneSpecId;
  structureType: StructureType;
  /** 交差点中心に対する通行方向（'both': 双方向, 'out': 中心→外, 'in': 外→中心） */
  flowDir: 'both' | 'in' | 'out';
}

export interface Junction3D {
  x: number;
  y: number;
  designElev: number;
  /** 通過側（本線）基準の傾斜平面勾配 ∂z/∂x (m/m) */
  slopeX: number;
  /** 通過側（本線）基準の傾斜平面勾配 ∂z/∂y (m/m) */
  slopeY: number;
  patchRadiusM: number;
  junctionType: JunctionType3D;
  arms: JunctionArm3D[];
}

/** 交差点の通過側基準傾斜平面上の標高を算出する */
export function evalJunctionPlaneElev(
  junction: Pick<Junction3D, 'x' | 'y' | 'designElev' | 'slopeX' | 'slopeY'>,
  wx: number,
  wy: number,
): number {
  return junction.designElev + junction.slopeX * (wx - junction.x) + junction.slopeY * (wy - junction.y);
}

/**
 * 交差点傾斜平面を反映した路面標高を返す（車両配置を坂道交差点と一致させるため）。
 */
export function evaluateJunctionSurfaceElevation(
  wx: number,
  wy: number,
  baseElev: number,
  junctions: Junction3D[],
): number {
  let elev = baseElev;
  const smoothstepLocal = (t: number): number => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };
  for (const j of junctions) {
    const dist = Math.hypot(wx - j.x, wy - j.y);
    const coreR = j.patchRadiusM + 6.0;
    const blendSpan = 16.0;
    if (dist >= coreR + blendSpan) continue;
    const planeElev = evalJunctionPlaneElev(j, wx, wy);
    if (Math.abs(baseElev - planeElev) > 4.5) continue;
    const w = dist <= coreR ? 1.0 : 1.0 - smoothstepLocal((dist - coreR) / blendSpan);
    elev = elev * (1 - w) + planeElev * w;
  }
  return elev;
}

/**
 * 複数チェーンが合流・交差して3枝以上になるノードを交差点として検出する（トンネル内は除外）。
 */
export function detectJunctions3D(
  chains: RoadChain[],
  terrain: TerrainGrid,
  alignmentCache?: Map<string, AlignmentResult>,
  endpoints?: StageEndpoints,
): Junction3D[] {
  interface RawArm {
    chainId: string;
    x: number;
    y: number;
    designElev: number;
    dirX: number;
    dirY: number;
    outGrade: number;
    halfWidthM: number;
    laneSpec: LaneSpecId;
    structureType: StructureType;
    flowDir: 'both' | 'in' | 'out';
  }

  const rawArms: RawArm[] = [];
  if (endpoints) {
    const pushApproachArm = (
      x: number,
      y: number,
      outDirX: number,
      outDirY: number,
      laneSpec: LaneSpecId,
    ) => {
      const halfWidthM =
        LANE_SPECS[laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(laneSpec);
      const len = Math.hypot(outDirX, outDirY) || 1;
      rawArms.push({
        chainId: '__approach__',
        x,
        y,
        designElev: sampleTerrain(terrain, x, y).elevationM,
        dirX: outDirX / len,
        dirY: outDirY / len,
        outGrade: 0,
        halfWidthM,
        laneSpec,
        structureType: 'earthwork',
        flowDir: 'both',
      });
    };
    pushApproachArm(
      endpoints.start.x,
      endpoints.start.y,
      -endpoints.startTangent.x,
      -endpoints.startTangent.y,
      endpoints.approachLaneSpec,
    );
    pushApproachArm(
      endpoints.end.x,
      endpoints.end.y,
      endpoints.endTangent.x,
      endpoints.endTangent.y,
      endpoints.approachLaneSpec,
    );
    if (endpoints.expressway) {
      pushApproachArm(
        endpoints.expressway.start.x,
        endpoints.expressway.start.y,
        -endpoints.expressway.startTangent.x,
        -endpoints.expressway.startTangent.y,
        endpoints.expressway.approachLaneSpec,
      );
      pushApproachArm(
        endpoints.expressway.end.x,
        endpoints.expressway.end.y,
        endpoints.expressway.endTangent.x,
        endpoints.expressway.endTangent.y,
        endpoints.expressway.approachLaneSpec,
      );
    }
  }
  for (const chain of chains) {
    if (chain.nodes.length < 2 || chain.segments.length < 1) continue;
    const al = getCachedAlignment(chain, terrain, alignmentCache);
    if (al.ips.length < 2) continue;

    for (let si = 0; si < chain.segments.length; si++) {
      const seg = chain.segments[si];
      const ip0 = al.ips[si];
      const ip1 = al.ips[si + 1];
      if (!seg || !ip0 || !ip1) continue;
      const halfWidthM =
        LANE_SPECS[seg.laneSpec].widthM * 0.5 + getExpresswayMedianHalfM(seg.laneSpec);

      const segSamples = al.samples.filter((s) => s.segmentIndex === si);
      const pts = seg.geometry?.points;
      let startDirX: number;
      let startDirY: number;
      let endDirX: number;
      let endDirY: number;
      if (pts && pts.length >= 2) {
        const sdx = pts[1].x - pts[0].x;
        const sdy = pts[1].y - pts[0].y;
        const sl = Math.hypot(sdx, sdy) || 1;
        startDirX = sdx / sl;
        startDirY = sdy / sl;
        const n = pts.length;
        const edx = pts[n - 2].x - pts[n - 1].x;
        const edy = pts[n - 2].y - pts[n - 1].y;
        const el = Math.hypot(edx, edy) || 1;
        endDirX = edx / el;
        endDirY = edy / el;
      } else {
        const dx = ip1.x - ip0.x;
        const dy = ip1.y - ip0.y;
        const l = Math.hypot(dx, dy) || 1;
        startDirX = dx / l;
        startDirY = dy / l;
        endDirX = -dx / l;
        endDirY = -dy / l;
      }

      // 各端点から約15m外側での実測設計標高から外向き縦断勾配を算出
      let startOutGrade = 0;
      let endOutGrade = 0;
      if (segSamples.length >= 2) {
        const sFirst = segSamples[0];
        const sLast = segSamples[segSamples.length - 1];
        const sNearStart =
          segSamples.find((s) => s.stationM - sFirst.stationM >= 15) ??
          segSamples[Math.min(segSamples.length - 1, 2)];
        const dS = Math.max(1, sNearStart.stationM - sFirst.stationM);
        startOutGrade = (sNearStart.designElevationM - sFirst.designElevationM) / dS;

        const sNearEnd =
          [...segSamples].reverse().find((s) => sLast.stationM - s.stationM >= 15) ??
          segSamples[Math.max(0, segSamples.length - 3)];
        const dE = Math.max(1, sLast.stationM - sNearEnd.stationM);
        endOutGrade = (sNearEnd.designElevationM - sLast.designElevationM) / dE;
      } else {
        const segDist = Math.max(1, Math.hypot(ip1.x - ip0.x, ip1.y - ip0.y));
        startOutGrade = (ip1.designElevationM - ip0.designElevationM) / segDist;
        endOutGrade = -startOutGrade;
      }

      const isOneWay = LANE_SPECS[seg.laneSpec].isOneWay;
      const startFlowDir: 'both' | 'in' | 'out' = !isOneWay
        ? 'both'
        : seg.oneWayReversed
          ? 'in'
          : 'out';
      const endFlowDir: 'both' | 'in' | 'out' = !isOneWay
        ? 'both'
        : seg.oneWayReversed
          ? 'out'
          : 'in';

      rawArms.push({
        chainId: chain.id,
        x: ip0.x,
        y: ip0.y,
        designElev: ip0.designElevationM,
        dirX: startDirX,
        dirY: startDirY,
        outGrade: startOutGrade,
        halfWidthM,
        laneSpec: seg.laneSpec,
        structureType: seg.structureType,
        flowDir: startFlowDir,
      });
      rawArms.push({
        chainId: chain.id,
        x: ip1.x,
        y: ip1.y,
        designElev: ip1.designElevationM,
        dirX: endDirX,
        dirY: endDirY,
        outGrade: endOutGrade,
        halfWidthM,
        laneSpec: seg.laneSpec,
        structureType: seg.structureType,
        flowDir: endFlowDir,
      });
    }
  }

  // 10m以内かつ標高差 2.0m 未満のノードをクラスタリング
  const clusters: RawArm[][] = [];
  for (const arm of rawArms) {
    let matched: RawArm[] | null = null;
    for (const cl of clusters) {
      const ref = cl[0];
      if (
        Math.hypot(ref.x - arm.x, ref.y - arm.y) <= 10 &&
        Math.abs(ref.designElev - arm.designElev) < 2.0
      ) {
        matched = cl;
        break;
      }
    }
    if (matched) matched.push(arm);
    else clusters.push([arm]);
  }

  const junctions: Junction3D[] = [];
  for (const cl of clusters) {
    if (cl.length < 3) continue;
    // トンネル内の分岐・合流は地上交差点として描かない
    if (cl.some((a) => a.structureType === 'tunnel')) continue;

    // 同じチェーン内のほぼ同方向（15°以内）の重複枝のみ整理し、別チェーンの接線分岐は保持する
    const uniqueEntries: Array<{ chainId: string; arm: JunctionArm3D }> = [];
    for (const a of cl) {
      const dup = uniqueEntries.find(
        (u) =>
          u.chainId === a.chainId &&
          u.arm.dirX * a.dirX + u.arm.dirY * a.dirY > Math.cos((15 * Math.PI) / 180),
      );
      if (!dup) {
        uniqueEntries.push({
          chainId: a.chainId,
          arm: {
            dirX: a.dirX,
            dirY: a.dirY,
            outGrade: a.outGrade,
            halfWidthM: a.halfWidthM,
            laneSpec: a.laneSpec,
            structureType: a.structureType,
            flowDir: a.flowDir,
          },
        });
      } else if (a.halfWidthM > dup.arm.halfWidthM) {
        dup.arm.halfWidthM = a.halfWidthM;
        dup.arm.laneSpec = a.laneSpec;
        dup.arm.outGrade = a.outGrade;
        dup.arm.flowDir = a.flowDir;
      }
    }
    const uniqueArms = uniqueEntries.map((e) => e.arm);
    if (uniqueArms.length < 3) continue;

    const avgX = cl.reduce((s, a) => s + a.x, 0) / cl.length;
    const avgY = cl.reduce((s, a) => s + a.y, 0) / cl.length;
    const avgElev = cl.reduce((s, a) => s + a.designElev, 0) / cl.length;
    const maxHalfW = Math.max(...uniqueArms.map((a) => a.halfWidthM));

    // 通過側（本線ペア：幅が広く最も直進に近い2枝）の縦断勾配から基準傾斜平面を算出
    let throughA = 0;
    let throughB = 1;
    let bestThroughScore = Infinity;
    for (let i = 0; i < uniqueArms.length; i++) {
      for (let j = i + 1; j < uniqueArms.length; j++) {
        const dot =
          uniqueArms[i].dirX * uniqueArms[j].dirX +
          uniqueArms[i].dirY * uniqueArms[j].dirY;
        const widthBonus = (uniqueArms[i].halfWidthM + uniqueArms[j].halfWidthM) * 0.04;
        const score = dot - widthBonus;
        if (score < bestThroughScore) {
          bestThroughScore = score;
          throughA = i;
          throughB = j;
        }
      }
    }
    const armA = uniqueArms[throughA];
    const armB = uniqueArms[throughB];
    const tdx = armB.dirX - armA.dirX;
    const tdy = armB.dirY - armA.dirY;
    const tLen = Math.hypot(tdx, tdy) || 1;
    const ux = tdx / tLen;
    const uy = tdy / tLen;
    const throughGrade = (armB.outGrade - armA.outGrade) * 0.5;
    const slopeX = throughGrade * ux;
    const slopeY = throughGrade * uy;

    const hasExpressway = uniqueArms.some((a) => LANE_SPECS[a.laneSpec].isExpressway);
    const bothCount = uniqueArms.filter((a) => a.flowDir === 'both').length;
    const outCount = uniqueArms.filter((a) => a.flowDir === 'out').length;
    const inCount = uniqueArms.filter((a) => a.flowDir === 'in').length;
    // 双方向1本＋互いに逆向きの一方通行2本（流出1・流入1）の3枝は、一般道でも分岐・合流扱い
    const isOneWaySplit =
      uniqueArms.length === 3 && bothCount === 1 && outCount === 1 && inCount === 1;
    const generalTwoLaneCount = uniqueArms.filter(
      (a) => !LANE_SPECS[a.laneSpec].isExpressway && a.laneSpec !== 'one_half_lane',
    ).length;
    const junctionType: JunctionType3D =
      hasExpressway || isOneWaySplit
        ? 'expressway_ramp'
        : generalTwoLaneCount >= 3
          ? 'signalized'
          : 'unsignalized_stop';

    // 大型車（最小回転半径12m・内輪差）が曲がっても後輪が道路外に出ない隅切りサイズを確保
    const patchRadiusM =
      junctionType === 'signalized'
        ? Math.max(10.5, Math.min(16.5, maxHalfW + 7.5))
        : junctionType === 'expressway_ramp'
          ? Math.max(12.0, Math.min(22.0, maxHalfW + 8.5))
          : Math.max(6.5, Math.min(12.0, maxHalfW + 3.8));

    junctions.push({
      x: avgX,
      y: avgY,
      designElev: avgElev,
      slopeX,
      slopeY,
      patchRadiusM,
      junctionType,
      arms: uniqueArms,
    });
  }
  return junctions;
}

/**
 * 1.5車線を含む無信号交差点で、一時停止すべき「分岐側（従属側）」の枝インデックス集合を返す。
 */
function pickStopBranchArmIndices(arms: JunctionArm3D[]): Set<number> {
  const stopSet = new Set<number>();
  const hasWiderRoad = arms.some((a) => a.laneSpec !== 'one_half_lane');
  if (hasWiderRoad) {
    arms.forEach((a, idx) => {
      if (a.laneSpec === 'one_half_lane') stopSet.add(idx);
    });
    if (stopSet.size > 0) return stopSet;
  }

  // すべて同じ規格（1.5車線同士など）の場合、最も直進に近い（内積が最小の）2枝を本線とし残りを分岐側にする
  let bestI = 0;
  let bestJ = 1;
  let minDot = Infinity;
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      const dot = arms[i].dirX * arms[j].dirX + arms[i].dirY * arms[j].dirY;
      if (dot < minDot) {
        minDot = dot;
        bestI = i;
        bestJ = j;
      }
    }
  }
  arms.forEach((_, idx) => {
    if (idx !== bestI && idx !== bestJ) stopSet.add(idx);
  });
  return stopSet;
}

/**
 * 交差点の通過側基準傾斜平面に沿った 4 頂点クワッドメッシュを生成する（勾配があっても浮き・めり込みゼロ）。
 * p0(左手前), p1(右手前), p2(右奥), p3(左奥) の順。
 */
function buildSlopedQuadMesh(
  terrain: TerrainGrid,
  junction: Junction3D,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  liftM: number,
  material: THREE.Material,
  withUV = false,
): THREE.Mesh {
  const v0 = worldToScene(terrain, p0.x, p0.y, evalJunctionPlaneElev(junction, p0.x, p0.y) + liftM);
  const v1 = worldToScene(terrain, p1.x, p1.y, evalJunctionPlaneElev(junction, p1.x, p1.y) + liftM);
  const v2 = worldToScene(terrain, p2.x, p2.y, evalJunctionPlaneElev(junction, p2.x, p2.y) + liftM);
  const v3 = worldToScene(terrain, p3.x, p3.y, evalJunctionPlaneElev(junction, p3.x, p3.y) + liftM);

  const positions = new Float32Array([
    v0.x, v0.y, v0.z,
    v1.x, v1.y, v1.z,
    v2.x, v2.y, v2.z,
    v3.x, v3.y, v3.z,
  ]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (withUV) {
    geom.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2),
    );
  }
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  geom.computeVertexNormals();
  return new THREE.Mesh(geom, material);
}

/**
 * 枝方向 (dirX, dirY) と直交方向 (leftX, leftY) で中心 (cx, cy) に幅 widthM・長さ lengthM の傾斜クワッドを作る。
 */
function buildArmAlignedSlopedQuad(
  terrain: TerrainGrid,
  junction: Junction3D,
  cx: number,
  cy: number,
  dirX: number,
  dirY: number,
  widthM: number,
  lengthM: number,
  liftM: number,
  material: THREE.Material,
  withUV = false,
): THREE.Mesh {
  // 進入方向（交差点へ向かう側 = -dir）から見た左ベクトル = (-dirY, dirX)
  const leftX = -dirY;
  const leftY = dirX;
  const hw = widthM * 0.5;
  const hl = lengthM * 0.5;
  // 手前 = +dir * hl（車両に近い側）、奥 = -dir * hl（交差点に近い側）
  const p0 = { x: cx + dirX * hl + leftX * hw, y: cy + dirY * hl + leftY * hw }; // 左手前
  const p1 = { x: cx + dirX * hl - leftX * hw, y: cy + dirY * hl - leftY * hw }; // 右手前
  const p2 = { x: cx - dirX * hl - leftX * hw, y: cy - dirY * hl - leftY * hw }; // 右奥
  const p3 = { x: cx - dirX * hl + leftX * hw, y: cy - dirY * hl + leftY * hw }; // 左奥
  return buildSlopedQuadMesh(terrain, junction, p0, p1, p2, p3, liftM, material, withUV);
}

/**
 * 交差点の全枝の左右端を滑らかなコーナーフィレット曲線で結んだ、傾斜平面追従の交差点盤面メッシュを生成する。
 * 外周リングとコーナーフィレット点列も返し、交差点周辺の盛土・切土・橋梁スラブ生成に利用する。
 */
function buildSlopedJunctionPatch(
  terrain: TerrainGrid,
  junction: Junction3D,
  liftM: number,
  material: THREE.Material,
): {
  mesh: THREE.Mesh;
  ring: Array<{ x: number; y: number }>;
  filletArcs: Array<Array<{ x: number; y: number }>>;
} {
  const sorted = [...junction.arms].sort(
    (a, b) => Math.atan2(a.dirY, a.dirX) - Math.atan2(b.dirY, b.dirX),
  );
  const d = junction.patchRadiusM + 0.6;
  const ring: Array<{ x: number; y: number }> = [];
  const filletArcs: Array<Array<{ x: number; y: number }>> = [];

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const nxt = sorted[(i + 1) % sorted.length];

    const curEntry = {
      x: junction.x + cur.dirX * d + cur.dirY * cur.halfWidthM,
      y: junction.y + cur.dirY * d - cur.dirX * cur.halfWidthM,
    };
    const curExit = {
      x: junction.x + cur.dirX * d - cur.dirY * cur.halfWidthM,
      y: junction.y + cur.dirY * d + cur.dirX * cur.halfWidthM,
    };
    const nxtEntry = {
      x: junction.x + nxt.dirX * d + nxt.dirY * nxt.halfWidthM,
      y: junction.y + nxt.dirY * d - nxt.dirX * nxt.halfWidthM,
    };

    ring.push(curEntry);
    ring.push(curExit);

    // 隣接する枝の間を接続（接線に近い35°未満の鋭角Y字分岐では自己交差を防ぐため直線接続）
    const adjDot = cur.dirX * nxt.dirX + cur.dirY * nxt.dirY;
    const isNearTangent = adjDot > Math.cos((35 * Math.PI) / 180);
    const arc: Array<{ x: number; y: number }> = [curExit];
    if (isNearTangent) {
      ring.push(nxtEntry);
      arc.push(nxtEntry);
    } else {
      const midX = (curExit.x + nxtEntry.x) * 0.5;
      const midY = (curExit.y + nxtEntry.y) * 0.5;
      const ctrlX = junction.x + (midX - junction.x) * 0.78;
      const ctrlY = junction.y + (midY - junction.y) * 0.78;
      const steps = 6;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const omt = 1 - t;
        const pt = {
          x: omt * omt * curExit.x + 2 * omt * t * ctrlX + t * t * nxtEntry.x,
          y: omt * omt * curExit.y + 2 * omt * t * ctrlY + t * t * nxtEntry.y,
        };
        ring.push(pt);
        arc.push(pt);
      }
      arc.push(nxtEntry);
    }
    filletArcs.push(arc);
  }

  const centerV = worldToScene(
    terrain,
    junction.x,
    junction.y,
    evalJunctionPlaneElev(junction, junction.x, junction.y) + liftM,
  );
  const positions: number[] = [centerV.x, centerV.y, centerV.z];
  for (const pt of ring) {
    const v = worldToScene(
      terrain,
      pt.x,
      pt.y,
      evalJunctionPlaneElev(junction, pt.x, pt.y) + liftM,
    );
    positions.push(v.x, v.y, v.z);
  }

  const indices: number[] = [];
  const count = ring.length;
  for (let i = 0; i < count; i++) {
    const a = 1 + i;
    const b = 1 + ((i + 1) % count);
    indices.push(0, a, b);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return { mesh: new THREE.Mesh(geom, material), ring, filletArcs };
}

/**
 * 交差点周辺の下部構造（土工の盛土・切土法面、または高架・橋梁のコンクリートスラブと橋脚）を生成する。
 */
function buildJunctionSubstructure(
  terrain: TerrainGrid,
  junction: Junction3D,
  ring: Array<{ x: number; y: number }>,
  filletArcs: Array<Array<{ x: number; y: number }>>,
  patchLift: number,
): THREE.Group {
  const g = new THREE.Group();
  const centerGround = sampleTerrain(terrain, junction.x, junction.y).elevationM;
  const clearanceAtCenter = junction.designElev - centerGround;
  const bridgeArmCount = junction.arms.filter((a) => a.structureType === 'bridge').length;
  const isBridgeJunction =
    bridgeArmCount >= 2 || (bridgeArmCount >= 1 && clearanceAtCenter > 2.2);

  if (isBridgeJunction) {
    // 高架（橋梁）交差点：コンクリートスラブ側面・底面＋中央橋脚
    const deckThick = VIEW3D_PARAMS.bridgeDeckThicknessM;
    const concreteMat = new THREE.MeshStandardMaterial({
      color: '#94a3b8',
      roughness: 0.78,
      side: THREE.DoubleSide,
    });

    const topPts: THREE.Vector3[] = [];
    const botPts: THREE.Vector3[] = [];
    for (const pt of ring) {
      const e = evalJunctionPlaneElev(junction, pt.x, pt.y) + patchLift - 0.02;
      topPts.push(worldToScene(terrain, pt.x, pt.y, e));
      botPts.push(worldToScene(terrain, pt.x, pt.y, e - deckThick));
    }
    if (topPts.length >= 3) {
      topPts.push(topPts[0].clone());
      botPts.push(botPts[0].clone());
      g.add(new THREE.Mesh(buildRibbonGeometry(topPts, botPts), concreteMat));

      // 底面キャップ
      const centerBot = worldToScene(
        terrain,
        junction.x,
        junction.y,
        evalJunctionPlaneElev(junction, junction.x, junction.y) + patchLift - 0.02 - deckThick,
      );
      const capPos: number[] = [centerBot.x, centerBot.y, centerBot.z];
      for (const pt of ring) {
        const e = evalJunctionPlaneElev(junction, pt.x, pt.y) + patchLift - 0.02 - deckThick;
        const v = worldToScene(terrain, pt.x, pt.y, e);
        capPos.push(v.x, v.y, v.z);
      }
      const capIdx: number[] = [];
      for (let i = 0; i < ring.length; i++) {
        capIdx.push(0, 1 + ((i + 1) % ring.length), 1 + i);
      }
      const capGeom = new THREE.BufferGeometry();
      capGeom.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
      capGeom.setIndex(capIdx);
      capGeom.computeVertexNormals();
      g.add(new THREE.Mesh(capGeom, concreteMat));
    }

    // 交差点直下の中央橋脚（地表下 -4m まで貫入）
    const pierTopElev = junction.designElev + patchLift - deckThick + 0.1;
    const pierBotElev = centerGround - 4.0;
    const pierH = pierTopElev - pierBotElev;
    if (pierH > 0.5) {
      const pierMat = new THREE.MeshStandardMaterial({ color: '#8090a4', roughness: 0.85 });
      const pierR = Math.max(1.1, Math.min(2.2, junction.patchRadiusM * 0.16));
      const pier = new THREE.Mesh(
        new THREE.CylinderGeometry(pierR, pierR * 1.12, pierH, 12),
        pierMat,
      );
      pier.position.copy(
        worldToScene(terrain, junction.x, junction.y, pierBotElev + pierH * 0.5),
      );
      g.add(pier);
    }
    return g;
  }

  // 土工交差点（盛土・切土）：各コーナーフィレット弧の外側へ通常の道路と同じ法面を張り出す
  const shoulderMat = new THREE.MeshStandardMaterial({
    color: '#889474',
    roughness: 0.94,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  const slopeMat = new THREE.MeshStandardMaterial({
    color: '#73855d',
    roughness: 0.95,
    side: THREE.DoubleSide,
    flatShading: true,
  });

  for (const arc of filletArcs) {
    if (arc.length < 2) continue;
    const innerPts: THREE.Vector3[] = [];
    const shoulderPts: THREE.Vector3[] = [];
    const outerPts: THREE.Vector3[] = [];

    for (let k = 0; k < arc.length; k++) {
      const pt = arc[k];
      const prev = arc[Math.max(0, k - 1)];
      const next = arc[Math.min(arc.length - 1, k + 1)];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const tl = Math.hypot(tx, ty) || 1;
      // コーナー曲線から外向き法線（中心から遠ざかる向きを採用）
      let nx = ty / tl;
      let ny = -tx / tl;
      const toOutX = pt.x - junction.x;
      const toOutY = pt.y - junction.y;
      if (nx * toOutX + ny * toOutY < 0) {
        nx = -nx;
        ny = -ny;
      }

      const designE = evalJunctionPlaneElev(junction, pt.x, pt.y);
      const groundE = sampleTerrain(terrain, pt.x, pt.y).elevationM;
      const cutDepth = groundE - designE;

      // 交差点縁よりわずかに内側 (-0.15m) から始めて隙間を完全防止
      const inX = pt.x - nx * 0.15;
      const inY = pt.y - ny * 0.15;
      innerPts.push(worldToScene(terrain, inX, inY, designE + patchLift - 0.03));

      if (cutDepth > 0.35) {
        const shX = pt.x + nx * 0.8;
        const shY = pt.y + ny * 0.8;
        shoulderPts.push(worldToScene(terrain, shX, shY, designE + patchLift - 0.05));

        const topDist = 4.2 + Math.max(1.5, cutDepth * 0.85) + 2.5;
        const topX = pt.x + nx * topDist;
        const topY = pt.y + ny * topDist;
        const topGround = sampleTerrain(terrain, topX, topY).elevationM;
        const topElev = Math.max(designE + 0.5, topGround - 0.35);
        outerPts.push(worldToScene(terrain, topX, topY, topElev));
      } else {
        const shW = 1.5;
        const shX = pt.x + nx * shW;
        const shY = pt.y + ny * shW;
        shoulderPts.push(worldToScene(terrain, shX, shY, designE + patchLift - 0.03));

        const fillH = Math.max(1.2, designE - groundE);
        const slopeRatio = 1.5;
        const slopeRun = Math.min(32, (fillH + 2.2) * slopeRatio);
        const footX = pt.x + nx * (shW + slopeRun);
        const footY = pt.y + ny * (shW + slopeRun);
        const footGround = sampleTerrain(terrain, footX, footY).elevationM;
        const footElev = Math.min(footGround - 2.5, designE - slopeRun / slopeRatio);
        outerPts.push(worldToScene(terrain, footX, footY, footElev));
      }
    }

    g.add(new THREE.Mesh(buildRibbonGeometry(innerPts, shoulderPts), shoulderMat));
    g.add(new THREE.Mesh(buildRibbonGeometry(shoulderPts, outerPts), slopeMat));
  }

  return g;
}

/**
 * 一昔前の日本の電球式3灯信号機（淡灰色金属ボディ・上下2本平行アーム・長い丸型フード庇・凸ガラス3灯）を生成する。
 */
function buildVintageJapanSignal(
  armLen: number,
  isGreen: boolean,
  mats: {
    pole: THREE.Material;
    body: THREE.Material;
    hood: THREE.Material;
    greenOn: THREE.Material;
    greenOff: THREE.Material;
    yellowOff: THREE.Material;
    redOn: THREE.Material;
    redOff: THREE.Material;
  },
): THREE.Group {
  const signalGroup = new THREE.Group();

  // 亜鉛メッキ支柱ポール
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 5.7, 8), mats.pole);
  pole.position.set(0, 2.85, 0);
  signalGroup.add(pole);

  // 日本式の上下2本平行パイプアーム（＋X側が車道中心方向）
  const topArm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, armLen, 6), mats.pole);
  topArm.rotation.z = Math.PI * 0.5;
  topArm.position.set(armLen * 0.5, 5.36, -0.06);
  signalGroup.add(topArm);

  const botArm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, armLen, 6), mats.pole);
  botArm.rotation.z = Math.PI * 0.5;
  botArm.position.set(armLen * 0.5, 5.0, -0.06);
  signalGroup.add(botArm);

  // 電球式特有の厚みのある淡灰色金属製灯器ボディ（進入してくる車両側 +Z 向き）
  const bodyX = armLen * 0.72;
  const bodyY = 5.18;
  const housing = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.48, 0.34), mats.body);
  housing.position.set(bodyX, bodyY, 0.14);
  signalGroup.add(housing);

  // 各灯の長い丸型フード（深い半円筒庇：電球式の特徴）＋凸ガラスレンズ
  const hoodGeo = new THREE.CylinderGeometry(
    0.16,
    0.16,
    0.38,
    12,
    1,
    true,
    Math.PI * 0.32,
    Math.PI * 1.36,
  );
  hoodGeo.rotateX(Math.PI * 0.5);

  const lensGeo = new THREE.SphereGeometry(0.14, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5);
  lensGeo.rotateX(Math.PI * 0.5);
  lensGeo.scale(1, 1, 0.45);

  const lampConfigs = [
    { dx: -0.44, mat: isGreen ? mats.greenOn : mats.greenOff },
    { dx: 0, mat: mats.yellowOff },
    { dx: 0.44, mat: isGreen ? mats.redOff : mats.redOn },
  ];
  for (const lc of lampConfigs) {
    const hood = new THREE.Mesh(hoodGeo, mats.hood);
    hood.position.set(bodyX + lc.dx, bodyY, 0.48);
    signalGroup.add(hood);

    const lens = new THREE.Mesh(lensGeo, lc.mat);
    lens.position.set(bodyX + lc.dx, bodyY, 0.31);
    signalGroup.add(lens);
  }

  return signalGroup;
}

/**
 * 交差点・分岐合流の3Dメッシュを構築する。
 * すべての盤面・路面標示を通過側基準の傾斜平面に沿って生成するため、坂道でも浮き・めり込みが発生しない。
 */
function buildJunction3D(
  junction: Junction3D,
  terrain: TerrainGrid,
  pool: MaterialPool,
): THREE.Group {
  const g = new THREE.Group();
  const patchLift = VIEW3D_PARAMS.roadSurfaceLiftM + 0.025;
  const markLift = VIEW3D_PARAMS.roadSurfaceLiftM + VIEW3D_PARAMS.markingLiftM + 0.02;

  const asphaltMat = pool.std('#3f4854', {
    roughness: 0.88,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  const whiteMat = pool.basic('#f8fafc', THREE.DoubleSide);
  const poleMat = pool.std('#94a3b8', { roughness: 0.5, metalness: 0.45 });

  // 1. 高速道路の分岐・合流（交差点は作らず、傾斜追従Y字テーパー舗装＋下部構造＋外枠付き白ゼブラ）
  if (junction.junctionType === 'expressway_ramp') {
    const expPatch = buildSlopedJunctionPatch(terrain, junction, patchLift, asphaltMat);
    g.add(expPatch.mesh);
    g.add(buildJunctionSubstructure(terrain, junction, expPatch.ring, expPatch.filletArcs, patchLift));

    // 最も鋭角に交わる2枝の間に V字型の白い外枠実線＋内部シェブロン（ゼブラ帯）を傾斜平面沿いに描画
    let bestI = -1;
    let bestJ = -1;
    let maxDot = -Infinity;
    for (let i = 0; i < junction.arms.length; i++) {
      for (let j = i + 1; j < junction.arms.length; j++) {
        const dot =
          junction.arms[i].dirX * junction.arms[j].dirX +
          junction.arms[i].dirY * junction.arms[j].dirY;
        if (dot > maxDot) {
          maxDot = dot;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI >= 0 && bestJ >= 0 && maxDot > 0.0) {
      const bx = junction.arms[bestI].dirX + junction.arms[bestJ].dirX;
      const by = junction.arms[bestI].dirY + junction.arms[bestJ].dirY;
      const bl = Math.hypot(bx, by);
      if (bl > 0.1) {
        const ux = bx / bl;
        const uy = by / bl;
        const lx = -uy;
        const ly = ux;
        const startDist = 2.5;
        const endDist = junction.patchRadiusM + 3.5;
        const spanDist = Math.max(4, endDist - startDist);
        const startHalfW = 0.25;
        const endHalfW = Math.min(3.6, Math.max(1.8, junction.patchRadiusM * 0.2));

        // 外枠実線（左右2本のV字ライン）
        const buildBorderLine = (side: 1 | -1) => {
          const p0x = junction.x + ux * startDist + lx * (side * startHalfW);
          const p0y = junction.y + uy * startDist + ly * (side * startHalfW);
          const p1x = junction.x + ux * endDist + lx * (side * endHalfW);
          const p1y = junction.y + uy * endDist + ly * (side * endHalfW);
          const mx = (p0x + p1x) * 0.5;
          const my = (p0y + p1y) * 0.5;
          const dx = p1x - p0x;
          const dy = p1y - p0y;
          const segLen = Math.hypot(dx, dy);
          if (segLen < 0.2) return;
          g.add(
            buildArmAlignedSlopedQuad(
              terrain,
              junction,
              mx,
              my,
              dx / segLen,
              dy / segLen,
              0.28,
              segLen,
              markLift + 0.004,
              whiteMat,
            ),
          );
        };
        buildBorderLine(1);
        buildBorderLine(-1);

        // V字シェブロン（ゼブラ帯：先端から外側へ向かって徐々に幅を広げる）
        const stripeCount = 6;
        for (let k = 0; k < stripeCount; k++) {
          const t = (k + 0.6) / (stripeCount + 0.3);
          const dist = startDist + spanDist * t;
          const stripeHalfW = Math.max(0.25, startHalfW + (endHalfW - startHalfW) * t - 0.14);
          g.add(
            buildArmAlignedSlopedQuad(
              terrain,
              junction,
              junction.x + ux * dist,
              junction.y + uy * dist,
              ux,
              uy,
              stripeHalfW * 2,
              0.52,
              markLift,
              whiteMat,
            ),
          );
        }
      }
    }
    return g;
  }

  // 2. 一般道交差点：角丸フィレット付き傾斜平面追従アスファルト盤面
  const discColor =
    junction.junctionType === 'unsignalized_stop' &&
    junction.arms.every((a) => a.laneSpec === 'one_half_lane')
      ? '#7c8798'
      : '#3f4854';
  const discMat =
    discColor === '#3f4854'
      ? asphaltMat
      : new THREE.MeshStandardMaterial({
          color: discColor,
          roughness: 0.88,
          metalness: 0.02,
          side: THREE.DoubleSide,
        });
  const patchRes = buildSlopedJunctionPatch(terrain, junction, patchLift, discMat);
  g.add(patchRes.mesh);
  g.add(buildJunctionSubstructure(terrain, junction, patchRes.ring, patchRes.filletArcs, patchLift));

  // 3. 一般道2車線以上同士 → 信号交差点（傾斜追従横断歩道・停止線・電球式日本信号機）
  if (junction.junctionType === 'signalized') {
    const signalMats = {
      pole: poleMat,
      body: new THREE.MeshStandardMaterial({ color: '#bfc7d1', roughness: 0.55, metalness: 0.25 }),
      hood: new THREE.MeshStandardMaterial({
        color: '#aeb8c4',
        roughness: 0.6,
        metalness: 0.2,
        side: THREE.DoubleSide,
      }),
      greenOn: new THREE.MeshStandardMaterial({
        color: '#10b981',
        emissive: '#059669',
        emissiveIntensity: 0.9,
        roughness: 0.25,
      }),
      greenOff: new THREE.MeshStandardMaterial({ color: '#14532d', roughness: 0.35 }),
      yellowOff: new THREE.MeshStandardMaterial({ color: '#713f12', roughness: 0.35 }),
      redOn: new THREE.MeshStandardMaterial({
        color: '#ef4444',
        emissive: '#dc2626',
        emissiveIntensity: 0.9,
        roughness: 0.25,
      }),
      redOff: new THREE.MeshStandardMaterial({ color: '#7f1d1d', roughness: 0.35 }),
    };

    junction.arms.forEach((arm, armIdx) => {
      const leftX = -arm.dirY;
      const leftY = arm.dirX;
      const armAngleY = Math.atan2(arm.dirX, arm.dirY);

      // 横断歩道（傾斜平面沿いのクワッド群）
      const crosswalkDist = junction.patchRadiusM + 2.2;
      const span = arm.halfWidthM * 0.84;
      const pitch = 0.95;
      const stripeCount = Math.max(3, Math.floor((span * 2) / pitch));
      const startOff = -((stripeCount - 1) * pitch) * 0.5;
      for (let k = 0; k < stripeCount; k++) {
        const lat = startOff + k * pitch;
        const sx = junction.x + arm.dirX * crosswalkDist + leftX * lat;
        const sy = junction.y + arm.dirY * crosswalkDist + leftY * lat;
        g.add(
          buildArmAlignedSlopedQuad(
            terrain,
            junction,
            sx,
            sy,
            arm.dirX,
            arm.dirY,
            0.44,
            2.9,
            markLift,
            whiteMat,
          ),
        );
      }

      // 停止線（進入側の路側線から中央線までを隙間なく結ぶ）
      const stopDist = crosswalkDist + 2.5;
      const edgeOff = Math.max(1.5, arm.halfWidthM - 0.28);
      const stopLat = edgeOff * 0.5;
      const stopW = edgeOff;
      const sx = junction.x + arm.dirX * stopDist + leftX * stopLat;
      const sy = junction.y + arm.dirY * stopDist + leftY * stopLat;
      g.add(
        buildArmAlignedSlopedQuad(
          terrain,
          junction,
          sx,
          sy,
          arm.dirX,
          arm.dirY,
          stopW,
          0.45,
          markLift,
          whiteMat,
        ),
      );

      // 一昔前の日本の電球式3灯信号機（最大4基）
      if (armIdx < 4) {
        const poleDist = junction.patchRadiusM + 1.4;
        const poleLat = arm.halfWidthM + 1.15;
        const px = junction.x + arm.dirX * poleDist + leftX * poleLat;
        const py = junction.y + arm.dirY * poleDist + leftY * poleLat;
        const poleElev = evalJunctionPlaneElev(junction, px, py) + VIEW3D_PARAMS.roadSurfaceLiftM;
        const poleBase = worldToScene(terrain, px, py, poleElev);

        const armLen = Math.min(3.2, arm.halfWidthM * 0.65 + 0.9);
        const signalGroup = buildVintageJapanSignal(armLen, armIdx % 2 === 0, signalMats);
        signalGroup.position.copy(poleBase);
        signalGroup.rotation.y = armAngleY;
        g.add(signalGroup);
      }
    });
    return g;
  }

  // 4. 1.5車線が合流する無信号交差点 → 分岐側に傾斜追従の停止線＋路面「止まれ」＋「止まれ」標識
  const stopBranchIndices = pickStopBranchArmIndices(junction.arms);
  const roadStopMat = pool.roadStopMat();
  const stopSignMat = pool.stopSignMat();

  junction.arms.forEach((arm, armIdx) => {
    const leftX = -arm.dirY;
    const leftY = arm.dirX;
    const armAngleY = Math.atan2(arm.dirX, arm.dirY);

    if (!stopBranchIndices.has(armIdx)) return;

    // 停止線（進入側の路側線から道路中心までを結ぶ・傾斜平面沿い）
    const stopDist = junction.patchRadiusM + 1.2;
    const edgeOff = Math.max(1.5, arm.halfWidthM - 0.28);
    const stopLat = edgeOff * 0.5;
    const stopW = edgeOff;
    const sx = junction.x + arm.dirX * stopDist + leftX * stopLat;
    const sy = junction.y + arm.dirY * stopDist + leftY * stopLat;
    g.add(
      buildArmAlignedSlopedQuad(
        terrain,
        junction,
        sx,
        sy,
        arm.dirX,
        arm.dirY,
        stopW,
        0.42,
        markLift,
        whiteMat,
      ),
    );

    // 路面標示「止まれ」（停止線の 2.4m 手前・傾斜平面完全一致エリア内＆路面内中央寄り配置）
    const wordDist = stopDist + 2.4;
    const wordLat = arm.laneSpec === 'one_half_lane' ? 0.35 : stopLat;
    const wx = junction.x + arm.dirX * wordDist + leftX * wordLat;
    const wy = junction.y + arm.dirY * wordDist + leftY * wordLat;
    g.add(
      buildArmAlignedSlopedQuad(
        terrain,
        junction,
        wx,
        wy,
        arm.dirX,
        arm.dirY,
        1.2,
        2.4,
        markLift + 0.008,
        roadStopMat,
        true,
      ),
    );

    // 「止まれ」一時停止標識（進入側左脇・足元を傾斜平面に接地）
    const signDist = stopDist + 0.4;
    const signLat = arm.halfWidthM + 0.95;
    const px = junction.x + arm.dirX * signDist + leftX * signLat;
    const py = junction.y + arm.dirY * signDist + leftY * signLat;
    const signElev = evalJunctionPlaneElev(junction, px, py) + VIEW3D_PARAMS.roadSurfaceLiftM;
    const signBase = worldToScene(terrain, px, py, signElev);

    const signGroup = new THREE.Group();
    signGroup.position.copy(signBase);
    signGroup.rotation.y = armAngleY;

    const signPole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.7, 6), poleMat);
    signPole.position.set(0, 1.35, 0);
    signGroup.add(signPole);

    const signBoard = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), stopSignMat);
    signBoard.position.set(0, 2.45, 0.06);
    signGroup.add(signBoard);

    g.add(signGroup);
  });

  return g;
}
