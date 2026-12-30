import { describe, expect, it } from 'vitest';
import { ALIGNMENT_PARAMS, STRUCTURE_PARAMS } from '../../config/parameters';
import { computeAlignment } from '../alignment';
import { evaluateDesign } from '../evaluation';
import { generateTerrain, sampleTerrain } from '../terrain';
import { PRESET_STAGES } from '../../stages/presets';
import type { StructureType } from '../types';

describe('Preset stages playability (13 real passes)', () => {
  it('defines 13 preset stages with unique ids and 25m DEM grid', () => {
    expect(PRESET_STAGES.length).toBe(13);
    const ids = new Set(PRESET_STAGES.map((s) => s.id));
    expect(ids.size).toBe(13);
    for (const s of PRESET_STAGES) {
      expect(s.cellSizeM).toBe(25);
      expect(s.demKey).toBe(s.id);
    }
  });

  it('produces valid evaluations with finite B/C on all 13 preset stages', () => {
    for (const stage of PRESET_STAGES) {
      const terrain = generateTerrain(
        stage.seed,
        stage.widthM,
        stage.heightM,
        stage.cellSizeM,
        stage.terrainProfile,
        stage.demKey,
      );

      expect(terrain.sourceAttribution).toContain('地理院タイル');

      const requiresLarge = stage.requiredVehicles.includes('large');
      const startElev = sampleTerrain(terrain, stage.initialIPs[0].x, stage.initialIPs[0].y).elevationM;
      const endElev = sampleTerrain(
        terrain,
        stage.initialIPs[stage.initialIPs.length - 1].x,
        stage.initialIPs[stage.initialIPs.length - 1].y,
      ).elevationM;
      const last = stage.initialIPs.length - 1;

      const ips = stage.initialIPs.map((ip, idx) => {
        if (ip.fixed) return { ...ip, elevationOffsetM: 0 };
        const t = idx / last;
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
      const segs = stage.initialSegments.map((s) => {
        let maxFill = 0;
        let maxCut = 0;
        let hasSea = false;
        for (const smp of al.samples) {
          if (smp.segmentIndex !== s.segmentIndex) continue;
          if (smp.clearanceM > maxFill) maxFill = smp.clearanceM;
          if (-smp.clearanceM > maxCut) maxCut = -smp.clearanceM;
          if (smp.isSea) hasSea = true;
        }
        let st: StructureType = 'earthwork';
        if (hasSea) {
          st = 'bridge';
        } else if (maxFill > STRUCTURE_PARAMS.maxEarthworkFillM && maxFill >= maxCut) {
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
      expect(ev.earthworkHeightPass, `${stage.id}: ${ev.violations.map((v) => v.message).join(' | ')}`).toBe(true);
    }
  });
});
