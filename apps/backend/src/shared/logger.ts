import pino from 'pino';
import { env } from '../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'erp-backend', env: env.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'passwordHash',
      'newPassword',
      'currentPassword',
      'mfaSecret',
      'token',
      'refreshToken',
      'deviceToken',
      '*.password',
      '*.passwordHash',
      '*.secret',
      '*.token',
    ],
    censor: '[محجوب]',
  },
  serializers: {
    err: pino.stdSerializers.err,
  },
});

export type Logger = typeof logger;
