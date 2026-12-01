#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Entry point for the Holons WhatsApp bot.
 */
import { loadConfig } from './utils/config.js'; // loads .env before anything reads process.env
import { WhatsAppBot } from './core/WhatsAppBot.js';
import { setupGlobalErrorHandlers } from '@holons/chat-ui/runtime';
import { log } from './utils/logger.js';

async function start(): Promise<void> {
  setupGlobalErrorHandlers(log);
  log.info('Starting Holons WhatsApp bot');
  const bot = new WhatsAppBot(loadConfig());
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
  log.error('Failed to start WhatsApp bot', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
