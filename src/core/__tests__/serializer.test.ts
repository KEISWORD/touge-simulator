import { describe, expect, it } from 'vitest';
import {
  deserializeWorkspaceAutosave,
  exportDesignJson,
  importDesignJson,
  serializeWorkspaceAutosave,
  type DesignSaveData,
  type WorkspaceAutosaveData,
} from '../serializer';

describe('Design JSON serializer', () => {
  const valid: DesignSaveData = {
    version: 1,
    mode: 'preset',
    stageId: 'stage-2-valley',
    seed: 'kirigamine-2026-v1',
    ips: [
      { id: 'a', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
      { id: 'ip1', label: 'IP1', x: 600, y: 460, radiusM: 95, elevationOffsetM: -12 },
      { id: 'b', label: 'B', x: 1200, y: 520, radiusM: 60, elevationOffsetM: 0, fixed: true },
    ],
    segments: [
      { segmentIndex: 0, laneSpec: 'one_half_lane', structureType: 'earthwork' },
      { segmentIndex: 1, laneSpec: 'two_lane', structureType: 'bridge' },
    ],
  };

  it('round-trips valid design data without loss', () => {
    const json = exportDesignJson(valid);
    const res = importDesignJson(json);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual(valid);
    }
  });

  it('preserves clothoid geometry, curveMode, gradeMode, and Infinity radii on round-trip', () => {
    const withGeom: DesignSaveData = {
      ...valid,
      segments: [
        {
          segmentIndex: 0,
          laneSpec: 'one_half_lane',
          structureType: 'earthwork',
          curveMode: 'clothoid',
          gradeMode: 'constant',
          geometry: {
            mode: 'clothoid',
            startTangentX: 1,
            startTangentY: 0,
            endTangentX: 0.8,
            endTangentY: 0.6,
            minRadiusM: 120,
            arcLengthM: 510,
            points: [
              { x: 100, y: 500, radiusM: Infinity },
              { x: 350, y: 470, radiusM: 120 },
              { x: 600, y: 460, radiusM: Infinity },
            ],
            isSharpWarning: false,
          },
        },
        {
          segmentIndex: 1,
          laneSpec: 'two_lane',
          structureType: 'bridge',
          curveMode: 'straight',
          gradeMode: 'terrain',
          geometry: {
            mode: 'straight',
            startTangentX: 0.8,
            startTangentY: 0.6,
            endTangentX: 0.8,
            endTangentY: 0.6,
            minRadiusM: Infinity,
            arcLengthM: 603,
            points: [
              { x: 600, y: 460, radiusM: Infinity },
              { x: 1200, y: 520, radiusM: Infinity },
            ],
            isSharpWarning: false,
          },
        },
      ],
    };
    const json = exportDesignJson(withGeom);
    const res = importDesignJson(json);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual(withGeom);
    }
  });

  it('rejects malformed JSON syntax', () => {
    const res = importDesignJson('{invalid json');
    expect(res.ok).toBe(false);
  });

  it('rejects mismatched segment counts', () => {
    const bad = { ...valid, segments: [valid.segments[0]] };
    const res = importDesignJson(JSON.stringify(bad));
    expect(res.ok).toBe(false);
  });

  it('rejects unsupported versions', () => {
    const bad = { ...valid, version: 99 };
    const res = importDesignJson(JSON.stringify(bad));
    expect(res.ok).toBe(false);
  });

  it('round-trips workspace autosave with multiple chains and Infinity radii', () => {
    const autosave: WorkspaceAutosaveData = {
      version: 1,
      mode: 'random',
      selectedPresetId: 'stage-2-valley',
      phaseIndex: 0,
      randomSeed: 'test-seed-99',
      difficulty: 'hard',
      defaultLaneSpec: 'two_lane',
      defaultStructureType: 'tunnel',
      viewMode: '3d',
      chains: [
        {
          id: 'chain-1',
          nodes: [
            { id: 'n1', label: 'A', x: 100, y: 500, radiusM: 60, elevationOffsetM: 0, fixed: true },
            { id: 'n2', label: 'P1', x: 400, y: 480, radiusM: 80, elevationOffsetM: -5 },
          ],
          segments: [
            {
              segmentIndex: 0,
              laneSpec: 'two_lane',
              structureType: 'tunnel',
              curveMode: 'straight',
              gradeMode: 'constant',
              geometry: {
                mode: 'straight',
                startTangentX: 1,
                startTangentY: 0,
                endTangentX: 1,
                endTangentY: 0,
                minRadiusM: Infinity,
                arcLengthM: 300.6,
                points: [
                  { x: 100, y: 500, radiusM: Infinity },
                  { x: 400, y: 480, radiusM: Infinity },
                ],
                isSharpWarning: false,
              },
            },
          ],
        },
      ],
    };

    const json = serializeWorkspaceAutosave(autosave);
    const restored = deserializeWorkspaceAutosave(json);
    expect(restored).toEqual(autosave);
    expect(deserializeWorkspaceAutosave('{bad')).toBeNull();
  });
});
