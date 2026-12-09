import { z } from 'zod';

export const MODES = ['read-only', 'standard', 'full'] as const;
export type Mode = (typeof MODES)[number];

export const TOOLSETS = ['discovery', 'jobs', 'builds', 'artifacts', 'queue', 'nodes', 'admin'] as const;
export type Toolset = (typeof TOOLSETS)[number];

export const AUTH_TYPES = ['apiToken', 'password', 'bearer', 'none'] as const;
export type AuthType = (typeof AUTH_TYPES)[number];

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_FORMATS = ['json', 'pretty'] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];

export const TRANSPORTS = ['stdio', 'http'] as const;
export type Transport = (typeof TRANSPORTS)[number];

export const DEFAULT_TOOLSETS: Toolset[] = ['discovery', 'jobs', 'builds', 'artifacts', 'queue'];

/** Environment names that would collide with the server's own variable namespace. */
export const RESERVED_ENV_NAMES = new Set([
  'default',
  'http',
  'server',
  'config',
  'log',
  'tools',
  'limits',
  'tls',
  'proxy',
  'env',
]);

export const authSchema = z.object({
  type: z.enum(AUTH_TYPES).default('apiToken'),
  username: z.string().min(1).optional(),
  token: z.string().min(1).optional(),
  tokenEnv: z.string().min(1).optional(),
  tokenFile: z.string().min(1).optional(),
});

export const tlsSchema = z.object({
  verify: z.boolean().default(true),
  caFile: z.string().min(1).optional(),
});

export const policySchema = z.object({
  allowTrigger: z.boolean().default(true),
  allowStop: z.boolean().default(true),
  allowWebhookTrigger: z.boolean().default(false),
  requireConfirm: z.boolean().default(false),
  strictOwnBuilds: z.boolean().default(false),
});

export const gitlabSchema = z.object({
  webhookToken: z.string().min(1).optional(),
  webhookTokenEnv: z.string().min(1).optional(),
  baseUrl: z.string().min(1).optional(),
});

/** File-side environment shape (credentials may be indirect). */
export const environmentFileSchema = z.object({
  label: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  baseUrl: z.string().min(1),
  auth: authSchema.default({ type: 'apiToken' }),
  tls: tlsSchema.default({ verify: true }),
  policy: policySchema.partial().default({}),
  gitlab: gitlabSchema.default({}),
  timeoutMs: z.number().int().positive().optional(),
  concurrency: z.number().int().positive().optional(),
});

export const configFileSchema = z.object({
  defaultEnvironment: z.string().min(1).optional(),
  timezone: z.string().optional(),
  mode: z.enum(MODES).optional(),
  toolsets: z.array(z.enum(TOOLSETS)).optional(),
  environments: z.record(z.string().min(1), environmentFileSchema),
  http: z
    .object({
      host: z.string().optional(),
      port: z.number().int().positive().max(65535).optional(),
      path: z.string().optional(),
      authToken: z.string().optional(),
      authTokenEnv: z.string().optional(),
      allowedHosts: z.array(z.string()).optional(),
      corsOrigins: z.array(z.string()).optional(),
      downloadDir: z.string().optional(),
      allowedDownloadDirs: z.array(z.string()).optional(),
      allowRequestCredentials: z.boolean().optional(),
      trustProxy: z.boolean().optional(),
    })
    .optional(),
  limits: z
    .object({
      maxLogBytes: z.number().int().positive().optional(),
      maxScanBytes: z.number().int().positive().optional(),
      maxListItems: z.number().int().positive().optional(),
      maxArtifactMb: z.number().int().positive().optional(),
    })
    .optional(),
  log: z
    .object({
      level: z.enum(LOG_LEVELS).optional(),
      format: z.enum(LOG_FORMATS).optional(),
    })
    .optional(),
});

export type ConfigFile = z.infer<typeof configFileSchema>;
export type EnvironmentFile = z.infer<typeof environmentFileSchema>;

export type AuthConfig = z.infer<typeof authSchema>;
export type TlsConfig = z.infer<typeof tlsSchema>;
export type PolicyConfig = z.infer<typeof policySchema>;
export type GitlabConfig = z.infer<typeof gitlabSchema>;

export interface EnvironmentConfig {
  name: string;
  label?: string;
  aliases: string[];
  baseUrl: string;
  auth: AuthConfig;
  tls: TlsConfig;
  policy: PolicyConfig;
  gitlab: GitlabConfig;
  timeoutMs: number;
  concurrency: number;
  /** Where the environment definition came from. */
  source: 'env' | 'file' | 'merged';
}

export interface HttpConfig {
  host: string;
  port: number;
  path: string;
  authToken?: string;
  allowedHosts: string[];
  corsOrigins: string[];
  allowRequestCredentials: boolean;
  trustProxy: boolean;
  allowInsecureHttp: boolean;
}

export interface LimitsConfig {
  maxLogBytes: number;
  maxScanBytes: number;
  maxListItems: number;
  maxArtifactMb: number;
}

export interface LogConfig {
  level: LogLevel;
  format: LogFormat;
}

export interface ProxyConfig {
  url?: string;
  noProxy: string[];
}

export interface DownloadConfig {
  dir: string;
  allowedDirs: string[];
}

export interface AppConfig {
  environments: EnvironmentConfig[];
  defaultEnvironment: string;
  mode: Mode;
  toolsets: Toolset[];
  transport: Transport;
  http: HttpConfig;
  limits: LimitsConfig;
  proxy: ProxyConfig;
  download: DownloadConfig;
  log: LogConfig;
  timezone: string;
  confirmSecret: string;
  configFile?: string;
  acceptLegacyEnv: boolean;
}

export const DEFAULTS = {
  timeoutMs: 30_000,
  connectTimeoutMs: 5_000,
  concurrency: 4,
  maxLogBytes: 65_536,
  maxScanBytes: 67_108_864,
  maxListItems: 500,
  maxArtifactMb: 50,
  timezone: 'Asia/Shanghai',
  httpPort: 8971,
  httpPath: '/mcp',
  host: '127.0.0.1',
} as const;
