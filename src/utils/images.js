/**
 * Photos and scans before they are saved (1.5.0, attachments): shrunk on
 * this PC so they stay small (a scan about 150-300 KB), turned the right way
 * up, and given a small preview. Re-drawing a photo also drops what a phone
 * puts in it (the place it was taken). The server keeps JPEG, PNG and WebP.
 */

/** Longest side and JPEG quality of each kind of picture */
export const IMAGE_SIZES = Object.freeze({
  scan: { maxSide: 1600, quality: 0.82, type: 'image/jpeg' },
  photo: { maxSide: 800, quality: 0.82, type: 'image/jpeg' },
  logo: { maxSide: 512, quality: 0.92, type: 'image/png' },
  thumbnail: { maxSide: 240, quality: 0.7, type: 'image/jpeg' },
});

/** A picture's size shrunk to fit maxSide (never enlarged), whole pixels */
export function fitWithin(width, height, maxSide) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** A quarter turn more, as 0, 90, 180 or 270 */
export const turnRight = (degrees) => (((Number(degrees) || 0) + 90) % 360 + 360) % 360;

/** Can the browser draw this file? (only pictures, and not too large to open) */
export function imageFileProblem(file, { maxBytes = 40 * 1024 * 1024 } = {}) {
  if (!file) return 'Choose a photo.';
  if (!/^image\/(jpeg|png|webp|gif|bmp)$/i.test(file.type || '')) return 'Choose a photo (JPEG, PNG or WebP).';
  if (file.size > maxBytes) return 'That photo is too large to open.';
  return null;
}

/** Something drawable (a File/Blob, an <img>, a <video> frame, a canvas) as an ImageBitmap or canvas */
async function toDrawable(source) {
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return createImageBitmap(source, { imageOrientation: 'from-image' });
  }
  return source;
}

const sizeOf = (drawable) => ({
  width: drawable.videoWidth || drawable.naturalWidth || drawable.width,
  height: drawable.videoHeight || drawable.naturalHeight || drawable.height,
});

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The photo could not be saved.'))), type, quality);
  });
}

/**
 * Draw `source` turned by `rotation` degrees and shrunk to `kind`'s size.
 * Returns { blob, width, height }.
 */
export async function shrinkImage(source, { kind = 'scan', rotation = 0 } = {}) {
  const { maxSide, quality, type } = IMAGE_SIZES[kind] || IMAGE_SIZES.scan;
  const drawable = await toDrawable(source);
  const original = sizeOf(drawable);
  const sideways = rotation === 90 || rotation === 270;
  const turned = sideways ? { width: original.height, height: original.width } : original;
  const { width, height } = fitWithin(turned.width, turned.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  // White under a transparent PNG saved as JPEG
  if (type === 'image/jpeg') {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.translate(width / 2, height / 2);
  context.rotate((rotation * Math.PI) / 180);
  const drawWidth = sideways ? height : width;
  const drawHeight = sideways ? width : height;
  context.drawImage(drawable, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  drawable.close?.();
  return { blob: await canvasToBlob(canvas, type, quality), width, height };
}

/**
 * A picture ready to save: the picture itself (`kind`: scan, photo or logo)
 * and its preview. Returns { file, thumbnail } Blobs.
 */
export async function preparePicture(source, { kind = 'scan', rotation = 0 } = {}) {
  const file = await shrinkImage(source, { kind, rotation });
  const thumbnail = await shrinkImage(file.blob, { kind: 'thumbnail' });
  return { file: file.blob, thumbnail: thumbnail.blob, width: file.width, height: file.height };
}

/** A Blob as base64 text (no data: prefix) */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error || new Error('The photo could not be read.'));
    reader.readAsDataURL(blob);
  });
}

/** A Blob as a data: URL (a picture inside a printed receipt) */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('The picture could not be read.'));
    reader.readAsDataURL(blob);
  });
}

/** Why the camera can't be used, in words (getUserMedia's error names) */
export function cameraProblem(error) {
  if (!navigator.mediaDevices?.getUserMedia) return 'This PC has no camera access. Choose a file instead.';
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'The camera is blocked. In Windows Settings > Privacy & security > Camera, turn on "Let desktop apps access your camera", then try again.';
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'No camera was found on this PC. Choose a file instead.';
  if (error?.name === 'NotReadableError') return 'The camera is in use by another program. Close it, then try again.';
  // e.g. "Timeout starting video source": a virtual camera with no picture
  if (error?.name === 'AbortError') return 'That camera didn\'t start: it sent no picture.';
  return 'The camera could not be started. Choose a file instead.';
}
