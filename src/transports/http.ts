import { timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppContext } from '../app.js';
import { VERSION } from '../infra/version.js';
import { createMcpServer } from '../server.js';
import { selectTools } from '../tools/registry.js';
import { parseRequestOverrides, requestContext } from './request-context.js';
import type { RunningTransport } from './stdio.js';

export interface HttpRunningTransport extends RunningTransport {
  port: number;
  url: string;
}

function unauthorized(res: Response): void {
  res.status(401).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Unauthorized' }, id: null });
}

function bearerAuth(expectedToken: string): RequestHandler {
  const expected = Buffer.from(expectedToken, 'utf8');
  return (req, res, next) => {
    const header = req.headers.authorization ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const token = match?.[1];
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      unauthorized(res);
      return;
    }
    const actual = Buffer.from(token, 'utf8');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      unauthorized(res);
      return;
    }
    next();
  };
}

function corsMiddleware(origins: string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID',
      );
      res.setHeader('Access-Control-Expose-Headers', 'MCP-Session-Id');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

function listen(app: Express, host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

export async function startHttpServer(ctx: AppContext): Promise<HttpRunningTransport> {
  const { config } = ctx;
  const app = createMcpExpressApp({
    host: config.http.host,
    ...(config.http.allowedHosts.length > 0 ? { allowedHosts: config.http.allowedHosts } : {}),
    ...(config.http.corsOrigins.length > 0 ? { allowedOrigins: config.http.corsOrigins } : {}),
    jsonLimit: '1mb',
  });
  if (config.http.trustProxy) app.set('trust proxy', true);
  if (config.http.corsOrigins.length > 0) app.use(corsMiddleware(config.http.corsOrigins));

  app.get('/healthz', (_req, res) => {
    res.json({
      status: 'ok',
      version: VERSION,
      transport: 'http',
      uptime_s: Math.round((Date.now() - ctx.startedAt) / 1000),
      defaultEnvironment: config.defaultEnvironment,
      environments: config.environments.map((env) => env.name),
      tools: selectTools(config).length,
      allowRequestCredentials: config.http.allowRequestCredentials,
    });
  });

  const handler = createMcpHandler(() => createMcpServer(ctx), {
    onerror: (error) => {
      ctx.logger.error('http.handler_error', { error: error.message });
    },
  });
  const nodeHandler = toNodeHandler(handler, { maxRequestBodySize: 1024 * 1024 });

  if (config.http.authToken) {
    app.use(config.http.path, bearerAuth(config.http.authToken));
  }
  app.all(config.http.path, (req: Request, res: Response, next: NextFunction) => {
    const overrides = parseRequestOverrides(req.headers, config.http.allowRequestCredentials);
    const run = (): void => {
      void nodeHandler(req, res, req.body).catch(next);
    };
    if (overrides) requestContext.run(overrides, run);
    else run();
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    ctx.logger.error('http.error', { error: error instanceof Error ? error.message : String(error) });
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  });

  const server = await listen(app, config.http.host, config.http.port);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.http.port;
  const url = `http://${config.http.host}:${port}${config.http.path}`;

  ctx.logger.info('transport.ready', { transport: 'http', url });

  return {
    port,
    url,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
      ctx.logger.info('transport.closed', { transport: 'http' });
    },
  };
}
