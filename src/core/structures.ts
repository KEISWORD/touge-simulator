import {
  EVALUATION_PARAMS,
  GEOLOGY_PARAMS,
  LANE_SPECS,
  STRUCTURE_PARAMS,
} from '../config/parameters';
import type {
  AlignmentResult,
  AlignmentSample,
  GeologyType,
  SegmentConfig,
  SegmentCostBreakdown,
  StructureType,
} from './types';

function emptyGeologyCounts(): Record<GeologyType, number> {
  return {
    hard_rock: 0,
    soft_rock: 0,
    fracture_zone: 0,
    soft_ground: 0,
  };
}

function getDominantGeology(counts: Record<GeologyType, number>): GeologyType {
  let best: GeologyType = 'soft_rock';
  let max = -1;
  (Object.keys(counts) as GeologyType[]).forEach((k) => {
    if (counts[k] > max) {
      max = counts[k];
      best = k;
    }
  });
  return best;
}

/**
 * 区間ごとの切土・盛土量、地質・斜度リスク、初期建設費・30年維持管理費を算出する。
 */
export function evaluateStructures(
  alignment: AlignmentResult,
  segments: SegmentConfig[],
): SegmentCostBreakdown[] {
  const numSegs = Math.max(0, alignment.ips.length - 1);
  const breakdowns: SegmentCostBreakdown[] = [];

  for (let segIdx = 0; segIdx < numSegs; segIdx++) {
    const config = segments.find((s) => s.segmentIndex === segIdx) ?? {
      segmentIndex: segIdx,
      laneSpec: 'one_half_lane' as const,
      structureType: 'earthwork' as StructureType,
    };
    const lane = LANE_SPECS[config.laneSpec];
    const fromIP = alignment.ips[segIdx];
    const toIP = alignment.ips[segIdx + 1];

    const segSamples: AlignmentSample[] = [];
    for (let k = 0; k < alignment.samples.length; k++) {
      if (alignment.samples[k].segmentIndex === segIdx) {
        segSamples.push(alignment.samples[k]);
      }
    }

    const geologyCounts = emptyGeologyCounts();
    let lengthM = 0;
    let minRadiusM = Infinity;
    let maxAbsGradePct = 0;
    let slopeSum = 0;
    let cutVolumeM3 = 0;
    let fillVolumeM3 = 0;
    let constructionCostM = 0;
    let maintenanceAnnualM = 0;
    let slopeRiskCostM = 0;
    let maxFillClearanceM = 0;
    let maxCutDepthM = 0;
    let hasSeaSample = false;

    // 測点ペアごとに微小延長 ds で積分する
    for (let k = 0; k < segSamples.length; k++) {
      const s = segSamples[k];
      if (s.isSea) hasSeaSample = true;
      geologyCounts[s.geology] += 1;
      slopeSum += s.slopeDeg;
      if (s.radiusM < minRadiusM) minRadiusM = s.radiusM;
      if (Math.abs(s.gradePct) > maxAbsGradePct) maxAbsGradePct = Math.abs(s.gradePct);
      if (s.clearanceM > maxFillClearanceM) maxFillClearanceM = s.clearanceM;
      if (-s.clearanceM > maxCutDepthM) maxCutDepthM = -s.clearanceM;

      let ds = 0;
      if (k > 0) {
        ds = Math.max(0, s.stationM - segSamples[k - 1].stationM);
      } else if (segSamples.length === 1) {
        ds = alignment.segmentLengthsM[segIdx] ?? 0;
      }
      lengthM += ds;
      if (ds <= 0) continue;

      const geo = GEOLOGY_PARAMS[s.geology];
      const cutDepth = Math.max(0, -s.clearanceM);
      const fillHeight = Math.max(0, s.clearanceM);
      const excessSlopeDeg = Math.max(
        0,
        s.slopeDeg - STRUCTURE_PARAMS.steepSlopeThresholdDeg,
      );

      let stepCostM = 0;
      let stepSlopeRiskM = 0;

      if (config.structureType === 'earthwork') {
        const cutArea = cutDepth * (lane.widthM + STRUCTURE_PARAMS.slopeRatio * cutDepth);
        const fillArea = fillHeight * (lane.widthM + STRUCTURE_PARAMS.slopeRatio * fillHeight);
        const dCut = cutArea * ds;
        const dFill = fillArea * ds;
        cutVolumeM3 += dCut;
        fillVolumeM3 += dFill;

        const base =
          STRUCTURE_PARAMS.earthworkBaseCostPerM * lane.costWidthMultiplier * ds;
        const earthCost =
          dCut * STRUCTURE_PARAMS.cutUnitCostPerM3 * geo.cutCostFactor +
          dFill * STRUCTURE_PARAMS.fillUnitCostPerM3 * geo.fillCostFactor;
        const slopeMultiplier =
          excessSlopeDeg * STRUCTURE_PARAMS.earthworkSlopeRiskPerDeg * geo.slopeRiskFactor;
        // 高盛土 (10m超)・長大のり面 (15m超) 対策費割増（道路土工指針）
        const excessHeight = Math.max(
          Math.max(0, fillHeight - STRUCTURE_PARAMS.warnEarthworkFillM),
          Math.max(0, cutDepth - STRUCTURE_PARAMS.warnEarthworkCutM),
        );
        const heightSurcharge =
          excessHeight > 0
            ? (base + earthCost) * excessHeight * STRUCTURE_PARAMS.excessEarthworkSurchargePerM
            : 0;
        stepSlopeRiskM = (base + earthCost) * slopeMultiplier + heightSurcharge;
        stepCostM = base + earthCost + stepSlopeRiskM;
      } else if (config.structureType === 'bridge') {
        const pierHeight = Math.max(0, fillHeight);
        const pierAdd = pierHeight * STRUCTURE_PARAMS.bridgePierCostPerMHeight;
        const marineFactor = s.isSea ? 1.2 : 1.0;
        stepCostM =
          (STRUCTURE_PARAMS.bridgeBaseCostPerM + pierAdd) *
          lane.costWidthMultiplier *
          geo.bridgeFoundationFactor *
          marineFactor *
          ds;
        stepSlopeRiskM = stepCostM * (excessSlopeDeg * 0.008 * geo.slopeRiskFactor);
        stepCostM += stepSlopeRiskM;
      } else {
        // tunnel（海底トンネルは掘削費割増）
        const submarineFactor = s.isSea ? 1.25 : 1.0;
        const base =
          STRUCTURE_PARAMS.tunnelBaseCostPerM *
          lane.costWidthMultiplier *
          geo.tunnelCostFactor *
          submarineFactor *
          ds;
        stepCostM = base;
      }

      constructionCostM += stepCostM;
      slopeRiskCostM += stepSlopeRiskM;
      maintenanceAnnualM +=
        stepCostM *
        STRUCTURE_PARAMS.annualMaintenanceRate[config.structureType] *
        geo.maintenanceFactor +
        stepSlopeRiskM * STRUCTURE_PARAMS.slopeRiskMaintenanceMultiplier;
    }

    // トンネル坑口設備費・長大トンネル換気防災費
    if (config.structureType === 'tunnel' && lengthM > 0) {
      const portalCost = STRUCTURE_PARAMS.tunnelPortalFixedCostM * lane.costWidthMultiplier;
      constructionCostM += portalCost;
      maintenanceAnnualM +=
        portalCost * STRUCTURE_PARAMS.annualMaintenanceRate.tunnel;

      if (lengthM > STRUCTURE_PARAMS.tunnelLongThresholdM) {
        const extraLenRatio =
          (lengthM - STRUCTURE_PARAMS.tunnelLongThresholdM) / Math.max(1, lengthM);
        const extraCost =
          constructionCostM * extraLenRatio * STRUCTURE_PARAMS.tunnelLongExtraFactor;
        constructionCostM += extraCost;
        maintenanceAnnualM +=
          extraCost * STRUCTURE_PARAMS.annualMaintenanceRate.tunnel;
      }
    }

    const maintenanceCost30yM = maintenanceAnnualM * EVALUATION_PARAMS.evaluationYears;
    const totalCostM = constructionCostM + maintenanceCost30yM;
    const avgSlopeDeg = segSamples.length > 0 ? slopeSum / segSamples.length : 0;

    // 曲線半径・勾配に応じた代表速度（UI検算用）
    const speedLimitFromR = Number.isFinite(minRadiusM)
      ? Math.sqrt(Math.max(1, minRadiusM) * 2.4) * 3.6
      : lane.designSpeedKmh;
    const avgSpeedKmh = Math.max(
      15,
      Math.min(lane.designSpeedKmh, speedLimitFromR) *
        Math.max(0.45, 1 - Math.max(0, maxAbsGradePct - 4) * 0.045),
    );

    breakdowns.push({
      segmentIndex: segIdx,
      fromLabel: fromIP?.label ?? `IP${segIdx}`,
      toLabel: toIP?.label ?? `IP${segIdx + 1}`,
      lengthM,
      laneSpec: config.laneSpec,
      structureType: config.structureType,
      dominantGeology: getDominantGeology(geologyCounts),
      geologyCounts,
      minRadiusM,
      maxAbsGradePct,
      avgSlopeDeg,
      cutVolumeM3,
      fillVolumeM3,
      constructionCostM,
      maintenanceCost30yM,
      slopeRiskCostM,
      totalCostM,
      capacityVehPerHour: lane.baseCapacityVehPerHour,
      avgSpeedKmh,
      maxFillClearanceM,
      maxCutDepthM,
      hasSeaSample,
    });
  }

  return breakdowns;
}
