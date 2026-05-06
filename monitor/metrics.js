import client from 'prom-client'

export const register = new client.Registry()

const APP_NAME = process.env.APP_NAME || 'galaxsys'
const NAMESPACE = process.env.NAMESPACE || process.env.POD_NAMESPACE || 'platform'

register.setDefaultLabels({
  app_name: APP_NAME,
  namespace: NAMESPACE
})

// Add default Node.js metrics
client.collectDefaultMetrics({ register })

// HTTP Request Duration - ONLY use low-cardinality labels
export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2, 5],
  registers: [register]
})

export const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register]
})

export const httpRequestsInProgress = new client.Gauge({
  name: 'http_requests_in_progress',
  help: 'Number of HTTP requests currently in progress',
  registers: [register]
})

// Normalize route to prevent high cardinality
// /api/v1/users/123 -> /api/v1/users/:id
// /api/v1/games/abc-def -> /api/v1/games/:id
export const normalizeRoute = (req) => {
  // Use Express route pattern if available
  if (req.route?.path) {
    return req.baseUrl + req.route.path
  }

  // Fallback: normalize dynamic segments
  return req.path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid') // UUIDs
    .replace(/\/\d+/g, '/:id') // Numeric IDs
    .replace(/\/[a-f0-9]{24}/gi, '/:objectId') // MongoDB ObjectIds
}

// Normalize status code to reduce cardinality
export const normalizeStatusCode = (code) => {
  if (code >= 200 && code < 300) return '2xx'
  if (code >= 300 && code < 400) return '3xx'
  if (code >= 400 && code < 500) return '4xx'
  if (code >= 500) return '5xx'
  return 'unknown'
}
