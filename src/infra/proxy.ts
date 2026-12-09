import { readFileSync } from 'node:fs';
import { Agent, type Dispatcher, ProxyAgent } from 'undici';
import type { ProxyConfig, TlsConfig } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';

export function parseNoProxy(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** Matches host against NO_PROXY entries: exact host, `.suffix`, `*.suffix`, or `*`. */
export function shouldBypassProxy(host: string, noProxy: string[]): boolean {
  if (noProxy.length === 0) return false;
  const target = host.toLowerCase();
  for (const entry of noProxy) {
    if (entry === '*') return true;
    const normalized = entry.startsWith('*.') ? entry.slice(1) : entry.startsWith('.') ? entry : `.${entry}`;
    if (target === entry.replace(/^\*?\./, '') || target.endsWith(normalized)) return true;
  }
  return false;
}

function loadCa(caFile: string | undefined, environment: string): string | undefined {
  if (!caFile) return undefined;
  try {
    return readFileSync(caFile, 'utf8');
  } catch (error) {
    throw new JenkinsError('TLS_ERROR', `无法读取 CA 文件：${caFile}`, {
      hint: error instanceof Error ? error.message : String(error),
      environment,
    });
  }
}

export function createDispatcher(options: {
  baseUrl: string;
  environment: string;
  tls: TlsConfig;
  proxy?: ProxyConfig;
}): Dispatcher {
  const ca = loadCa(options.tls.caFile, options.environment);
  const requestTls = {
    rejectUnauthorized: options.tls.verify,
    ...(ca ? { ca } : {}),
  };

  if (options.proxy?.url) {
    const host = new URL(options.baseUrl).hostname;
    if (!shouldBypassProxy(host, options.proxy.noProxy)) {
      return new ProxyAgent({
        uri: options.proxy.url,
        requestTls,
        proxyTls: { rejectUnauthorized: options.tls.verify },
      });
    }
  }

  return new Agent({ connect: requestTls, keepAliveTimeout: 30_000, keepAliveMaxTimeout: 60_000 });
}
