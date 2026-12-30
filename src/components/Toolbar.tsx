import React, { useRef } from 'react';
import type { StageDefinition } from '../core/types';

interface ToolbarProps {
  presets: StageDefinition[];
  selectedPresetId: string;
  showContours: boolean;
  showSlope: boolean;
  showDetailTable: boolean;
  viewMode: '2d' | '3d';
  canUndo: boolean;
  canRedo: boolean;
  onSelectPreset: (stageId: string) => void;
  onExportJson: () => void;
  onImportJson: (text: string) => void;
  onToggleContours: () => void;
  onToggleSlope: () => void;
  onToggleDetailTable: () => void;
  onToggleViewMode: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  presets,
  selectedPresetId,
  showContours,
  showSlope,
  showDetailTable,
  viewMode,
  canUndo,
  canRedo,
  onSelectPreset,
  onExportJson,
  onImportJson,
  onToggleContours,
  onToggleSlope,
  onToggleDetailTable,
  onToggleViewMode,
  onUndo,
  onRedo,
  onReset,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportJson(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  return (
    <header className="toolbar">
      <div className="toolbar-title">
        <strong>峠越えシミュレーション</strong>
        <select
          className="toolbar-select"
          value={selectedPresetId}
          onChange={(e) => onSelectPreset(e.target.value)}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="toolbar-actions">
        <button
          type="button"
          className="btn-toggle"
          onClick={onUndo}
          disabled={!canUndo}
          title="元に戻す (Ctrl+Z)"
        >
          元に戻す
        </button>
        <button
          type="button"
          className="btn-toggle"
          onClick={onRedo}
          disabled={!canRedo}
          title="やり直し (Ctrl+Y)"
        >
          やり直し
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className={`btn-toggle ${showContours ? 'active' : ''}`}
          onClick={onToggleContours}
        >
          等高線
        </button>
        <button
          type="button"
          className={`btn-toggle ${showSlope ? 'active' : ''}`}
          onClick={onToggleSlope}
        >
          傾斜
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className={`btn-toggle ${viewMode === '3d' ? 'active' : ''}`}
          onClick={onToggleViewMode}
        >
          {viewMode === '3d' ? '2D設計' : '3D表示'}
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className={`btn-toggle ${showDetailTable ? 'active' : ''}`}
          onClick={onToggleDetailTable}
        >
          明細
        </button>
        <button type="button" className="btn-toggle" onClick={onExportJson}>
          JSON保存
        </button>
        <button
          type="button"
          className="btn-toggle"
          onClick={() => fileRef.current?.click()}
        >
          JSON読込
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        <button type="button" className="btn-reset" onClick={onReset}>
          リセット
        </button>
      </div>
    </header>
  );
};
