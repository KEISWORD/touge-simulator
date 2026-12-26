import { describe, expect, it } from 'vitest';
import { ALIGNMENT_PARAMS, STRUCTURE_PARAMS } from '../../config/parameters';
import { computeAlignment } from '../alignment';
import { evaluateDesign } from '../evaluation';
import { generateTerrain, sampleTerrain } from '../terrain';
import { generateRandomStage } from '../../stages/generator';
import { PRESET_STAGES } from '../../stages/presets';
import type { StructureType } from '../types';

describe('Preset stages playability and random stage generator', () => {
  it('defines 6 preset stages with unique ids and 2400x1350 (16:9) aspect ratio', () => {
    expect(PRESET_STAGES.length).toBe(6);
    const ids = new Set(PRESET_STAGES.map((s) => s.id));
    expect(ids.size).toBe(6);
    for (const s of PRESET_STAGES) {
      expect(s.widthM).toBe(2400);
      expect(s.heightM).toBe(1350);
    }
  });

  it('produces valid evaluations with finite B/C on all 6 preset stages and can clear each with graded engineering design', () => {
    for (const stage of PRESET_STAGES) {
      const terrain = generateTerrain(
        stage.seed,
        stage.widthM,
        stage.heightM,
        stage.cellSizeM,
        stage.terrainProfile,
        stage.demKey,
      );

      const requiresLarge = stage.requiredVehicles.includes('large');
      const startElev = sampleTerrain(terrain, stage.initialIPs[0].x, stage.initialIPs[0].y).elevationM;
      const endElev = sampleTerrain(
        terrain,
        stage.initialIPs[stage.initialIPs.length - 1].x,
        stage.initialIPs[stage.initialIPs.length - 1].y,
      ).elevationM;
      const minX = stage.initialIPs[0].x;
      const spanX = Math.max(1, stage.initialIPs[stage.initialIPs.length - 1].x - minX);

      const ips = stage.initialIPs.map((ip) => {
        if (ip.fixed) return { ...ip, elevationOffsetM: 0 };
        const t = (ip.x - minX) / spanX;
        const targetElev = startElev * (1 - t) + endElev * t + 10;
        const groundElev = sampleTerrain(terrain, ip.x, ip.y).elevationM;
        const offset = Math.max(
          ALIGNMENT_PARAMS.minElevationOffsetM,
          Math.min(ALIGNMENT_PARAMS.maxElevationOffsetM, targetElev - groundElev),
        );
        return {
          ...ip,
          radiusM: requiresLarge ? Math.max(ip.radiusM, 160) : Math.max(ip.radiusM, 100),
          elevationOffsetM: offset,
        };
      });

      const al = computeAlignment(ips, terrain);
      // 盛土>20m は bridge、切土>25m は tunnel に自動割り当てしてクリア可能性を検算
      const segs = stage.initialSegments.map((s) => {
        let maxFill = 0;
        let maxCut = 0;
        for (const smp of al.samples) {
          if (smp.segmentIndex !== s.segmentIndex) continue;
          if (smp.clearanceM > maxFill) maxFill = smp.clearanceM;
          if (-smp.clearanceM > maxCut) maxCut = -smp.clearanceM;
        }
        let st: StructureType = 'earthwork';
        if (maxFill > STRUCTURE_PARAMS.maxEarthworkFillM && maxFill >= maxCut) {
          st = 'bridge';
        } else if (maxCut > STRUCTURE_PARAMS.maxEarthworkCutM) {
          st = 'tunnel';
        }
        return {
          ...s,
          laneSpec: requiresLarge ? ('two_lane' as const) : ('one_half_lane' as const),
          structureType: st,
        };
      });

      const ev = evaluateDesign(stage, al, segs);

      expect(Number.isFinite(ev.benefitCostRatio), stage.id).toBe(true);
      expect(ev.totalCostM, stage.id).toBeGreaterThan(0);
      expect(ev.totalBenefitM, stage.id).toBeGreaterThan(0);
      expect(ev.noInterferencePass, stage.id).toBe(true);
      expect(ev.capacityPass, stage.id).toBe(true);
      expect(ev.travelTimePass, stage.id).toBe(true);
      expect(ev.earthworkHeightPass, stage.id).toBe(true);
      expect(
        ev.requiredVehiclesPass,
        `${stage.id}: ${ev.violations.filter((v) => v.severity === 'error').map((v) => v.message).join(' | ')}`,
      ).toBe(true);
      expect(ev.allRequirementsMet, stage.id).toBe(true);
      expect(
        ev.benefitCostRatio,
        `${stage.id} B/C=${ev.benefitCostRatio.toFixed(2)} C=${ev.totalCostM.toFixed(0)} B=${ev.totalBenefitM.toFixed(0)}`,
      ).toBeGreaterThanOrEqual(1.0);
    }
  });

  it('reproduces identical random stage and terrain for the same seed and difficulty', () => {
    const s1 = generateRandomStage('shared-seed-abc', 'normal');
    const s2 = generateRandomStage('shared-seed-abc', 'normal');
    expect(s1).toEqual(s2);

    const t1 = generateTerrain(s1.seed, s1.widthM, s1.heightM, s1.cellSizeM);
    const t2 = generateTerrain(s2.seed, s2.widthM, s2.heightM, s2.cellSizeM);
    expect(t1.elevation).toEqual(t2.elevation);
    expect(t1.geology).toEqual(t2.geology);
  });
});
