// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Structured logger for the WhatsApp UI — same shape as the Discord and
 * Telegram bots' `log` helper, console-only.
 */
import winston from 'winston';

const logLevels = { error: 0, warn: 1, info: 2, debug: 3 } as const;

const logger = winston.createLogger({
  levels: logLevels,
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.printf(({ level, message, timestamp, stack, ...meta }) => {
      let line = `${timestamp} [${level}]: ${message}`;
      if (stack) line += `\n${stack}`;
      const keys = Object.keys(meta);
      if (keys.length > 0) line += ` ${JSON.stringify(meta)}`;
      return line;
    })
  ),
  transports: [new winston.transports.Console()],
});

type Meta = Record<string, unknown>;

export interface Log {
  error(message: string, meta?: Meta): void;
  warn(message: string, meta?: Meta): void;
  info(message: string, meta?: Meta): void;
  debug(message: string, meta?: Meta): void;
}

export const log: Log = {
  error: (message, meta = {}) => logger.error(message, meta),
  warn: (message, meta = {}) => logger.warn(message, meta),
  info: (message, meta = {}) => logger.info(message, meta),
  debug: (message, meta = {}) => logger.debug(message, meta),
};

export default logger;
