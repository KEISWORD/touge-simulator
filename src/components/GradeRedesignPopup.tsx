import React, { useState } from 'react';
import type { GradeRedesignOptions } from '../core/types';

interface GradeRedesignPopupProps {
  selectedSegmentIndices: number[];
  position: { x: number; y: number } | null;
  currentMaxGradePct: number;
  targetMaxGradePct: number;
  canSplit: boolean;
  splitDistLabel?: string;
  canMerge: boolean;
  hasOneWaySelected?: boolean;
  onRedesign: (options: GradeRedesignOptions) => void;
  onSplit: () => void;
  onMerge: () => void;
  onReverseOneWay?: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export const GradeRedesignPopup: React.FC<GradeRedesignPopupProps> = ({
  selectedSegmentIndices,
  position,
  currentMaxGradePct,
  targetMaxGradePct,
  canSplit,
  splitDistLabel,
  canMerge,
  hasOneWaySelected = false,
  onRedesign,
  onSplit,
  onMerge,
  onReverseOneWay,
  onDelete,
  onClose,
}) => {
  const [allowBridge, setAllowBridge] = useState(false);
  const [allowTunnel, setAllowTunnel] = useState(false);

  if (selectedSegmentIndices.length === 0) return null;

  const sorted = [...selectedSegmentIndices].sort((a, b) => a - b);
  const isSingle = sorted.length === 1;
  const labelText = isSingle
    ? `区間 ${sorted[0] + 1}`
    : `区間 ${sorted.map((i) => i + 1).join(', ')}`;

  const popupW = 350;
  const popupH = 330;
  const style: React.CSSProperties = position
    ? {
        left: `${Math.max(12, Math.min(window.innerWidth - popupW - 12, position.x - popupW * 0.5))}px`,
        top: `${
          position.y > window.innerHeight - popupH - 24
            ? Math.max(12, position.y - popupH - 14)
            : Math.max(12, Math.min(window.innerHeight - popupH - 12, position.y + 12))
        }px`,
      }
    : {
        right: '16px',
        top: '16px',
      };

  return (
    <div
      className="redesign-popup"
      style={style}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="redesign-popup-header">
        <strong>勾配の再設計</strong>
        <button type="button" className="redesign-close" onClick={onClose} aria-label="閉じる">
          ×
        </button>
      </div>
      <div className="redesign-popup-meta">
        <span><strong>{labelText}</strong></span>
        <span>
          勾配 {currentMaxGradePct.toFixed(1)}% → <strong>{targetMaxGradePct.toFixed(1)}%</strong>
        </span>
      </div>
      <label className="redesign-check">
        <input
          type="checkbox"
          checked={allowBridge}
          onChange={(e) => setAllowBridge(e.target.checked)}
        />
        <span>橋梁あり</span>
      </label>
      <label className="redesign-check">
        <input
          type="checkbox"
          checked={allowTunnel}
          onChange={(e) => setAllowTunnel(e.target.checked)}
        />
        <span>トンネルあり</span>
      </label>
      <div className="redesign-actions">
        <button
          type="button"
          className="btn-primary-sm"
          onClick={() => onRedesign({ allowBridge, allowTunnel })}
        >
          再設計
        </button>
        {isSingle ? (
          <button
            type="button"
            className="btn-sub-sm"
            disabled={!canSplit}
            onClick={onSplit}
            title={
              canSplit
                ? splitDistLabel
                  ? `${splitDistLabel} 付近で2区間に分割`
                  : 'クリック地点で2区間に分割'
                : '端から30m以上離れた位置をクリックしてください'
            }
          >
            ここで分割
          </button>
        ) : (
          <button
            type="button"
            className="btn-sub-sm"
            disabled={!canMerge}
            onClick={onMerge}
            title={canMerge ? '選択中の連続区間を1つに結合' : '連続する区間を選択してください'}
          >
            区間を結合
          </button>
        )}
        {hasOneWaySelected && onReverseOneWay && (
          <button type="button" className="btn-sub-sm" onClick={onReverseOneWay}>
            向き反転
          </button>
        )}
        <button type="button" className="btn-danger-sm" onClick={onDelete}>
          撤去
        </button>
        <button type="button" className="btn-sub-sm" onClick={onClose}>
          閉じる
        </button>
      </div>
    </div>
  );
};
