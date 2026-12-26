import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactElement;
  className?: string;
}

/**
 * document.body 直下へ Portal 描画し、position: fixed / z-index: 9999 で
 * 右パネルのスクロール枠や地図キャンバスより必ず最前面に表示するツールチップ。
 */
export const Tooltip: React.FC<TooltipProps> = ({ content, children, className }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; placement: 'top' | 'bottom' } | null>(
    null,
  );

  const show = () => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const boxW = 340;
    const left = Math.max(12, Math.min(window.innerWidth - boxW - 12, rect.right - boxW));
    const preferTop = rect.top > 180;
    const top = preferTop ? rect.top - 8 : rect.bottom + 8;
    setPos({ left, top, placement: preferTop ? 'top' : 'bottom' });
  };

  const hide = () => setPos(null);

  return (
    <div
      ref={wrapRef}
      className={className}
      onMouseEnter={show}
      onMouseLeave={hide}
    >
      {children}
      {pos &&
        createPortal(
          <div
            className={`portal-tooltip ${pos.placement}`}
            style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
          >
            {content}
          </div>,
          document.body,
        )}
    </div>
  );
};
