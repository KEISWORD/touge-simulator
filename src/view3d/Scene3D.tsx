import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  GEOLOGY_PARAMS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
  VEHICLE_ORDER,
  VEHICLE_SPECS,
  VIEW3D_PARAMS,
} from '../config/parameters';
import {
  computeChainAlignment,
  findConnectedPairChain,
  type StageEndpoints,
} from '../core/draftNetwork';
import { sampleTerrain } from '../core/terrain';
import type {
  AlignmentResult,
  RoadChain,
  SegmentConfig,
  StageDefinition,
  TerrainGrid,
  VehicleType,
} from '../core/types';
import {
  buildRoadsGroup,
  collectRoadFootprints,
  collectTunnelPortals,
  detectJunctions3D,
  evaluateJunctionSurfaceElevation,
  type Junction3D,
} from './roadMesh';
import {
  buildTerrainBase,
  buildTerrainMesh,
  buildTownLandmarks,
  buildTreesGroup,
  worldToScene,
} from './terrainMesh';
import {
  buildDriveProfile,
  buildTrafficRoster,
  createVehicleMesh,
  getAllowedDirections,
  sampleDriveState,
  stepTrafficCars,
  type DriveDirection,
  type DriveProfile,
  type SampledDriveState,
  type TrafficCarState,
} from './trafficSim';

export type CameraMode3D = 'aerial' | 'cockpit';
export type DriveRouteId = 'general' | 'expressway';

interface DriveRouteOption {
  id: DriveRouteId;
  chainId: string;
  label: string;
  alignment: AlignmentResult;
  segments: SegmentConfig[];
}

interface Scene3DProps {
  stage: StageDefinition;
  terrain: TerrainGrid;
  endpoints: StageEndpoints;
  chains: RoadChain[];
  primaryChain: RoadChain | null;
  initialCameraMode?: CameraMode3D;
  onBackTo2D: () => void;
}

interface RenderCar {
  state: TrafficCarState;
  mesh: THREE.Group;
}

function disposeObject3D(obj: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }
    if (mesh.material) {
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) {
        materials.add(m);
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) textures.add(std.map);
      }
    }
  });

  geometries.forEach((g) => g.dispose());
  textures.forEach((t) => t.dispose());
  materials.forEach((m) => m.dispose());
}

function placeVehicleOnState(
  mesh: THREE.Group,
  terrain: TerrainGrid,
  state: SampledDriveState,
  junctions: Junction3D[],
): void {
  const leftX = state.tangentY;
  const leftZ = -state.tangentX;
  const wx = state.x + leftX * state.laneOffsetM;
  const wy = state.y + leftZ * state.laneOffsetM;
  const roadElev = evaluateJunctionSurfaceElevation(wx, wy, state.elevationM, junctions);
  const pos = worldToScene(terrain, wx, wy, roadElev + VIEW3D_PARAMS.roadSurfaceLiftM);
  mesh.position.copy(pos);

  const yaw = Math.atan2(state.tangentX, state.tangentY);
  const pitch = -Math.atan(state.gradePct / 100);
  mesh.rotation.set(0, 0, 0);
  mesh.rotateY(yaw);
  mesh.rotateX(pitch);
}

const MINIMAP_LONG_EDGE = 240;
const MINIMAP_SCALE = 2;

function minimapHypsometricRgb(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.25) {
    const k = c / 0.25;
    return [216 - k * 14, 234 - k * 8, 200 - k * 24];
  }
  if (c < 0.55) {
    const k = (c - 0.25) / 0.3;
    return [202 + k * 30, 226 - k * 12, 176 - k * 30];
  }
  if (c < 0.8) {
    const k = (c - 0.55) / 0.25;
    return [232 - k * 16, 214 - k * 34, 146 - k * 22];
  }
  const k = (c - 0.8) / 0.2;
  return [216 - k * 12, 180 - k * 10, 124 + k * 18];
}

export const Scene3D: React.FC<Scene3DProps> = ({
  stage,
  terrain,
  endpoints,
  chains,
  primaryChain,
  initialCameraMode = 'aerial',
  onBackTo2D,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement>(null);
  const minimapBaseRef = useRef<HTMLCanvasElement | null>(null);

  // マップ実アスペクト比に合わせたミニマップ表示サイズ（縦長マップの歪み・矢印角度ズレ防止）
  const minimapSize = useMemo(() => {
    const ratio = terrain.widthM / Math.max(1, terrain.heightM);
    if (ratio >= 1) {
      return {
        w: MINIMAP_LONG_EDGE,
        h: Math.max(96, Math.round(MINIMAP_LONG_EDGE / ratio)),
      };
    }
    return {
      w: Math.max(96, Math.round(MINIMAP_LONG_EDGE * ratio)),
      h: MINIMAP_LONG_EDGE,
    };
  }, [terrain.widthM, terrain.heightM]);

  // 全チェーンのアライメント結果を1回だけ計算して各ビルダー・ミニマップで共有
  const alignmentCache = useMemo(() => {
    const cache = new Map<string, AlignmentResult>();
    for (const chain of chains) {
      if (chain.nodes.length >= 2 && chain.segments.length >= 1) {
        cache.set(chain.id, computeChainAlignment(chain, terrain));
      }
    }
    return cache;
  }, [chains, terrain]);

  const driveRoutes = useMemo<DriveRouteOption[]>(() => {
    const routes: DriveRouteOption[] = [];
    const generalTarget =
      primaryChain ??
      findConnectedPairChain(chains, endpoints.start, endpoints.end) ??
      chains.find(
        (c) =>
          c.segments.length > 0 &&
          c.segments.some((s) => !LANE_SPECS[s.laneSpec].isExpressway),
      ) ??
      null;

    if (generalTarget) {
      const al =
        alignmentCache.get(generalTarget.id) ?? computeChainAlignment(generalTarget, terrain);
      if (al.samples.length >= 2) {
        routes.push({
          id: 'general',
          chainId: generalTarget.id,
          label: '一般道',
          alignment: al,
          segments: generalTarget.segments,
        });
      }
    }

    if (endpoints.expressway) {
      const expTarget =
        findConnectedPairChain(
          chains,
          endpoints.expressway.start,
          endpoints.expressway.end,
        ) ??
        chains.find(
          (c) =>
            c.id !== generalTarget?.id &&
            c.segments.length > 0 &&
            c.segments.every((s) => LANE_SPECS[s.laneSpec].isExpressway),
        ) ??
        null;
      if (expTarget) {
        const al =
          alignmentCache.get(expTarget.id) ?? computeChainAlignment(expTarget, terrain);
        if (al.samples.length >= 2) {
          routes.push({
            id: 'expressway',
            chainId: expTarget.id,
            label: '高速道路',
            alignment: al,
            segments: expTarget.segments,
          });
        }
      }
    }

    if (routes.length === 0) {
      const anyChain = chains.find((c) => c.segments.length > 0) ?? null;
      if (anyChain) {
        const al =
          alignmentCache.get(anyChain.id) ?? computeChainAlignment(anyChain, terrain);
        if (al.samples.length >= 2) {
          routes.push({
            id: 'general',
            chainId: anyChain.id,
            label: '一般道',
            alignment: al,
            segments: anyChain.segments,
          });
        }
      }
    }

    return routes;
  }, [primaryChain, chains, endpoints, terrain, alignmentCache]);

  const [selectedRouteId, setSelectedRouteId] = useState<DriveRouteId>('general');

  useEffect(() => {
    if (driveRoutes.length > 0 && !driveRoutes.some((r) => r.id === selectedRouteId)) {
      setSelectedRouteId(driveRoutes[0].id);
    }
  }, [driveRoutes, selectedRouteId]);

  const driveSource = useMemo<DriveRouteOption | null>(
    () => driveRoutes.find((r) => r.id === selectedRouteId) ?? driveRoutes[0] ?? null,
    [driveRoutes, selectedRouteId],
  );

  const allowedVehicles = useMemo<VehicleType[]>(() => {
    const list = VEHICLE_ORDER.filter((vt) => stage.requiredVehicles.includes(vt));
    return list.length > 0 ? list : ['standard'];
  }, [stage.requiredVehicles]);

  const canDrive = driveSource !== null;
  const [cameraMode, setCameraMode] = useState<CameraMode3D>(
    canDrive ? initialCameraMode : 'aerial',
  );
  const [vehicleType, setVehicleType] = useState<VehicleType>(
    allowedVehicles[allowedVehicles.length - 1] ?? 'standard',
  );

  useEffect(() => {
    if (!allowedVehicles.includes(vehicleType)) {
      setVehicleType(allowedVehicles[allowedVehicles.length - 1] ?? 'standard');
    }
  }, [allowedVehicles, vehicleType]);
  const [direction, setDirection] = useState<DriveDirection>('forward');
  const [playing, setPlaying] = useState(true);
  const [speedMultiplier, setSpeedMultiplier] = useState<1 | 2 | 4>(1);
  const activeRouteIdRef = useRef<string>(driveSource?.chainId ?? '');

  useEffect(() => {
    activeRouteIdRef.current = driveSource?.chainId ?? '';
  }, [driveSource]);

  const allowedDirections = useMemo<DriveDirection[]>(
    () => (driveSource ? getAllowedDirections(driveSource.segments) : ['forward', 'reverse']),
    [driveSource],
  );

  useEffect(() => {
    if (!allowedDirections.includes(direction)) {
      setDirection(allowedDirections[0]);
    }
  }, [allowedDirections, direction]);

  const [hudState, setHudState] = useState<{
    speedKmh: number;
    gradePct: number;
    lateralG: number;
    distanceM: number;
    totalLengthM: number;
    elapsedSec: number;
    structureLabel: string;
    laneLabel: string;
    geologyLabel: string;
    isFollowing: boolean;
  } | null>(null);

  const cockpitProfile = useMemo<DriveProfile | null>(() => {
    if (!driveSource) return null;
    return buildDriveProfile(driveSource.alignment, driveSource.segments, vehicleType, direction);
  }, [driveSource, vehicleType, direction]);

  const playerCarRef = useRef<TrafficCarState | null>(null);
  const simRef = useRef({
    cameraMode,
    playing,
    speedMultiplier,
    elapsedSec: 0,
    hudTimer: 0,
  });

  useEffect(() => {
    simRef.current.cameraMode = cameraMode;
  }, [cameraMode]);
  useEffect(() => {
    simRef.current.playing = playing;
  }, [playing]);
  useEffect(() => {
    simRef.current.speedMultiplier = speedMultiplier;
  }, [speedMultiplier]);

  // 車載視点時の Space キーで一時停止／再生を切り替え
  useEffect(() => {
    if (cameraMode !== 'cockpit' || !canDrive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cameraMode, canDrive]);

  useEffect(() => {
    if (!cockpitProfile || cockpitProfile.totalLengthM <= 1) {
      playerCarRef.current = null;
      return;
    }
    const startSt = sampleDriveState(cockpitProfile, 0);
    playerCarRef.current = {
      id: 'player',
      vehicleType,
      direction,
      profile: cockpitProfile,
      distanceM: 0,
      currentSpeedKmh: startSt?.speedKmh ?? 30,
      isFollowing: false,
      isPlayer: true,
    };
    simRef.current.elapsedSec = 0;
  }, [cockpitProfile, vehicleType, direction]);

  // 地形掘削・オブジェクト除外用の道路フットプリント＆トンネル坑口開口＆交差点
  const roadFootprints = useMemo(
    () => collectRoadFootprints(chains, terrain, endpoints, alignmentCache),
    [chains, terrain, endpoints, alignmentCache],
  );
  const tunnelPortals = useMemo(
    () => collectTunnelPortals(chains, terrain, alignmentCache),
    [chains, terrain, alignmentCache],
  );
  const junctions = useMemo(
    () => detectJunctions3D(chains, terrain, alignmentCache, endpoints),
    [chains, terrain, alignmentCache, endpoints],
  );

  // ミニマップ背景（標高色・全道路・走行中ルート・端点・北方位）をオフスクリーンにキャッシュ
  useEffect(() => {
    const cw = minimapSize.w * MINIMAP_SCALE;
    const ch = minimapSize.h * MINIMAP_SCALE;
    const base = document.createElement('canvas');
    base.width = cw;
    base.height = ch;
    const ctx = base.getContext('2d');
    if (!ctx) return;

    // 1. 標高グラデーション（グリッド解像度で描いて滑らかに拡大）
    const off = document.createElement('canvas');
    off.width = terrain.cols;
    off.height = terrain.rows;
    const octx = off.getContext('2d');
    if (octx) {
      const img = octx.createImageData(terrain.cols, terrain.rows);
      const span = Math.max(1, terrain.maxElevationM - terrain.minElevationM);
      for (let i = 0; i < terrain.elevation.length; i++) {
        const idx = i * 4;
        if (terrain.isSea && terrain.isSea[i] === 1) {
          img.data[idx] = 112;
          img.data[idx + 1] = 178;
          img.data[idx + 2] = 224;
          img.data[idx + 3] = 255;
        } else {
          const t = (terrain.elevation[i] - terrain.minElevationM) / span;
          const [r, g, b] = minimapHypsometricRgb(t);
          img.data[idx] = r;
          img.data[idx + 1] = g;
          img.data[idx + 2] = b;
          img.data[idx + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, 0, 0, cw, ch);
    }

    const sx = cw / terrain.widthM;
    const sy = ch / terrain.heightM;

    // 2. 既存アプローチ道路
    const drawApproach = (
      a: { x: number; y: number },
      b: { x: number; y: number },
      color: string,
    ) => {
      ctx.beginPath();
      ctx.moveTo(a.x * sx, a.y * sy);
      ctx.lineTo(b.x * sx, b.y * sy);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.stroke();
    };
    drawApproach(endpoints.startApproachFrom, endpoints.start, '#64748b');
    drawApproach(endpoints.end, endpoints.endApproachTo, '#64748b');
    if (endpoints.expressway) {
      drawApproach(
        endpoints.expressway.startApproachFrom,
        endpoints.expressway.start,
        '#15803d',
      );
      drawApproach(
        endpoints.expressway.end,
        endpoints.expressway.endApproachTo,
        '#15803d',
      );
    }

    // 3. 全設計チェーン
    for (const chain of chains) {
      if (chain.nodes.length < 2) continue;
      const al = alignmentCache.get(chain.id);
      if (!al || al.samples.length < 2) continue;
      const isExp = chain.segments.some((s) => LANE_SPECS[s.laneSpec].isExpressway);
      ctx.beginPath();
      ctx.moveTo(al.samples[0].x * sx, al.samples[0].y * sy);
      for (let i = 1; i < al.samples.length; i++) {
        ctx.lineTo(al.samples[i].x * sx, al.samples[i].y * sy);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 6;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.strokeStyle = isExp ? '#15803d' : '#475569';
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

    // 4. 現在走行中ルートの強調
    if (driveSource && driveSource.alignment.samples.length >= 2) {
      const samples = driveSource.alignment.samples;
      ctx.beginPath();
      ctx.moveTo(samples[0].x * sx, samples[0].y * sy);
      for (let i = 1; i < samples.length; i++) {
        ctx.lineTo(samples[i].x * sx, samples[i].y * sy);
      }
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 7.5;
      ctx.stroke();
      ctx.strokeStyle = driveSource.id === 'expressway' ? '#16a34a' : '#2563eb';
      ctx.lineWidth = 4.5;
      ctx.stroke();
    }

    // 5. 端点マーカー（A / B）
    const drawPin = (pt: { x: number; y: number }, label: string, bg: string) => {
      const px = pt.x * sx;
      const py = pt.y * sy;
      ctx.beginPath();
      ctx.arc(px, py, 8, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px, py + 0.5);
    };
    drawPin(endpoints.start, 'A', '#1e293b');
    drawPin(endpoints.end, 'B', '#1e293b');
    if (endpoints.expressway) {
      drawPin(endpoints.expressway.start, 'A', '#15803d');
      drawPin(endpoints.expressway.end, 'B', '#15803d');
    }

    // 6. 北方位マーク
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(cw - 44, 8, 36, 22);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('↑N', cw - 26, 19);

    minimapBaseRef.current = base;
  }, [terrain, endpoints, chains, driveSource, alignmentCache, minimapSize]);

  // Three.js シーン初期化・描画ループ
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const maxDim = Math.max(terrain.widthM, terrain.heightM);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#c9e4ff');
    scene.fog = new THREE.FogExp2('#c9e4ff', Math.min(0.0002, 0.45 / maxDim));

    const width = Math.max(300, container.clientWidth);
    const height = Math.max(240, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(
      56,
      width / height,
      0.5,
      Math.max(12000, maxDim * 3.0),
    );
    const midElev = (terrain.minElevationM + terrain.maxElevationM) * 0.5;
    camera.position.set(0, midElev + terrain.widthM * 0.36, terrain.heightM * 0.7);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, VIEW3D_PARAMS.maxPixelRatio));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = VIEW3D_PARAMS.orbitRotateSpeed;
    controls.panSpeed = VIEW3D_PARAMS.orbitPanSpeed;
    controls.screenSpacePanning = false;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.minDistance = 40;
    controls.maxDistance = Math.max(terrain.widthM, terrain.heightM) * 1.9;
    controls.target.set(0, midElev, 0);
    controls.update();

    // 昼間の爽やかなライティング
    const hemiLight = new THREE.HemisphereLight('#f0f9ff', '#4b6b43', 0.95);
    scene.add(hemiLight);
    const sunLight = new THREE.DirectionalLight('#fffbeb', 1.35);
    sunLight.position.set(
      terrain.widthM * 0.45,
      terrain.maxElevationM + 700,
      terrain.heightM * 0.35,
    );
    scene.add(sunLight);

    // 静的オブジェクト生成（細分化＋切土掘削＋トンネル坑口開口地形、道沿いの木・家を完全除外）
    const terrainMesh = buildTerrainMesh(terrain, false, roadFootprints, tunnelPortals);
    const terrainBase = buildTerrainBase(terrain);
    const treesGroup = buildTreesGroup(terrain, roadFootprints, endpoints);
    const townsGroup = buildTownLandmarks(terrain, endpoints, roadFootprints);
    const roadsGroup = buildRoadsGroup(chains, terrain, endpoints, alignmentCache);
    scene.add(terrainMesh, terrainBase, treesGroup, townsGroup, roadsGroup);

    // ステージ需要・必須車種に応じた往復車両群（本線以外のバイパス・分岐チェーンにも配置し、一方通行は単方向のみ）
    const routeRenderCars = new Map<string, RenderCar[]>();
    const carColors = ['#ef4444', '#2563eb', '#f59e0b', '#10b981', '#ffffff', '#6366f1'];
    const trafficChains = chains.filter((c) => {
      const al = alignmentCache.get(c.id);
      return al && al.samples.length >= 2 && c.segments.length >= 1;
    });
    for (const tc of trafficChains) {
      const al = alignmentCache.get(tc.id)!;
      const dirs = getAllowedDirections(tc.segments);
      const roster = buildTrafficRoster(stage, dirs);
      const fwdProfiles = new Map<VehicleType, DriveProfile>();
      const revProfiles = new Map<VehicleType, DriveProfile>();
      for (const vt of VEHICLE_ORDER) {
        if (dirs.includes('forward')) {
          fwdProfiles.set(vt, buildDriveProfile(al, tc.segments, vt, 'forward'));
        }
        if (dirs.includes('reverse')) {
          revProfiles.set(vt, buildDriveProfile(al, tc.segments, vt, 'reverse'));
        }
      }

      const list: RenderCar[] = [];
      const count = roster.length;
      roster.forEach((entry, i) => {
        const prof =
          entry.direction === 'forward'
            ? fwdProfiles.get(entry.vehicleType)
            : revProfiles.get(entry.vehicleType);
        if (!prof || prof.totalLengthM <= 1) return;
        const initDist = (prof.totalLengthM * (i + 0.5)) / count;
        const initSt = sampleDriveState(prof, initDist);
        const mesh = createVehicleMesh(entry.vehicleType, carColors[i % carColors.length]);
        scene.add(mesh);
        list.push({
          mesh,
          state: {
            id: `npc-${tc.id}-${i}`,
            vehicleType: entry.vehicleType,
            direction: entry.direction,
            profile: prof,
            distanceM: initDist,
            currentSpeedKmh: initSt?.speedKmh ?? 30,
            isFollowing: false,
          },
        });
      });
      routeRenderCars.set(tc.id, list);
    }

    // ウィンドウリサイズ対応
    const onResize = () => {
      if (!container) return;
      const w = Math.max(300, container.clientWidth);
      const h = Math.max(240, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(container);

    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const sim = simRef.current;
      const effDt = sim.playing ? dt * sim.speedMultiplier : 0;
      const playerCar = playerCarRef.current;

      const prevPlayerDist = playerCar?.distanceM ?? 0;
      const activeChainId = activeRouteIdRef.current;
      if (effDt > 0) {
        for (const [cId, list] of routeRenderCars.entries()) {
          const activeCars: TrafficCarState[] = list.map((rc) => rc.state);
          if (sim.cameraMode === 'cockpit' && playerCar && cId === activeChainId) {
            activeCars.push(playerCar);
          }
          stepTrafficCars(activeCars, effDt);
        }
        if (
          sim.cameraMode === 'cockpit' &&
          playerCar &&
          !routeRenderCars.has(activeChainId)
        ) {
          stepTrafficCars([playerCar], effDt);
        }
      }

      // NPC 車両メッシュの位置更新（坂道交差点の傾斜平面高さを反映）
      for (const list of routeRenderCars.values()) {
        for (const rc of list) {
          const st = sampleDriveState(rc.state.profile, rc.state.distanceM);
          if (st) {
            placeVehicleOnState(rc.mesh, terrain, st, junctions);
          }
        }
      }

      if (sim.cameraMode === 'cockpit' && playerCar && playerCar.profile.totalLengthM > 1) {
        controls.enabled = false;
        if (effDt > 0) {
          if (playerCar.distanceM < prevPlayerDist) {
            sim.elapsedSec = 0;
          } else {
            sim.elapsedSec += effDt;
          }
        }

        const st = sampleDriveState(playerCar.profile, playerCar.distanceM);
        if (st) {
          const lookAheadM = 26;
          const remaining = playerCar.profile.totalLengthM - playerCar.distanceM;
          const lookAheadSt =
            sampleDriveState(
              playerCar.profile,
              Math.min(playerCar.profile.totalLengthM, playerCar.distanceM + lookAheadM),
            ) ?? st;

          const eyeH = VIEW3D_PARAMS.cockpitEyeHeightM[playerCar.vehicleType];
          const leftX = st.tangentY;
          const leftZ = -st.tangentX;
          const camWX = st.x + leftX * st.laneOffsetM;
          const camWY = st.y + leftZ * st.laneOffsetM;
          const camElev = evaluateJunctionSurfaceElevation(
            camWX,
            camWY,
            st.elevationM,
            junctions,
          );
          const camPos = worldToScene(
            terrain,
            camWX,
            camWY,
            camElev + VIEW3D_PARAMS.roadSurfaceLiftM + eyeH,
          );

          // 終点直前は最終接線方向へ視線を外挿し、カメラが真下を向くのを防ぐ
          const extra = remaining < lookAheadM ? lookAheadM - remaining : 0;
          const laLeftX = lookAheadSt.tangentY;
          const laLeftZ = -lookAheadSt.tangentX;
          const laWX =
            lookAheadSt.x + laLeftX * lookAheadSt.laneOffsetM + lookAheadSt.tangentX * extra;
          const laWY =
            lookAheadSt.y + laLeftZ * lookAheadSt.laneOffsetM + lookAheadSt.tangentY * extra;
          const laBaseElev = lookAheadSt.elevationM + (lookAheadSt.gradePct / 100) * extra;
          const laElev = evaluateJunctionSurfaceElevation(laWX, laWY, laBaseElev, junctions);
          const lookPos = worldToScene(
            terrain,
            laWX,
            laWY,
            laElev + VIEW3D_PARAMS.roadSurfaceLiftM + eyeH * 0.72,
          );

          camera.position.copy(camPos);
          camera.lookAt(lookPos);

          // 2Dミニマップに自車現在地＋進行方向矢印をリアルタイム描画
          const mmCanvas = minimapCanvasRef.current;
          const mmBase = minimapBaseRef.current;
          if (mmCanvas && mmBase) {
            const mctx = mmCanvas.getContext('2d');
            if (mctx) {
              const cw = mmCanvas.width;
              const ch = mmCanvas.height;
              mctx.clearRect(0, 0, cw, ch);
              mctx.drawImage(mmBase, 0, 0);

              const mx = (st.x / terrain.widthM) * cw;
              const my = (st.y / terrain.heightM) * ch;
              const ang = Math.atan2(
                (st.tangentY / terrain.heightM) * ch,
                (st.tangentX / terrain.widthM) * cw,
              );

              // 外輪
              mctx.beginPath();
              mctx.arc(mx, my, 12, 0, Math.PI * 2);
              mctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
              mctx.fill();

              // 進行方向を示す赤い矢印
              mctx.save();
              mctx.translate(mx, my);
              mctx.rotate(ang);
              mctx.beginPath();
              mctx.moveTo(11, 0);
              mctx.lineTo(-8, -7);
              mctx.lineTo(-4, 0);
              mctx.lineTo(-8, 7);
              mctx.closePath();
              mctx.fillStyle = '#ef4444';
              mctx.fill();
              mctx.lineWidth = 2.2;
              mctx.strokeStyle = '#ffffff';
              mctx.stroke();
              mctx.restore();
            }
          }

          sim.hudTimer += dt;
          if (sim.hudTimer >= 0.08) {
            sim.hudTimer = 0;
            const speedRatio =
              st.speedKmh > 0.1 ? playerCar.currentSpeedKmh / st.speedKmh : 1;
            setHudState({
              speedKmh: playerCar.currentSpeedKmh,
              gradePct: st.gradePct,
              lateralG: st.lateralG * speedRatio * speedRatio,
              distanceM: playerCar.distanceM,
              totalLengthM: playerCar.profile.totalLengthM,
              elapsedSec: sim.elapsedSec,
              structureLabel: STRUCTURE_PARAMS.labels[st.structureType],
              laneLabel: LANE_SPECS[st.laneSpec].shortLabel,
              geologyLabel: GEOLOGY_PARAMS[st.geology].shortLabel,
              isFollowing: playerCar.isFollowing,
            });
          }
        }
      } else {
        controls.enabled = true;
        controls.update();
        // 空視点カメラの地形潜り防止
        const camWX = camera.position.x + terrain.widthM / 2;
        const camWY = camera.position.z + terrain.heightM / 2;
        const clampedX = Math.max(0, Math.min(terrain.widthM, camWX));
        const clampedY = Math.max(0, Math.min(terrain.heightM, camWY));
        const groundAtCam = sampleTerrain(terrain, clampedX, clampedY).elevationM;
        if (camera.position.y < groundAtCam + 6) {
          camera.position.y = groundAtCam + 6;
        }
        if (controls.target.y < terrain.minElevationM - 20) {
          controls.target.y = terrain.minElevationM - 20;
        }
      }

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.dispose();
      disposeObject3D(scene);
      renderer.dispose();
    };
  }, [stage, terrain, endpoints, chains, alignmentCache, roadFootprints, tunnelPortals, junctions]);

  const handleSeek = (val: number) => {
    const pc = playerCarRef.current;
    if (!pc) return;
    pc.distanceM = val;
    const st = sampleDriveState(pc.profile, val);
    if (st) pc.currentSpeedKmh = st.speedKmh;
    if (pc.profile.totalLengthM > 0) {
      simRef.current.elapsedSec = pc.profile.estimatedTimeSec * (val / pc.profile.totalLengthM);
    }
    if (st) {
      const speedRatio = st.speedKmh > 0.1 ? pc.currentSpeedKmh / st.speedKmh : 1;
      setHudState({
        speedKmh: pc.currentSpeedKmh,
        gradePct: st.gradePct,
        lateralG: st.lateralG * speedRatio * speedRatio,
        distanceM: pc.distanceM,
        totalLengthM: pc.profile.totalLengthM,
        elapsedSec: simRef.current.elapsedSec,
        structureLabel: STRUCTURE_PARAMS.labels[st.structureType],
        laneLabel: LANE_SPECS[st.laneSpec].shortLabel,
        geologyLabel: GEOLOGY_PARAMS[st.geology].shortLabel,
        isFollowing: pc.isFollowing,
      });
    }
  };

  const handleRestart = () => {
    const pc = playerCarRef.current;
    if (pc) {
      pc.distanceM = 0;
      const st = sampleDriveState(pc.profile, 0);
      if (st) pc.currentSpeedKmh = st.speedKmh;
    }
    simRef.current.elapsedSec = 0;
    setPlaying(true);
  };

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="scene3d-shell">
      <div className="scene3d-bar">
        <div className="scene3d-group">
          <button
            type="button"
            className={`btn-toggle ${cameraMode === 'aerial' ? 'active' : ''}`}
            onClick={() => setCameraMode('aerial')}
          >
            空視点
          </button>
          <button
            type="button"
            className={`btn-toggle ${cameraMode === 'cockpit' ? 'active' : ''}`}
            onClick={() => setCameraMode('cockpit')}
            disabled={!canDrive}
            title={canDrive ? '車載視点で自動走行' : '道路を敷設すると走行できます'}
          >
            車載視点
          </button>
        </div>

        {cameraMode === 'cockpit' && canDrive && (
          <div className="scene3d-group">
            {driveRoutes.length > 1 && (
              <div className="scene3d-group">
                {driveRoutes.map((route) => (
                  <button
                    key={route.id}
                    type="button"
                    className={`btn-toggle ${selectedRouteId === route.id ? 'active' : ''}`}
                    onClick={() => setSelectedRouteId(route.id)}
                  >
                    {route.label}
                  </button>
                ))}
              </div>
            )}
            <select
              className="toolbar-select"
              value={vehicleType}
              onChange={(e) => setVehicleType(e.target.value as VehicleType)}
            >
              {allowedVehicles.map((vt) => (
                <option key={vt} value={vt}>
                  {VEHICLE_SPECS[vt].label}
                </option>
              ))}
            </select>
            {allowedDirections.length > 1 && (
              <button
                type="button"
                className="btn-toggle"
                onClick={() => setDirection((d) => (d === 'forward' ? 'reverse' : 'forward'))}
              >
                {direction === 'forward' ? 'A→B' : 'B→A'}
              </button>
            )}
            <button
              type="button"
              className="btn-toggle"
              onClick={() => setPlaying((p) => !p)}
            >
              {playing ? '一時停止' : '再生'}
            </button>
            <button
              type="button"
              className="btn-toggle"
              onClick={() =>
                setSpeedMultiplier((s) => (s === 1 ? 2 : s === 2 ? 4 : 1))
              }
            >
              {speedMultiplier}x
            </button>
            <button type="button" className="btn-toggle" onClick={handleRestart}>
              最初から
            </button>
          </div>
        )}

        <div className="scene3d-group">
          <button type="button" className="btn-primary-sm" onClick={onBackTo2D}>
            2D設計へ戻る
          </button>
        </div>
      </div>

      <div className="scene3d-stage">
        <div ref={containerRef} className="scene3d-canvas" />

        {cameraMode === 'cockpit' && canDrive && (
          <div className="scene3d-minimap">
            <canvas
              ref={minimapCanvasRef}
              width={minimapSize.w * MINIMAP_SCALE}
              height={minimapSize.h * MINIMAP_SCALE}
              style={{ width: minimapSize.w, height: minimapSize.h }}
              className="scene3d-minimap-canvas"
            />
          </div>
        )}

        {cameraMode === 'aerial' && (
          <div className="scene3d-hint">
            左ドラッグ: 回転 / 右ドラッグ: 移動 / ホイール: 拡大縮小
          </div>
        )}

        {terrain.sourceAttribution && (
          <div className="scene3d-attribution">
            <a
              href="https://maps.gsi.go.jp/development/ichiran.html"
              target="_blank"
              rel="noopener noreferrer"
            >
              {terrain.sourceAttribution}
            </a>
          </div>
        )}

        {cameraMode === 'cockpit' && hudState && cockpitProfile && (
          <div className="scene3d-hud">
            <div className="scene3d-hud-metrics">
              <div className="scene3d-metric">
                <small>速度</small>
                <strong>
                  {hudState.speedKmh.toFixed(0)} <span>km/h</span>
                </strong>
              </div>
              <div className="scene3d-metric">
                <small>縦断勾配</small>
                <strong>
                  {hudState.gradePct >= 0 ? '+' : ''}
                  {hudState.gradePct.toFixed(1)} <span>%</span>
                </strong>
              </div>
              <div className="scene3d-metric">
                <small>横G</small>
                <strong>
                  {hudState.lateralG.toFixed(2)} <span>G</span>
                </strong>
              </div>
              <div className="scene3d-metric">
                <small>タイム</small>
                <strong>
                  {formatTime(hudState.elapsedSec)}{' '}
                  <span>/ {formatTime(cockpitProfile.estimatedTimeSec)}</span>
                </strong>
              </div>
            </div>

            <div className="scene3d-hud-tags">
              <span>{hudState.laneLabel}</span>
              <span>{hudState.structureLabel}</span>
              <span>
                {(hudState.distanceM / 1000).toFixed(2)} /{' '}
                {(hudState.totalLengthM / 1000).toFixed(2)} km
              </span>
              {hudState.isFollowing && (
                <span className="scene3d-yield-tag">前走車に追従中</span>
              )}
            </div>

            <div className="scene3d-seek-row">
              <button
                type="button"
                className={`scene3d-pause-btn ${playing ? '' : 'paused'}`}
                onClick={() => setPlaying((p) => !p)}
                title="Spaceキーでも切替可能"
              >
                {playing ? '⏸ 一時停止' : '▶ 再生'}
              </button>
              <input
                type="range"
                className="scene3d-seek"
                min={0}
                max={Math.max(1, Math.floor(hudState.totalLengthM))}
                value={Math.floor(hudState.distanceM)}
                onChange={(e) => handleSeek(Number(e.target.value))}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Scene3D;
