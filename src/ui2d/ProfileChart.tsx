import React, { useEffect, useRef, useState } from 'react';
import { STRUCTURE_PARAMS, VEHICLE_SPECS } from '../config/parameters';
import type { AlignmentResult, SegmentConfig, VehicleType } from '../core/types';

interface ProfileChartProps {
  alignment: AlignmentResult;
  segments: SegmentConfig[];
  requiredVehicles: VehicleType[];
  selectedSegmentIndices: number[];
  highlightedSegmentIndex?: number | null;
  splitMarkerStationM?: number | null;
  onSelectSegment: (
    segIdx: number,
    mode: 'single' | 'range' | 'toggle',
    clientPos: { x: number; y: number },
    splitFraction: number,
  ) => void;
}

export const ProfileChart: React.FC<ProfileChartProps> = ({
  alignment,
  segments,
  requiredVehicles,
  selectedSegmentIndices,
  highlightedSegmentIndex = null,
  splitMarkerStationM = null,
  onSelectSegment,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(900);
  const height = 152;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(320, el.clientWidth - 12));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxAllowedGrade = Math.min(
    ...requiredVehicles.map((v) => VEHICLE_SPECS[v].maxGradePct),
    20,
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);
    const padL = 46;
    const padR = 14;
    const padT = 18;
    const padB = 22;
    const plotW = Math.max(10, width - padL - padR);
    const plotH = Math.max(10, height - padT - padB);

    const samples = alignment.samples;
    if (samples.length < 2) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(padL, padT, plotW, plotH);
      ctx.strokeStyle = '#cbd5e1';
      ctx.strokeRect(padL, padT, plotW, plotH);
      ctx.fillStyle = '#64748b';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        '道路を引くと断面図が表示されます',
        padL + plotW / 2,
        padT + plotH / 2 + 4,
      );
      ctx.textAlign = 'left';
      return;
    }

    const totalLen = Math.max(1, alignment.totalLengthM);
    let minE = Infinity;
    let maxE = -Infinity;
    for (const s of samples) {
      minE = Math.min(minE, s.groundElevationM, s.designElevationM);
      maxE = Math.max(maxE, s.groundElevationM, s.designElevationM);
    }
    const margin = Math.max(18, (maxE - minE) * 0.14);
    minE = Math.floor((minE - margin) / 10) * 10;
    maxE = Math.ceil((maxE + margin) / 10) * 10;
    const elevSpan = Math.max(1, maxE - minE);

    const toX = (st: number) => padL + (st / totalLen) * plotW;
    const toY = (el: number) => padT + (1 - (el - minE) / elevSpan) * plotH;

    // 背景
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(padL, padT, plotW, plotH);

    // 複数選択区間・警告区間の帯ハイライト
    const selSet = new Set(selectedSegmentIndices);
    for (const segIdx of selSet) {
      if (segIdx === highlightedSegmentIndex) continue;
      const segSamples = samples.filter((s) => s.segmentIndex === segIdx);
      if (segSamples.length >= 2) {
        const x0 = toX(segSamples[0].stationM);
        const x1 = toX(segSamples[segSamples.length - 1].stationM);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.25)';
        ctx.fillRect(x0, padT, Math.max(2, x1 - x0), plotH);
      }
    }
    if (highlightedSegmentIndex !== null) {
      const warnSamples = samples.filter((s) => s.segmentIndex === highlightedSegmentIndex);
      if (warnSamples.length >= 2) {
        const x0 = toX(warnSamples[0].stationM);
        const x1 = toX(warnSamples[warnSamples.length - 1].stationM);
        const w = Math.max(4, x1 - x0);
        ctx.fillStyle = 'rgba(220, 38, 38, 0.18)';
        ctx.fillRect(x0, padT, w, plotH);
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, padT, w, plotH);
      }
    }

    // グリッド線
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#475569';
    ctx.font = '13px system-ui, sans-serif';
    const ySteps = 3;
    for (let i = 0; i <= ySteps; i++) {
      const el = minE + (elevSpan * i) / ySteps;
      const y = toY(el);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(el)}m`, 6, y + 3);
    }

    // 距離目盛り（末尾ラベルが右端からはみ出さないよう textAlign を調整）
    const xSteps = 5;
    for (let i = 0; i <= xSteps; i++) {
      const st = (totalLen * i) / xSteps;
      const x = toX(st);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.textAlign = i === xSteps ? 'right' : i === 0 ? 'left' : 'center';
      ctx.fillText(`${Math.round(st)}m`, x, height - 6);
    }
    ctx.textAlign = 'left';

    // 地表断面（塗り＋線）
    ctx.beginPath();
    ctx.moveTo(toX(samples[0].stationM), padT + plotH);
    for (const s of samples) {
      ctx.lineTo(toX(s.stationM), toY(s.groundElevationM));
    }
    ctx.lineTo(toX(samples[samples.length - 1].stationM), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = 'rgba(134, 168, 118, 0.28)';
    ctx.fill();

    for (let k = 1; k < samples.length; k++) {
      const a = samples[k - 1];
      const b = samples[k];
      ctx.beginPath();
      ctx.moveTo(toX(a.stationM), toY(a.groundElevationM));
      ctx.lineTo(toX(b.stationM), toY(b.groundElevationM));
      ctx.strokeStyle = a.isSea || b.isSea ? '#2b7cb3' : '#4d7c0f';
      ctx.lineWidth = a.isSea || b.isSea ? 2.5 : 1.5;
      ctx.stroke();
    }

    // 計画ノード縦点線＋区間番号
    ctx.save();
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.35)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    let accum = 0;
    for (let i = 0; i < alignment.ips.length; i++) {
      const segLen = i > 0 ? (alignment.segmentLengthsM[i - 1] ?? 0) : 0;
      const prevAccum = accum;
      if (i > 0) accum += segLen;
      const x = toX(accum);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      if (i > 0) {
        const midX = toX(prevAccum + segLen * 0.5);
        ctx.fillStyle = '#475569';
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(i), midX, padT + 12);
      }
    }
    ctx.textAlign = 'left';
    ctx.restore();

    // 最大縦断勾配
    let maxGrade = 0;
    for (const s of samples) {
      if (Math.abs(s.gradePct) > maxGrade) maxGrade = Math.abs(s.gradePct);
    }

    // 計画路面線（道部分を構造・切盛ごとに色分け）
    const CUT_COLOR = '#b45309';
    const FILL_COLOR = '#2563eb';
    ctx.save();
    ctx.lineCap = 'butt';
    for (let k = 1; k < samples.length; k++) {
      const p0 = samples[k - 1];
      const p1 = samples[k];
      const segCfg = segments.find((s) => s.segmentIndex === p1.segmentIndex);
      const struct = segCfg?.structureType ?? 'earthwork';
      const isOverGrade = Math.abs(p1.gradePct) > maxAllowedGrade;
      const isAlert = isOverGrade || p1.isInterfering;
      const avgClearance = (p0.clearanceM + p1.clearanceM) * 0.5;

      let strokeColor: string;
      if (isAlert) {
        strokeColor = '#dc2626';
      } else if (struct === 'earthwork') {
        strokeColor = avgClearance < -0.2 ? CUT_COLOR : FILL_COLOR;
      } else {
        strokeColor = STRUCTURE_PARAMS.colors[struct];
      }

      ctx.beginPath();
      ctx.moveTo(toX(p0.stationM), toY(p0.designElevationM));
      ctx.lineTo(toX(p1.stationM), toY(p1.designElevationM));
      ctx.setLineDash(struct === 'tunnel' ? [6, 3] : []);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = isAlert ? 4.5 : 4;
      ctx.stroke();
    }
    ctx.restore();

    // 分割予定位置マーカー
    if (splitMarkerStationM !== null && splitMarkerStationM >= 0 && splitMarkerStationM <= totalLen) {
      const sx = toX(splitMarkerStationM);
      ctx.save();
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, padT);
      ctx.lineTo(sx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(sx, padT + 6, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 枠線
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // タイトル＋道の構造色凡例
    const titleText = `断面図  最大 ${maxGrade.toFixed(1)}%（上限 ${maxAllowedGrade}%）`;
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 13px system-ui, sans-serif';
    ctx.fillText(titleText, padL + 4, 12);

    const legendItems: Array<{ label: string; color: string; dashed?: boolean }> = [
      { label: '切土', color: CUT_COLOR },
      { label: '盛土', color: FILL_COLOR },
      { label: '橋梁', color: STRUCTURE_PARAMS.colors.bridge },
      { label: 'トンネル', color: STRUCTURE_PARAMS.colors.tunnel, dashed: true },
    ];
    let lx = padL + 4 + ctx.measureText(titleText).width + 14;
    ctx.font = '12px system-ui, sans-serif';
    for (const item of legendItems) {
      if (lx + 54 > width - padR) break;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(lx, 8);
      ctx.lineTo(lx + 14, 8);
      ctx.setLineDash(item.dashed ? [4, 2] : []);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#334155';
      ctx.fillText(item.label, lx + 18, 12);
      lx += 18 + ctx.measureText(item.label).width + 10;
    }
  }, [
    alignment,
    segments,
    maxAllowedGrade,
    selectedSegmentIndices,
    highlightedSegmentIndex,
    splitMarkerStationM,
    width,
  ]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (alignment.samples.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const padL = 46;
    const padR = 14;
    const plotW = Math.max(10, rect.width - padL - padR);
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / plotW));
    const targetStation = ratio * alignment.totalLengthM;
    let bestSeg = 0;
    let bestDiff = Infinity;
    for (const s of alignment.samples) {
      const diff = Math.abs(s.stationM - targetStation);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSeg = s.segmentIndex;
      }
    }
    // クリック位置の区間内割合 (0..1) を算出
    let segStartM = 0;
    for (let i = 0; i < bestSeg; i++) {
      segStartM += alignment.segmentLengthsM[i] ?? 0;
    }
    const segLenM = Math.max(1e-6, alignment.segmentLengthsM[bestSeg] ?? 1);
    const splitFraction = Math.max(0, Math.min(1, (targetStation - segStartM) / segLenM));

    const selectMode = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single';
    onSelectSegment(bestSeg, selectMode, { x: e.clientX, y: e.clientY }, splitFraction);
  };

  return (
    <div ref={wrapRef} className="profile-chart-wrap">
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        className="profile-canvas"
        onClick={handleClick}
      />
    </div>
  );
};
