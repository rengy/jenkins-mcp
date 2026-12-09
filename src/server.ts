import { McpServer } from '@modelcontextprotocol/server';
import type { AppContext } from './app.js';
import { SERVER_NAME, VERSION } from './infra/version.js';
import { INSTRUCTIONS } from './instructions.js';
import { registerTools } from './tools/registry.js';

export function createMcpServer(ctx: AppContext): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: VERSION }, { instructions: INSTRUCTIONS });
  registerTools(server, ctx);
  return server;
}
