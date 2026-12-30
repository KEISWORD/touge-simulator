import React from 'react';
import { STRUCTURE_PARAMS, VEHICLE_SPECS } from '../config/parameters';
import type { EvaluationResult, StageDefinition, Violation } from '../core/types';
import { Tooltip } from './Tooltip';

interface EvaluationHUDProps {
  stage: StageDefinition;
  phaseLabel?: string;
  evaluation: EvaluationResult;
  isConnected: boolean;
  draftLengthM: number;
  draftCostM: number;
  highlightedViolationId: string | null;
  onHighlightViolation: (v: Violation | null) => void;
  onConfirmConstruction: () => void;
}

export const EvaluationHUD: React.FC<EvaluationHUDProps> = ({
  stage,
  phaseLabel,
  evaluation,
  isConnected,
  draftLengthM,
  draftCostM,
  highlightedViolationId,
  onHighlightViolation,
  onConfirmConstruction,
}) => {
  const rankClass = !isConnected
    ? 'rank-draft'
    : evaluation.rank === 'FAIL'
      ? 'rank-fail'
      : `rank-${evaluation.rank.toLowerCase()}`;

  const reqVehicleLabels = stage.requiredVehicles
    .map((v) => VEHICLE_SPECS[v].shortLabel)
    .join('・');
  const maxAllowedGrade = Math.min(
    ...stage.requiredVehicles.map((v) => VEHICLE_SPECS[v].maxGradePct),
  );
  const minRequiredRadius = Math.max(
    ...stage.requiredVehicles.map((v) => VEHICLE_SPECS[v].minRadiusM),
  );
  const minRequiredWidth = Math.max(
    ...stage.requiredVehicles.map((v) => VEHICLE_SPECS[v].minWidthM),
  );

  const canConstruct = isConnected && evaluation.allRequirementsMet;
  const constructTip = !isConnected
    ? 'A〜B をつなげると確定できます'
    : evaluation.allRequirementsMet
      ? 'すべての条件を達成しています'
      : '未達条件を解消すると確定できます';

  return (
    <section className="panel">
      <div className="row-between">
        <h2 className="panel-title">
          評価{phaseLabel ? `（${phaseLabel}）` : ''}
        </h2>
        <span className={`rank-badge ${rankClass}`}>
          {!isConnected
            ? '未接続'
            : evaluation.rank === 'FAIL'
              ? '未達'
              : `ランク ${evaluation.rank}`}
        </span>
      </div>

      {!isConnected && (
        <div className="draft-notice">
          {evaluation.violations.some((v) => v.kind === 'expressway_disconnected')
            ? `高速道路 未接続（仮延長 ${(draftLengthM / 1000).toFixed(2)}km / ${draftCostM.toFixed(0)}百万円）`
            : `A〜B 未接続（仮延長 ${(draftLengthM / 1000).toFixed(2)}km / ${draftCostM.toFixed(0)}百万円）`}
        </div>
      )}

      <div className="kpi-grid">
        <Tooltip
          content={
            <>
              <strong>B/C（目標 1.0以上 / S:2.0 A:1.5 B:1.2）</strong>
              <br />
              30年便益 ÷ 総費用
            </>
          }
        >
          <div className="kpi-card has-tip">
            <small>B/C</small>
            <strong>{isConnected ? evaluation.benefitCostRatio.toFixed(2) : '—'}</strong>
          </div>
        </Tooltip>
        <div className="kpi-card">
          <small>総費用</small>
          <strong>
            {isConnected ? evaluation.totalCostM.toFixed(0) : draftCostM.toFixed(0)} 百万円
          </strong>
        </div>
        <div className="kpi-card">
          <small>延長 / 時間</small>
          <strong>
            {isConnected
              ? `${(evaluation.totalLengthM / 1000).toFixed(2)}km / ${evaluation.representativeTravelTimeMin.toFixed(2)}分`
              : `${(draftLengthM / 1000).toFixed(2)}km / —`}
          </strong>
        </div>
        <div className="kpi-card">
          <small>容量 / 需要</small>
          <strong>
            {isConnected ? evaluation.capacityVehPerHour : '—'} / {stage.demandVehPerHour} 台/h
          </strong>
        </div>
      </div>

      {isConnected && (
        <div className="cost-sub">
          <span>
            初期: {evaluation.totalConstructionCostM.toFixed(0)}
            {stage.budgetLimitM !== undefined ? ` / 予算${stage.budgetLimitM.toFixed(0)}` : ''}
          </span>
          <span>維持: {evaluation.totalMaintenanceCost30yM.toFixed(0)}</span>
          <span>便益: {evaluation.totalBenefitM.toFixed(0)}</span>
        </div>
      )}

      <div className="design-limits-bar">
        <span>
          制限: <strong>R≥{minRequiredRadius}m</strong>
        </span>
        <span>
          <strong>勾配≤{maxAllowedGrade}%</strong>
        </span>
        <span>
          <strong>幅≥{minRequiredWidth.toFixed(1)}m</strong>
        </span>
      </div>

      <ul className="req-list">
        <Tooltip
          content={
            <>
              <strong>必須車種（{reqVehicleLabels}）</strong>
              <br />
              幅≥{minRequiredWidth.toFixed(1)}m / R≥{minRequiredRadius}m / 勾配≤{maxAllowedGrade}%
            </>
          }
        >
          <li className={!isConnected ? 'pending' : evaluation.requiredVehiclesPass ? 'ok' : 'ng'}>
            {!isConnected ? '・' : evaluation.requiredVehiclesPass ? '✓' : '✕'} 必須車種（
            {reqVehicleLabels}）
          </li>
        </Tooltip>

        <Tooltip
          content={
            <>
              <strong>交通容量（需要 {stage.demandVehPerHour}台/h 以上）</strong>
              <br />
              1.5車線650 / 2車線1400 / 3車線1900
            </>
          }
        >
          <li className={!isConnected ? 'pending' : evaluation.capacityPass ? 'ok' : 'ng'}>
            {!isConnected ? '・' : evaluation.capacityPass ? '✓' : '✕'} 容量{' '}
            {isConnected ? evaluation.capacityVehPerHour : '—'}/{stage.demandVehPerHour}
          </li>
        </Tooltip>

        <Tooltip
          content={
            <>
              <strong>通過時間（目標 {stage.targetTravelTimeMin.toFixed(1)}分 以下）</strong>
            </>
          }
        >
          <li className={!isConnected ? 'pending' : evaluation.travelTimePass ? 'ok' : 'ng'}>
            {!isConnected ? '・' : evaluation.travelTimePass ? '✓' : '✕'} 時間{' '}
            {isConnected ? evaluation.representativeTravelTimeMin.toFixed(1) : '—'}≤
            {stage.targetTravelTimeMin.toFixed(1)}分
          </li>
        </Tooltip>

        <Tooltip
          content={
            <>
              <strong>急カーブなし</strong>
              <br />
              急カーブ（赤線）をなくす
            </>
          }
        >
          <li className={!isConnected ? 'pending' : evaluation.noInterferencePass ? 'ok' : 'ng'}>
            {!isConnected ? '・' : evaluation.noInterferencePass ? '✓' : '✕'} 急カーブなし
          </li>
        </Tooltip>

        <Tooltip
          className={stage.budgetLimitM !== undefined ? undefined : 'req-span-2'}
          content={
            <>
              <strong>切盛高さ以内</strong>
              <br />
              土工: 盛{STRUCTURE_PARAMS.maxEarthworkFillM}m・切{STRUCTURE_PARAMS.maxEarthworkCutM}mまで
              <br />
              超過時は橋梁・トンネルに変更
            </>
          }
        >
          <li className={!isConnected ? 'pending' : evaluation.earthworkHeightPass ? 'ok' : 'ng'}>
            {!isConnected ? '・' : evaluation.earthworkHeightPass ? '✓' : '✕'} 切盛高さ以内
          </li>
        </Tooltip>

        {stage.budgetLimitM !== undefined && (
          <Tooltip
            content={
              <>
                <strong>初期建設費の予算上限</strong>
                <br />
                上限 {stage.budgetLimitM.toFixed(0)} 百万円以内
              </>
            }
          >
            <li className={evaluation.budgetPass ? (isConnected ? 'ok' : 'pending') : 'ng'}>
              {!evaluation.budgetPass ? '✕' : isConnected ? '✓' : '・'} 予算{' '}
              {evaluation.totalConstructionCostM.toFixed(0)}/{stage.budgetLimitM.toFixed(0)}
            </li>
          </Tooltip>
        )}
      </ul>

      {isConnected && (
        <div className="vehicle-grid">
          {evaluation.vehicleResults.map((vr) => {
            const spec = VEHICLE_SPECS[vr.vehicleType];
            const isReq = stage.requiredVehicles.includes(vr.vehicleType);
            return (
              <Tooltip
                key={vr.vehicleType}
                content={
                  <>
                    <strong>
                      {spec.label}（幅{spec.minWidthM}m / R{spec.minRadiusM}m / 勾配{spec.maxGradePct}%）
                    </strong>
                    <br />
                    {vr.passable ? '通行可' : vr.failedReasons.slice(0, 3).join('\n')}
                  </>
                }
              >
                <div className={`vehicle-chip ${vr.passable ? 'ok' : 'ng'} ${isReq ? 'req' : ''}`}>
                  <span>
                    {vr.passable ? '✓' : '✕'} {spec.shortLabel}
                    {isReq ? '*' : ''}
                  </span>
                  <small>
                    {vr.travelTimeMin.toFixed(1)}分 / {vr.avgSpeedKmh.toFixed(0)}km/h
                  </small>
                </div>
              </Tooltip>
            );
          })}
        </div>
      )}

      {evaluation.violations.length > 0 && (
        <div className="violations-box">
          <div className="violations-title">警告（{evaluation.violations.length}件）</div>
          <ul className="violations-list">
            {evaluation.violations.map((v) => (
              <li
                key={v.id}
                className={`violation-item ${v.severity} ${
                  highlightedViolationId === v.id ? 'selected' : ''
                }`}
                onClick={() => onHighlightViolation(highlightedViolationId === v.id ? null : v)}
              >
                {v.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Tooltip className="construct-wrap" content={constructTip}>
        <button
          type="button"
          className="btn-construct"
          disabled={!canConstruct}
          onClick={onConfirmConstruction}
        >
          建設確定
        </button>
      </Tooltip>
    </section>
  );
};
