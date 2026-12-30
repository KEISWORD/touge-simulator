import * as THREE from 'three';
import { GEOLOGY_PARAMS, LANE_SPECS, STRUCTURE_PARAMS, VIEW3D_PARAMS } from '../config/parameters';
import type { StageEndpoints } from '../core/draftNetwork';
import { SeededRNG } from '../core/prng';
import { sampleTerrain } from '../core/terrain';
import type { TerrainGrid } from '../core/types';
import type { RoadFootprint, TunnelPortalOpening } from './roadMesh';

/**
 * 2D ワールド座標 (x, y, elev) → Three.js 座標 (X, Y, Z)
 * X: 東(+)、Y: 標高(+)、Z: 南(+) で 2D マップと同じ向きを保つ。
 */
export function worldToScene(
  terrain: TerrainGrid,
  x: number,
  y: number,
  elevationM: number,
): THREE.Vector3 {
  return new THREE.Vector3(x - terrain.widthM / 2, elevationM, y - terrain.heightM / 2);
}

const SPATIAL_CELL_M = 60;

function buildFootprintGrid(footprints: RoadFootprint[]): Map<string, RoadFootprint[]> {
  const grid = new Map<string, RoadFootprint[]>();
  for (const fp of footprints) {
    const cx = Math.floor(fp.x / SPATIAL_CELL_M);
    const cy = Math.floor(fp.y / SPATIAL_CELL_M);
    const key = `${cx},${cy}`;
    let arr = grid.get(key);
    if (!arr) {
      arr = [];
      grid.set(key, arr);
    }
    arr.push(fp);
  }
  return grid;
}

/**
 * 指定座標 (wx, wy) がいずれかの道路・法面・アプローチの除外範囲内にあるか判定する。
 */
export function isNearAnyRoad(
  wx: number,
  wy: number,
  grid: Map<string, RoadFootprint[]>,
  extraMarginM: number,
): boolean {
  const cx = Math.floor(wx / SPATIAL_CELL_M);
  const cy = Math.floor(wy / SPATIAL_CELL_M);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const list = grid.get(`${cx + dx},${cy + dy}`);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const fp = list[i];
        // トンネル本体（坑口以外）の真上は山体なので除外しない
        if (fp.structureType === 'tunnel' && !fp.carveTerrain) continue;
        const limit = fp.halfWidthM + fp.slopeFootM + extraMarginM;
        const ddx = wx - fp.x;
        const ddy = wy - fp.y;
        if (ddx * ddx + ddy * ddy < limit * limit) {
          return true;
        }
      }
    }
  }
  return false;
}

function terrainVertexColor(
  elevM: number,
  minElev: number,
  maxElev: number,
  slopeDeg: number,
  geology: TerrainGrid['geology'][number],
  showGeologyColor: boolean,
  cutDepthM: number,
  isSea = false,
): THREE.Color {
  if (isSea) {
    return new THREE.Color('#2b7cb3');
  }
  if (showGeologyColor) {
    return new THREE.Color(GEOLOGY_PARAMS[geology].color);
  }

  const elevSpan = Math.max(1, maxElev - minElev);
  const t = Math.max(0, Math.min(1, (elevM - minElev) / elevSpan));

  // 爽やかな昼間のローポリ山岳パレット
  const base = new THREE.Color();
  if (t < 0.28) {
    base.setRGB(0.45 + t * 0.15, 0.7 + t * 0.08, 0.36 + t * 0.06);
  } else if (t < 0.72) {
    const u = (t - 0.28) / 0.44;
    base.setRGB(0.36 + u * 0.14, 0.62 - u * 0.1, 0.32 + u * 0.05);
  } else {
    const u = (t - 0.72) / 0.28;
    base.setRGB(0.5 + u * 0.18, 0.54 + u * 0.14, 0.42 + u * 0.16);
  }

  // 急斜面は岩肌を混ぜる
  if (slopeDeg > 25) {
    const rockFactor = Math.min(0.78, (slopeDeg - 25) / 26);
    const rockColor =
      geology === 'fracture_zone'
        ? new THREE.Color('#9a5b4a')
        : geology === 'soft_ground'
          ? new THREE.Color('#a88b5a')
          : new THREE.Color('#7f858d');
    base.lerp(rockColor, rockFactor);
  }

  // 切土で掘削された面は法面色（草土色）になじませて境目を自然にする
  if (cutDepthM > 0.35) {
    const cutFactor = Math.min(0.75, 0.25 + cutDepthM / 14);
    const cutColor = new THREE.Color('#73855d');
    base.lerp(cutColor, cutFactor);
  }

  return base;
}

/**
 * 細分化＋切土掘削＋トンネル坑口開口を反映したローポリ山岳地形メッシュを生成する。
 */
export function buildTerrainMesh(
  terrain: TerrainGrid,
  showGeologyColor: boolean,
  footprints: RoadFootprint[],
  tunnelPortals: TunnelPortalOpening[] = [],
): THREE.Mesh {
  const cellCount = terrain.cols * terrain.rows;
  // 広域25mマップでも頂点数が過大にならないよう細分化倍率を自動調整
  const sub =
    cellCount > 38000 ? 1 : cellCount > 15000 ? 2 : VIEW3D_PARAMS.terrainSubdivision;
  const segX = (terrain.cols - 1) * sub;
  const segY = (terrain.rows - 1) * sub;
  const subCols = segX + 1;
  const subRows = segY + 1;

  const geom = new THREE.PlaneGeometry(terrain.widthM, terrain.heightM, segX, segY);
  geom.rotateX(-Math.PI / 2);

  // 切土対象・トンネル本体のフットプリントを空間グリッドに格納
  const carveFootprints = footprints.filter((f) => f.carveTerrain);
  const carveGrid = buildFootprintGrid(carveFootprints);
  const tunnelFootprints = footprints.filter((f) => f.structureType === 'tunnel');
  const tunnelGrid = buildFootprintGrid(tunnelFootprints);

  // 坑口のすぐ外側（アプローチ側：面壁より手前）のみ土被りを盛らない
  const isNearPortalOutside = (wx: number, wy: number): boolean => {
    for (let k = 0; k < tunnelPortals.length; k++) {
      const p = tunnelPortals[k];
      const dx = wx - p.x;
      const dy = wy - p.y;
      const along = dx * p.inDirX + dy * p.inDirY;
      if (along >= -24 && along < -1.0) {
        const across = Math.abs(-dx * p.inDirY + dy * p.inDirX);
        if (across <= p.halfWidthM + 10) return true;
      }
    }
    return false;
  };

  // 坑口からトンネル内側すぐ直上か判定（土被りを非トンネル最終クランプで削らないため）
  const isInsidePortalCrown = (wx: number, wy: number): boolean => {
    for (let k = 0; k < tunnelPortals.length; k++) {
      const p = tunnelPortals[k];
      const dx = wx - p.x;
      const dy = wy - p.y;
      const along = dx * p.inDirX + dy * p.inDirY;
      if (along >= -0.5 && along <= 10) {
        const across = Math.abs(-dx * p.inDirY + dy * p.inDirX);
        if (across <= p.halfWidthM + 5.5) return true;
      }
    }
    return false;
  };

  const pos = geom.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  for (let r = 0; r < subRows; r++) {
    const wy = (r / segY) * terrain.heightM;
    for (let c = 0; c < subCols; c++) {
      const wx = (c / segX) * terrain.widthM;
      const idx = r * subCols + c;

      const sample = sampleTerrain(terrain, wx, wy);
      const isSeaVertex = Boolean(sample.isSea);
      let elev = isSeaVertex ? -0.1 : sample.elevationM;
      let cutDepth = 0;

      if (!isSeaVertex) {
      // 切土・橋梁掘削チェック（路面帯・切土法面帯）
      const cx = Math.floor(wx / SPATIAL_CELL_M);
      const cy = Math.floor(wy / SPATIAL_CELL_M);
      let minAllowedY = Infinity;
      let strictRoadCapY = Infinity;

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = carveGrid.get(`${cx + dx},${cy + dy}`);
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const fp = list[i];
            // 8.33mグリッドの対角線跨ぎでも路面上に地形が飛び出さない底幅（片側 +4.2m、深さ -2.4m）で掘り下げ、
            // 外側は切土法面と同じ勾配 (1:0.85) で自然地形へ滑らかに接続する
            const carveFlatHalfW = fp.halfWidthM + 4.2;
            const maxR = carveFlatHalfW + fp.slopeFootM;
            const ddx = wx - fp.x;
            const ddy = wy - fp.y;
            const distSq = ddx * ddx + ddy * ddy;
            if (distSq >= maxR * maxR) continue;

            const dist = Math.sqrt(distSq);
            let allowedY: number;
            if (dist <= carveFlatHalfW) {
              allowedY = fp.designElev - 2.4;
            } else {
              const ratio = fp.steepCut ? 0.85 : STRUCTURE_PARAMS.slopeRatio;
              allowedY = fp.designElev - 2.4 + (dist - carveFlatHalfW) / ratio;
            }
            if (allowedY < minAllowedY) {
              minAllowedY = allowedY;
            }
            // 路面直上帯の厳格な上限（後のトンネル土被りフェードによるはみ出しを防止）
            if (dist <= fp.halfWidthM + 3.5) {
              const capY = fp.designElev - 1.2;
              if (capY < strictRoadCapY) {
                strictRoadCapY = capY;
              }
            }
          }
        }
      }

      if (minAllowedY < elev) {
        cutDepth = elev - minAllowedY;
        elev = minAllowedY;
      }

      // 3D トンネル本体の最小土被り保証（短いトンネルや隣接地掘削で天井がむき出しになるのを防ぐ）
      if (tunnelFootprints.length > 0 && !isNearPortalOutside(wx, wy)) {
        let maxTunnelCoverY = -Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const list = tunnelGrid.get(`${cx + dx},${cy + dy}`);
            if (!list) continue;
            for (let i = 0; i < list.length; i++) {
              const fp = list[i];
              const coreHalfW = fp.halfWidthM + 4.5;
              const fadeW = 16;
              const maxR = coreHalfW + fadeW;
              const ddx = wx - fp.x;
              const ddy = wy - fp.y;
              const distSq = ddx * ddx + ddy * ddy;
              if (distSq >= maxR * maxR) continue;

              const dist = Math.sqrt(distSq);
              const targetCoverY = fp.designElev + VIEW3D_PARAMS.tunnelArchHeightM + 3.0;
              let coverY: number;
              if (dist <= coreHalfW) {
                coverY = targetCoverY;
              } else {
                const u = (dist - coreHalfW) / fadeW;
                const weight = 1 - u * u * (3 - 2 * u);
                coverY = sample.elevationM + (targetCoverY - sample.elevationM) * weight;
              }
              if (coverY > maxTunnelCoverY) {
                maxTunnelCoverY = coverY;
              }
            }
          }
        }
        if (maxTunnelCoverY > elev) {
          elev = maxTunnelCoverY;
          cutDepth = 0;
        }
      }

      // 非トンネル路面帯の最終クリアランス保証（トンネル土被りフェードの隣接道路へのはみ出し防止）
      if (strictRoadCapY < elev && !isInsidePortalCrown(wx, wy)) {
        elev = strictRoadCapY;
      }
      }

      pos.setY(idx, elev);

      const col = terrainVertexColor(
        elev,
        terrain.minElevationM,
        terrain.maxElevationM,
        sample.slopeDeg,
        sample.geology,
        showGeologyColor,
        cutDepth,
        isSeaVertex,
      );
      colors[idx * 3] = col.r;
      colors[idx * 3 + 1] = col.g;
      colors[idx * 3 + 2] = col.b;
    }
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  // トンネル坑口の開口部を塞ぐ地形三角形を除外（急斜面のめり込みを完全防止）
  if (tunnelPortals.length > 0 && geom.index) {
    const origIdx = geom.index.array;
    const filteredIdx: number[] = [];
    const halfWorldW = terrain.widthM / 2;
    const halfWorldH = terrain.heightM / 2;

    // 2D 線分 (x0,y0)-(x1,y1) と軸平行矩形 [minX,maxX]x[minY,maxY] の交差判定（Liang-Barsky）
    const segmentIntersectsRect = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      minX: number,
      maxX: number,
      minY: number,
      maxY: number,
    ): boolean => {
      let t0 = 0;
      let t1 = 1;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const checks: Array<[number, number]> = [
        [-dx, x0 - minX],
        [dx, maxX - x0],
        [-dy, y0 - minY],
        [dy, maxY - y0],
      ];
      for (let c = 0; c < 4; c++) {
        const pVal = checks[c][0];
        const qVal = checks[c][1];
        if (Math.abs(pVal) < 1e-9) {
          if (qVal < 0) return false;
        } else {
          const r = qVal / pVal;
          if (pVal < 0) {
            if (r > t1) return false;
            if (r > t0) t0 = r;
          } else {
            if (r < t0) return false;
            if (r < t1) t1 = r;
          }
        }
      }
      return t0 <= t1;
    };

    // 2D 点 (px,py) が三角形内にあるか判定
    const pointInTri = (
      px: number,
      py: number,
      ax: number,
      ay: number,
      bx: number,
      by: number,
      cx: number,
      cy: number,
    ): boolean => {
      const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
      const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
      const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
      const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
      const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
      return !(hasNeg && hasPos);
    };

    // 地形スキップ範囲をコンクリート面壁の厚み (-2.75m〜+5.25m) の十分内側に閉じ込め、
    // 手前側に奈落の穴が開くのを防ぎつつ開口部を塞ぐ斜面三角形を除外する
    const triangleIntersectsPortalOpening = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      cx: number,
      cz: number,
      p: TunnelPortalOpening,
    ): boolean => {
      const minAlong = -1.8;
      const maxAlong = 3.2;
      const maxAcross = p.halfWidthM + 1.4;

      const aAl = (ax - p.x) * p.inDirX + (az - p.y) * p.inDirY;
      const aAc = -(ax - p.x) * p.inDirY + (az - p.y) * p.inDirX;
      const bAl = (bx - p.x) * p.inDirX + (bz - p.y) * p.inDirY;
      const bAc = -(bx - p.x) * p.inDirY + (bz - p.y) * p.inDirX;
      const cAl = (cx - p.x) * p.inDirX + (cz - p.y) * p.inDirY;
      const cAc = -(cx - p.x) * p.inDirY + (cz - p.y) * p.inDirX;

      // 3頂点すべてが面壁より手前側にある三角形は絶対に削除しない
      if (Math.max(aAl, bAl, cAl) < minAlong || Math.min(aAl, bAl, cAl) > maxAlong) return false;
      if (Math.max(aAc, bAc, cAc) < -maxAcross || Math.min(aAc, bAc, cAc) > maxAcross) return false;

      // 3 辺のいずれかが開口矩形と交差（頂点内包も含む）
      if (
        segmentIntersectsRect(aAl, aAc, bAl, bAc, minAlong, maxAlong, -maxAcross, maxAcross) ||
        segmentIntersectsRect(bAl, bAc, cAl, cAc, minAlong, maxAlong, -maxAcross, maxAcross) ||
        segmentIntersectsRect(cAl, cAc, aAl, aAc, minAlong, maxAlong, -maxAcross, maxAcross)
      ) {
        return true;
      }

      // 開口中心 (0, 0) が三角形に内包されている場合
      return pointInTri(0, 0, aAl, aAc, bAl, bAc, cAl, cAc);
    };

    for (let i = 0; i < origIdx.length; i += 3) {
      const ia = origIdx[i];
      const ib = origIdx[i + 1];
      const ic = origIdx[i + 2];

      const ax = pos.getX(ia) + halfWorldW;
      const az = pos.getZ(ia) + halfWorldH;
      const ay = pos.getY(ia);
      const bx = pos.getX(ib) + halfWorldW;
      const bz = pos.getZ(ib) + halfWorldH;
      const by = pos.getY(ib);
      const cx = pos.getX(ic) + halfWorldW;
      const cz = pos.getZ(ic) + halfWorldH;
      const cy = pos.getY(ic);

      const minY = Math.min(ay, by, cy);

      let skip = false;
      for (let k = 0; k < tunnelPortals.length; k++) {
        const p = tunnelPortals[k];
        // 3 頂点すべてがアーチ上端より高い三角形（純粋な土被り）は残す
        if (minY > p.designElev + p.archHeightM + 0.4) continue;
        if (triangleIntersectsPortalOpening(ax, az, bx, bz, cx, cz, p)) {
          skip = true;
          break;
        }
      }
      if (!skip) {
        filteredIdx.push(ia, ib, ic);
      }
    }
    geom.setIndex(filteredIdx);
  }

  const flatGeom = geom.toNonIndexed();
  geom.dispose();
  flatGeom.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: true,
  });

  const mesh = new THREE.Mesh(flatGeom, mat);
  mesh.name = 'terrain';
  return mesh;
}

/**
 * 地形4辺外周の実際標高と底面を結ぶ閉じたベーススカート（隙間・浮遊感防止）
 */
export function buildTerrainBase(terrain: TerrainGrid): THREE.Mesh {
  const bottomY = terrain.minElevationM - 60;
  const halfW = terrain.widthM / 2;
  const halfH = terrain.heightM / 2;
  const positions: number[] = [];

  const pushQuad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    positions.push(b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z);
  };

  // 北端 (ry = 0)
  for (let cx = 0; cx < terrain.cols - 1; cx++) {
    const x0 = cx * terrain.cellSizeM;
    const x1 = Math.min(terrain.widthM, (cx + 1) * terrain.cellSizeM);
    const e0 = terrain.elevation[cx];
    const e1 = terrain.elevation[cx + 1];
    pushQuad(
      new THREE.Vector3(x0 - halfW, e0, -halfH),
      new THREE.Vector3(x1 - halfW, e1, -halfH),
      new THREE.Vector3(x0 - halfW, bottomY, -halfH),
      new THREE.Vector3(x1 - halfW, bottomY, -halfH),
    );
  }
  // 南端 (ry = rows - 1)
  const southOff = (terrain.rows - 1) * terrain.cols;
  for (let cx = 0; cx < terrain.cols - 1; cx++) {
    const x0 = cx * terrain.cellSizeM;
    const x1 = Math.min(terrain.widthM, (cx + 1) * terrain.cellSizeM);
    const e0 = terrain.elevation[southOff + cx];
    const e1 = terrain.elevation[southOff + cx + 1];
    pushQuad(
      new THREE.Vector3(x1 - halfW, e1, halfH),
      new THREE.Vector3(x0 - halfW, e0, halfH),
      new THREE.Vector3(x1 - halfW, bottomY, halfH),
      new THREE.Vector3(x0 - halfW, bottomY, halfH),
    );
  }
  // 西端 (cx = 0)
  for (let ry = 0; ry < terrain.rows - 1; ry++) {
    const y0 = ry * terrain.cellSizeM;
    const y1 = Math.min(terrain.heightM, (ry + 1) * terrain.cellSizeM);
    const e0 = terrain.elevation[ry * terrain.cols];
    const e1 = terrain.elevation[(ry + 1) * terrain.cols];
    pushQuad(
      new THREE.Vector3(-halfW, e1, y1 - halfH),
      new THREE.Vector3(-halfW, e0, y0 - halfH),
      new THREE.Vector3(-halfW, bottomY, y1 - halfH),
      new THREE.Vector3(-halfW, bottomY, y0 - halfH),
    );
  }
  // 東端 (cx = cols - 1)
  for (let ry = 0; ry < terrain.rows - 1; ry++) {
    const y0 = ry * terrain.cellSizeM;
    const y1 = Math.min(terrain.heightM, (ry + 1) * terrain.cellSizeM);
    const e0 = terrain.elevation[ry * terrain.cols + (terrain.cols - 1)];
    const e1 = terrain.elevation[(ry + 1) * terrain.cols + (terrain.cols - 1)];
    pushQuad(
      new THREE.Vector3(halfW, e0, y0 - halfH),
      new THREE.Vector3(halfW, e1, y1 - halfH),
      new THREE.Vector3(halfW, bottomY, y0 - halfH),
      new THREE.Vector3(halfW, bottomY, y1 - halfH),
    );
  }
  // 底面キャップ
  pushQuad(
    new THREE.Vector3(-halfW, bottomY, halfH),
    new THREE.Vector3(halfW, bottomY, halfH),
    new THREE.Vector3(-halfW, bottomY, -halfH),
    new THREE.Vector3(halfW, bottomY, -halfH),
  );

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: '#475569',
    roughness: 0.95,
    side: THREE.DoubleSide,
  });
  return new THREE.Mesh(geom, mat);
}

/**
 * ローポリ樹木（InstancedMesh）を生成する。道路・法面沿いと急崖は完全除外する。
 */
export function buildTreesGroup(
  terrain: TerrainGrid,
  footprints: RoadFootprint[],
  endpoints: StageEndpoints,
): THREE.Group {
  const group = new THREE.Group();
  const rng = new SeededRNG(`${terrain.seed}-trees-v1`);
  const fpGrid = buildFootprintGrid(footprints);
  const tunnelGrid = buildFootprintGrid(footprints.filter((f) => f.structureType === 'tunnel'));

  const isOnRaisedTunnel = (wx: number, wy: number): boolean => {
    const cx = Math.floor(wx / SPATIAL_CELL_M);
    const cy = Math.floor(wy / SPATIAL_CELL_M);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = tunnelGrid.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const fp = list[i];
          const lim = fp.halfWidthM + 10.0;
          const ddx = wx - fp.x;
          const ddy = wy - fp.y;
          if (ddx * ddx + ddy * ddy < lim * lim) return true;
        }
      }
    }
    return false;
  };

  const placements: Array<{ x: number; y: number; z: number; scale: number; rotY: number }> = [];
  const attempts = VIEW3D_PARAMS.maxTreeCount * 5;

  for (let a = 0; a < attempts && placements.length < VIEW3D_PARAMS.maxTreeCount; a++) {
    const wx = 35 + rng.next() * (terrain.widthM - 70);
    const wy = 35 + rng.next() * (terrain.heightM - 70);
    const sample = sampleTerrain(terrain, wx, wy);
    if (sample.isSea) continue;
    if (sample.slopeDeg > VIEW3D_PARAMS.treeMaxSlopeDeg) continue;
    if (sample.geology === 'fracture_zone') continue;

    // A/B 町の周辺を除外
    if (Math.hypot(wx - endpoints.start.x, wy - endpoints.start.y) < 75) continue;
    if (Math.hypot(wx - endpoints.end.x, wy - endpoints.end.y) < 75) continue;

    // 道路・法面・アプローチ沿線およびトンネル土被り持ち上げ帯を除外
    if (isNearAnyRoad(wx, wy, fpGrid, VIEW3D_PARAMS.objectRoadMarginM)) continue;
    if (isOnRaisedTunnel(wx, wy)) continue;

    const p = worldToScene(terrain, wx, wy, sample.elevationM);
    placements.push({
      x: p.x,
      y: p.y,
      z: p.z,
      scale: 0.75 + rng.next() * 0.7,
      rotY: rng.next() * Math.PI * 2,
    });
  }

  if (placements.length === 0) return group;

  const trunkGeo = new THREE.CylinderGeometry(0.55, 0.8, 3.6, 5);
  trunkGeo.translate(0, 1.8, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#6b4f35',
    roughness: 0.95,
    flatShading: true,
  });

  const crownGeo = new THREE.ConeGeometry(4.2, 11.5, 6);
  crownGeo.translate(0, 8.2, 0);
  const crownMat = new THREE.MeshStandardMaterial({
    color: '#2d6a4f',
    roughness: 0.9,
    flatShading: true,
  });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, placements.length);
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, placements.length);
  const dummy = new THREE.Object3D();
  const cTmp = new THREE.Color();

  placements.forEach((pl, i) => {
    dummy.position.set(pl.x, pl.y - 0.5, pl.z);
    dummy.rotation.set(0, pl.rotY, 0);
    dummy.scale.setScalar(pl.scale);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    crowns.setMatrixAt(i, dummy.matrix);

    const shade = 0.85 + ((i * 37) % 30) / 100;
    cTmp.setRGB(0.16 * shade, 0.44 * shade, 0.28 * shade);
    crowns.setColorAt(i, cTmp);
  });

  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;

  group.add(trunks, crowns);
  return group;
}

/**
 * 始点 A / 終点 B の簡易集落（ローポリ建物群＋目印ビーコン）を生成する。
 * 道路・法面の周囲には家を配置しない。
 */
export function buildTownLandmarks(
  terrain: TerrainGrid,
  endpoints: StageEndpoints,
  footprints: RoadFootprint[],
): THREE.Group {
  const group = new THREE.Group();
  const fpGrid = buildFootprintGrid(footprints);

  const approachHalfW = LANE_SPECS[endpoints.approachLaneSpec].widthM * 0.5;
  const beaconOffset = approachHalfW + 10;

  const towns = [
    {
      node: endpoints.start,
      from: endpoints.startApproachFrom,
      to: endpoints.start,
      color: '#059669',
      roofColor: '#dc2626',
      seed: 'town-A',
    },
    {
      node: endpoints.end,
      from: endpoints.end,
      to: endpoints.endApproachTo,
      color: '#dc2626',
      roofColor: '#2563eb',
      seed: 'town-B',
    },
  ];

  for (const town of towns) {
    const rng = new SeededRNG(`${terrain.seed}-${town.seed}`);
    const adx = town.to.x - town.from.x;
    const ady = town.to.y - town.from.y;
    const alen = Math.hypot(adx, ady) || 1;
    const leftX = ady / alen;
    const leftY = -adx / alen;
    // 車道中央を避け、アプローチ路肩の外側に目印ビーコンを配置
    const bx = Math.max(20, Math.min(terrain.widthM - 20, town.node.x + leftX * beaconOffset));
    const by = Math.max(20, Math.min(terrain.heightM - 20, town.node.y + leftY * beaconOffset));
    const beaconElev = sampleTerrain(terrain, bx, by).elevationM;
    const beaconPos = worldToScene(terrain, bx, by, beaconElev);

    // 目印ビーコン（A / B 位置が上空から一目で分かる）
    const poleGeo = new THREE.CylinderGeometry(0.6, 0.6, 26, 6);
    const poleMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.6 });
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(beaconPos.x, beaconPos.y + 13, beaconPos.z);
    group.add(pole);

    const orbGeo = new THREE.OctahedronGeometry(4.2, 0);
    const orbMat = new THREE.MeshStandardMaterial({
      color: town.color,
      emissive: town.color,
      emissiveIntensity: 0.25,
      flatShading: true,
    });
    const orb = new THREE.Mesh(orbGeo, orbMat);
    orb.position.set(beaconPos.x, beaconPos.y + 28, beaconPos.z);
    group.add(orb);

    // 周囲の小さな家（道路・法面から十分離れた安全な地点にのみ配置）
    let placed = 0;
    for (let attempt = 0; attempt < 36 && placed < 6; attempt++) {
      const ang = (attempt / 6) * Math.PI * 2 + rng.next() * 0.7;
      const dist = 34 + rng.next() * 44;
      const hx = town.node.x + Math.cos(ang) * dist;
      const hy = town.node.y + Math.sin(ang) * dist;
      if (hx < 25 || hx > terrain.widthM - 25 || hy < 25 || hy > terrain.heightM - 25) continue;

      // 道路・法面の周囲には家を生成しない
      if (isNearAnyRoad(hx, hy, fpGrid, VIEW3D_PARAMS.objectRoadMarginM)) continue;

      const heSample = sampleTerrain(terrain, hx, hy);
      if (heSample.isSea) continue;
      const he = heSample.elevationM;
      const hp = worldToScene(terrain, hx, hy, he);

      const bw = 7 + rng.next() * 4.5;
      const bh = 5 + rng.next() * 3.5;
      const bd = 7 + rng.next() * 4.5;

      const house = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(bw, bh, bd);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: '#f8fafc',
        roughness: 0.85,
      });
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.y = bh / 2 - 0.8;
      house.add(body);

      const roofGeo = new THREE.ConeGeometry(Math.max(bw, bd) * 0.78, 3.5, 4);
      roofGeo.rotateY(Math.PI / 4);
      const roofMat = new THREE.MeshStandardMaterial({
        color: placed % 2 === 0 ? town.roofColor : '#475569',
        roughness: 0.8,
        flatShading: true,
      });
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.y = bh + 0.9;
      house.add(roof);

      house.position.set(hp.x, hp.y, hp.z);
      house.rotation.y = rng.next() * Math.PI;
      group.add(house);
      placed++;
    }
  }

  return group;
}
