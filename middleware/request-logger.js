import { httpRequestDuration, httpRequestsTotal, httpRequestsInProgress, normalizeRoute, normalizeStatusCode } from '../monitor/metrics.js';
import logger from '../monitor/logger.js';
import * as Queue from '../utilis/queue/index.js';

const APP_NAME = process.env.APP_NAME || 'galaxsys'
const NAMESPACE = process.env.NAMESPACE || process.env.POD_NAMESPACE || 'platform'
const isProduction = process.env.NODE_ENV === 'production';
// Capture response body without memory leaks
const captureResponseBody = (res, maxSize = 4096) => {
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);

  res.json = (body) => {
    res._bodySize = JSON.stringify(body).length;
    // Only capture if small enough (prevent memory issues with large responses)
    if (res._bodySize <= maxSize) {
      res._responseBody = body;
    } else {
      res._responseBody = { _truncated: true, size: res._bodySize };
    }
    return originalJson(body);
  };

  res.send = (body) => {
    if (!res._responseBody) {
      const size = typeof body === 'string' ? body.length : JSON.stringify(body || '').length;
      res._bodySize = size;
      if (size <= maxSize) {
        res._responseBody = body;
      } else {
        res._responseBody = { _truncated: true, size };
      }
    }
    return originalSend(body);
  };
};

// Truncate request body for logging
const truncateBody = (body, maxSize = 4096) => {
  if (!body || typeof body !== 'object') return body;
  const str = JSON.stringify(body);
  if (str.length <= maxSize) return body;
  return { _truncated: true, size: str.length, preview: str.substring(0, 500) };
};

export const requestLoggerMiddleware = (req, res, next) => {
  // Skip metrics endpoint
  if (req.path === '/metrics' || req.path === '/health') {
    return next();
  }

  const startTime = process.hrtime.bigint();
  const startTimeISO = new Date().toISOString();
  const requestId = req.headers['x-request-id'] || crypto.randomUUID();

  // Attach request ID for tracing
  req.reqId = requestId;
  res.setHeader('X-Request-ID', requestId);

  // Track in-progress requests (Prometheus)
  httpRequestsInProgress.inc();

  // Capture response body
  captureResponseBody(res);

  res.on('finish', () => {
    const endTime = process.hrtime.bigint();
    const endTimeISO = new Date().toISOString();
    const durationMs = Number(endTime - startTime) / 1_000_000;
    const durationSec = durationMs / 1000;

    // Normalized labels for Prometheus (low cardinality)
    const route = normalizeRoute(req);
    const statusGroup = normalizeStatusCode(res.statusCode);

    const labels = {
      method: req.method,
      route: route,
      status_code: statusGroup
    };

    // Update Prometheus metrics
    httpRequestDuration.observe(labels, durationSec);
    httpRequestsTotal.inc(labels);
    httpRequestsInProgress.dec();

    // Log based on status code - minimal for success, detailed for errors
    const isError = res.statusCode >= 400;

    const LogData = {
      request_id: requestId,
      method: req.method,
      url: req.originalUrl,
      route: route,
      status: res.statusCode,
      duration_ms: Math.round(durationMs * 100) / 100,
      start_time: startTimeISO,
      end_time: endTimeISO,
      request_size: req.headers['content-length'] ? parseInt(req.headers['content-length']) : 0,
      response_size: res._bodySize || 0,
      headers: {
        'x-forwarded-for': req.headers['x-forwarded-for'],
        'cf-connecting-ip': req.headers['cf-connecting-ip'],
        'cf-ipcountry': req.headers['cf-ipcountry']
      },
      request: {
        body: truncateBody(req.body)
      },
      response: {
        body: res._responseBody
      },
      user: {
        player_username: req.player?.username || null,
        agent_prefix: req.agent?.prefix || null
      }
    };

    if (isError) {
      // Full details for errors (4xx/5xx)
      // Add error details if present
      if (req.error) {
        LogData.error = {
          message: req.error.message,
          messageCode: req.error.messageCode,
          stack: req.error.stack
        };
      }

      //! wait for micro execute error forward
      if (res.statusCode >= 500) {
        logger.error({
          request_id: requestId,
          method: req.method,
          url: req.originalUrl,
          status: res.statusCode,
          duration_ms: Math.round(durationMs * 100) / 100,
          response_size: res._bodySize || 0,
          // user: LogData.user,
          // request: LogData.request,
          error: LogData.error
        });
      } else {
        logger.warn({
          request_id: requestId,
          method: req.method,
          url: req.originalUrl,
          status: res.statusCode,
          duration_ms: Math.round(durationMs * 100) / 100,
          response_size: res._bodySize || 0
          // user: LogData.user,
          // request: LogData.request
        });
      }
    } else {
      // Minimal log for success (2xx/3xx) with Morgan-style fields
      logger.info({
        request_id: requestId,
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        duration_ms: Math.round(durationMs * 100) / 100,
        response_size: res._bodySize || 0
      });
    }

    if (req.logging || req.error) Queue.logError({ namespace : NAMESPACE, app : APP_NAME, request_id: requestId, request: LogData.request, response: LogData.response, ...( LogData.error ? { error : LogData.error } : {} ) }).catch(() => {});
  });

  next();
};
