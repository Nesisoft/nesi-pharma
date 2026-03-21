import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useErrorHandler } from '../useErrorHandler';
import toast from 'react-hot-toast';

// Mock react-hot-toast
vi.mock('react-hot-toast', () => ({
  default: {
    error: vi.fn(),
  },
}));

describe('useErrorHandler Hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  describe('handleError', () => {
    it('logs error to console', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Test error');

      act(() => {
        result.current.handleError(error, { context: 'TestContext' });
      });

      expect(console.error).toHaveBeenCalledWith('Error in TestContext:', error);
    });

    it('shows toast notification by default', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Test error');

      act(() => {
        result.current.handleError(error);
      });

      expect(toast.error).toHaveBeenCalledWith('Test error', { duration: 4000 });
    });

    it('uses custom user message when provided', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Technical error');

      act(() => {
        result.current.handleError(error, { userMessage: 'Something went wrong' });
      });

      expect(toast.error).toHaveBeenCalledWith('Something went wrong', { duration: 4000 });
    });

    it('does not show toast when showToast is false', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Test error');

      act(() => {
        result.current.handleError(error, { showToast: false });
      });

      expect(toast.error).not.toHaveBeenCalled();
    });

    it('logs metadata when provided', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Test error');
      const metadata = { userId: 1, action: 'save' };

      act(() => {
        result.current.handleError(error, { metadata });
      });

      expect(console.error).toHaveBeenCalledWith('Metadata:', metadata);
    });

    it('uses Unknown as default context', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Test error');

      act(() => {
        result.current.handleError(error);
      });

      expect(console.error).toHaveBeenCalledWith('Error in Unknown:', error);
    });

    it('shows fallback message when error has no message', () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error();

      act(() => {
        result.current.handleError(error);
      });

      expect(toast.error).toHaveBeenCalledWith('An unexpected error occurred', { duration: 4000 });
    });
  });

  describe('withErrorHandler', () => {
    it('wraps async function and handles errors', async () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Async error');
      const failingFn = vi.fn().mockRejectedValue(error);

      const wrappedFn = result.current.withErrorHandler(failingFn, {
        context: 'AsyncOperation',
        userMessage: 'Operation failed',
      });

      await expect(wrappedFn()).rejects.toThrow('Async error');
      expect(toast.error).toHaveBeenCalledWith('Operation failed', { duration: 4000 });
    });

    it('returns result on success', async () => {
      const { result } = renderHook(() => useErrorHandler());
      const successFn = vi.fn().mockResolvedValue('success');

      const wrappedFn = result.current.withErrorHandler(successFn);

      const fnResult = await wrappedFn('arg1', 'arg2');

      expect(fnResult).toBe('success');
      expect(successFn).toHaveBeenCalledWith('arg1', 'arg2');
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('tryWithErrorHandler', () => {
    it('executes function and returns result', async () => {
      const { result } = renderHook(() => useErrorHandler());
      const successFn = vi.fn().mockResolvedValue('data');

      let fnResult;
      await act(async () => {
        fnResult = await result.current.tryWithErrorHandler(successFn);
      });

      expect(fnResult).toBe('data');
    });

    it('returns null on error and handles it', async () => {
      const { result } = renderHook(() => useErrorHandler());
      const error = new Error('Failed');
      const failingFn = vi.fn().mockRejectedValue(error);

      let fnResult;
      await act(async () => {
        fnResult = await result.current.tryWithErrorHandler(failingFn, {
          context: 'TryOperation',
        });
      });

      expect(fnResult).toBeNull();
      expect(toast.error).toHaveBeenCalled();
    });
  });

  describe('logWarning', () => {
    it('logs warning message', () => {
      const { result } = renderHook(() => useErrorHandler());

      act(() => {
        result.current.logWarning('Warning message', { detail: 'info' });
      });

      expect(console.warn).toHaveBeenCalledWith('Warning message', { detail: 'info' });
    });
  });

  describe('logInfo', () => {
    it('logs info message', () => {
      const { result } = renderHook(() => useErrorHandler());

      act(() => {
        result.current.logInfo('Info message', { data: 123 });
      });

      expect(console.info).toHaveBeenCalledWith('Info message', { data: 123 });
    });
  });
});
