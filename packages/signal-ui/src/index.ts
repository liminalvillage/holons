#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Entry point for the Holons Signal bot.
 */
import { loadConfig } from './config.js'; // loads .env before anything reads process.env
import { createLog, setupGlobalErrorHandlers } from '@holons/chat-ui/runtime';
import { SignalBot } from './SignalBot.js';

const log = createLog();

async function start(): Promise<void> {
  setupGlobalErrorHandlers(log);
  log.info('Starting Holons Signal bot');
  const bot = new SignalBot(loadConfig(), log);
  await bot.init();
  const shutdown = async (signal: string): Promise<void> => {
    log.info(`Received ${signal}, shutting down gracefully`);
    await bot.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch(err => {
  log.error('Failed to start Signal bot', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
