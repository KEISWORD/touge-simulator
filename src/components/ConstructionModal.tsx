import React from 'react';
import { VEHICLE_SPECS } from '../config/parameters';
import type { EvaluationResult, StageDefinition } from '../core/types';

interface ConstructionModalProps {
  open: boolean;
  stage: StageDefinition;
  evaluation: EvaluationResult;
  phaseLabel?: string;
  nextPhaseLabel?: string;
  onAdvancePhase?: () => void;
  onClose: () => void;
  onOpen3D: (mode: 'aerial' | 'cockpit') => void;
}

export const ConstructionModal: React.FC<ConstructionModalProps> = ({
  open,
  stage,
  evaluation,
  phaseLabel,
  nextPhaseLabel,
  onAdvancePhase,
  onClose,
  onOpen3D,
}) => {
  if (!open) return null;

  const rankClass =
    evaluation.rank === 'FAIL' ? 'rank-fail' : `rank-${evaluation.rank.toLowerCase()}`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 className="modal-title">建設完了</h2>
          <span className={`rank-badge ${rankClass}`}>
            {evaluation.rank === 'FAIL' ? '未達' : `ランク ${evaluation.rank}`}
          </span>
        </div>
        <p className="modal-subtitle">
          {stage.name}
          {phaseLabel ? ` / ${phaseLabel}` : ''}
        </p>

        <div className="kpi-grid">
          <div className="kpi-card">
            <small>B/C</small>
            <strong>{evaluation.benefitCostRatio.toFixed(2)}</strong>
          </div>
          <div className="kpi-card">
            <small>総延長</small>
            <strong>{(evaluation.totalLengthM / 1000).toFixed(2)} km</strong>
          </div>
          <div className="kpi-card">
            <small>初期建設費</small>
            <strong>{evaluation.totalConstructionCostM.toFixed(0)} 百万円</strong>
          </div>
          <div className="kpi-card">
            <small>30年維持費</small>
            <strong>{evaluation.totalMaintenanceCost30yM.toFixed(0)} 百万円</strong>
          </div>
        </div>

        <div className="modal-section">
          <div className="modal-section-title">車種別 通過時間</div>
          <div className="vehicle-grid">
            {evaluation.vehicleResults.map((vr) => (
              <div
                key={vr.vehicleType}
                className={`vehicle-chip ${vr.passable ? 'ok' : 'ng'}`}
              >
                <span>
                  {vr.passable ? '✓' : '✕'} {VEHICLE_SPECS[vr.vehicleType].label}
                </span>
                <small>
                  {vr.travelTimeMin.toFixed(2)}分 / {vr.avgSpeedKmh.toFixed(1)}km/h
                </small>
              </div>
            ))}
          </div>
        </div>

        <div className="modal-actions">
          {nextPhaseLabel && onAdvancePhase && evaluation.allRequirementsMet && (
            <button
              type="button"
              className="btn-primary-sm"
              onClick={onAdvancePhase}
            >
              {nextPhaseLabel}へ進む
            </button>
          )}
          <button
            type="button"
            className="btn-sub-sm"
            onClick={() => onOpen3D('aerial')}
          >
            3D空視点で鑑賞
          </button>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={() => onOpen3D('cockpit')}
          >
            3D車載視点で走行
          </button>
          <button type="button" className="btn-sub-sm" onClick={onClose}>
            設計に戻る
          </button>
        </div>
      </div>
    </div>
  );
};
