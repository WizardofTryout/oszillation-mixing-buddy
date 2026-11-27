#!/usr/bin/env node
import { LogicProDriver } from '@mixing-buddy/daw-adapters';
import { MixingBuddyMCPServer } from './server.js';
import { MixingToolHandlers } from './handlers.js';

export * from './audit.js';
export * from './tools.js';
export * from './handlers.js';
export * from './server.js';

async function main() {
  const dawDriver = new LogicProDriver();
  await dawDriver.connect().catch(() => {});

  const handlers = new MixingToolHandlers(dawDriver);
  const server = new MixingBuddyMCPServer(handlers);

  // Local-only hardened HTTP bridge on 127.0.0.1:48124 for macOS TCC AXUIElement delegation
  await server.startLocalBridge({ port: 48124, host: '127.0.0.1' }).catch(() => {});

  // Primary Dual-Era MCP transport (2026-07-28 + 2025-11-25)
  await server.startStdio();

  const shutdown = () => {
    server.stop().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

// Auto-run if executed directly as a script
if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  main().catch((err) => {
    console.error('[MCP Server Error]', err);
    process.exit(1);
  });
}
