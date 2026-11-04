import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useBarcodeScanner } from '../useBarcodeScanner';

// Type into `target` like a keyboard-wedge scanner (or a person, with a longer gap)
const type = (target, text, gapMs) => {
  for (const key of text) {
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(gapMs);
    });
  }
};

const pressEnter = (target) => {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
};

describe('useBarcodeScanner', () => {
  let input;
  let inputKeys;

  beforeEach(() => {
    vi.useFakeTimers();
    input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    // Stands in for the POS search box's own Enter handler
    inputKeys = vi.fn();
    input.addEventListener('keydown', (e) => inputKeys(e.key));
  });

  afterEach(() => {
    input.remove();
    vi.useRealTimers();
  });

  it('delivers a scan once and keeps its Enter away from the focused input', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan, maxDelay: 100 }));

    type(input, '6001234567890', 10);
    const enter = pressEnter(input);

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('6001234567890');
    expect(enter.defaultPrevented).toBe(true);
    expect(inputKeys).not.toHaveBeenCalledWith('Enter');

    // The no-Enter fallback timer must not deliver the same scan again
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it('always calls the latest onScan', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ onScan }) => useBarcodeScanner({ onScan }), {
      initialProps: { onScan: first },
    });
    rerender({ onScan: second });

    type(input, '6001', 10);
    pressEnter(input);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('6001');
  });

  it('leaves ordinary typing and its Enter to the focused input', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan, maxDelay: 100 }));

    type(input, 'para', 250);
    const enter = pressEnter(input);

    expect(onScan).not.toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(false);
    expect(inputKeys).toHaveBeenCalledWith('Enter');
  });

  it('delivers a scan without Enter after a pause', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan, maxDelay: 100 }));

    type(input, '6001234567890', 5);
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith('6001234567890');
  });

  it('listens only while enabled, including when enabled turns on after mount', () => {
    const onScan = vi.fn();
    const { result, rerender } = renderHook(
      ({ enabled }) => useBarcodeScanner({ onScan, enabled }),
      { initialProps: { enabled: false } }
    );

    expect(result.current.scannerEnabled).toBe(false);
    type(input, '6001', 10);
    pressEnter(input);
    expect(onScan).not.toHaveBeenCalled();

    // e.g. the licence check finishing after the POS mounted
    rerender({ enabled: true });
    expect(result.current.scannerEnabled).toBe(true);
    type(input, '6002', 10);
    pressEnter(input);
    expect(onScan).toHaveBeenCalledWith('6002');
  });

  it('can be switched off by the user', () => {
    const onScan = vi.fn();
    const { result } = renderHook(() => useBarcodeScanner({ onScan }));

    act(() => {
      result.current.toggleScanner();
    });
    expect(result.current.scannerEnabled).toBe(false);
    type(input, '6001', 10);
    pressEnter(input);
    expect(onScan).not.toHaveBeenCalled();
  });

  it('ignores keys typed with Ctrl (paste is not a scan)', () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan }));

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
    });
    type(input, '60', 10);
    pressEnter(input);
    expect(onScan).not.toHaveBeenCalled();
  });
});
