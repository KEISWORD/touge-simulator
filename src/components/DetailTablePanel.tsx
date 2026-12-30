import React from 'react';
import { LANE_SPECS, STRUCTURE_PARAMS } from '../config/parameters';
import type { SegmentCostBreakdown } from '../core/types';

interface DetailTablePanelProps {
  breakdowns: SegmentCostBreakdown[];
  selectedSegmentIndex: number | null;
  onSelectSegment: (segIdx: number, chainId?: string) => void;
}

export const DetailTablePanel: React.FC<DetailTablePanelProps> = ({
  breakdowns,
  selectedSegmentIndex,
  onSelectSegment,
}) => {
  return (
    <section className="detail-panel">
      <div className="detail-header">
        <span className="detail-note">費用: 百万円 / 土量: 千m³</span>
      </div>
      <div className="table-scroll">
        <table className="detail-table">
          <thead>
            <tr>
              <th>区間</th>
              <th>延長(m)</th>
              <th>最小R(m)</th>
              <th>最大勾配(%)</th>
              <th>平均斜度(°)</th>
              <th>車線</th>
              <th>構造</th>
              <th>切土(千m³)</th>
              <th>盛土(千m³)</th>
              <th>初期費</th>
              <th>30年維持</th>
              <th>合計費</th>
            </tr>
          </thead>
          <tbody>
            {breakdowns.map((b) => (
              <tr
                key={`${b.chainId ?? 'main'}-${b.segmentIndex}`}
                className={selectedSegmentIndex === b.segmentIndex ? 'selected' : ''}
                onClick={() => onSelectSegment(b.segmentIndex, b.chainId)}
              >
                <td>
                  {b.segmentIndex + 1}: {b.fromLabel}→{b.toLabel}
                </td>
                <td>{b.lengthM.toFixed(0)}</td>
                <td>{Number.isFinite(b.minRadiusM) ? b.minRadiusM.toFixed(0) : '直線'}</td>
                <td>{b.maxAbsGradePct.toFixed(1)}</td>
                <td>{b.avgSlopeDeg.toFixed(1)}</td>
                <td>{LANE_SPECS[b.laneSpec].shortLabel}</td>
                <td>{STRUCTURE_PARAMS.labels[b.structureType]}</td>
                <td>{(b.cutVolumeM3 / 1000).toFixed(1)}</td>
                <td>{(b.fillVolumeM3 / 1000).toFixed(1)}</td>
                <td>{b.constructionCostM.toFixed(1)}</td>
                <td>{b.maintenanceCost30yM.toFixed(1)}</td>
                <td>
                  <strong>{b.totalCostM.toFixed(1)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};
