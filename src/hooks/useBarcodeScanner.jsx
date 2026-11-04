import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';

/**
 * Custom hook for barcode scanner integration
 *
 * USB barcode scanners work like keyboards - they type out characters very fast
 * (typically 10-100ms per character) and usually end with Enter key.
 * This hook detects that rapid-typing pattern to distinguish scanner input
 * from manual keyboard typing.
 *
 * Each scan is delivered once: the Enter that ends a scan is handled in the capture
 * phase and stopped, so it doesn't also reach the focused input's own Enter handler
 * or submit a form. An Enter after ordinary typing is left alone.
 *
 * @param {Object} options
 * @param {Function} options.onScan - Callback when a barcode is scanned (the latest one is always used)
 * @param {number} options.minLength - Minimum barcode length (default: 3)
 * @param {number} options.maxDelay - Max delay between characters in ms (default: 100)
 * @param {boolean} options.enabled - Whether scanning is allowed; the scanner listens while this is true and the user hasn't switched it off (default: true)
 * @param {Array} options.excludeInputs - Input types to exclude (default: ['password'])
 * @param {boolean} options.preventDefault - Stop the Enter that ends a scan (default: true)
 */
export const useBarcodeScanner = ({
  onScan,
  minLength = 3,
  maxDelay = 100, // Increased from 50ms for better scanner compatibility
  enabled = true,
  excludeInputs = ['password'],
  preventDefault = true,
} = {}) => {
  const [isScanning, setIsScanning] = useState(false);
  // The user's on/off switch; the scanner only listens while `enabled` is also true
  const [scannerOn, setScannerOn] = useState(true);
  const [lastScannedCode, setLastScannedCode] = useState(null);
  const bufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);
  const timeoutRef = useRef(null);
  const scanStartTimeRef = useRef(0);

  // Latest callback and options. The key listener reads them from here, so it never
  // calls an onScan that closed over old state (e.g. an old copy of the POS cart).
  const latestRef = useRef({ onScan, minLength, maxDelay, excludeInputs, preventDefault });
  useLayoutEffect(() => {
    latestRef.current = { onScan, minLength, maxDelay, excludeInputs, preventDefault };
  });

  const scannerEnabled = enabled && scannerOn;

  // Clear the buffer
  const clearBuffer = useCallback(() => {
    bufferRef.current = '';
    scanStartTimeRef.current = 0;
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    setIsScanning(false);
  }, []);

  // Empty the buffer and return its code if it was typed at scanner speed, else null
  const takeScannedCode = useCallback(() => {
    const { minLength: min, maxDelay: delay } = latestRef.current;
    const barcode = bufferRef.current.trim();
    const totalTime = Date.now() - scanStartTimeRef.current;
    clearBuffer();
    if (barcode.length < min) return null;
    return totalTime / barcode.length <= delay ? barcode : null;
  }, [clearBuffer]);

  const emitScan = useCallback((barcode) => {
    setLastScannedCode(barcode);
    latestRef.current.onScan?.(barcode);
  }, []);

  // Set up the key listener while the scanner is on
  useEffect(() => {
    if (!scannerEnabled) return undefined;

    const handleKeyDown = (event) => {
      const { maxDelay: delay, excludeInputs: excluded, preventDefault: stopEnter } = latestRef.current;

      // Check if focus is on an excluded input type
      const activeElement = document.activeElement;
      const tagName = activeElement?.tagName?.toLowerCase();
      const inputType = activeElement?.type?.toLowerCase();
      if (tagName === 'input' && excluded.includes(inputType)) {
        return;
      }

      // Enter ends a scan; after ordinary typing it belongs to the focused control
      if (event.key === 'Enter') {
        const barcode = takeScannedCode();
        if (!barcode) return;
        if (stopEnter) {
          event.preventDefault();
          event.stopPropagation();
        }
        emitScan(barcode);
        return;
      }

      // If Tab or Escape key, clear buffer and don't process
      if (event.key === 'Tab' || event.key === 'Escape') {
        clearBuffer();
        return;
      }

      // Only printable characters typed without modifiers (Ctrl+V is not scanner input)
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      // Check timing - if too slow, it's manual typing, start fresh
      const currentTime = Date.now();
      if (bufferRef.current.length > 0 && currentTime - lastKeyTimeRef.current > delay) {
        clearBuffer();
      }

      // Track scan start time from first character
      if (bufferRef.current.length === 0) {
        scanStartTimeRef.current = currentTime;
      }

      bufferRef.current += event.key;
      lastKeyTimeRef.current = currentTime;
      setIsScanning(true);

      // Some scanners don't send Enter at the end, so we process after a pause
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = setTimeout(() => {
        timeoutRef.current = null;
        const barcode = takeScannedCode();
        if (barcode) emitScan(barcode);
      }, delay * 4);
    };

    // Capture phase, so a scan's Enter is seen (and stopped) before React handlers run
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      clearBuffer();
    };
  }, [scannerEnabled, takeScannedCode, emitScan, clearBuffer]);

  // Toggle scanner
  const toggleScanner = useCallback(() => {
    setScannerOn(prev => !prev);
    clearBuffer();
  }, [clearBuffer]);

  // Enable scanner
  const enableScanner = useCallback(() => {
    setScannerOn(true);
    clearBuffer();
  }, [clearBuffer]);

  // Disable scanner
  const disableScanner = useCallback(() => {
    setScannerOn(false);
    clearBuffer();
  }, [clearBuffer]);

  // Manual scan input (for testing or manual barcode entry)
  const manualScan = useCallback((barcode) => {
    if (barcode && barcode.length >= latestRef.current.minLength) {
      emitScan(barcode);
    }
  }, [emitScan]);

  return {
    isScanning,
    scannerEnabled,
    lastScannedCode,
    toggleScanner,
    enableScanner,
    disableScanner,
    manualScan,
    clearBuffer,
  };
};

export default useBarcodeScanner;
