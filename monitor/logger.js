import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';

// Sensitive fields to redact
const redactPaths = ['request.headers.authorization', 'request.headers.cookie'];

export const logger = pino({
  level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),

  // Async transport (uses worker thread - no main thread blocking)
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: !['production', 'development'].includes(process.env.NODE_ENV) ? true : false,
      translateTime: 'yyyy-mm-dd HH:MM:ss.l',
      ignore: isProduction
        ? 'pid,hostname,service,env,request_id,method,url,status,duration_ms,request_size,response_size,referrer,user_agent,route,start_time,end_time,request,response,client,user'
        : 'pid,hostname,service,env,request_id,method,url,status,duration_ms,request_size,response_size,referrer,user_agent,route,start_time,end_time,user',
      messageFormat:
        '{if status}[{status}]{end} {if duration_ms}[{duration_ms}ms]{end} {if response_size}[{response_size}b]{end} {if url}[{method} {url}]{end} {if user.agent_prefix}"{user.agent_prefix}"{end} {if user.player_username}"{user.player_username}"{end}',
      singleLine: true
    }
  },

  // Async writes (better performance)
  sync: false,
  ...(isProduction && {
    destination: 1 // stdout (fd 1)
  }),

  // Redact sensitive fields
  redact: {
    paths: redactPaths,
    censor: '[REDACTED]'
  },

  // Base context
  base: {
    service: 'galaxsys',
    env: process.env.NODE_ENV || 'development'
  },

  // Timestamp in ISO format
  timestamp: pino.stdTimeFunctions.isoTime,

  // Serialize errors properly
  serializers: {
    err: pino.stdSerializers.err,
    error: pino.stdSerializers.err
  }
});

export default logger;
