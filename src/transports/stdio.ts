import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { AppContext } from '../app.js';
import { createMcpServer } from '../server.js';

export interface RunningTransport {
  close(): Promise<void>;
}

export function startStdioServer(ctx: AppContext): RunningTransport {
  const handle = serveStdio(() => createMcpServer(ctx), {
    onerror: (error) => {
      ctx.logger.error('stdio.error', { error: error.message });
    },
  });
  ctx.logger.info('transport.ready', { transport: 'stdio' });
  return {
    close: () => handle.close(),
  };
}
