import React, { useEffect, useState } from 'react';
import { ImageOff, Loader2 } from 'lucide-react';
import { attachmentUrl } from '@/services/attachments';

/**
 * A saved photo or scan (or its preview), loaded with the user's sign-in.
 * A picture that isn't on this PC (restored data, photos not brought back
 * yet) says so instead of breaking, and so does one still on its way from
 * the cloud, or to the cloud from the PC it was added on.
 */
const PROBLEMS = {
  ATTACHMENT_FILE_MISSING: { text: 'Not on this PC', hint: 'Bring it back in Settings > Backup & Restore' },
  ATTACHMENT_NOT_HERE_YET: { text: 'Not here yet', hint: 'It comes with the next sync' },
};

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
        if (current) setLoaded({ key, url: null, problem: PROBLEMS[error.code] || { text: 'Could not load', hint: undefined } });
      });
    return () => {
      current = false;
    };
  }, [key, attachment?.id, useThumbnail]);

  const url = loaded.key === key ? loaded.url : null;
  const problem = loaded.key === key ? loaded.problem : null;

  if (problem) {
    return (
      <div className={`flex flex-col items-center justify-center gap-1 bg-slate-100 dark:bg-slate-700 text-xs text-slate-500 ${className}`} style={style} title={problem.hint}>
        <ImageOff className="w-5 h-5" />
        {problem.text}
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
