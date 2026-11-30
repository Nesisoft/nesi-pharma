import React, { useEffect, useState } from 'react';
import { ImageOff, Loader2 } from 'lucide-react';
import { attachmentUrl } from '@/services/attachments';

/**
 * A saved photo or scan (or its preview), loaded with the user's sign-in.
 * A picture that isn't on this PC (restored data, photos not brought back
 * yet) says so instead of breaking.
 */
export function AttachmentImage({ attachment, thumbnail = false, alt, className = '', style }) {
  const useThumbnail = Boolean(thumbnail && attachment?.has_thumbnail);
  const key = attachment?.id ? `${attachment.id}:${useThumbnail}` : null;
  // What was loaded, and for which picture: another picture shows as loading
  const [loaded, setLoaded] = useState({ key: null, url: null, problem: null });

  useEffect(() => {
    if (!key) return undefined;
    let current = true;
    attachmentUrl(attachment.id, { thumbnail: useThumbnail })
      .then((url) => {
        if (current) setLoaded({ key, url, problem: null });
      })
      .catch((error) => {
        if (current) setLoaded({ key, url: null, problem: error.code === 'ATTACHMENT_FILE_MISSING' ? 'Not on this PC' : 'Could not load' });
      });
    return () => {
      current = false;
    };
  }, [key, attachment?.id, useThumbnail]);

  const url = loaded.key === key ? loaded.url : null;
  const problem = loaded.key === key ? loaded.problem : null;

  if (problem) {
    return (
      <div className={`flex flex-col items-center justify-center gap-1 bg-slate-100 dark:bg-slate-700 text-xs text-slate-500 ${className}`} style={style} title={problem === 'Not on this PC' ? 'Bring it back in Settings > Backup & Restore' : undefined}>
        <ImageOff className="w-5 h-5" />
        {problem}
      </div>
    );
  }
  if (!url) {
    return (
      <div className={`flex items-center justify-center bg-slate-100 dark:bg-slate-700 ${className}`} style={style}>
        <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
      </div>
    );
  }
  return <img src={url} alt={alt} className={className} style={style} />;
}
