/**
 * Frontend Structured Logger
 *
 * Provides consistent logging across the frontend application.
 * In development, logs to console with colors.
 * In production, can be configured to send logs to a backend or external service.
 */

const LOG_LEVELS = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  fatal: 4,
};

const LOG_COLORS = {
  debug: '#6B7280',
  info: '#3B82F6',
  warn: '#F59E0B',
  error: '#EF4444',
  fatal: '#7C3AED',
};

const isDevelopment = import.meta.env.DEV;
const currentLevel = LOG_LEVELS[import.meta.env.VITE_LOG_LEVEL || (isDevelopment ? 'debug' : 'warn')];

function formatTime() {
  return new Date().toISOString();
}

function shouldLog(level) {
  return LOG_LEVELS[level] >= currentLevel;
}

function formatMessage(level, module, message, data) {
  const timestamp = formatTime();
  return {
    timestamp,
    level,
    module,
    message,
    ...(data && Object.keys(data).length > 0 ? { data } : {}),
  };
}

function logToConsole(level, module, message, data) {
  if (!shouldLog(level)) return;

  const logEntry = formatMessage(level, module, message, data);

  if (isDevelopment) {
    const color = LOG_COLORS[level];
    const prefix = `%c[${logEntry.timestamp}] [${level.toUpperCase()}] [${module}]`;

    if (data && Object.keys(data).length > 0) {
      // Check if data contains an error object
      if (data.err || data.error) {
        const errorObj = data.err || data.error;
        const { err: _err, error: _error, ...restData } = data;
        console[level === 'fatal' ? 'error' : level](
          prefix,
          `color: ${color}; font-weight: bold`,
          message,
          Object.keys(restData).length > 0 ? restData : ''
        );
        console[level === 'fatal' ? 'error' : level](errorObj);
      } else {
        console[level === 'fatal' ? 'error' : level](
          prefix,
          `color: ${color}; font-weight: bold`,
          message,
          data
        );
      }
    } else {
      console[level === 'fatal' ? 'error' : level](
        prefix,
        `color: ${color}; font-weight: bold`,
        message
      );
    }
  } else {
    // In production, use structured JSON logging
    const consoleMethod = level === 'fatal' ? 'error' : level;
    console[consoleMethod](JSON.stringify(logEntry));
  }

  return logEntry;
}

/**
 * Create a logger instance for a specific module
 */
export function createLogger(module) {
  return {
    debug: (dataOrMessage, message) => {
      if (typeof dataOrMessage === 'string') {
        return logToConsole('debug', module, dataOrMessage, undefined);
      }
      return logToConsole('debug', module, message, dataOrMessage);
    },
    info: (dataOrMessage, message) => {
      if (typeof dataOrMessage === 'string') {
        return logToConsole('info', module, dataOrMessage, undefined);
      }
      return logToConsole('info', module, message, dataOrMessage);
    },
    warn: (dataOrMessage, message) => {
      if (typeof dataOrMessage === 'string') {
        return logToConsole('warn', module, dataOrMessage, undefined);
      }
      return logToConsole('warn', module, message, dataOrMessage);
    },
    error: (dataOrMessage, message) => {
      if (typeof dataOrMessage === 'string') {
        return logToConsole('error', module, dataOrMessage, undefined);
      }
      return logToConsole('error', module, message, dataOrMessage);
    },
    fatal: (dataOrMessage, message) => {
      if (typeof dataOrMessage === 'string') {
        return logToConsole('fatal', module, dataOrMessage, undefined);
      }
      return logToConsole('fatal', module, message, dataOrMessage);
    },
    child: (bindings) => {
      const childModule = bindings.module ? `${module}:${bindings.module}` : module;
      return createLogger(childModule);
    },
  };
}

// Default logger instance
const logger = createLogger('app');

export default logger;
