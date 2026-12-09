import type { AppConfig, EnvironmentConfig } from '../config/schema.js';
import type { Logger } from '../infra/logger.js';
import { JenkinsClient } from '../jenkins/client.js';
import { JenkinsError } from '../jenkins/errors.js';
import { type RequestOverrides, requestContext } from '../transports/request-context.js';

export interface ResolveInput {
  environment?: string | undefined;
  headerEnvironment?: string | undefined;
}

export type ClientFactory = (environment: EnvironmentConfig) => JenkinsClient;

export class EnvironmentResolver {
  private readonly clients = new Map<string, JenkinsClient>();

  constructor(
    private readonly config: AppConfig,
    private readonly logger?: Logger,
    private readonly factory?: ClientFactory,
  ) {}

  list(): EnvironmentConfig[] {
    return this.config.environments;
  }

  resolve(input: ResolveInput = {}): EnvironmentConfig {
    const requested = input.environment?.trim() || input.headerEnvironment?.trim();
    if (requested) {
      const found = this.match(requested);
      if (!found) {
        throw new JenkinsError('ENV_NOT_FOUND', `未知环境 "${requested}"`, {
          hint: `可选：${this.describeCandidates()}`,
        });
      }
      return found;
    }

    const overrides = requestContext.getStore();
    if (overrides?.url) return this.ephemeral(overrides);
    if (overrides?.environment) {
      const found = this.match(overrides.environment);
      if (!found) {
        throw new JenkinsError('ENV_NOT_FOUND', `请求头指定的环境不存在："${overrides.environment}"`, {
          hint: `可选：${this.describeCandidates()}`,
        });
      }
      return found;
    }

    if (this.config.defaultEnvironment) {
      const found = this.config.environments.find((item) => item.name === this.config.defaultEnvironment);
      if (found) return found;
    }
    if (this.config.environments.length === 1) {
      const only = this.config.environments[0];
      if (only) return only;
    }
    throw new JenkinsError('ENV_NOT_FOUND', '无法确定使用哪个环境', {
      hint: `在参数里传 environment，或设置 JENKINS_MCP_DEFAULT_ENV。可选：${this.describeCandidates()}`,
    });
  }

  client(environment: EnvironmentConfig): JenkinsClient {
    const key = `${environment.name}|${environment.baseUrl}|${environment.auth.username ?? ''}`;
    const existing = this.clients.get(key);
    if (existing) return existing;
    const client = this.factory
      ? this.factory(environment)
      : new JenkinsClient(environment, {
          ...(this.logger ? { logger: this.logger } : {}),
          proxy: this.config.proxy,
        });
    if (this.clients.size >= 20) {
      const oldest = this.clients.keys().next().value;
      if (oldest) this.clients.delete(oldest);
    }
    this.clients.set(key, client);
    return client;
  }

  /** Builds a throwaway environment from per-request headers, inheriting policy/TLS from the default environment. */
  private ephemeral(overrides: RequestOverrides): EnvironmentConfig {
    const base =
      this.config.environments.find((item) => item.name === this.config.defaultEnvironment) ??
      this.config.environments[0];
    if (!base) {
      throw new JenkinsError('CONFIG_ERROR', '没有可继承策略的默认环境', {
        hint: '至少配置一个环境，或用 x-jenkins-env 选择一个已配置环境',
      });
    }
    if (!overrides.url || !overrides.token) {
      throw new JenkinsError('CONFIG_ERROR', '请求级凭证缺少 x-jenkins-url 或 x-jenkins-token', {
        hint: '三个头需同时提供：x-jenkins-url、x-jenkins-username、x-jenkins-token',
      });
    }
    if (!/^https:\/\//i.test(overrides.url)) {
      throw new JenkinsError('CONFIG_ERROR', '请求级 x-jenkins-url 必须是 https 地址', {
        hint: '出于 SSRF 防护只允许 https；已配置环境请用 x-jenkins-env 选择',
      });
    }
    return {
      ...base,
      name: 'request',
      label: '请求级凭证',
      aliases: [],
      baseUrl: overrides.url.replace(/\/+$/, ''),
      auth: {
        type: 'apiToken',
        username: overrides.username ?? 'anonymous',
        token: overrides.token,
      },
      source: 'env',
    };
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((client) => client.close()));
    this.clients.clear();
  }

  private match(requested: string): EnvironmentConfig | undefined {
    const needle = requested.toLowerCase();
    return this.config.environments.find(
      (item) =>
        item.name.toLowerCase() === needle ||
        item.aliases.some((alias) => alias.toLowerCase() === needle) ||
        (item.label ? item.label.toLowerCase() === needle : false),
    );
  }

  private describeCandidates(): string {
    return this.config.environments
      .map((item) => (item.aliases.length > 0 ? `${item.name}（别名 ${item.aliases.join('/')}）` : item.name))
      .join(', ');
  }
}
