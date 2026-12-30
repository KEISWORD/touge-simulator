import {
  EVALUATION_PARAMS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
  VEHICLE_ORDER,
  VEHICLE_SPECS,
} from '../config/parameters';
import { evaluateStructures } from './structures';
import type {
  AlignmentResult,
  EvaluationResult,
  LaneSpecId,
  Rank,
  SegmentConfig,
  StageDefinition,
  VehiclePassResult,
  VehicleType,
  Violation,
} from './types';

export function computeVehicleSpeedKmh(
  vehicleType: VehicleType,
  laneSpecId: LaneSpecId,
  radiusM: number,
  gradePct: number,
  laneStandardOk: boolean,
  segmentDesignSpeedKmh?: number,
): number {
  const spec = VEHICLE_SPECS[vehicleType];
  const lane = LANE_SPECS[laneSpecId];
  // 道路構造令基準（最小R・最急勾配）未達時は高速規格の設計速度を引き下げる
  let effectiveDesignSpeed =
    !laneStandardOk && lane.designSpeedKmh > 60 ? 60 : lane.designSpeedKmh;
  if (segmentDesignSpeedKmh !== undefined && segmentDesignSpeedKmh > 0) {
    effectiveDesignSpeed = Math.min(effectiveDesignSpeed, segmentDesignSpeedKmh);
  }
  let v = Math.min(spec.baseSpeedKmh, effectiveDesignSpeed);

  if (Number.isFinite(radiusM) && radiusM > 0) {
    const curveSpeedMs = Math.sqrt(spec.maxComfortLatAccel * radiusM);
    v = Math.min(v, curveSpeedMs * 3.6);
  }

  // 勾配による速度低下は上り勾配のみ適用（下り道には適用しない）
  if (gradePct > 0) {
    const basePart =
      Math.min(gradePct, spec.steepGradeThresholdPct) * spec.uphillPenaltyPerPct;
    const steepPart =
      Math.max(0, gradePct - spec.steepGradeThresholdPct) * spec.steepUphillPenaltyPerPct;
    let penalty = basePart + steepPart;

    // 登坂車線効果（道路構造令第21条）：普通車・中型車の速度低下を45%軽減
    if (
      lane.hasClimbingLane &&
      lane.climbingLaneGradeThresholdPct !== null &&
      gradePct > lane.climbingLaneGradeThresholdPct &&
      vehicleType !== 'large'
    ) {
      penalty *= 0.55;
    }

    const factor = Math.max(0.14, 1 - penalty);
    v *= factor;
  }

  return Math.max(spec.minSpeedKmh, v);
}

function resolveRank(allMet: boolean, bc: number): Rank {
  if (!allMet) return 'FAIL';
  for (const t of EVALUATION_PARAMS.rankThresholds) {
    if (bc >= t.minBC) return t.rank;
  }
  return EVALUATION_PARAMS.belowOneRank;
}

/**
 * 想定需要（年間交通量・目標通過時間）に基づく30年便益（現在価値換算・簡易モデル）を算出する。
 * 目標通過時間を超えてさらに高速化した過剰短縮分は逓減評価し、過剰規格で B/C が悪化するようにする。
 */
export function computeNeedBasedBenefits(
  stage: Pick<StageDefinition, 'annualTrafficThousand' | 'detourTimeMin' | 'targetTravelTimeMin'>,
  representativeTravelTimeMin: number,
): { timeSavingBenefitM: number; economicBenefitM: number; totalBenefitM: number } {
  if (!Number.isFinite(representativeTravelTimeMin) || representativeTravelTimeMin <= 0) {
    return { timeSavingBenefitM: 0, economicBenefitM: 0, totalBenefitM: 0 };
  }
  const baseSavedMin = Math.max(
    0,
    stage.detourTimeMin - Math.max(stage.targetTravelTimeMin, representativeTravelTimeMin),
  );
  const excessSavedMin = Math.max(0, stage.targetTravelTimeMin - representativeTravelTimeMin);
  const effectiveSavedMin =
    baseSavedMin + excessSavedMin * EVALUATION_PARAMS.excessSpeedSavingWeight;

  const annualVehicles = stage.annualTrafficThousand * 1000;
  const timeSavingBenefitM =
    (effectiveSavedMin *
      annualVehicles *
      EVALUATION_PARAMS.timeValueYenPerVehMin *
      EVALUATION_PARAMS.presentValueYears) /
    1_000_000;
  const economicBenefitM = timeSavingBenefitM * EVALUATION_PARAMS.economicBenefitRatio;
  return {
    timeSavingBenefitM,
    economicBenefitM,
    totalBenefitM: timeSavingBenefitM + economicBenefitM,
  };
}

/**
 * 設計全体の車種別通行可否・土工高さ上限・道路構造令基準・容量・B/C・ランクを総合評価する。
 */
export function evaluateDesign(
  stage: StageDefinition,
  alignment: AlignmentResult,
  segments: SegmentConfig[],
): EvaluationResult {
  const segmentBreakdowns = evaluateStructures(alignment, segments);
  const violations: Violation[] = [];

  // 曲線干渉・急カーブ警告
  if (alignment.hasCurveInterference) {
    for (const segIdx of alignment.interferingSegments) {
      const midSample =
        alignment.samples.find((s) => s.segmentIndex === segIdx) ?? null;
      violations.push({
        id: `interference-${segIdx}`,
        kind: 'curve_interference',
        severity: 'error',
        segmentIndex: segIdx,
        stationM: midSample?.stationM ?? null,
        x: midSample?.x ?? null,
        y: midSample?.y ?? null,
        message: `区間${segIdx + 1}: カーブが急すぎます`,
      });
    }
  }

  // 道路構造令（規格別 最小R・最急勾配）適合状況の事前計算
  const laneStandardOkMap = new Map<number, boolean>();
  for (const b of segmentBreakdowns) {
    const lane = LANE_SPECS[b.laneSpec];
    const rOk = b.minRadiusM >= lane.minRadiusM;
    const gOk = b.maxAbsGradePct <= lane.maxGradePct;
    laneStandardOkMap.set(b.segmentIndex, rOk && gOk);

    if (!rOk || !gOk) {
      const firstSample =
        alignment.samples.find((s) => s.segmentIndex === b.segmentIndex) ?? null;
      const parts: string[] = [];
      if (!rOk) parts.push(`R${b.minRadiusM.toFixed(0)}m/最小${lane.minRadiusM}m`);
      if (!gOk) parts.push(`勾配${b.maxAbsGradePct.toFixed(1)}%/上限${lane.maxGradePct}%`);
      violations.push({
        id: `std-${b.segmentIndex}`,
        kind: 'road_standard_warning',
        severity: 'warning',
        segmentIndex: b.segmentIndex,
        stationM: firstSample?.stationM ?? null,
        x: firstSample?.x ?? null,
        y: firstSample?.y ?? null,
        message: `区間${b.segmentIndex + 1}: ${lane.shortLabel}の基準外（${parts.join('・')}）・速度低下`,
      });
    }
  }

  // 土工・擁壁の最大高さチェック（必須エラー）と構造整合チェック（警告）
  let earthworkHeightPass = true;
  for (const b of segmentBreakdowns) {
    const firstSample =
      alignment.samples.find((s) => s.segmentIndex === b.segmentIndex) ?? null;

    if (b.structureType === 'earthwork') {
      if (b.hasSeaSample) {
        earthworkHeightPass = false;
        violations.push({
          id: `sea-earth-${b.segmentIndex}`,
          kind: 'sea_earthwork_forbidden',
          severity: 'error',
          segmentIndex: b.segmentIndex,
          stationM: firstSample?.stationM ?? null,
          x: firstSample?.x ?? null,
          y: firstSample?.y ?? null,
          message: `区間${b.segmentIndex + 1}: 海上は土工で建設できません（橋梁または海底トンネルに変更してください）`,
        });
      }
      if (b.maxFillClearanceM > STRUCTURE_PARAMS.maxEarthworkFillM) {
        earthworkHeightPass = false;
        violations.push({
          id: `height-fill-${b.segmentIndex}`,
          kind: 'earthwork_height_exceeded',
          severity: 'error',
          segmentIndex: b.segmentIndex,
          stationM: firstSample?.stationM ?? null,
          x: firstSample?.x ?? null,
          y: firstSample?.y ?? null,
          message: `区間${b.segmentIndex + 1}: 盛土が高すぎます（${b.maxFillClearanceM.toFixed(1)}m / 上限${STRUCTURE_PARAMS.maxEarthworkFillM}m）`,
        });
      }
      if (b.maxCutDepthM > STRUCTURE_PARAMS.maxEarthworkCutM) {
        earthworkHeightPass = false;
        violations.push({
          id: `height-cut-${b.segmentIndex}`,
          kind: 'earthwork_height_exceeded',
          severity: 'error',
          segmentIndex: b.segmentIndex,
          stationM: firstSample?.stationM ?? null,
          x: firstSample?.x ?? null,
          y: firstSample?.y ?? null,
          message: `区間${b.segmentIndex + 1}: 切土が深すぎます（${b.maxCutDepthM.toFixed(1)}m / 上限${STRUCTURE_PARAMS.maxEarthworkCutM}m）`,
        });
      }
      const overFillWarn = b.maxFillClearanceM > STRUCTURE_PARAMS.warnEarthworkFillM;
      const overCutWarn = b.maxCutDepthM > STRUCTURE_PARAMS.warnEarthworkCutM;
      if (earthworkHeightPass && (overFillWarn || overCutWarn)) {
        const warnText =
          overFillWarn && overCutWarn
            ? `高盛土・長大切土（盛${b.maxFillClearanceM.toFixed(1)}m・切${b.maxCutDepthM.toFixed(1)}m・対策費増）`
            : overFillWarn
              ? `高盛土（${b.maxFillClearanceM.toFixed(1)}m・対策費増）`
              : `長大切土（${b.maxCutDepthM.toFixed(1)}m・対策費増）`;
        violations.push({
          id: `struct-earth-${b.segmentIndex}`,
          kind: 'structure_mismatch',
          severity: 'warning',
          segmentIndex: b.segmentIndex,
          stationM: firstSample?.stationM ?? null,
          x: firstSample?.x ?? null,
          y: firstSample?.y ?? null,
          message: `区間${b.segmentIndex + 1}: ${warnText}`,
        });
      }
    }

    if (
      b.structureType === 'bridge' &&
      b.maxCutDepthM > Math.abs(STRUCTURE_PARAMS.bridgeBelowGroundWarnM)
    ) {
      violations.push({
        id: `struct-bridge-${b.segmentIndex}`,
        kind: 'structure_mismatch',
        severity: 'warning',
        segmentIndex: b.segmentIndex,
        stationM: firstSample?.stationM ?? null,
        x: firstSample?.x ?? null,
        y: firstSample?.y ?? null,
        message: `区間${b.segmentIndex + 1}: 橋梁が地中に埋まっています（-${b.maxCutDepthM.toFixed(1)}m）`,
      });
    }
    if (
      b.structureType === 'tunnel' &&
      b.hasSeaSample &&
      b.maxFillClearanceM > -5.0
    ) {
      earthworkHeightPass = false;
      violations.push({
        id: `sea-tunnel-cover-${b.segmentIndex}`,
        kind: 'sea_tunnel_cover_shortage',
        severity: 'error',
        segmentIndex: b.segmentIndex,
        stationM: firstSample?.stationM ?? null,
        x: firstSample?.x ?? null,
        y: firstSample?.y ?? null,
        message: `区間${b.segmentIndex + 1}: 海底トンネルの深さが不足しています（海面下5m以上の深さが必要）`,
      });
    } else if (
      b.structureType === 'tunnel' &&
      b.maxFillClearanceM > STRUCTURE_PARAMS.tunnelAboveGroundWarnM
    ) {
      violations.push({
        id: `struct-tunnel-${b.segmentIndex}`,
        kind: 'structure_mismatch',
        severity: 'warning',
        segmentIndex: b.segmentIndex,
        stationM: firstSample?.stationM ?? null,
        x: firstSample?.x ?? null,
        y: firstSample?.y ?? null,
        message: `区間${b.segmentIndex + 1}: トンネルが地上に出ています（+${b.maxFillClearanceM.toFixed(1)}m）`,
      });
    }
  }

  // 車種別の通行判定・速度・通過時間
  const requiredSet = new Set(stage.requiredVehicles);
  const vehicleResults: VehiclePassResult[] = [];

  for (const vType of VEHICLE_ORDER) {
    const spec = VEHICLE_SPECS[vType];
    const failedReasons: string[] = [];
    const isRequired = requiredSet.has(vType);

    for (const b of segmentBreakdowns) {
      const lane = LANE_SPECS[b.laneSpec];
      const segSample =
        alignment.samples.find((s) => s.segmentIndex === b.segmentIndex) ?? null;

      if (lane.widthM < spec.minWidthM) {
        const msg = `区間${b.segmentIndex + 1}: ${spec.shortLabel}は幅員不足（${lane.widthM.toFixed(1)}m / 必要${spec.minWidthM.toFixed(1)}m）`;
        failedReasons.push(msg);
        if (isRequired) {
          violations.push({
            id: `width-${vType}-${b.segmentIndex}`,
            kind: 'width_shortage',
            severity: 'error',
            segmentIndex: b.segmentIndex,
            stationM: segSample?.stationM ?? null,
            x: segSample?.x ?? null,
            y: segSample?.y ?? null,
            vehicleType: vType,
            message: msg,
          });
        }
      }

      if (b.minRadiusM < spec.minRadiusM) {
        const rSample =
          alignment.samples.find(
            (s) => s.segmentIndex === b.segmentIndex && s.radiusM < spec.minRadiusM,
          ) ?? segSample;
        const msg = `区間${b.segmentIndex + 1}: ${spec.shortLabel}はR不足（${b.minRadiusM.toFixed(0)}m / 必要${spec.minRadiusM}m）`;
        failedReasons.push(msg);
        if (isRequired) {
          violations.push({
            id: `radius-${vType}-${b.segmentIndex}`,
            kind: 'radius_shortage',
            severity: 'error',
            segmentIndex: b.segmentIndex,
            stationM: rSample?.stationM ?? null,
            x: rSample?.x ?? null,
            y: rSample?.y ?? null,
            vehicleType: vType,
            message: msg,
          });
        }
      }

      if (b.maxAbsGradePct > spec.maxGradePct) {
        const gSample =
          alignment.samples.find(
            (s) =>
              s.segmentIndex === b.segmentIndex &&
              Math.abs(s.gradePct) > spec.maxGradePct,
          ) ?? segSample;
        const msg = `区間${b.segmentIndex + 1}: ${spec.shortLabel}は勾配超過（${b.maxAbsGradePct.toFixed(1)}% / 上限${spec.maxGradePct}%）`;
        failedReasons.push(msg);
        if (isRequired) {
          violations.push({
            id: `grade-${vType}-${b.segmentIndex}`,
            kind: 'grade_exceeded',
            severity: 'error',
            segmentIndex: b.segmentIndex,
            stationM: gSample?.stationM ?? null,
            x: gSample?.x ?? null,
            y: gSample?.y ?? null,
            vehicleType: vType,
            message: msg,
          });
        }
      }
    }

    // 測点積分による通過時間 (分)
    let totalTimeHours = 0;
    for (let k = 1; k < alignment.samples.length; k++) {
      const prev = alignment.samples[k - 1];
      const curr = alignment.samples[k];
      const dsKm = Math.max(0, curr.stationM - prev.stationM) / 1000;
      const segCfg = segments.find((s) => s.segmentIndex === curr.segmentIndex);
      const laneSpecId: LaneSpecId = segCfg?.laneSpec ?? 'one_half_lane';
      const stdOk = laneStandardOkMap.get(curr.segmentIndex) ?? true;
      const vKmh = computeVehicleSpeedKmh(
        vType,
        laneSpecId,
        curr.radiusM,
        curr.gradePct,
        stdOk,
        segCfg?.designSpeedKmh,
      );
      totalTimeHours += dsKm / vKmh;
    }

    const travelTimeMin = totalTimeHours * 60;
    const avgSpeedKmh =
      totalTimeHours > 0 ? alignment.totalLengthM / 1000 / totalTimeHours : spec.baseSpeedKmh;

    vehicleResults.push({
      vehicleType: vType,
      passable: failedReasons.length === 0,
      travelTimeMin,
      avgSpeedKmh,
      failedReasons,
    });
  }

  // 総費用
  const totalConstructionCostM = segmentBreakdowns.reduce(
    (sum, b) => sum + b.constructionCostM,
    0,
  );
  const totalMaintenanceCost30yM = segmentBreakdowns.reduce(
    (sum, b) => sum + b.maintenanceCost30yM,
    0,
  );
  const totalCostM = totalConstructionCostM + totalMaintenanceCost30yM;

  // ボトルネック交通容量
  const capacityVehPerHour =
    segmentBreakdowns.length > 0
      ? Math.min(...segmentBreakdowns.map((b) => b.capacityVehPerHour))
      : 0;
  const capacityPass = capacityVehPerHour >= stage.demandVehPerHour;
  if (!capacityPass) {
    const bottleneck = segmentBreakdowns.find(
      (b) => b.capacityVehPerHour === capacityVehPerHour,
    );
    const bSample = bottleneck
      ? alignment.samples.find((s) => s.segmentIndex === bottleneck.segmentIndex) ?? null
      : null;
    violations.push({
      id: 'capacity-shortage',
      kind: 'capacity_shortage',
      severity: 'error',
      segmentIndex: bottleneck?.segmentIndex ?? null,
      stationM: bSample?.stationM ?? null,
      x: bSample?.x ?? null,
      y: bSample?.y ?? null,
      message: bottleneck
        ? `区間${bottleneck.segmentIndex + 1}: 容量不足（${capacityVehPerHour} / 必要${stage.demandVehPerHour}台/h）`
        : `容量不足（${capacityVehPerHour} / 必要${stage.demandVehPerHour}台/h）`,
    });
  }

  // 代表通過時間（必須車種のうち最も遅い車種、なければ普通車）
  const reqResults = vehicleResults.filter((v) => requiredSet.has(v.vehicleType));
  const representativeTravelTimeMin =
    reqResults.length > 0
      ? Math.max(...reqResults.map((v) => v.travelTimeMin))
      : (vehicleResults.find((v) => v.vehicleType === 'standard')?.travelTimeMin ?? 0);

  const travelTimePass = representativeTravelTimeMin <= stage.targetTravelTimeMin;
  if (!travelTimePass) {
    violations.push({
      id: 'travel-time-exceeded',
      kind: 'travel_time_exceeded',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: `通過時間が超過（${representativeTravelTimeMin.toFixed(1)}分 / 目標${stage.targetTravelTimeMin.toFixed(1)}分以内）`,
    });
  }

  const requiredVehiclesPass = reqResults.every((v) => v.passable);
  const noInterferencePass = !alignment.hasCurveInterference;

  // 予算上限チェック（初期建設費）
  const budgetLimitM = stage.budgetLimitM;
  const budgetPass =
    budgetLimitM === undefined || totalConstructionCostM <= budgetLimitM + 1e-6;
  if (!budgetPass && budgetLimitM !== undefined) {
    violations.push({
      id: 'budget-exceeded',
      kind: 'budget_exceeded',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: `予算超過（初期費 ${totalConstructionCostM.toFixed(0)} / 上限 ${budgetLimitM.toFixed(0)}百万円）`,
    });
  }

  // B/C 便益算出（想定需要ベース・現在価値換算・百万円）
  const { timeSavingBenefitM, economicBenefitM, totalBenefitM } = computeNeedBasedBenefits(
    stage,
    representativeTravelTimeMin,
  );
  const benefitCostRatio = totalCostM > 0 ? totalBenefitM / totalCostM : 0;
  const bcPass = benefitCostRatio >= 1.0 - 1e-6;
  if (!bcPass) {
    violations.push({
      id: 'bc-below-one',
      kind: 'bc_below_one',
      severity: 'error',
      segmentIndex: null,
      stationM: null,
      x: null,
      y: null,
      message: `費用便益比が不足しています（B/C ${benefitCostRatio.toFixed(2)} / 1.00以上必要）`,
    });
  }

  const allRequirementsMet =
    requiredVehiclesPass &&
    capacityPass &&
    travelTimePass &&
    budgetPass &&
    bcPass &&
    noInterferencePass &&
    earthworkHeightPass;

  const rank = resolveRank(allRequirementsMet, benefitCostRatio);

  return {
    segmentBreakdowns,
    vehicleResults,
    violations,
    totalLengthM: alignment.totalLengthM,
    totalConstructionCostM,
    totalMaintenanceCost30yM,
    totalCostM,
    timeSavingBenefitM,
    economicBenefitM,
    totalBenefitM,
    benefitCostRatio,
    capacityVehPerHour,
    representativeTravelTimeMin,
    requiredVehiclesPass,
    capacityPass,
    travelTimePass,
    budgetLimitM,
    budgetPass,
    bcPass,
    noInterferencePass,
    earthworkHeightPass,
    allRequirementsMet,
    rank,
  };
}
