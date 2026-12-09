import type { AppConfig } from './config/schema.js';
import type { Logger } from './infra/logger.js';
import { EnvironmentResolver } from './services/environment-resolver.js';

export interface ProbeSnapshot {
  jenkinsVersion: string;
  profile: string;
  latencyMs: number;
  at: string;
  reachable: boolean;
}

export interface AppContext {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly environments: EnvironmentResolver;
  readonly startedAt: number;
  readonly lastProbes: Map<string, ProbeSnapshot>;
}

export function createAppContext(config: AppConfig, logger: Logger): AppContext {
  return {
    config,
    logger,
    environments: new EnvironmentResolver(config, logger),
    startedAt: Date.now(),
    lastProbes: new Map(),
  };
}
