import pino from 'pino';

const isDevelopment = process.env.NODE_ENV !== 'production';

// Configure base logger options
const options = {
  level: process.env.LOG_LEVEL || (isDevelopment ? 'debug' : 'info'),
  formatters: {
    level: (label) => ({ level: label }),
    bindings: (bindings) => ({
      pid: bindings.pid,
      hostname: bindings.hostname,
    }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  base: {
    service: 'adurofie-pms-backend',
    version: process.env.npm_package_version || '1.0.0',
  },
};

// Use pino-pretty for development
const transport = isDevelopment
  ? {
      target: 'pino-pretty',
      options: {
        // No ANSI colour codes when output is piped (the desktop app writes it to backend.log)
        colorize: Boolean(process.stdout.isTTY),
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname,service,version',
      },
    }
  : undefined;

const logger = pino({
  ...options,
  transport,
});

// Create child logger for specific modules
export function createLogger(module) {
  return logger.child({ module });
}

// Request logger middleware for Express
export function requestLogger(req, res, next) {
  const startTime = Date.now();
  const requestId = req.headers['x-request-id'] || crypto.randomUUID();

  req.log = logger.child({ requestId });
  req.requestId = requestId;

  res.on('finish', () => {
    const duration = Date.now() - startTime;
    const logData = {
      method: req.method,
      url: req.originalUrl,
      statusCode: res.statusCode,
      duration,
      userAgent: req.headers['user-agent'],
      ip: req.ip || req.connection.remoteAddress,
    };

    if (req.user) {
      logData.userId = req.user.id;
      logData.userEmail = req.user.email;
    }

    if (res.statusCode >= 500) {
      req.log.error(logData, 'Request completed with server error');
    } else if (res.statusCode >= 400) {
      req.log.warn(logData, 'Request completed with client error');
    } else {
      req.log.info(logData, 'Request completed');
    }
  });

  next();
}

/**
 * Write out what has been logged, for a process about to be killed. In
 * development (always, in the desktop app) the log goes through pino-pretty
 * in a worker thread, whose output reaches stdout through this thread: after
 * the flush, give it settleMs to get there. Waits at most timeoutMs.
 */
export function flushLogs({ settleMs = 150, timeoutMs = 600 } = {}) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const settle = () =>
      setTimeout(() => {
        clearTimeout(timer);
        resolve();
      }, settleMs);
    try {
      logger.flush(settle);
    } catch {
      settle();
    }
  });
}

// Export default logger instance
export default logger;
