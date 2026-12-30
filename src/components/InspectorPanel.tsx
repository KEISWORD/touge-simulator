import React from 'react';
import {
  ALIGNMENT_PARAMS,
  DESIGN_SPEED_ORDER,
  DESIGN_SPEED_SPECS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
  UI_PARAMS,
} from '../config/parameters';
import type {
  AlignmentResult,
  DesignSpeedId,
  LaneSpecId,
  RoadChain,
  SegmentConfig,
  StructureType,
} from '../core/types';

interface InspectorPanelProps {
  defaultDesignSpeed: DesignSpeedId;
  defaultLaneSpec: LaneSpecId;
  onChangeDefaultDesignSpeed: (designSpeed: DesignSpeedId) => void;
  onChangeDefaultLaneSpec: (laneSpec: LaneSpecId) => void;
  selectedChain: RoadChain | null;
  selectedChainAlignment: AlignmentResult | null;
  selectedSegmentIndices: number[];
  selectedNodeId: string | null;
  onUpdateSelectedSegments: (
    patch: Partial<Pick<SegmentConfig, 'laneSpec' | 'structureType'>>,
  ) => void;
  onDeleteSelectedSegments: () => void;
  onUpdateNodeOffset: (chainId: string, nodeId: string, offsetM: number) => void;
  onResetNodeTangent: (chainId: string, nodeId: string) => void;
  onStartBranchFromNode?: (chainId: string, nodeId: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  defaultDesignSpeed,
  defaultLaneSpec,
  onChangeDefaultDesignSpeed,
  onChangeDefaultLaneSpec,
  selectedChain,
  selectedChainAlignment,
  selectedSegmentIndices,
  selectedNodeId,
  onUpdateSelectedSegments,
  onDeleteSelectedSegments,
  onUpdateNodeOffset,
  onResetNodeTangent,
  onStartBranchFromNode,
}) => {
  const speedSpec = DESIGN_SPEED_SPECS[defaultDesignSpeed];
  const currentLaneSpec = LANE_SPECS[defaultLaneSpec];
  const isLaneTooLow =
    speedSpec.speedKmh !== null && currentLaneSpec.designSpeedKmh < speedSpec.speedKmh;
  const selectedSegs =
    selectedChain && selectedSegmentIndices.length > 0
      ? selectedSegmentIndices
          .map((i) => selectedChain.segments[i])
          .filter((s): s is SegmentConfig => Boolean(s))
      : [];

  const firstSeg = selectedSegs[0] ?? null;
  const nodeIdx =
    selectedChain && selectedNodeId
      ? selectedChain.nodes.findIndex((n) => n.id === selectedNodeId)
      : -1;
  const selectedNode = nodeIdx >= 0 && selectedChain ? selectedChain.nodes[nodeIdx] : null;
  const calcNode =
    nodeIdx >= 0 && selectedChainAlignment ? selectedChainAlignment.ips[nodeIdx] : null;

  return (
    <section className="panel">
      <h2 className="panel-title">道路設定</h2>

      <div className="inspector-block default-settings">
        <div className="field-grid-2">
          <label className="field">
            <span>設計速度</span>
            <select
              value={defaultDesignSpeed}
              onChange={(e) => onChangeDefaultDesignSpeed(e.target.value as DesignSpeedId)}
            >
              {DESIGN_SPEED_ORDER.map((id) => (
                <option key={id} value={id}>
                  {DESIGN_SPEED_SPECS[id].label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>車線規格</span>
            <select
              value={defaultLaneSpec}
              onChange={(e) => onChangeDefaultLaneSpec(e.target.value as LaneSpecId)}
            >
              {UI_PARAMS.laneOrder.map((id) => (
                <option key={id} value={id}>
                  {LANE_SPECS[id].label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {speedSpec.speedKmh !== null && (
          <div className={`design-speed-hint ${isLaneTooLow ? 'warn' : ''}`}>
            {isLaneTooLow
              ? `車線規格が低すぎます（必要: ${speedSpec.minLaneLabel}）`
              : `基準: 最小R${speedSpec.minRadiusM}m / 最大勾配${speedSpec.maxGradePct}% / ${speedSpec.minLaneLabel}`}
          </div>
        )}
      </div>

      {selectedSegs.length > 0 && firstSeg && (
        <div className="inspector-block selected-box">
          <div className="row-between">
            <strong>
              選択区間（{selectedSegmentIndices.map((i) => i + 1).sort((a, b) => a - b).join(', ')}）
            </strong>
            <button
              type="button"
              className="btn-danger-sm"
              onClick={onDeleteSelectedSegments}
            >
              撤去
            </button>
          </div>
          <label className="field">
            <span>車線規格</span>
            <select
              value={firstSeg.laneSpec}
              onChange={(e) =>
                onUpdateSelectedSegments({ laneSpec: e.target.value as LaneSpecId })
              }
            >
              {UI_PARAMS.laneOrder.map((id) => (
                <option key={id} value={id}>
                  {LANE_SPECS[id].label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>構造種別</span>
            <select
              value={firstSeg.structureType}
              onChange={(e) =>
                onUpdateSelectedSegments({ structureType: e.target.value as StructureType })
              }
            >
              {UI_PARAMS.structureOrder.map((id) => (
                <option key={id} value={id}>
                  {STRUCTURE_PARAMS.labels[id]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {selectedChain && selectedNode && calcNode && (
        <div className="inspector-block selected-box">
          <strong>{selectedNode.label} 標高</strong>
          <div className="kv-mini">
            <span>地表: {calcNode.groundElevationM.toFixed(1)}m</span>
            <span>計画: {calcNode.designElevationM.toFixed(1)}m</span>
          </div>
          <label className="field">
            <span>標高オフセット (m)</span>
            <div className="slider-row">
              <input
                type="range"
                min={ALIGNMENT_PARAMS.minElevationOffsetM}
                max={ALIGNMENT_PARAMS.maxElevationOffsetM}
                value={selectedNode.elevationOffsetM}
                onChange={(e) =>
                  onUpdateNodeOffset(selectedChain.id, selectedNode.id, Number(e.target.value))
                }
              />
              <input
                type="number"
                min={ALIGNMENT_PARAMS.minElevationOffsetM}
                max={ALIGNMENT_PARAMS.maxElevationOffsetM}
                value={selectedNode.elevationOffsetM}
                onChange={(e) =>
                  onUpdateNodeOffset(selectedChain.id, selectedNode.id, Number(e.target.value))
                }
              />
            </div>
            <button
              type="button"
              className="btn-sub-sm"
              onClick={() => onUpdateNodeOffset(selectedChain.id, selectedNode.id, 0)}
            >
              地表に合わせる
            </button>
            {selectedNode.tangentAngleRad !== undefined && (
              <button
                type="button"
                className="btn-sub-sm"
                onClick={() => onResetNodeTangent(selectedChain.id, selectedNode.id)}
              >
                接線を自動に戻す
              </button>
            )}
            {onStartBranchFromNode &&
              !selectedNode.fixed &&
              nodeIdx > 0 &&
              nodeIdx < selectedChain.nodes.length - 1 &&
              selectedChain.segments[nodeIdx - 1]?.structureType !== 'tunnel' &&
              selectedChain.segments[nodeIdx]?.structureType !== 'tunnel' &&
              (LANE_SPECS[selectedChain.segments[nodeIdx - 1]?.laneSpec]?.isExpressway ||
                LANE_SPECS[selectedChain.segments[nodeIdx]?.laneSpec]?.isExpressway) && (
                <button
                  type="button"
                  className="btn-sub-sm"
                  onClick={() => onStartBranchFromNode(selectedChain.id, selectedNode.id)}
                >
                  ここから分岐を引く
                </button>
              )}
          </label>
        </div>
      )}
    </section>
  );
};
