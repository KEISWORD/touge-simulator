import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { ConstructionModal } from './components/ConstructionModal';
import { DetailTablePanel } from './components/DetailTablePanel';
import { EvaluationHUD } from './components/EvaluationHUD';
import { GradeRedesignPopup } from './components/GradeRedesignPopup';
import { InspectorPanel } from './components/InspectorPanel';
import { Toolbar } from './components/Toolbar';
import type { CameraMode3D } from './view3d/Scene3D';

const Scene3D = lazy(() => import('./view3d/Scene3D'));
import { ALIGNMENT_PARAMS, DESIGN_SPEED_SPECS, LANE_SPECS } from './config/parameters';
import { proposeRoadSegment } from './core/clothoid';
import {
  appendSegmentToChains,
  canMergeSegmentIndices,
  cloneChains,
  computeChainAlignment,
  deleteSegmentFromChains,
  findConnectedABChain,
  getNodeTangentInChain,
  getPointOnSegmentAtFraction,
  getStageEndpoints,
  lockChainsAsExisting,
  mergeSegmentsInChain,
  MIN_SPLIT_SEGMENT_LENGTH_M,
  moveNodeInChain,
  reverseChain,
  rotateNodeTangentInChain,
  splitSegmentInChain,
  type ChainAnchor,
} from './core/draftNetwork';
import { evaluateDesign } from './core/evaluation';
import { evaluateRoadNetwork } from './core/networkEvaluation';
import { previewConstantGradePct, redesignConstantGrade } from './core/gradeRedesign';
import {
  deserializeWorkspaceAutosave,
  exportDesignJson,
  importDesignJson,
  serializeWorkspaceAutosave,
} from './core/serializer';
import { generateTerrain } from './core/terrain';
import type {
  AlignmentResult,
  DesignSpeedId,
  DraftSegmentGeometry,
  GradeRedesignOptions,
  LaneSpecId,
  RoadChain,
  SegmentConfig,
  StageDefinition,
  StructureType,
  Violation,
} from './core/types';
import { PRESET_STAGES } from './stages/presets';
import { MapCanvas2D } from './ui2d/MapCanvas2D';
import { ProfileChart } from './ui2d/ProfileChart';

const MAX_HISTORY = 80;
const AUTOSAVE_STORAGE_KEY = 'touge-engineer:autosave:v1';
const TUTORIAL_DISMISSED_KEY = 'touge-engineer:tutorial-dismissed:v1';

interface InitialWorkspaceState {
  selectedPresetId: string;
  phaseIndex: number;
  stage: StageDefinition;
  chains: RoadChain[];
  defaultDesignSpeed: DesignSpeedId;
  defaultLaneSpec: LaneSpecId;
  defaultStructureType: StructureType;
  viewMode: '2d' | '3d';
}

function loadInitialWorkspace(): InitialWorkspaceState {
  const fallback: InitialWorkspaceState = {
    selectedPresetId: PRESET_STAGES[0].id,
    phaseIndex: 0,
    stage: PRESET_STAGES[0],
    chains: [],
    defaultDesignSpeed: '40',
    defaultLaneSpec: 'one_half_lane',
    defaultStructureType: 'earthwork',
    viewMode: '2d',
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return fallback;
    const saved = deserializeWorkspaceAutosave(raw);
    if (!saved) return fallback;

    const exact = PRESET_STAGES.find((p) => p.id === saved.selectedPresetId);
    const stage = exact ?? PRESET_STAGES[0];
    const selectedPresetId = exact ? exact.id : PRESET_STAGES[0].id;
    let chains = exact ? saved.chains : [];
    const maxPhase = Math.max(0, (stage.phases?.length ?? 1) - 1);
    const phaseIndex = exact
      ? Math.max(0, Math.min(maxPhase, saved.phaseIndex ?? 0))
      : 0;

    // マップ寸法や起点終点座標が更新されていた場合、古い座標の保存ドラフトを安全に破棄する
    if (exact && chains.length > 0) {
      const ep = getStageEndpoints(stage, phaseIndex);
      const isOutOfBounds = chains.some((c) =>
        c.nodes.some(
          (n) =>
            !Number.isFinite(n.x) ||
            !Number.isFinite(n.y) ||
            n.x < 0 ||
            n.x > stage.widthM ||
            n.y < 0 ||
            n.y > stage.heightM,
        ),
      );
      const validAnchors = [
        ep.start,
        ep.end,
        ...(ep.expressway ? [ep.expressway.start, ep.expressway.end] : []),
      ];
      const hasStaleEndpoint = chains.some((c) => {
        const first = c.nodes[0];
        const last = c.nodes[c.nodes.length - 1];
        const isFirstFixed = first?.fixed;
        const isLastFixed = last?.fixed;
        if (isFirstFixed && !validAnchors.some((a) => Math.hypot(a.x - first.x, a.y - first.y) <= 15)) {
          return true;
        }
        if (isLastFixed && !validAnchors.some((a) => Math.hypot(a.x - last.x, a.y - last.y) <= 15)) {
          return true;
        }
        return false;
      });
      if (isOutOfBounds || hasStaleEndpoint) {
        chains = [];
      }
    }

    return {
      selectedPresetId,
      phaseIndex,
      stage,
      chains,
      defaultDesignSpeed: saved.defaultDesignSpeed ?? fallback.defaultDesignSpeed,
      defaultLaneSpec: saved.defaultLaneSpec,
      defaultStructureType: saved.defaultStructureType,
      viewMode: saved.viewMode,
    };
  } catch {
    return fallback;
  }
}

const EMPTY_ALIGNMENT: AlignmentResult = {
  ips: [],
  samples: [],
  totalLengthM: 0,
  segmentLengthsM: [],
  interferingSegments: [],
  hasCurveInterference: false,
};

export const App: React.FC = () => {
  const initial = useMemo(() => loadInitialWorkspace(), []);

  const [selectedPresetId, setSelectedPresetId] = useState<string>(initial.selectedPresetId);
  const [stage, setStage] = useState<StageDefinition>(initial.stage);
  const [phaseIndex, setPhaseIndex] = useState<number>(initial.phaseIndex);

  const currentPhase = stage.phases?.[phaseIndex] ?? null;
  const effectiveStage = useMemo<StageDefinition>(() => {
    if (!currentPhase) return stage;
    return {
      ...stage,
      requiredVehicles: currentPhase.requiredVehicles,
      demandVehPerHour: currentPhase.demandVehPerHour,
      annualTrafficThousand: currentPhase.annualTrafficThousand,
      detourTimeMin: currentPhase.detourTimeMin,
      targetTravelTimeMin: currentPhase.targetTravelTimeMin,
      budgetLimitM: currentPhase.budgetLimitM ?? stage.budgetLimitM,
    };
  }, [stage, currentPhase]);

  const terrain = useMemo(
    () =>
      generateTerrain(
        stage.seed,
        stage.widthM,
        stage.heightM,
        stage.cellSizeM,
        stage.terrainProfile,
        stage.demKey,
      ),
    [stage.seed, stage.widthM, stage.heightM, stage.cellSizeM, stage.terrainProfile, stage.demKey],
  );
  const stageEndpoints = useMemo(
    () => getStageEndpoints(stage, phaseIndex),
    [stage, phaseIndex],
  );

  // リロード時は自動保存から復元（初回は白紙）
  const [chains, setChains] = useState<RoadChain[]>(initial.chains);
  const [undoStack, setUndoStack] = useState<RoadChain[][]>([]);
  const [redoStack, setRedoStack] = useState<RoadChain[][]>([]);

  const [activeAnchor, setActiveAnchor] = useState<ChainAnchor | null>(null);
  const [selectedChainId, setSelectedChainId] = useState<string | null>(null);
  const [selectedSegmentIndices, setSelectedSegmentIndices] = useState<number[]>([]);
  const [selectionAnchorSegIdx, setSelectionAnchorSegIdx] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [popupPosition, setPopupPosition] = useState<{ x: number; y: number } | null>(null);
  const [splitFraction, setSplitFraction] = useState<number | null>(null);
  const [highlightedViolation, setHighlightedViolation] = useState<Violation | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showConstructionModal, setShowConstructionModal] = useState(false);
  const [tutorialDismissed, setTutorialDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return window.localStorage.getItem(TUTORIAL_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  const [defaultDesignSpeed, setDefaultDesignSpeed] = useState<DesignSpeedId>(
    initial.defaultDesignSpeed,
  );
  const [defaultLaneSpec, setDefaultLaneSpec] = useState<LaneSpecId>(initial.defaultLaneSpec);
  const defaultStructureType: StructureType = 'earthwork';

  const [showContours, setShowContours] = useState(true);
  const [showSlope, setShowSlope] = useState(false);
  const [showDetailTable, setShowDetailTable] = useState(false);
  const [viewMode, setViewMode] = useState<'2d' | '3d'>(initial.viewMode);
  const [initial3DCamera, setInitial3DCamera] = useState<CameraMode3D>('aerial');
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  // 設計・ステージ状態を localStorage へ自動保存（リロード時の消失防止）
  useEffect(() => {
    try {
      const payload = serializeWorkspaceAutosave({
        version: 1,
        mode: 'preset',
        selectedPresetId,
        randomSeed: '',
        difficulty: 'normal',
        phaseIndex,
        chains,
        defaultDesignSpeed,
        defaultLaneSpec,
        defaultStructureType,
        viewMode,
      });
      window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, payload);
    } catch {
      // ストレージ容量超過やプライベートモード時は無視
    }
  }, [
    selectedPresetId,
    phaseIndex,
    chains,
    defaultDesignSpeed,
    defaultLaneSpec,
    defaultStructureType,
    viewMode,
  ]);

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const showTutorialBar =
    viewMode === '2d' && stage.id === PRESET_STAGES[0].id && !tutorialDismissed;

  // 地図の 16:9 アスペクト比に左カラム幅をぴったり合わせ、左右空白をゼロにして右説明欄を最大化
  const workspaceStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (viewport.w < 1040) return undefined;
    const extraBarH = (statusMessage ? 32 : 0) + (showTutorialBar ? 34 : 0);
    const chromeH = 258 + extraBarH; // ツールバー＋断面図＋凡例＋余白
    const mapAvailH = Math.max(240, viewport.h - chromeH);
    const idealMapW = Math.round(mapAvailH * (stage.widthM / stage.heightM));
    const minRightW = 460;
    const leftW = Math.max(460, Math.min(idealMapW, viewport.w - minRightW - 36));
    return { gridTemplateColumns: `${leftW}px minmax(${minRightW}px, 1fr)` };
  }, [viewport, statusMessage, showTutorialBar, stage.widthM, stage.heightM]);

  const commitChains = useCallback(
    (nextChains: RoadChain[]) => {
      setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY - 1)), cloneChains(chains)]);
      setRedoStack([]);
      setChains(nextChains);
    },
    [chains],
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setRedoStack((r) => [...r, cloneChains(chains)]);
      setChains(previous);
      setActiveAnchor(null);
      setSelectedSegmentIndices([]);
      setSelectedNodeId(null);
      setStatusMessage('元に戻しました');
      return prev.slice(0, -1);
    });
  }, [chains]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u, cloneChains(chains)]);
      setChains(next);
      setActiveAnchor(null);
      setSelectedSegmentIndices([]);
      setSelectedNodeId(null);
      setStatusMessage('やり直しました');
      return prev.slice(0, -1);
    });
  }, [chains]);

  // グローバル Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  // ネットワーク統合評価（複数チェーン・一方通行・Y字分岐・立体交差・高速併用・差分コスト対応）
  const connectedChain = useMemo(() => findConnectedABChain(chains, stage), [chains, stage]);
  const networkEval = useMemo(
    () => evaluateRoadNetwork(chains, stage, terrain, phaseIndex),
    [chains, stage, terrain, phaseIndex],
  );
  const isConnected = networkEval.isConnected;
  const evaluation = networkEval.evaluation;

  // 選択中チェーン（なければ接続済み、それもなければ最初のチェーン）
  const selectedChain = useMemo(
    () => chains.find((c) => c.id === selectedChainId) ?? null,
    [chains, selectedChainId],
  );
  const displayChain = selectedChain ?? connectedChain ?? chains[0] ?? null;

  // マップと縦断勾配図の左右向きを常に一致させる（左＝西 → 右＝東）
  const isProfileReversed = useMemo(() => {
    if (!displayChain || displayChain.nodes.length < 2) return false;
    const first = displayChain.nodes[0];
    const last = displayChain.nodes[displayChain.nodes.length - 1];
    return first.x > last.x;
  }, [displayChain]);

  const profileChain = useMemo(
    () => (displayChain ? (isProfileReversed ? reverseChain(displayChain) : displayChain) : null),
    [displayChain, isProfileReversed],
  );

  const displayAlignment = useMemo(
    () => (profileChain ? computeChainAlignment(profileChain, terrain) : EMPTY_ALIGNMENT),
    [profileChain, terrain],
  );

  // 未接続時の仮設置延長・概算費用
  const draftStats = useMemo(() => {
    let lengthM = 0;
    let costM = 0;
    for (const c of chains) {
      const al = computeChainAlignment(c, terrain);
      const ev = evaluateDesign(effectiveStage, al, c.segments);
      lengthM += al.totalLengthM;
      costM += ev.totalCostM;
    }
    return { lengthM, costM };
  }, [chains, terrain, effectiveStage]);

  // 一定勾配再設計の予測勾配
  const gradePreview = useMemo(() => {
    if (!selectedChain || selectedSegmentIndices.length === 0) {
      return { currentMaxGradePct: 0, targetMaxGradePct: 0, blockCount: 0 };
    }
    return previewConstantGradePct(selectedChain, selectedSegmentIndices, terrain);
  }, [selectedChain, selectedSegmentIndices, terrain]);

  const resetDesignState = (nextStage: StageDefinition) => {
    setStage(nextStage);
    setChains([]);
    setPhaseIndex(0);
    setUndoStack([]);
    setRedoStack([]);
    setActiveAnchor(null);
    setSelectedChainId(null);
    setSelectedSegmentIndices([]);
    setSelectedNodeId(null);
    setHighlightedViolation(null);
    setShowConstructionModal(false);
  };

  const handleSelectPreset = (stageId: string) => {
    const found = PRESET_STAGES.find((p) => p.id === stageId);
    if (!found) return;
    setSelectedPresetId(stageId);
    resetDesignState(found);
    setStatusMessage(`「${found.name}」を読み込みました`);
  };

  const handleCommitSegment = (
    anchor: ChainAnchor,
    targetPoint: { x: number; y: number },
    geometry: DraftSegmentGeometry,
    targetElevationOffsetM: number,
    endSnap: ChainAnchor | null,
  ) => {
    const speedKmh = DESIGN_SPEED_SPECS[defaultDesignSpeed].speedKmh ?? undefined;
    const res = appendSegmentToChains(
      chains,
      anchor,
      targetPoint,
      geometry,
      defaultLaneSpec,
      defaultStructureType,
      stageEndpoints,
      0,
      targetElevationOffsetM,
      speedKmh,
      endSnap,
    );
    commitChains(res.chains);
    setActiveAnchor(res.nextAnchor);
    if (res.merged) {
      setStatusMessage('区間を接続しました');
    } else if (endSnap?.endpoint === 'branch') {
      setStatusMessage('区間境界へ合流しました');
    } else if (res.closedOnStageEndpoint) {
      setStatusMessage('端点に接続しました');
    }
  };

  const applySegmentSelection = (
    chainId: string,
    actualIdx: number,
    selectMode: 'single' | 'range' | 'toggle',
    clientPos?: { x: number; y: number },
    clickedFraction?: number,
  ) => {
    setSelectedNodeId(null);
    setPopupPosition(clientPos ?? null);

    if (selectMode === 'range' && selectedChainId === chainId && selectionAnchorSegIdx !== null) {
      const from = Math.min(selectionAnchorSegIdx, actualIdx);
      const to = Math.max(selectionAnchorSegIdx, actualIdx);
      const range: number[] = [];
      for (let i = from; i <= to; i++) range.push(i);
      setSelectedSegmentIndices(range);
      setSplitFraction(null);
      return;
    }

    if (selectMode === 'toggle' && selectedChainId === chainId) {
      setSelectedSegmentIndices((prev) =>
        prev.includes(actualIdx) ? prev.filter((i) => i !== actualIdx) : [...prev, actualIdx],
      );
      setSelectionAnchorSegIdx(actualIdx);
      setSplitFraction(null);
      return;
    }

    setSelectedChainId(chainId);
    setSelectedSegmentIndices([actualIdx]);
    setSelectionAnchorSegIdx(actualIdx);
    setSplitFraction(clickedFraction ?? 0.5);
  };

  const handleSelectSegment = (
    chainId: string,
    segIdx: number,
    selectMode: 'single' | 'range' | 'toggle',
    clientPos: { x: number; y: number },
    clickedFraction: number,
  ) => {
    applySegmentSelection(chainId, segIdx, selectMode, clientPos, clickedFraction);
  };

  const handleSelectProfileSegment = (
    segIdx: number,
    selectMode: 'single' | 'range' | 'toggle',
    clientPos?: { x: number; y: number },
    clickedFraction?: number,
  ) => {
    if (!displayChain) return;
    const actualIdx = isProfileReversed
      ? displayChain.segments.length - 1 - segIdx
      : segIdx;
    const frac = clickedFraction ?? 0.5;
    const actualFraction = isProfileReversed ? 1 - frac : frac;
    setActiveAnchor(null);
    applySegmentSelection(displayChain.id, actualIdx, selectMode, clientPos, actualFraction);
  };

  const handleSelectNode = (chainId: string, nodeId: string) => {
    setSelectedChainId(chainId);
    setSelectedNodeId(nodeId);
    setSelectedSegmentIndices([]);
    setSplitFraction(null);
  };

  const handleMoveNode = (chainId: string, nodeId: string, newX: number, newY: number) => {
    const targetChain = chains.find((c) => c.id === chainId);
    if (!targetChain) return;
    const moved = moveNodeInChain(targetChain, nodeId, newX, newY, stageEndpoints, {
      widthM: terrain.widthM,
      heightM: terrain.heightM,
    });
    if (!moved) return;
    const nextChains = chains.map((c) => (c.id === chainId ? moved : c));
    commitChains(nextChains);
    setSelectedChainId(chainId);
    setSelectedNodeId(nodeId);
    setSelectedSegmentIndices([]);
    setSplitFraction(null);
  };

  const handleRotateNodeTangent = (
    chainId: string,
    nodeId: string,
    angleRad: number | undefined,
  ) => {
    const targetChain = chains.find((c) => c.id === chainId);
    if (!targetChain) return;
    const rotated = rotateNodeTangentInChain(targetChain, nodeId, angleRad, stageEndpoints);
    if (!rotated) return;
    const nextChains = chains.map((c) => (c.id === chainId ? rotated : c));
    commitChains(nextChains);
    setSelectedChainId(chainId);
    setSelectedNodeId(nodeId);
    setSelectedSegmentIndices([]);
    setSplitFraction(null);
  };

  const handleClearSelection = () => {
    setSelectedSegmentIndices([]);
    setSelectedNodeId(null);
    setSplitFraction(null);
  };

  // 単一区間選択時の分割候補点
  const splitPreview = useMemo(() => {
    if (!selectedChain || selectedSegmentIndices.length !== 1 || splitFraction === null) {
      return null;
    }
    const segIdx = selectedSegmentIndices[0];
    const pt = getPointOnSegmentAtFraction(selectedChain, segIdx, splitFraction);
    if (!pt) return null;
    const canSplit =
      pt.distM >= MIN_SPLIT_SEGMENT_LENGTH_M &&
      pt.totalLenM - pt.distM >= MIN_SPLIT_SEGMENT_LENGTH_M;
    return {
      ...pt,
      segIdx,
      fraction: splitFraction,
      canSplit,
    };
  }, [selectedChain, selectedSegmentIndices, splitFraction]);

  // 断面図上の分割予定位置（stationM）
  const splitMarkerStationM = useMemo(() => {
    if (!splitPreview || !splitPreview.canSplit || !displayChain || !selectedChain) return null;
    if (displayChain.id !== selectedChain.id) return null;
    const displaySegIdx = isProfileReversed
      ? displayChain.segments.length - 1 - splitPreview.segIdx
      : splitPreview.segIdx;
    let startM = 0;
    for (let i = 0; i < displaySegIdx; i++) {
      startM += displayAlignment.segmentLengthsM[i] ?? 0;
    }
    const segLen = displayAlignment.segmentLengthsM[displaySegIdx] ?? 0;
    const displayFrac = isProfileReversed ? 1 - splitPreview.fraction : splitPreview.fraction;
    return startM + segLen * displayFrac;
  }, [splitPreview, displayChain, selectedChain, isProfileReversed, displayAlignment]);

  const canMergeSelected = useMemo(
    () => selectedChain !== null && canMergeSegmentIndices(selectedSegmentIndices),
    [selectedChain, selectedSegmentIndices],
  );

  const handleSplitSelectedSegment = () => {
    if (!selectedChain || !splitPreview || !splitPreview.canSplit) return;
    const res = splitSegmentInChain(
      selectedChain,
      splitPreview.segIdx,
      splitPreview.fraction,
      terrain,
      stageEndpoints,
    );
    if (!res) {
      setStatusMessage(`端から${MIN_SPLIT_SEGMENT_LENGTH_M}m以上離れた位置で分割してください`);
      return;
    }
    const nextChains = chains.map((c) => (c.id === selectedChain.id ? res.chain : c));
    commitChains(nextChains);
    setSelectedSegmentIndices([]);
    setSplitFraction(null);
    setStatusMessage(`区間 ${splitPreview.segIdx + 1} を2区間に分割しました`);
  };

  const handleMergeSelectedSegments = () => {
    if (!selectedChain || !canMergeSelected) return;
    const merged = mergeSegmentsInChain(selectedChain, selectedSegmentIndices, stageEndpoints);
    if (!merged) {
      setStatusMessage('連続する区間を選択してください');
      return;
    }
    const nextChains = chains.map((c) => (c.id === selectedChain.id ? merged : c));
    commitChains(nextChains);
    setSelectedSegmentIndices([]);
    setSplitFraction(null);
    setStatusMessage(`${selectedSegmentIndices.length}区間を1つに結合しました`);
  };

  const handleReverseSelectedOneWay = () => {
    if (!selectedChain || selectedSegmentIndices.length === 0) return;
    const selSet = new Set(selectedSegmentIndices);
    const nextChains = chains.map((c) => {
      if (c.id !== selectedChain.id) return c;
      return {
        ...c,
        segments: c.segments.map((s, idx) =>
          selSet.has(idx) && LANE_SPECS[s.laneSpec].isOneWay
            ? { ...s, oneWayReversed: !s.oneWayReversed }
            : s,
        ),
      };
    });
    commitChains(nextChains);
    setStatusMessage('一方通行の向きを反転しました');
  };

  const handleAdvancePhase = () => {
    if (!stage.phases || phaseIndex + 1 >= stage.phases.length) return;
    const locked = lockChainsAsExisting(chains);
    commitChains(locked);
    const nextIdx = phaseIndex + 1;
    setPhaseIndex(nextIdx);
    setUndoStack([]);
    setRedoStack([]);
    setShowConstructionModal(false);
    setActiveAnchor(null);
    setSelectedSegmentIndices([]);
    setSelectedNodeId(null);
    const nextLabel = stage.phases[nextIdx].label;
    const hasExp = Boolean(stage.phases[nextIdx].expresswayEndpoints);
    setStatusMessage(
      `${nextLabel}へ進みました（既設道路の建設費は支払い済み${hasExp ? '・高速道路の起点終点が追加' : ''}）`,
    );
  };

  const handleDismissTutorial = () => {
    setTutorialDismissed(true);
    try {
      window.localStorage.setItem(TUTORIAL_DISMISSED_KEY, '1');
    } catch {
      // 無視
    }
  };

  const handleRedesignGrade = (options: GradeRedesignOptions) => {
    if (!selectedChain || selectedSegmentIndices.length === 0) return;
    const redesigned = redesignConstantGrade(
      selectedChain,
      selectedSegmentIndices,
      options,
      terrain,
    );
    const nextChains = chains.map((c) => (c.id === selectedChain.id ? redesigned : c));
    commitChains(nextChains);
    setSelectedSegmentIndices([]);
    const usedLabels = [
      options.allowBridge ? '橋梁' : null,
      options.allowTunnel ? 'トンネル' : null,
    ].filter(Boolean);
    setStatusMessage(
      `再設計しました${usedLabels.length > 0 ? `（${usedLabels.join('・')}あり）` : ''}`,
    );
  };

  const handleUpdateSelectedSegments = (
    patch: Partial<Pick<SegmentConfig, 'laneSpec' | 'structureType'>>,
  ) => {
    if (!selectedChain || selectedSegmentIndices.length === 0) return;
    const selSet = new Set(selectedSegmentIndices);
    const nextChains = chains.map((c) => {
      if (c.id !== selectedChain.id) return c;
      return {
        ...c,
        segments: c.segments.map((s, idx) => (selSet.has(idx) ? { ...s, ...patch } : s)),
      };
    });
    commitChains(nextChains);
  };

  const handleDeleteSelectedSegments = () => {
    if (!selectedChain || selectedSegmentIndices.length === 0) return;
    let nextChains = cloneChains(chains);
    // 後ろから削除してインデックスずれを防ぐ
    const sortedDesc = [...selectedSegmentIndices].sort((a, b) => b - a);
    for (const segIdx of sortedDesc) {
      const target = nextChains.find((c) => c.id === selectedChain.id);
      if (target) {
        nextChains = deleteSegmentFromChains(nextChains, target.id, segIdx);
      }
    }
    commitChains(nextChains);
    setSelectedSegmentIndices([]);
    setSelectedChainId(null);
    setStatusMessage('選択区間を撤去しました');
  };

  const handleUpdateNodeOffset = (chainId: string, nodeId: string, offsetM: number) => {
    const clamped = Math.max(
      ALIGNMENT_PARAMS.minElevationOffsetM,
      Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, offsetM),
    );
    const nextChains = chains.map((c) => {
      if (c.id !== chainId) return c;
      return {
        ...c,
        nodes: c.nodes.map((n) => (n.id === nodeId ? { ...n, elevationOffsetM: clamped } : n)),
      };
    });
    commitChains(nextChains);
  };

  const handleExportJson = () => {
    const targetChain = connectedChain ?? chains[0];
    if (!targetChain || targetChain.nodes.length < 2) {
      setStatusMessage('保存する道路がありません');
      return;
    }
    const text = exportDesignJson({
      version: 1,
      mode: 'preset',
      stageId: stage.id,
      seed: stage.seed,
      ips: targetChain.nodes,
      segments: targetChain.segments.map((s) => ({
        segmentIndex: s.segmentIndex,
        laneSpec: s.laneSpec,
        structureType: s.structureType,
        ...(s.curveMode ? { curveMode: s.curveMode } : {}),
        ...(s.gradeMode ? { gradeMode: s.gradeMode } : {}),
        ...(s.designSpeedKmh !== undefined ? { designSpeedKmh: s.designSpeedKmh } : {}),
        ...(s.oneWayReversed !== undefined ? { oneWayReversed: s.oneWayReversed } : {}),
        ...(s.isExisting !== undefined ? { isExisting: s.isExisting } : {}),
        ...(s.existingLaneSpec !== undefined ? { existingLaneSpec: s.existingLaneSpec } : {}),
        ...(s.existingStructureType !== undefined
          ? { existingStructureType: s.existingStructureType }
          : {}),
        ...(s.geometry
          ? {
              geometry: {
                ...s.geometry,
                points: s.geometry.points.map((p) => ({ ...p })),
              },
            }
          : {}),
      })),
    });
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `touge_${stage.id}_${stage.seed}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('JSONを保存しました');
  };

  const handleImportJson = (text: string) => {
    const res = importDesignJson(text);
    if (!res.ok) {
      setStatusMessage(`読込エラー: ${res.error}`);
      return;
    }
    const data = res.data;
    const found = PRESET_STAGES.find((p) => p.id === data.stageId) ?? PRESET_STAGES[0];
    setSelectedPresetId(found.id);
    setStage(found);
    const nextStage: StageDefinition = found;
    const loadedNodes = data.ips.map((p) => ({ ...p }));
    const nextEndpoints = getStageEndpoints(nextStage);
    // geometry がない旧形式JSONでも滑らかな緩和曲線を自動再構築する
    let prevTan: { x: number; y: number } | null = null;
    if (
      loadedNodes.length >= 2 &&
      Math.hypot(loadedNodes[0].x - nextEndpoints.start.x, loadedNodes[0].y - nextEndpoints.start.y) < 2
    ) {
      prevTan = nextEndpoints.startTangent;
    }
    const loadedSegments: SegmentConfig[] = data.segments.map((s, idx) => {
      if (s.geometry && s.geometry.points.length >= 2) {
        prevTan = { x: s.geometry.endTangentX, y: s.geometry.endTangentY };
        return {
          ...s,
          geometry: {
            ...s.geometry,
            points: s.geometry.points.map((p) => ({ ...p })),
          },
        };
      }
      const n0 = loadedNodes[idx];
      const n1 = loadedNodes[idx + 1];
      if (!n0 || !n1) return { ...s };
      const isLastToEnd =
        idx === data.segments.length - 1 &&
        Math.hypot(n1.x - nextEndpoints.end.x, n1.y - nextEndpoints.end.y) < 2;
      const endTan = isLastToEnd ? nextEndpoints.endTangent : null;
      const rebuilt = proposeRoadSegment(
        { x: n0.x, y: n0.y },
        prevTan,
        { x: n1.x, y: n1.y },
        s.curveMode === 'straight',
        endTan,
      );
      prevTan = { x: rebuilt.endTangentX, y: rebuilt.endTangentY };
      return {
        ...s,
        curveMode: s.curveMode ?? rebuilt.mode,
        geometry: rebuilt,
      };
    });
    const loadedChain: RoadChain = {
      id: `chain-loaded-${Date.now()}`,
      nodes: loadedNodes,
      segments: loadedSegments,
    };
    setChains([loadedChain]);
    setPhaseIndex(0);
    setUndoStack([]);
    setRedoStack([]);
    setActiveAnchor(null);
    setSelectedChainId(loadedChain.id);
    setSelectedSegmentIndices([]);
    setSelectedNodeId(null);
    setHighlightedViolation(null);
    setStatusMessage('JSONを読み込みました');
  };

  const handleHighlightViolation = (v: Violation | null) => {
    setHighlightedViolation(v);
    if (!v || v.segmentIndex === null) return;
    if (v.chainId) {
      const rawChain = chains.find((c) => c.id === v.chainId);
      if (rawChain && v.segmentIndex >= 0 && v.segmentIndex < rawChain.segments.length) {
        setSelectedChainId(rawChain.id);
        setSelectedSegmentIndices([v.segmentIndex]);
        setSelectedNodeId(null);
        return;
      }
    }
    if (connectedChain) {
      const rawChain = chains.find((c) => c.id === connectedChain.id);
      if (rawChain) {
        const isReversed =
          rawChain.nodes.length >= 2 &&
          rawChain.nodes[0].x > rawChain.nodes[rawChain.nodes.length - 1].x;
        const actualIdx = isReversed
          ? rawChain.segments.length - 1 - v.segmentIndex
          : v.segmentIndex;
        if (actualIdx >= 0 && actualIdx < rawChain.segments.length) {
          setSelectedChainId(rawChain.id);
          setSelectedSegmentIndices([actualIdx]);
          setSelectedNodeId(null);
        }
      }
    }
  };

  const handleReset = () => {
    if (chains.length > 0) {
      commitChains([]);
    }
    setPhaseIndex(0);
    setActiveAnchor(null);
    setSelectedChainId(null);
    setSelectedSegmentIndices([]);
    setSelectedNodeId(null);
    setHighlightedViolation(null);
    setShowConstructionModal(false);
    setStatusMessage('設計をリセットしました');
  };

  return (
    <div className="app-shell">
      <Toolbar
        presets={PRESET_STAGES}
        selectedPresetId={selectedPresetId}
        showContours={showContours}
        showSlope={showSlope}
        showDetailTable={showDetailTable}
        viewMode={viewMode}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onSelectPreset={handleSelectPreset}
        onExportJson={handleExportJson}
        onImportJson={handleImportJson}
        onToggleContours={() => setShowContours((v) => !v)}
        onToggleSlope={() => setShowSlope((v) => !v)}
        onToggleDetailTable={() => setShowDetailTable((v) => !v)}
        onToggleViewMode={() => {
          setInitial3DCamera('aerial');
          setViewMode((v) => (v === '2d' ? '3d' : '2d'));
        }}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onReset={handleReset}
      />

      {showTutorialBar && (
        <div className="tutorial-bar">
          <div className="tutorial-steps">
            <span className={`tutorial-step ${!isConnected ? 'active' : 'done'}`}>
              1. A点からB点まで線を引く
            </span>
            <span className="tutorial-arrow">→</span>
            <span
              className={`tutorial-step ${
                isConnected && !evaluation.allRequirementsMet
                  ? 'active'
                  : evaluation.allRequirementsMet
                    ? 'done'
                    : ''
              }`}
            >
              2. 区間クリックで勾配・構造を整える
            </span>
            <span className="tutorial-arrow">→</span>
            <span className={`tutorial-step ${isConnected && evaluation.allRequirementsMet ? 'active' : ''}`}>
              3. 「3D表示」または「建設を確定」で確認
            </span>
          </div>
          <button
            type="button"
            className="tutorial-close"
            onClick={handleDismissTutorial}
            aria-label="案内を閉じる"
          >
            ×
          </button>
        </div>
      )}

      {statusMessage && (
        <div className="status-banner">
          <span>{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)}>
            ×
          </button>
        </div>
      )}

      {viewMode === '3d' ? (
        <Suspense fallback={<div className="scene3d-loading">3Dビューを読み込み中...</div>}>
          <Scene3D
            stage={effectiveStage}
            terrain={terrain}
            endpoints={stageEndpoints}
            chains={chains}
            primaryChain={connectedChain}
            initialCameraMode={initial3DCamera}
            onBackTo2D={() => setViewMode('2d')}
          />
        </Suspense>
      ) : (
        <main className="workspace" style={workspaceStyle}>
          <div className="left-column">
            <MapCanvas2D
              terrain={terrain}
              stageEndpoints={stageEndpoints}
              chains={chains}
              activeAnchor={activeAnchor}
              defaultDesignSpeed={defaultDesignSpeed}
              defaultLaneSpec={defaultLaneSpec}
              defaultStructureType={defaultStructureType}
              selectedChainId={selectedChainId}
              selectedSegmentIndices={selectedSegmentIndices}
              selectedNodeId={selectedNodeId}
              splitMarker={
                splitPreview && splitPreview.canSplit
                  ? { x: splitPreview.x, y: splitPreview.y }
                  : null
              }
              crossings={networkEval.crossings}
              highlightedViolation={highlightedViolation}
              showContours={showContours}
              showGeology={false}
              showSlope={showSlope}
              onSetAnchor={setActiveAnchor}
              onCommitSegment={handleCommitSegment}
              onSelectSegment={handleSelectSegment}
              onSelectNode={handleSelectNode}
              onMoveNode={handleMoveNode}
              onRotateNodeTangent={handleRotateNodeTangent}
              onClearSelection={handleClearSelection}
              onClearAllDesign={handleReset}
            />
            <ProfileChart
              alignment={displayAlignment}
              segments={profileChain?.segments ?? []}
              requiredVehicles={effectiveStage.requiredVehicles}
              selectedSegmentIndices={
                displayChain && selectedChainId === displayChain.id
                  ? isProfileReversed
                    ? selectedSegmentIndices.map((i) => displayChain.segments.length - 1 - i)
                    : selectedSegmentIndices
                  : []
              }
              highlightedSegmentIndex={
                displayChain &&
                highlightedViolation &&
                highlightedViolation.segmentIndex !== null &&
                (!highlightedViolation.chainId || highlightedViolation.chainId === displayChain.id)
                  ? isProfileReversed
                    ? displayChain.segments.length - 1 - highlightedViolation.segmentIndex
                    : highlightedViolation.segmentIndex
                  : null
              }
              splitMarkerStationM={splitMarkerStationM}
              onSelectSegment={handleSelectProfileSegment}
            />
          </div>

          <aside className="right-column">
            <EvaluationHUD
              stage={effectiveStage}
              phaseLabel={
                stage.phases && currentPhase
                  ? `${currentPhase.label} / 全${stage.phases.length}期`
                  : undefined
              }
              evaluation={evaluation}
              isConnected={isConnected}
              draftLengthM={draftStats.lengthM}
              draftCostM={draftStats.costM}
              highlightedViolationId={highlightedViolation?.id ?? null}
              onHighlightViolation={handleHighlightViolation}
              onConfirmConstruction={() => setShowConstructionModal(true)}
            />
            <InspectorPanel
              defaultDesignSpeed={defaultDesignSpeed}
              defaultLaneSpec={defaultLaneSpec}
              onChangeDefaultDesignSpeed={setDefaultDesignSpeed}
              onChangeDefaultLaneSpec={setDefaultLaneSpec}
              selectedChain={selectedChain}
              selectedChainAlignment={
                selectedChain ? computeChainAlignment(selectedChain, terrain) : null
              }
              selectedSegmentIndices={selectedSegmentIndices}
              selectedNodeId={selectedNodeId}
              onUpdateSelectedSegments={handleUpdateSelectedSegments}
              onDeleteSelectedSegments={handleDeleteSelectedSegments}
              onUpdateNodeOffset={handleUpdateNodeOffset}
              onResetNodeTangent={(chainId, nodeId) =>
                handleRotateNodeTangent(chainId, nodeId, undefined)
              }
              onStartBranchFromNode={(cid, nid) => {
                const chain = chains.find((c) => c.id === cid);
                if (!chain) return;
                const idx = chain.nodes.findIndex((n) => n.id === nid);
                if (idx <= 0 || idx >= chain.nodes.length - 1) return;
                const node = chain.nodes[idx];
                const tan = getNodeTangentInChain(chain, idx);
                setActiveAnchor({
                  x: node.x,
                  y: node.y,
                  tangentX: tan?.x ?? null,
                  tangentY: tan?.y ?? null,
                  elevationOffsetM: node.elevationOffsetM,
                  chainId: cid,
                  endpoint: 'branch',
                });
                setSelectedSegmentIndices([]);
                setStatusMessage(`${node.label} から分岐を開始します`);
              }}
            />
          </aside>
        </main>
      )}

      {viewMode === '2d' && selectedChain && selectedSegmentIndices.length > 0 && (
        <GradeRedesignPopup
          selectedSegmentIndices={selectedSegmentIndices}
          position={popupPosition}
          currentMaxGradePct={gradePreview.currentMaxGradePct}
          targetMaxGradePct={gradePreview.targetMaxGradePct}
          canSplit={Boolean(splitPreview?.canSplit)}
          splitDistLabel={
            splitPreview ? `${Math.round(splitPreview.distM)}m / ${Math.round(splitPreview.totalLenM)}m` : undefined
          }
          canMerge={canMergeSelected}
          hasOneWaySelected={selectedSegmentIndices.some(
            (i) => Boolean(selectedChain.segments[i] && LANE_SPECS[selectedChain.segments[i].laneSpec].isOneWay),
          )}
          onRedesign={handleRedesignGrade}
          onSplit={handleSplitSelectedSegment}
          onMerge={handleMergeSelectedSegments}
          onReverseOneWay={handleReverseSelectedOneWay}
          onDelete={handleDeleteSelectedSegments}
          onClose={() => {
            setSelectedSegmentIndices([]);
            setSplitFraction(null);
          }}
        />
      )}

      <ConstructionModal
        open={showConstructionModal}
        stage={effectiveStage}
        phaseLabel={
          stage.phases && currentPhase
            ? `${currentPhase.label} / 全${stage.phases.length}期`
            : undefined
        }
        nextPhaseLabel={
          stage.phases && phaseIndex + 1 < stage.phases.length
            ? stage.phases[phaseIndex + 1].label
            : undefined
        }
        onAdvancePhase={handleAdvancePhase}
        evaluation={evaluation}
        onClose={() => setShowConstructionModal(false)}
        onOpen3D={(camMode) => {
          setShowConstructionModal(false);
          setInitial3DCamera(camMode);
          setViewMode('3d');
        }}
      />

      {showDetailTable && (
        <div className="detail-overlay">
          <div className="detail-overlay-head">
            <strong>区間別明細</strong>
            <button
              type="button"
              className="btn-sub-sm"
              onClick={() => setShowDetailTable(false)}
            >
              閉じる
            </button>
          </div>
          <DetailTablePanel
            breakdowns={evaluation.segmentBreakdowns}
            selectedSegmentIndex={selectedSegmentIndices[0] ?? null}
            onSelectSegment={(segIdx, chainId) => {
              const targetId = chainId ?? connectedChain?.id;
              if (targetId) {
                const rawChain = chains.find((c) => c.id === targetId);
                if (rawChain) {
                  const isReversed =
                    rawChain.nodes.length >= 2 &&
                    rawChain.nodes[0].x > rawChain.nodes[rawChain.nodes.length - 1].x;
                  const actualIdx = isReversed
                    ? rawChain.segments.length - 1 - segIdx
                    : segIdx;
                  applySegmentSelection(targetId, actualIdx, 'single');
                  return;
                }
              }
              handleSelectProfileSegment(segIdx, 'single');
            }}
          />
        </div>
      )}
    </div>
  );
};
export default App;
