import { readFileSync } from 'node:fs';
import { Agent, type Dispatcher, request } from 'undici';
import type { EnvironmentConfig } from '../config/schema.js';
import type { Logger } from '../infra/logger.js';
import { JenkinsError, mapHttpError } from './errors.js';

export interface JenkinsResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  durationMs: number;
}

export interface RequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface JenkinsVersionInfo {
  version: string;
  sessionId?: string;
  profile: 'legacy' | 'mid' | 'modern' | 'unknown';
}

export interface WhoAmI {
  authenticated: boolean;
  anonymous: boolean;
  name?: string;
  authorities: string[];
}

export interface CrumbInfo {
  crumb?: string;
  field?: string;
  enabled: boolean;
}

export function profileFor(version: string): JenkinsVersionInfo['profile'] {
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (!match) return 'unknown';
  const minor = Number(match[2]);
  if (minor < 400) return 'legacy';
  if (minor < 500) return 'mid';
  return 'modern';
}

function headerValue(headers: JenkinsResponse['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export class JenkinsClient {
  readonly environment: EnvironmentConfig;
  private readonly logger?: Logger;
  private agent?: Dispatcher;

  constructor(environment: EnvironmentConfig, options: { logger?: Logger; dispatcher?: Dispatcher } = {}) {
    this.environment = environment;
    this.logger = options.logger;
    if (options.dispatcher) this.agent = options.dispatcher;
  }

  private getDispatcher(): Dispatcher {
    if (this.agent) return this.agent;
    const { tls } = this.environment;
    const connect: Record<string, unknown> = { rejectUnauthorized: tls.verify };
    if (tls.caFile) {
      try {
        connect.ca = readFileSync(tls.caFile, 'utf8');
      } catch (error) {
        throw new JenkinsError('TLS_ERROR', `无法读取 CA 文件：${tls.caFile}`, {
          hint: error instanceof Error ? error.message : String(error),
          environment: this.environment.name,
        });
      }
    }
    this.agent = new Agent({ connect, keepAliveTimeout: 30_000, keepAliveMaxTimeout: 60_000 });
    return this.agent;
  }

  private authHeader(): Record<string, string> {
    const { auth } = this.environment;
    if (auth.type === 'none') return {};
    if (auth.type === 'bearer') return { authorization: `Bearer ${auth.token ?? ''}` };
    const raw = `${auth.username ?? ''}:${auth.token ?? ''}`;
    return { authorization: `Basic ${Buffer.from(raw, 'utf8').toString('base64')}` };
  }

  async fetch(path: string, options: RequestOptions = {}): Promise<JenkinsResponse> {
    const url = `${this.environment.baseUrl}${path}`;
    const timeoutMs = options.timeoutMs ?? this.environment.timeoutMs;
    const startedAt = Date.now();
    let response: Dispatcher.ResponseData;
    try {
      response = await request(url, {
        method: options.method ?? 'GET',
        headers: {
          accept: 'application/json, text/plain, */*',
          'user-agent': 'jenkins-mcp',
          ...this.authHeader(),
          ...options.headers,
        },
        ...(options.body ? { body: options.body } : {}),
        dispatcher: this.getDispatcher(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/certificate|self.signed|CERT_|UNABLE_TO_VERIFY/i.test(message)) {
        throw new JenkinsError('TLS_ERROR', `TLS 证书校验失败：${this.environment.baseUrl}`, {
          hint: '配置 JENKINS_MCP_CA_FILE 指向企业根证书，或（仅测试）关闭 VERIFY_SSL',
          environment: this.environment.name,
        });
      }
      if (/timeout|aborted/i.test(message)) {
        throw new JenkinsError('TIMEOUT', `请求超时（${timeoutMs}ms）`, {
          hint: '调大 JENKINS_MCP_TIMEOUT_MS 或检查网络/代理',
          retryable: true,
          environment: this.environment.name,
        });
      }
      throw new JenkinsError('UPSTREAM_ERROR', `无法连接 ${this.environment.baseUrl}`, {
        hint: message,
        retryable: true,
        environment: this.environment.name,
      });
    }

    const body = await response.body.text();
    const durationMs = Date.now() - startedAt;
    if (response.statusCode >= 400) {
      throw mapHttpError(response.statusCode, body, url, this.environment.name);
    }
    return {
      status: response.statusCode,
      headers: response.headers as JenkinsResponse['headers'],
      body,
      durationMs,
    };
  }

  async fetchJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.fetch(path, options);
    try {
      return JSON.parse(response.body) as T;
    } catch {
      throw new JenkinsError('UPSTREAM_ERROR', `返回的不是 JSON：${path}`, {
        hint: response.body.slice(0, 120),
        environment: this.environment.name,
      });
    }
  }

  /** Performs the request and discards the body, returning headers only (used to read X-Text-Size cheaply). */
  async fetchHeaders(path: string, options: RequestOptions = {}): Promise<JenkinsResponse> {
    const url = `${this.environment.baseUrl}${path}`;
    const timeoutMs = options.timeoutMs ?? this.environment.timeoutMs;
    let response: Dispatcher.ResponseData;
    try {
      response = await request(url, {
        method: options.method ?? 'GET',
        headers: { accept: '*/*', 'user-agent': 'jenkins-mcp', ...this.authHeader(), ...options.headers },
        dispatcher: this.getDispatcher(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new JenkinsError('UPSTREAM_ERROR', `无法读取响应头：${url}`, {
        hint: error instanceof Error ? error.message : String(error),
        retryable: true,
        environment: this.environment.name,
      });
    }
    await response.body.dump();
    if (response.statusCode >= 400) {
      throw mapHttpError(response.statusCode, '', url, this.environment.name);
    }
    return {
      status: response.statusCode,
      headers: response.headers as JenkinsResponse['headers'],
      body: '',
      durationMs: 0,
    };
  }

  /** Reads at most maxBytes from the response body, then aborts the stream. */
  async fetchLimited(
    path: string,
    maxBytes: number,
    options: RequestOptions = {},
  ): Promise<{ body: string; truncated: boolean; totalBytes: number }> {
    const url = `${this.environment.baseUrl}${path}`;
    const timeoutMs = options.timeoutMs ?? this.environment.timeoutMs;
    const response = await request(url, {
      method: options.method ?? 'GET',
      headers: { accept: 'text/plain, */*', 'user-agent': 'jenkins-mcp', ...this.authHeader(), ...options.headers },
      dispatcher: this.getDispatcher(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.statusCode >= 400) {
      const text = await response.body.text();
      throw mapHttpError(response.statusCode, text, url, this.environment.name);
    }
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    for await (const chunk of response.body) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      totalBytes += buffer.byteLength;
      if (totalBytes > maxBytes) {
        truncated = true;
        response.body.destroy();
        break;
      }
      chunks.push(buffer);
    }
    return { body: Buffer.concat(chunks).toString('utf8'), truncated, totalBytes };
  }

  async fetchBinary(
    path: string,
    maxBytes: number,
    options: RequestOptions = {},
  ): Promise<{ body: Buffer; contentType?: string; size: number }> {
    const url = `${this.environment.baseUrl}${path}`;
    const timeoutMs = options.timeoutMs ?? this.environment.timeoutMs;
    const response = await request(url, {
      method: options.method ?? 'GET',
      headers: { accept: '*/*', 'user-agent': 'jenkins-mcp', ...this.authHeader(), ...options.headers },
      dispatcher: this.getDispatcher(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.statusCode >= 400) {
      const text = await response.body.text();
      throw mapHttpError(response.statusCode, text, url, this.environment.name);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.byteLength;
      if (size > maxBytes) {
        response.body.destroy();
        throw new JenkinsError('TOO_LARGE', `产物超过上限 ${maxBytes} 字节`, {
          hint: '调大 JENKINS_MCP_MAX_ARTIFACT_MB，或改用其它方式获取',
          environment: this.environment.name,
        });
      }
      chunks.push(buffer);
    }
    const rawType = response.headers['content-type'];
    const contentType = Array.isArray(rawType) ? rawType[0] : rawType;
    return { body: Buffer.concat(chunks), size, ...(contentType ? { contentType } : {}) };
  }

  private crumbCache?: { field: string; value: string; cookie?: string; at: number };

  private async fetchCrumb(): Promise<{ field: string; value: string; cookie?: string }> {
    const cached = this.crumbCache;
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached;
    const response = await this.fetch('/crumbIssuer/api/json');
    const parsed = JSON.parse(response.body) as { crumb?: string; crumbRequestField?: string };
    const rawCookie = response.headers['set-cookie'];
    const cookies = Array.isArray(rawCookie) ? rawCookie : rawCookie ? [rawCookie] : [];
    const cookie = cookies
      .map((item) => item.split(';')[0])
      .filter(Boolean)
      .join('; ');
    const result = {
      field: parsed.crumbRequestField ?? 'Jenkins-Crumb',
      value: parsed.crumb ?? '',
      ...(cookie ? { cookie } : {}),
      at: Date.now(),
    };
    this.crumbCache = result;
    return result;
  }

  /** POST form-encoded body; on a crumb rejection it refreshes the crumb + session cookie and retries once. */
  async postForm(path: string, body: string): Promise<JenkinsResponse> {
    const send = (extra: Record<string, string>) =>
      this.fetch(path, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', ...extra },
      });
    try {
      return await send({});
    } catch (error) {
      if (!(error instanceof JenkinsError) || error.code !== 'CSRF_FAILED') throw error;
      this.crumbCache = undefined;
      const crumb = await this.fetchCrumb();
      if (!crumb.value) throw error;
      return send({ [crumb.field]: crumb.value, ...(crumb.cookie ? { cookie: crumb.cookie } : {}) });
    }
  }

  async getVersion(): Promise<JenkinsVersionInfo> {
    const response = await this.fetch('/api/json?tree=jobs[name]{0,1}', { timeoutMs: this.environment.timeoutMs });
    const version = headerValue(response.headers, 'x-jenkins') ?? 'unknown';
    const sessionId = headerValue(response.headers, 'x-jenkins-session');
    return { version, ...(sessionId ? { sessionId } : {}), profile: profileFor(version) };
  }

  async whoAmI(): Promise<WhoAmI | undefined> {
    try {
      const response = await this.fetch('/whoAmI/api/json');
      const parsed = JSON.parse(response.body) as Partial<WhoAmI> & Record<string, unknown>;
      return {
        authenticated: Boolean(parsed.authenticated),
        anonymous: Boolean(parsed.anonymous),
        ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
        authorities: Array.isArray(parsed.authorities) ? parsed.authorities.map(String) : [],
      };
    } catch (error) {
      if (error instanceof JenkinsError && error.httpStatus === 404) return undefined;
      throw error;
    }
  }

  async crumbInfo(): Promise<CrumbInfo> {
    try {
      const response = await this.fetch('/crumbIssuer/api/json');
      const parsed = JSON.parse(response.body) as { crumb?: string; crumbRequestField?: string };
      return {
        enabled: true,
        ...(parsed.crumb ? { crumb: parsed.crumb } : {}),
        ...(parsed.crumbRequestField ? { field: parsed.crumbRequestField } : {}),
      };
    } catch (error) {
      if (error instanceof JenkinsError && error.httpStatus === 404) return { enabled: false };
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.agent && 'close' in this.agent) {
      await this.agent.close();
    }
  }
}
