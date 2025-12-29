import { useCallback } from 'react';
import toast from 'react-hot-toast';

/**
 * Hook for handling errors consistently across the app
 * Provides utilities for logging, reporting, and showing user-friendly error messages
 */
export function useErrorHandler() {
  /**
   * Handle and log an error
   * @param {Error} error - The error object
   * @param {Object} options - Configuration options
   * @param {string} options.context - Context where error occurred (e.g., 'POS', 'Inventory')
   * @param {string} options.userMessage - User-friendly message to show
   * @param {boolean} options.showToast - Whether to show toast notification (default: true)
   * @param {boolean} options.logToSentry - Whether to log to Sentry (default: true)
   * @param {Object} options.metadata - Additional metadata to log
   */
  const handleError = useCallback((error, options = {}) => {
    const {
      context = 'Unknown',
      userMessage,
      showToast = true,
      logToSentry = true,
      metadata = {},
    } = options;

    // Log to console
    console.error(`Error in ${context}:`, error);
    if (Object.keys(metadata).length > 0) {
      console.error('Metadata:', metadata);
    }

    // Log to Sentry if available and enabled
    if (logToSentry && window.Sentry) {
      window.Sentry.captureException(error, {
        tags: {
          context,
        },
        extra: metadata,
      });
    }

    // Show user-friendly toast notification
    if (showToast) {
      const message = userMessage || error.message || 'An unexpected error occurred';
      toast.error(message, {
        duration: 4000,
      });
    }
  }, []);

  /**
   * Wrap an async function with error handling
   * @param {Function} fn - Async function to wrap
   * @param {Object} options - Error handling options
   * @returns {Function} Wrapped function
   */
  const withErrorHandler = useCallback((fn, options = {}) => {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        handleError(error, options);
        throw error; // Re-throw to allow calling code to handle if needed
      }
    };
  }, [handleError]);

  /**
   * Try-catch wrapper with automatic error handling
   * @param {Function} fn - Function to execute
   * @param {Object} options - Error handling options
   * @returns {Promise} Result of function or null on error
   */
  const tryWithErrorHandler = useCallback(async (fn, options = {}) => {
    try {
      return await fn();
    } catch (error) {
      handleError(error, options);
      return null;
    }
  }, [handleError]);

  /**
   * Log a warning (non-fatal issue)
   * @param {string} message - Warning message
   * @param {Object} metadata - Additional context
   */
  const logWarning = useCallback((message, metadata = {}) => {
    console.warn(message, metadata);

    if (window.Sentry) {
      window.Sentry.captureMessage(message, {
        level: 'warning',
        extra: metadata,
      });
    }
  }, []);

  /**
   * Log an info message
   * @param {string} message - Info message
   * @param {Object} metadata - Additional context
   */
  const logInfo = useCallback((message, metadata = {}) => {
    console.info(message, metadata);

    if (window.Sentry) {
      window.Sentry.captureMessage(message, {
        level: 'info',
        extra: metadata,
      });
    }
  }, []);

  return {
    handleError,
    withErrorHandler,
    tryWithErrorHandler,
    logWarning,
    logInfo,
  };
}

/**
 * Example Usage:
 *
 * const { handleError, withErrorHandler, tryWithErrorHandler } = useErrorHandler();
 *
 * // Option 1: Manual error handling
 * try {
 *   await riskyOperation();
 * } catch (error) {
 *   handleError(error, {
 *     context: 'POS Checkout',
 *     userMessage: 'Failed to process payment',
 *     metadata: { cartItems: cart.length }
 *   });
 * }
 *
 * // Option 2: Wrap function
 * const safeCheckout = withErrorHandler(processCheckout, {
 *   context: 'POS Checkout',
 *   userMessage: 'Failed to process payment'
 * });
 * await safeCheckout(cart);
 *
 * // Option 3: Try-catch with auto-handling
 * const result = await tryWithErrorHandler(
 *   () => processCheckout(cart),
 *   { context: 'POS Checkout' }
 * );
 */
