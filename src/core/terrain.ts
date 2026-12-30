import realPassesDemRaw from '../stages/dem/realPassesDem.json';
import { SeededRNG } from './prng';
import type { GeologyType, TerrainGrid, TerrainProfile, TerrainSample } from './types';

interface RealPassDemEntry {
  centerLat: number;
  centerLon: number;
  azimuthDeg: number;
  cols: number;
  rows: number;
  cellSizeM: number;
  hasSea?: boolean;
  elevations?: number[];
  elevationsI16B64?: string;
}

const SEA_SENTINEL_I16 = -32768;

function decodeInt16Base64(b64: string): Int16Array {
  let bytes: Uint8Array;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
  } else {
    const nodeBuffer = (
      globalThis as unknown as {
        Buffer?: { from(s: string, enc: string): Uint8Array };
      }
    ).Buffer;
    bytes = nodeBuffer ? Uint8Array.from(nodeBuffer.from(b64, 'base64')) : new Uint8Array(0);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

const REAL_PASSES_DEM = realPassesDemRaw as Record<string, RealPassDemEntry>;
export const GSI_DEM_ATTRIBUTION = '出典：地理院タイル（標高タイル）を加工して作成';

function hash2D(ix: number, iy: number, seedInt: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seedInt * 1442695041) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise2D(x: number, y: number, seedInt: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);

  const a = hash2D(ix, iy, seedInt);
  const b = hash2D(ix + 1, iy, seedInt);
  const c = hash2D(ix, iy + 1, seedInt);
  const d = hash2D(ix + 1, iy + 1, seedInt);

  const ab = a + (b - a) * fx;
  const cd = c + (d - c) * fx;
  return ab + (cd - ab) * fy;
}

function fbm2D(x: number, y: number, seedInt: number, octaves = 4): number {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let maxAmp = 0;
  for (let i = 0; i < octaves; i++) {
    value += valueNoise2D(x * frequency, y * frequency, seedInt + i * 97) * amplitude;
    maxAmp += amplitude;
    amplitude *= 0.5;
    frequency *= 2.02;
  }
  return value / maxAmp;
}

/**
 * 峠らしい尾根・鞍部・渓谷・破砕帯・軟弱地盤を持つハイトマップを生成する。
 */
export function generateTerrain(
  seed: string,
  widthM: number,
  heightM: number,
  cellSizeM: number,
  profile?: TerrainProfile,
  demKey?: string,
): TerrainGrid {
  const rng = new SeededRNG(seed);
  const seedInt = Math.floor(rng.next() * 1_000_000);

  const cols = Math.floor(widthM / cellSizeM) + 1;
  const rows = Math.floor(heightM / cellSizeM) + 1;
  const elevation = new Float32Array(cols * rows);
  const slopeDeg = new Float32Array(cols * rows);
  const geology: GeologyType[] = new Array(cols * rows);

  // 破砕帯の斜め断層パラメータ
  const faultAngle = rng.range(-0.55, -0.2);
  const faultOffset = rng.range(-0.08, 0.08);
  const faultWidthScale = profile?.faultWidthScale ?? 1.0;
  const faultHalfWidth = rng.range(0.055, 0.08) * faultWidthScale;

  // 渓谷の位置パラメータ
  const valleyCenterY = profile?.valleyCenterY ?? rng.range(0.56, 0.72);
  const valleyAmp = profile?.valleyAmpM ?? rng.range(38, 55);

  const baseElevationM = profile?.baseElevationM ?? 210;
  const eastRiseM = profile?.eastRiseM ?? 24;
  const stepSteepness = profile?.stepSteepness ?? 0;
  const ridgeCenterX = profile?.ridgeCenterX ?? 0.52;
  const ridgeHeightM = profile?.ridgeHeightM ?? 145;
  const saddleY = profile?.saddleY ?? 0.44;
  const saddleDepthM = profile?.saddleDepthM ?? 78;
  const northPeakM = profile?.northPeakM ?? 125;
  const southPeakM = profile?.southPeakM ?? 115;
  const macroNoiseM = profile?.macroNoiseM ?? 58;

  let minElevationM = Infinity;
  let maxElevationM = -Infinity;
  let sourceAttribution: string | undefined;
  let isSea: Uint8Array | undefined;

  const demEntry = demKey ? REAL_PASSES_DEM[demKey] : undefined;
  if (demEntry && demEntry.cols === cols && demEntry.rows === rows) {
    if (demEntry.elevationsI16B64) {
      const packed = decodeInt16Base64(demEntry.elevationsI16B64);
      if (packed.length === cols * rows) {
        sourceAttribution = GSI_DEM_ATTRIBUTION;
        isSea = new Uint8Array(cols * rows);
        for (let i = 0; i < cols * rows; i++) {
          const raw = packed[i];
          if (raw === SEA_SENTINEL_I16) {
            elevation[i] = 0;
            isSea[i] = 1;
          } else {
            elevation[i] = raw / 10;
            isSea[i] = 0;
          }
          const h = elevation[i];
          if (h < minElevationM) minElevationM = h;
          if (h > maxElevationM) maxElevationM = h;
        }
      }
    } else if (demEntry.elevations && demEntry.elevations.length === cols * rows) {
      // 旧形式互換
      sourceAttribution = GSI_DEM_ATTRIBUTION;
      for (let i = 0; i < cols * rows; i++) {
        const h = demEntry.elevations[i];
        elevation[i] = h;
        if (h < minElevationM) minElevationM = h;
        if (h > maxElevationM) maxElevationM = h;
      }
    }
  }
  if (!sourceAttribution) {
    for (let ry = 0; ry < rows; ry++) {
      const ny = ry / (rows - 1); // 0..1
      for (let rx = 0; rx < cols; rx++) {
        const nx = rx / (cols - 1); // 0..1

        // 中央に南北方向の主稜線（東西を行き来する峠構造）
        const ridgeDx = nx - ridgeCenterX;
        const ridge = Math.exp(-(ridgeDx * ridgeDx) / 0.065) * ridgeHeightM;

        // 稜線上に鞍部（峠）と高い山頂ピークを作る
        const saddleDip = Math.exp(-((ny - saddleY) ** 2) / 0.04) * saddleDepthM;
        const northPeak = Math.exp(-((nx - 0.48) ** 2) / 0.05 - ((ny - 0.14) ** 2) / 0.04) * northPeakM;
        const southPeak = Math.exp(-((nx - 0.56) ** 2) / 0.05 - ((ny - 0.86) ** 2) / 0.04) * southPeakM;

        // 南東〜中央にかけて横切る渓谷
        const valleyCurveY = valleyCenterY + Math.sin(nx * Math.PI * 1.4) * 0.06;
        const valleyDist = ny - valleyCurveY;
        const valley = Math.exp(-(valleyDist * valleyDist) / 0.011) * valleyAmp;

        // 起伏ノイズ
        const macroNoise = (fbm2D(nx * 3.5, ny * 3.5, seedInt, 4) - 0.5) * macroNoiseM;
        const microNoise = (fbm2D(nx * 9.0, ny * 9.0, seedInt + 555, 3) - 0.5) * 14;

        // 西麓→東麓の標高差（stepSteepness > 0 で急崖段差）
        const riseProgress =
          stepSteepness > 0
            ? 1 / (1 + Math.exp(-stepSteepness * (nx - 0.5)))
            : nx;
        const base = baseElevationM + riseProgress * eastRiseM + (1 - ny) * 10;
        const h = Math.max(80, base + ridge - saddleDip + northPeak + southPeak - valley + macroNoise + microNoise);

        const idx = ry * cols + rx;
        elevation[idx] = h;
        if (h < minElevationM) minElevationM = h;
        if (h > maxElevationM) maxElevationM = h;
      }
    }
  }

  // 中心差分で傾斜角（度）を算出
  for (let ry = 0; ry < rows; ry++) {
    const ryPrev = Math.max(0, ry - 1);
    const ryNext = Math.min(rows - 1, ry + 1);
    const dy = (ryNext - ryPrev) * cellSizeM;

    for (let rx = 0; rx < cols; rx++) {
      const rxPrev = Math.max(0, rx - 1);
      const rxNext = Math.min(cols - 1, rx + 1);
      const dx = (rxNext - rxPrev) * cellSizeM;

      const dzdx = (elevation[ry * cols + rxNext] - elevation[ry * cols + rxPrev]) / dx;
      const dzdy = (elevation[ryNext * cols + rx] - elevation[ryPrev * cols + rx]) / dy;
      const grad = Math.hypot(dzdx, dzdy);
      slopeDeg[ry * cols + rx] = (Math.atan(grad) * 180) / Math.PI;
    }
  }

  // 地質区分（硬岩 / 軟岩 / 破砕帯 / 軟弱地盤）の生成
  for (let ry = 0; ry < rows; ry++) {
    const ny = ry / (rows - 1);
    for (let rx = 0; rx < cols; rx++) {
      const nx = rx / (cols - 1);
      const idx = ry * cols + rx;
      const h = elevation[idx];
      const geoNoise = fbm2D(nx * 4.5 + 1.3, ny * 4.5 + 2.7, seedInt + 999, 3);

      // 斜め断層帯（破砕帯）
      const faultCoord =
        (nx - 0.5) * Math.cos(faultAngle) +
        (ny - 0.44) * Math.sin(faultAngle) +
        faultOffset +
        (geoNoise - 0.5) * 0.055;
      const secondFaultCoord =
        (nx - 0.62) * Math.cos(-faultAngle + 0.3) +
        (ny - 0.55) * Math.sin(-faultAngle + 0.3) +
        (geoNoise - 0.5) * 0.05;
      const inPrimaryFault =
        faultHalfWidth > 0 &&
        Math.abs(faultCoord) < faultHalfWidth &&
        nx > 0.22 &&
        nx < 0.82 &&
        ny > 0.1 &&
        ny < 0.85;
      const inSecondaryFault =
        Boolean(profile?.secondaryFault) &&
        Math.abs(secondFaultCoord) < faultHalfWidth * 0.72 &&
        nx > 0.3 &&
        nx < 0.85 &&
        ny > 0.15 &&
        ny < 0.85;

      const valleyCurveY = valleyCenterY + Math.sin(nx * Math.PI * 1.4) * 0.06;
      const inValleyBottom = Math.abs(ny - valleyCurveY) < 0.075 && h < minElevationM + 85;

      if (inPrimaryFault || inSecondaryFault) {
        geology[idx] = 'fracture_zone';
      } else if (inValleyBottom || (h < minElevationM + 35 && geoNoise > 0.42)) {
        geology[idx] = 'soft_ground';
      } else if (h > minElevationM + (maxElevationM - minElevationM) * 0.62 || (slopeDeg[idx] > 22 && geoNoise > 0.52)) {
        geology[idx] = 'hard_rock';
      } else {
        geology[idx] = 'soft_rock';
      }
    }
  }

  return {
    seed,
    widthM,
    heightM,
    cellSizeM,
    cols,
    rows,
    elevation,
    slopeDeg,
    geology,
    minElevationM,
    maxElevationM,
    ...(isSea ? { isSea } : {}),
    ...(sourceAttribution ? { sourceAttribution } : {}),
  };
}

/**
 * ワールド座標 (x, y) [m] から地形情報をバイリニア補間で取得する。
 */
export function sampleTerrain(grid: TerrainGrid, x: number, y: number): TerrainSample {
  const clampedX = Math.max(0, Math.min(grid.widthM, x));
  const clampedY = Math.max(0, Math.min(grid.heightM, y));

  const gx = clampedX / grid.cellSizeM;
  const gy = clampedY / grid.cellSizeM;

  const x0 = Math.min(grid.cols - 1, Math.floor(gx));
  const y0 = Math.min(grid.rows - 1, Math.floor(gy));
  const x1 = Math.min(grid.cols - 1, x0 + 1);
  const y1 = Math.min(grid.rows - 1, y0 + 1);

  const tx = gx - x0;
  const ty = gy - y0;

  const i00 = y0 * grid.cols + x0;
  const i10 = y0 * grid.cols + x1;
  const i01 = y1 * grid.cols + x0;
  const i11 = y1 * grid.cols + x1;

  const elev =
    (grid.elevation[i00] * (1 - tx) + grid.elevation[i10] * tx) * (1 - ty) +
    (grid.elevation[i01] * (1 - tx) + grid.elevation[i11] * tx) * ty;

  const slope =
    (grid.slopeDeg[i00] * (1 - tx) + grid.slopeDeg[i10] * tx) * (1 - ty) +
    (grid.slopeDeg[i01] * (1 - tx) + grid.slopeDeg[i11] * tx) * ty;

  const nearestX = Math.min(grid.cols - 1, Math.round(gx));
  const nearestY = Math.min(grid.rows - 1, Math.round(gy));
  const nearestIdx = nearestY * grid.cols + nearestX;
  const geology = grid.geology[nearestIdx];
  const isSea = grid.isSea ? grid.isSea[nearestIdx] === 1 : false;

  return {
    elevationM: elev,
    slopeDeg: slope,
    geology,
    isSea,
  };
}
