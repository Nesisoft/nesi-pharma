import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { AttachmentImage } from './AttachmentImage';
import { turnRight } from '@/utils/images';

/**
 * Saved photos and scans, one at a time, on top of everything (a prescription's
 * pages, at the Prescriptions page or the till): page by page (arrow keys),
 * fit or actual size, turned for reading (the saved picture doesn't change).
 * pages: attachments (from listAttachments); Esc closes.
 */
export function ImageViewer({ pages, startIndex = 0, title = 'Scan', onClose }) {
  // The page shown, and how (each page opens fitted and unturned)
  const [view, setView] = useState({ index: startIndex, actualSize: false, rotation: 0 });
  const count = pages?.length || 0;
  const { index, actualSize, rotation } = view;
  const goTo = (next) => setView({ index: Math.max(0, Math.min(count - 1, next)), actualSize: false, rotation: 0 });
  const setActualSize = (value) => setView((current) => ({ ...current, actualSize: value }));
  const setRotation = (value) => setView((current) => ({ ...current, rotation: value }));

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') setView((current) => ({ index: Math.min(count - 1, current.index + 1), actualSize: false, rotation: 0 }));
      if (event.key === 'ArrowLeft') setView((current) => ({ index: Math.max(0, current.index - 1), actualSize: false, rotation: 0 }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [count, onClose]);

  if (!count) return null;
  const page = pages[Math.min(index, count - 1)];
  const button = 'p-2 rounded-lg text-white hover:bg-white/15 disabled:opacity-30';

  return createPortal(
    <div className="fixed inset-0 z-[70] flex flex-col bg-slate-950/95" role="dialog" aria-label={title} data-testid="image-viewer">
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-white">
        <p className="font-medium">
          {title}
          {count > 1 ? ` · page ${index + 1} of ${count}` : ''}
        </p>
        <div className="flex items-center gap-1">
          <button type="button" className={button} title="Previous page" onClick={() => goTo(index - 1)} disabled={index === 0}>
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button type="button" className={button} title="Next page" onClick={() => goTo(index + 1)} disabled={index >= count - 1}>
            <ChevronRight className="w-5 h-5" />
          </button>
          <button type="button" className={button} title={actualSize ? 'Fit to the window' : 'Actual size'} onClick={() => setActualSize(!actualSize)}>
            {actualSize ? <ZoomOut className="w-5 h-5" /> : <ZoomIn className="w-5 h-5" />}
          </button>
          <button type="button" className={button} title="Turn" onClick={() => setRotation(turnRight(rotation))}>
            <RotateCw className="w-5 h-5" />
          </button>
          <button type="button" className={button} title="Close" onClick={onClose}>
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>
      <div className={`flex-1 ${actualSize ? 'overflow-auto' : 'overflow-hidden flex items-center justify-center'} p-4`}>
        <AttachmentImage
          attachment={page}
          alt={`${title}, page ${index + 1}`}
          className={actualSize ? 'max-w-none' : 'max-h-full max-w-full object-contain'}
          style={{ transform: `rotate(${rotation}deg)`, transition: 'transform 150ms' }}
        />
      </div>
      {page.created_by_name && (
        <p className="px-4 pb-3 text-xs text-slate-300">
          Added by {page.created_by_name} on {new Date(page.created_at).toLocaleString()}
        </p>
      )}
    </div>,
    document.body
  );
}
