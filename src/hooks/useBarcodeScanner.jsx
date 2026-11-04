import { useState, useEffect, useCallback, useRef } from 'react';

/**
 * Custom hook for barcode scanner integration
 *
 * USB barcode scanners work like keyboards - they type out characters very fast
 * (typically 10-100ms per character) and usually end with Enter key.
 * This hook detects that rapid-typing pattern to distinguish scanner input
 * from manual keyboard typing.
 *
 * @param {Object} options
 * @param {Function} options.onScan - Callback when a barcode is scanned
 * @param {number} options.minLength - Minimum barcode length (default: 3)
 * @param {number} options.maxDelay - Max delay between characters in ms (default: 100)
 * @param {boolean} options.enabled - Whether scanning is enabled (default: true)
 * @param {Array} options.excludeInputs - Input types to exclude (default: ['password'])
 * @param {boolean} options.preventDefault - Prevent default on scanned input (default: true)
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
  const [scannerEnabled, setScannerEnabled] = useState(enabled);
  const [lastScannedCode, setLastScannedCode] = useState(null);
  const bufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);
  const timeoutRef = useRef(null);
  const scanStartTimeRef = useRef(0);

  // Clear the buffer
  const clearBuffer = useCallback(() => {
    bufferRef.current = '';
    setIsScanning(false);
    scanStartTimeRef.current = 0;
  }, []);

  // Check if the scan timing indicates a scanner (fast input)
  const isScannerSpeed = useCallback((totalTime, charCount) => {
    if (charCount < 2) return true; // Single char, can't determine
    const avgTime = totalTime / charCount;
    return avgTime <= maxDelay;
  }, [maxDelay]);

  // Process the scanned barcode
  const processBarcode = useCallback((verifySpeed = true) => {
    const barcode = bufferRef.current.trim();

    if (barcode.length >= minLength) {
      // Optionally verify this was scanner speed (not manual typing)
      if (verifySpeed && scanStartTimeRef.current > 0) {
        const totalTime = Date.now() - scanStartTimeRef.current;
        if (!isScannerSpeed(totalTime, barcode.length)) {
          clearBuffer();
          return;
        }
      }

      setLastScannedCode(barcode);
      if (onScan) {
        onScan(barcode);
      }
    }

    clearBuffer();
  }, [minLength, onScan, clearBuffer, isScannerSpeed]);

  // Handle keyboard events
  const handleKeyDown = useCallback((event) => {
    if (!scannerEnabled) return;

    // Check if focus is on an excluded input type
    const activeElement = document.activeElement;
    const tagName = activeElement?.tagName?.toLowerCase();
    const inputType = activeElement?.type?.toLowerCase();

    if (tagName === 'input' && excludeInputs.includes(inputType)) {
      return;
    }

    const currentTime = Date.now();
    const timeDiff = currentTime - lastKeyTimeRef.current;

    // If Enter key, process the buffer
    if (event.key === 'Enter') {
      if (bufferRef.current.length >= minLength) {
        if (preventDefault) {
          event.preventDefault();
          event.stopPropagation();
        }
        processBarcode(true);
      }
      return;
    }

    // If Tab or Escape key, clear buffer and don't process
    if (event.key === 'Tab' || event.key === 'Escape') {
      clearBuffer();
      return;
    }

    // Only accept printable characters (single character keys)
    if (event.key.length !== 1) {
      return;
    }

    // Check timing - if too slow, it's manual typing, start fresh
    if (timeDiff > maxDelay && bufferRef.current.length > 0) {
      clearBuffer();
    }

    // Track scan start time from first character
    if (bufferRef.current.length === 0) {
      scanStartTimeRef.current = currentTime;
    }

    // Add character to buffer
    bufferRef.current += event.key;
    lastKeyTimeRef.current = currentTime;
    setIsScanning(true);

    // Clear any existing timeout
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    // Set timeout to process or clear buffer
    // Some scanners don't send Enter at the end, so we process after a pause
    timeoutRef.current = setTimeout(() => {
      if (bufferRef.current.length >= minLength) {
        processBarcode(true);
      } else {
        clearBuffer();
      }
    }, maxDelay * 4); // Wait 4x maxDelay for scanner pause before Enter

  }, [scannerEnabled, excludeInputs, maxDelay, minLength, processBarcode, clearBuffer, preventDefault]);

  // Set up event listeners
  useEffect(() => {
    if (scannerEnabled) {
      window.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [scannerEnabled, handleKeyDown]);

  // Toggle scanner
  const toggleScanner = useCallback(() => {
    setScannerEnabled(prev => !prev);
    clearBuffer();
  }, [clearBuffer]);

  // Enable scanner
  const enableScanner = useCallback(() => {
    setScannerEnabled(true);
    clearBuffer();
  }, [clearBuffer]);

  // Disable scanner
  const disableScanner = useCallback(() => {
    setScannerEnabled(false);
    clearBuffer();
  }, [clearBuffer]);

  // Manual scan input (for testing or manual barcode entry)
  const manualScan = useCallback((barcode) => {
    if (barcode && barcode.length >= minLength && onScan) {
      onScan(barcode);
    }
  }, [minLength, onScan]);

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
