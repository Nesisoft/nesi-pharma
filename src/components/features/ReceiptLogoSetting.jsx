import React, { useCallback, useEffect, useState } from 'react';
import { ImagePlus, Loader2, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/common';
import { AttachmentImage } from './AttachmentImage';
import { PhotoCaptureDialog } from './PhotoCaptureDialog';
import { listAttachments, removeAttachment, uploadAttachment } from '@/services/attachments';
import { notifySettingsChanged } from '@/services/runtimeSettings';

/**
 * Settings > System: the pharmacy's logo on its receipts (1.5.0): on the
 * screen, printed and in PDFs. One at a time; a new one replaces it.
 * Changing it needs the Edit Receipt permission (the server checks).
 */
export function ReceiptLogoSetting({ organizationId, canEdit }) {
  const [logo, setLogo] = useState(undefined);
  const [choosing, setChoosing] = useState(false);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      const rows = await listAttachments('organization', organizationId);
      setLogo(rows.at(-1) || null);
    } catch {
      setLogo(null);
    }
  }, [organizationId]);

  useEffect(() => {
    if (organizationId) load();
  }, [organizationId, load]);

  const save = async (picture, { fileName }) => {
    await uploadAttachment({ entityType: 'organization', entityId: organizationId, kind: 'logo', picture, fileName });
    // Receipts read it with the runtime settings
    notifySettingsChanged();
    setChoosing(false);
    toast.success('Receipt logo saved');
    await load();
  };

  const remove = async () => {
    if (!window.confirm('Remove the logo from receipts?')) return;
    setRemoving(true);
    try {
      await removeAttachment(logo.id);
      notifySettingsChanged();
      toast.success('Receipt logo removed');
      await load();
    } catch (error) {
      toast.error(error.message || 'Could not remove the logo');
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div data-testid="receipt-logo-setting">
      <p className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">Receipt Logo</p>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-20 w-40 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white p-2">
          {logo === undefined ? (
            <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
          ) : logo ? (
            <AttachmentImage attachment={logo} alt="The receipt logo" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-xs text-slate-400">No logo</span>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" icon={ImagePlus} onClick={() => setChoosing(true)}>
              {logo ? 'Change Logo' : 'Add Logo'}
            </Button>
            {logo && (
              <Button type="button" variant="ghost" icon={Trash2} onClick={remove} disabled={removing}>
                Remove Logo
              </Button>
            )}
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500">Printed at the top of every receipt. A simple logo on a white background prints best on receipt printers.</p>
      <PhotoCaptureDialog isOpen={choosing} title="Receipt Logo" kind="logo" onClose={() => setChoosing(false)} onCapture={save} />
    </div>
  );
}
