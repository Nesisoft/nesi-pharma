import { useState, useEffect, useCallback, useRef } from 'react';

/**
 * Custom hook for barcode scanner integration
 * Barcode scanners work like keyboards - they type very fast (usually <50ms per character)
 * and end with Enter key. This hook detects that pattern.
 *
 * @param {Object} options
 * @param {Function} options.onScan - Callback when a barcode is scanned
 * @param {number} options.minLength - Minimum barcode length (default: 3)
 * @param {number} options.maxDelay - Max delay between characters in ms (default: 50)
 * @param {boolean} options.enabled - Whether scanning is enabled (default: true)
 * @param {Array} options.excludeInputs - Input types to exclude (default: ['password'])
 */
export const useBarcodeScanner = ({
  onScan,
  minLength = 3,
  maxDelay = 50,
  enabled = true,
  excludeInputs = ['password'],
} = {}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [scannerEnabled, setScannerEnabled] = useState(enabled);
  const bufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);
  const timeoutRef = useRef(null);

  // Clear the buffer
  const clearBuffer = useCallback(() => {
    bufferRef.current = '';
    setIsScanning(false);
  }, []);

  // Process the scanned barcode
  const processBarcode = useCallback(() => {
    const barcode = bufferRef.current.trim();

    if (barcode.length >= minLength && onScan) {
      onScan(barcode);
    }

    clearBuffer();
  }, [minLength, onScan, clearBuffer]);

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
        event.preventDefault();
        processBarcode();
      }
      return;
    }

    // If Tab key, clear buffer and don't process
    if (event.key === 'Tab') {
      clearBuffer();
      return;
    }

    // Only accept printable characters
    if (event.key.length !== 1) {
      return;
    }

    // Check timing - if too slow, it's manual typing
    if (timeDiff > maxDelay && bufferRef.current.length > 0) {
      // Too slow, clear buffer and start fresh
      clearBuffer();
    }

    // Add character to buffer
    bufferRef.current += event.key;
    lastKeyTimeRef.current = currentTime;
    setIsScanning(true);

    // Clear any existing timeout
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    // Set timeout to clear buffer if no more input
    timeoutRef.current = setTimeout(() => {
      if (bufferRef.current.length >= minLength) {
        processBarcode();
      } else {
        clearBuffer();
      }
    }, maxDelay * 3);

  }, [scannerEnabled, excludeInputs, maxDelay, minLength, processBarcode, clearBuffer]);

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
    toggleScanner,
    enableScanner,
    disableScanner,
    manualScan,
    clearBuffer,
  };
};

export default useBarcodeScanner;
