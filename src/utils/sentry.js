import * as Sentry from '@sentry/react';

/**
 * Initialize Sentry error tracking
 * Call this function early in your app's lifecycle
 */
export function initSentry() {
  // Only initialize if DSN is provided
  const dsn = import.meta.env.VITE_SENTRY_DSN;

  if (!dsn) {
    console.warn('Sentry DSN not configured. Error tracking is disabled.');
    console.info('To enable Sentry, set VITE_SENTRY_DSN in your .env file');
    return;
  }

  try {
    Sentry.init({
      dsn,

      // Set environment based on build mode
      environment: import.meta.env.MODE,

      // Performance Monitoring
      integrations: [
        Sentry.browserTracingIntegration(),
        Sentry.replayIntegration({
          // Capture 10% of sessions for replay
          sessionSampleRate: 0.1,
          // Capture 100% of sessions with errors for replay
          errorSampleRate: 1.0,
        }),
      ],

      // Performance Monitoring sample rate
      // Capture 100% of transactions in production for performance monitoring
      // Adjust this value in production to reduce overhead
      tracesSampleRate: import.meta.env.MODE === 'production' ? 0.1 : 1.0,

      // Capture console errors
      beforeSend(event, hint) {
        // Filter out development errors if needed
        if (import.meta.env.MODE === 'development') {
          console.log('Sentry Event (dev mode):', event);
        }

        // Don't send events for certain error types if needed
        const error = hint.originalException;
        if (error && error.message) {
          // Example: Filter out network errors that are expected
          if (error.message.includes('NetworkError')) {
            return null; // Don't send to Sentry
          }
        }

        return event;
      },

      // Release tracking (optional - useful for correlating errors with deployments)
      // release: import.meta.env.VITE_APP_VERSION,

      // Ignore certain errors (optional)
      ignoreErrors: [
        // Browser extensions
        'top.GLOBALS',
        // Random plugins/extensions
        'originalCreateNotification',
        'canvas.contentDocument',
        'MyApp_RemoveAllHighlights',
        // Facebook
        'fb_xd_fragment',
        // Network errors that are expected in offline mode
        'Failed to fetch',
        'NetworkError when attempting to fetch resource',
      ],

      // Deny URLs (optional - ignore errors from third-party scripts)
      denyUrls: [
        // Chrome extensions
        /extensions\//i,
        /^chrome:\/\//i,
        /^chrome-extension:\/\//i,
      ],
    });

    // Make Sentry available globally for error boundaries
    window.Sentry = Sentry;

    console.log('✅ Sentry error tracking initialized');
  } catch (error) {
    console.error('Failed to initialize Sentry:', error);
  }
}

/**
 * Manually capture an exception
 * @param {Error} error - The error to capture
 * @param {Object} context - Additional context
 */
export function captureException(error, context = {}) {
  if (window.Sentry) {
    window.Sentry.captureException(error, context);
  } else {
    console.error('Sentry not initialized. Error:', error, 'Context:', context);
  }
}

/**
 * Set user context for error tracking
 * @param {Object} user - User information
 */
export function setUser(user) {
  if (window.Sentry) {
    window.Sentry.setUser(user ? {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    } : null);
  }
}

/**
 * Add breadcrumb for better error context
 * @param {Object} breadcrumb - Breadcrumb information
 */
export function addBreadcrumb(breadcrumb) {
  if (window.Sentry) {
    window.Sentry.addBreadcrumb(breadcrumb);
  }
}

/**
 * Set custom tag for filtering errors
 * @param {string} key - Tag key
 * @param {string} value - Tag value
 */
export function setTag(key, value) {
  if (window.Sentry) {
    window.Sentry.setTag(key, value);
  }
}
