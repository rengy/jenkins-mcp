import type { AppConfig, EnvironmentConfig } from '../config/schema.js';
import type { Logger } from '../infra/logger.js';
import { JenkinsClient } from '../jenkins/client.js';
import { JenkinsError } from '../jenkins/errors.js';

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
    const existing = this.clients.get(environment.name);
    if (existing) return existing;
    const client = this.factory
      ? this.factory(environment)
      : new JenkinsClient(environment, { ...(this.logger ? { logger: this.logger } : {}) });
    this.clients.set(environment.name, client);
    return client;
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
