/**
 * What the app's own pages may ask the PC for (1.5.0, attachments; owner's
 * decision): the camera, to photograph a prescription (video only, never the
 * microphone), and writing to the clipboard (copying the backup recovery key
 * or a temporary password). Without a rule Electron grants every request a
 * page makes; this one refuses everything else (microphone, location,
 * notifications, MIDI, screen capture, ...) and anything asked by a page
 * that isn't the app's (file:// when installed, the Vite dev server in
 * development).
 */

/** Is this the app's own page? */
export function isAppPage(url, { devServerOrigin = null } = {}) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') return true;
    return Boolean(devServerOrigin) && parsed.origin === devServerOrigin;
  } catch {
    return false;
  }
}

/**
 * May the page have this permission? details: Electron's (mediaTypes for
 * 'media', requestingUrl); pageUrl: the page's own address.
 */
export function allowPermission(permission, details = {}, { pageUrl = '', devServerOrigin = null } = {}) {
  const from = details?.requestingUrl || pageUrl;
  if (!isAppPage(from, { devServerOrigin }) || !isAppPage(pageUrl || from, { devServerOrigin })) return false;
  if (permission === 'media') {
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    return types.length > 0 && types.every((type) => type === 'video');
  }
  return permission === 'clipboard-sanitized-write';
}
