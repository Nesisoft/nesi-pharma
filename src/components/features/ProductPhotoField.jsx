import React, { useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/common';
import { AttachmentImage } from './AttachmentImage';
import { PhotoCaptureDialog } from './PhotoCaptureDialog';
import { removeAttachment, uploadAttachment } from '@/services/attachments';

/**
 * A product's photo on the Products form (1.5.0): shown on the till's product
 * cards and in the list. An existing product's photo is saved or removed at
 * once (onChanged(photo)); a new product's waits in `pending` ({ picture,
 * url, fileName }) until the product is created.
 */
export function ProductPhotoField({ productId = null, photo = null, pending = null, onPendingChange, onChanged, canEdit = true }) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);

  const chosen = async (picture, { fileName }) => {
    if (!productId) {
      if (pending?.url) URL.revokeObjectURL(pending.url);
      onPendingChange?.({ picture, url: URL.createObjectURL(picture.thumbnail || picture.file), fileName });
      setChoosing(false);
      return;
    }
    const saved = await uploadAttachment({ entityType: 'product', entityId: productId, kind: 'photo', picture, fileName });
    setChoosing(false);
    toast.success('Photo saved');
    onChanged?.(saved);
  };

  const remove = async () => {
    if (!productId) {
      if (pending?.url) URL.revokeObjectURL(pending.url);
      onPendingChange?.(null);
      return;
    }
    setBusy(true);
    try {
      await removeAttachment(photo.id);
      toast.success('Photo removed');
      onChanged?.(null);
    } catch (error) {
      toast.error(error.message || 'Could not remove the photo');
    } finally {
      setBusy(false);
    }
  };

  const has = productId ? Boolean(photo) : Boolean(pending);

  return (
    <div data-testid="product-photo">
      <p className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Photo</p>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-white">
          {productId && photo ? (
            <AttachmentImage attachment={photo} thumbnail alt="The product's photo" className="h-full w-full object-contain" />
          ) : pending ? (
            <img src={pending.url} alt="The product's photo" className="h-full w-full object-contain" />
          ) : (
            <span className="text-xs text-slate-400">No photo</span>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" icon={ImagePlus} onClick={() => setChoosing(true)} disabled={busy}>
              {has ? 'Change Photo' : 'Add Photo'}
            </Button>
            {has && (
              <Button type="button" variant="ghost" icon={Trash2} onClick={remove} disabled={busy}>
                Remove Photo
              </Button>
            )}
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500">Helps tell look-alike packs apart at the till.</p>
      <PhotoCaptureDialog isOpen={choosing} title="Product Photo" kind="photo" onClose={() => setChoosing(false)} onCapture={chosen} />
    </div>
  );
}
