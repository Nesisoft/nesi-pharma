import React, { useCallback, useEffect, useState } from 'react';
import { ImagePlus, Loader2, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/common';
import { AttachmentImage } from './AttachmentImage';
import { ImageViewer } from './ImageViewer';
import { PhotoCaptureDialog } from './PhotoCaptureDialog';
import { listAttachments, removeAttachment, uploadAttachment } from '@/services/attachments';

/**
 * The scanned pages of a record (a prescription, 1.5.0): previews to open
 * full size, "Add Page" (a file or the webcam), and remove while the record
 * allows it (canRemove; a dispensed prescription's scans are kept: owner's
 * decision). onCountChange(count) after each load.
 */
export function ScanPages({ entityType = 'prescription', entityId, label = 'Scan', canAdd = false, canRemove = false, lockedHint = null, onCountChange }) {
  const [pages, setPages] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [capturing, setCapturing] = useState(false);
  const [removing, setRemoving] = useState(null);

  const load = useCallback(async () => {
    try {
      const rows = await listAttachments(entityType, entityId);
      setPages(rows);
      onCountChange?.(rows.length);
    } catch (error) {
      setPages([]);
      toast.error(error.message || 'Could not load the scans');
    }
  }, [entityType, entityId, onCountChange]);

  useEffect(() => {
    if (entityId) load();
  }, [entityId, load]);

  const addPage = async (picture, { fileName }) => {
    await uploadAttachment({ entityType, entityId, picture, fileName });
    setCapturing(false);
    toast.success('Page added');
    await load();
  };

  const remove = async (page, index) => {
    if (!window.confirm(`Remove page ${index + 1}?`)) return;
    setRemoving(page.id);
    try {
      await removeAttachment(page.id);
      toast.success('Page removed');
      await load();
    } catch (error) {
      toast.error(error.message || 'Could not remove the page');
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div data-testid="scan-pages">
      {pages === null ? (
        <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading the scans…</p>
      ) : (
        <div className="flex flex-wrap gap-3">
          {pages.map((page, index) => (
            <div key={page.id} className="relative">
              <button
                type="button"
                className="block h-28 w-24 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 hover:ring-2 hover:ring-blue-500"
                title={`Open page ${index + 1}`}
                onClick={() => setViewing(index)}
              >
                <AttachmentImage attachment={page} thumbnail alt={`${label} page ${index + 1}`} className="h-full w-full object-cover" />
              </button>
              {canRemove && (
                <button
                  type="button"
                  className="absolute -right-2 -top-2 rounded-full bg-white dark:bg-slate-800 p-1 text-red-600 shadow hover:bg-red-50"
                  title={`Remove page ${index + 1}`}
                  onClick={() => remove(page, index)}
                  disabled={removing === page.id}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <p className="mt-1 text-center text-xs text-slate-500">Page {index + 1}</p>
            </div>
          ))}
          {canAdd && (
            <button
              type="button"
              className="flex h-28 w-24 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-slate-300 dark:border-slate-600 text-sm text-slate-600 dark:text-slate-300 hover:border-blue-500"
              onClick={() => setCapturing(true)}
            >
              <ImagePlus className="w-6 h-6" />
              Add Page
            </button>
          )}
          {!pages.length && !canAdd && <p className="text-sm text-slate-500">No scan.</p>}
        </div>
      )}
      {pages?.length > 0 && !canRemove && lockedHint && <p className="mt-2 text-xs text-slate-500">{lockedHint}</p>}

      <PhotoCaptureDialog isOpen={capturing} title={`Add a Page to the ${label}`} kind="scan" onClose={() => setCapturing(false)} onCapture={addPage} />
      {viewing !== null && pages?.length > 0 && (
        <ImageViewer pages={pages} startIndex={viewing} title={label} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}

/**
 * Pages chosen for a record that doesn't exist yet (a new prescription):
 * kept here and saved once it does. pages: [{ key, picture, url, fileName }].
 */
export function PendingScanPages({ pages, onChange, label = 'Scan' }) {
  const [capturing, setCapturing] = useState(false);

  const add = (picture, { fileName }) => {
    onChange([...pages, { key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, picture, url: URL.createObjectURL(picture.thumbnail || picture.file), fileName }]);
    setCapturing(false);
  };

  const remove = (key) => {
    const page = pages.find((row) => row.key === key);
    if (page) URL.revokeObjectURL(page.url);
    onChange(pages.filter((row) => row.key !== key));
  };

  return (
    <div className="flex flex-wrap gap-3" data-testid="pending-scan-pages">
      {pages.map((page, index) => (
        <div key={page.key} className="relative">
          <img src={page.url} alt={`${label} page ${index + 1}`} className="h-28 w-24 rounded-lg border border-slate-200 dark:border-slate-700 object-cover" />
          <button
            type="button"
            className="absolute -right-2 -top-2 rounded-full bg-white dark:bg-slate-800 p-1 text-red-600 shadow hover:bg-red-50"
            title={`Remove page ${index + 1}`}
            onClick={() => remove(page.key)}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <p className="mt-1 text-center text-xs text-slate-500">Page {index + 1}</p>
        </div>
      ))}
      <Button type="button" variant="secondary" icon={ImagePlus} onClick={() => setCapturing(true)}>
        {pages.length ? 'Add Another Page' : 'Add a Scan or Photo'}
      </Button>
      <PhotoCaptureDialog isOpen={capturing} title={`Add a Page to the ${label}`} kind="scan" onClose={() => setCapturing(false)} onCapture={add} />
    </div>
  );
}
