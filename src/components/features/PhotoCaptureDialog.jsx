import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, FileImage, Loader2, RotateCw, X } from 'lucide-react';
import { Button, Alert } from '@/components/common';
import { cameraProblem, imageFileProblem, preparePicture, turnRight } from '@/utils/images';

// The camera chosen last on this PC (a PC can have several, some of them
// virtual cameras that never send a picture)
const CAMERA_KEY = 'adurofie.cameraId';
const savedCamera = () => {
  try {
    return localStorage.getItem(CAMERA_KEY) || '';
  } catch {
    return '';
  }
};
const saveCamera = (id) => {
  try {
    if (id) localStorage.setItem(CAMERA_KEY, id);
  } catch {
    // remembered next time, or not
  }
};

/**
 * Take a photo of a document (a prescription page) or choose one, turn it the
 * right way up, and hand back the picture ready to save (1.5.0, attachments;
 * owner's decision: a file or the PC's webcam). Shown above everything
 * (a portal), so it works from inside another dialog.
 *
 * onCapture({ file, thumbnail }, { fileName }) may be async; the dialog stays
 * open (busy) until it settles. kind: scan | photo | logo (utils/images.js).
 */
export function PhotoCaptureDialog({ isOpen, title = 'Add a Photo', kind = 'scan', onClose, onCapture }) {
  const [mode, setMode] = useState('choose');
  const [source, setSource] = useState(null); // { blob, url, fileName }
  const [rotation, setRotation] = useState(0);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  // The PC's cameras ({ deviceId, label }), the one in use, and while it starts
  const [cameras, setCameras] = useState([]);
  const [cameraId, setCameraId] = useState('');
  const [starting, setStarting] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileRef = useRef(null);
  const attempt = useRef(0);

  const stopCamera = () => {
    attempt.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  const reset = () => {
    stopCamera();
    if (source?.url) URL.revokeObjectURL(source.url);
    setSource(null);
    setRotation(0);
    setProblem('');
    setStarting(false);
    setMode('choose');
  };

  useEffect(() => {
    if (!isOpen) reset();
    return stopCamera;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when the dialog closes
  }, [isOpen]);

  if (!isOpen) return null;

  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const takeBlob = (blob, fileName) => {
    stopCamera();
    if (source?.url) URL.revokeObjectURL(source.url);
    setSource({ blob, url: URL.createObjectURL(blob), fileName });
    setRotation(0);
    setProblem('');
    setMode('preview');
  };

  const chooseFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const fileProblem = imageFileProblem(file);
    if (fileProblem) {
      setProblem(fileProblem);
      return;
    }
    takeBlob(file, file.name);
  };

  // Start a camera: the one asked for, else the one used last, else the PC's
  // default. A camera that doesn't start (Chromium gives up after about 10 s)
  // leaves the list to pick another.
  const startCamera = async (wantedId = null) => {
    stopCamera();
    const mine = attempt.current;
    setProblem('');
    setMode('camera');
    setStarting(true);
    let list = cameras;
    try {
      list = ((await navigator.mediaDevices?.enumerateDevices?.()) || [])
        .filter((device) => device.kind === 'videoinput')
        .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Camera ${index + 1}` }));
      setCameras(list);
    } catch {
      // the list stays as it was
    }
    const id = wantedId ?? (list.some((camera) => camera.deviceId === savedCamera()) ? savedCamera() : '');
    setCameraId(id);
    try {
      const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id }, ...size } : size, audio: false });
      if (attempt.current !== mine) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const usedId = stream.getVideoTracks()[0]?.getSettings?.().deviceId || id;
      setCameraId(usedId);
      saveCamera(usedId);
      setStarting(false);
      // The <video> is rendered by now
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });
    } catch (error) {
      if (attempt.current !== mine) return;
      setStarting(false);
      setProblem(`${cameraProblem(error)}${list.length > 1 ? ' This PC has other cameras: choose another one above.' : ''}`);
    }
  };

  const takePhoto = () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob((blob) => blob && takeBlob(blob, null), 'image/jpeg', 0.95);
  };

  const savePhoto = async () => {
    setBusy(true);
    setProblem('');
    try {
      const picture = await preparePicture(source.blob, { kind, rotation });
      await onCapture(picture, { fileName: source.fileName });
      reset();
    } catch (error) {
      setProblem(error.message || 'The photo could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/75 p-4" role="dialog" aria-label={title} data-testid="photo-capture">
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-800 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 px-6 py-4">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <button type="button" onClick={close} title="Close" className="text-slate-400 hover:text-slate-600">
            <X className="w-6 h-6" />
          </button>
        </div>
        <div className="space-y-4 px-6 py-4">
          {problem && <Alert type="warning" message={problem} />}

          {mode === 'choose' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 p-6 hover:border-blue-500"
              >
                <FileImage className="w-8 h-8 text-blue-600" />
                <span className="font-medium text-slate-900 dark:text-white">Choose a File</span>
                <span className="text-xs text-slate-500">A scan, or a phone photo saved on this PC</span>
              </button>
              <button
                type="button"
                onClick={() => startCamera()}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 p-6 hover:border-blue-500"
              >
                <Camera className="w-8 h-8 text-blue-600" />
                <span className="font-medium text-slate-900 dark:text-white">Use the Camera</span>
                <span className="text-xs text-slate-500">Hold the page flat, in good light</span>
              </button>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={chooseFile} data-testid="photo-file-input" />
            </div>
          )}

          {mode === 'camera' && (
            <div className="space-y-3">
              {cameras.length > 1 && (
                <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                  Camera
                  <select
                    aria-label="Camera"
                    value={cameraId}
                    onChange={(e) => startCamera(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-700 px-2 py-1.5"
                  >
                    {!cameraId && <option value="">This PC&apos;s default camera</option>}
                    {cameras.map((camera) => (
                      <option key={camera.deviceId} value={camera.deviceId}>{camera.label}</option>
                    ))}
                  </select>
                </label>
              )}
              {starting && (
                <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                  <Loader2 className="w-4 h-4 animate-spin" /> Starting the camera…
                </p>
              )}
              <video ref={videoRef} className={`w-full max-h-[55vh] rounded-lg bg-black object-contain ${starting || problem ? 'hidden' : ''}`} playsInline muted />
              <div className="flex justify-end gap-3">
                <Button variant="ghost" onClick={reset}>Back</Button>
                <Button variant="primary" icon={Camera} onClick={takePhoto} disabled={starting || Boolean(problem)}>Take Photo</Button>
              </div>
            </div>
          )}

          {mode === 'preview' && source && (
            <div className="space-y-3">
              <div className="flex h-[50vh] items-center justify-center overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-900">
                <img
                  src={source.url}
                  alt="The photo to save"
                  className="max-h-full max-w-full object-contain"
                  style={{ transform: `rotate(${rotation}deg)`, transition: 'transform 150ms' }}
                />
              </div>
              <p className="text-xs text-slate-500">Turn it until it reads the right way up. It is saved smaller, for backups.</p>
              <div className="flex flex-wrap justify-end gap-3">
                <Button variant="ghost" onClick={reset} disabled={busy}>Choose Another</Button>
                <Button variant="secondary" icon={RotateCw} onClick={() => setRotation(turnRight(rotation))} disabled={busy}>
                  Turn
                </Button>
                <Button variant="primary" icon={busy ? Loader2 : undefined} onClick={savePhoto} disabled={busy}>
                  {busy ? 'Saving…' : 'Use This Photo'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
