// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Process-level error handlers so an unhandled rejection in a socket or
 * holosphere callback doesn't crash the whole bot.
 */
import type { Log } from '../types.js';

/** Extract a printable message from an unknown caught value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function setupGlobalErrorHandlers(log: Log): void {
  process.on('unhandledRejection', (reason: unknown) => {
    log.error('Unhandled promise rejection', {
      error: errorMessage(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
  process.on('uncaughtException', (error: Error) => {
    log.error('Uncaught exception', {
      error: error.message,
      stack: error.stack,
    });
  });
}
