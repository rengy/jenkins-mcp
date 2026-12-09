import { parseArgs } from 'node:util';
import type { CliOverrides } from './config/load.js';
import {
  LOG_FORMATS,
  type LogFormat,
  type LogLevel,
  MODES,
  type Mode,
  TOOLSETS,
  type Toolset,
  TRANSPORTS,
  type Transport,
} from './config/schema.js';

export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

export interface CliOptions extends CliOverrides {
  help?: boolean;
  version?: boolean;
  dryRun?: boolean;
  printTools?: boolean;
  probeEnv?: string;
}

function oneOf<T extends readonly string[]>(name: string, raw: string | undefined, allowed: T): T[number] | undefined {
  if (raw === undefined) return undefined;
  if (!allowed.includes(raw)) {
    throw new CliError(`--${name} 取值非法：${raw}（可选：${allowed.join(' / ')}）`);
  }
  return raw as T[number];
}

function intOption(name: string, raw: string | undefined, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new CliError(`--${name} 需要 ${min}..${max} 的整数，收到：${raw}`);
  }
  return value;
}

function splitList(raw: string[] | undefined): string[] | undefined {
  if (!raw || raw.length === 0) return undefined;
  const items = raw
    .flatMap((item) => item.split(','))
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseToolsets(raw: string[] | undefined): Toolset[] | undefined {
  const items = splitList(raw);
  if (!items) return undefined;
  for (const item of items) {
    if (!(TOOLSETS as readonly string[]).includes(item)) {
      throw new CliError(`--toolsets 取值非法：${item}（可选：${TOOLSETS.join(' / ')}）`);
    }
  }
  return items as Toolset[];
}

export function parseCli(argv: string[]): CliOptions {
  let values: Record<string, unknown>;
  try {
    const parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        'dry-run': { type: 'boolean' },
        'print-tools': { type: 'boolean' },
        'probe-env': { type: 'string' },
        transport: { type: 'string' },
        host: { type: 'string' },
        port: { type: 'string' },
        path: { type: 'string' },
        config: { type: 'string' },
        env: { type: 'string' },
        environments: { type: 'string', multiple: true },
        mode: { type: 'string' },
        toolsets: { type: 'string', multiple: true },
        'log-level': { type: 'string' },
        'log-format': { type: 'string' },
        timezone: { type: 'string' },
        'timeout-ms': { type: 'string' },
        concurrency: { type: 'string' },
        'auth-token': { type: 'string' },
        'auth-token-env': { type: 'string' },
        'allowed-host': { type: 'string', multiple: true },
        'cors-origin': { type: 'string', multiple: true },
        'allow-insecure-http': { type: 'boolean' },
        'trust-proxy': { type: 'boolean' },
        'allow-request-credentials': { type: 'boolean' },
        'confirm-secret': { type: 'string' },
        'accept-legacy-env': { type: 'boolean' },
        'max-log-bytes': { type: 'string' },
        'max-scan-bytes': { type: 'string' },
        'max-list-items': { type: 'string' },
        'https-proxy': { type: 'string' },
      },
    });
    values = parsed.values as Record<string, unknown>;
  } catch (error) {
    throw new CliError(
      `命令行参数解析失败：${error instanceof Error ? error.message : String(error)}（使用 --help 查看用法）`,
    );
  }

  return {
    help: values.help === true,
    version: values.version === true,
    dryRun: values['dry-run'] === true,
    printTools: values['print-tools'] === true,
    probeEnv: values['probe-env'] as string | undefined,
    transport: oneOf('transport', values.transport as string | undefined, TRANSPORTS) as Transport | undefined,
    host: values.host as string | undefined,
    port: intOption('port', values.port as string | undefined, 1, 65_535),
    path: values.path as string | undefined,
    config: values.config as string | undefined,
    env: values.env as string | undefined,
    environments: splitList(values.environments as string[] | undefined),
    mode: oneOf('mode', values.mode as string | undefined, MODES) as Mode | undefined,
    toolsets: parseToolsets(values.toolsets as string[] | undefined),
    logLevel: values['log-level'] as LogLevel | undefined,
    logFormat: oneOf('log-format', values['log-format'] as string | undefined, LOG_FORMATS) as LogFormat | undefined,
    timezone: values.timezone as string | undefined,
    timeoutMs: intOption('timeout-ms', values['timeout-ms'] as string | undefined, 1_000, 600_000),
    concurrency: intOption('concurrency', values.concurrency as string | undefined, 1, 32),
    authToken: values['auth-token'] as string | undefined,
    authTokenEnv: values['auth-token-env'] as string | undefined,
    allowedHosts: splitList(values['allowed-host'] as string[] | undefined),
    corsOrigins: splitList(values['cors-origin'] as string[] | undefined),
    allowInsecureHttp: values['allow-insecure-http'] === true ? true : undefined,
    trustProxy: values['trust-proxy'] === true ? true : undefined,
    allowRequestCredentials: values['allow-request-credentials'] === true ? true : undefined,
    confirmSecret: values['confirm-secret'] as string | undefined,
    acceptLegacyEnv: values['accept-legacy-env'] === true ? true : undefined,
    maxLogBytes: intOption('max-log-bytes', values['max-log-bytes'] as string | undefined, 1_024, 16_777_216),
    maxScanBytes: intOption('max-scan-bytes', values['max-scan-bytes'] as string | undefined, 1_048_576, 1_073_741_824),
    maxListItems: intOption('max-list-items', values['max-list-items'] as string | undefined, 1, 5_000),
    httpsProxy: values['https-proxy'] as string | undefined,
  };
}

export function helpText(): string {
  return `jenkins-mcp — Jenkins MCP server（多环境）

用法：
  jenkins-mcp [options]

环境（环境变量）：
  默认环境：JENKINS_MCP_BASE_URL / JENKINS_MCP_USER / JENKINS_MCP_API_TOKEN
  自定义：  JENKINS_MCP_{ENV}_BASE_URL / _USER / _API_TOKEN
            例如 JENKINS_MCP_TEST_BASE_URL 定义环境 test
  公共选项：JENKINS_MCP_DEFAULT_ENV / JENKINS_MCP_ENVIRONMENTS / JENKINS_MCP_CONFIG

传输：
  --transport <stdio|http>        传输方式（默认 stdio）
  --host <addr>                   HTTP 监听地址（默认 127.0.0.1）
  --port <n>                      HTTP 端口（默认 8971）
  --path <p>                      Streamable HTTP 路径（默认 /mcp）
  --auth-token-env <VAR>          从环境变量读取 Bearer 令牌
  --allow-insecure-http           允许非回环监听且无令牌（仅受控内网）
  --allowed-host <host>           Host 白名单（可重复）
  --cors-origin <origin>          CORS 来源（可重复）
  --trust-proxy                   信任 X-Forwarded-For

配置：
  --config <file>                 配置文件路径（可选）
  --env <name>                    默认环境名
  --environments <list>           只启用部分环境（逗号分隔）
  --mode <read-only|standard|full>
  --toolsets <list>               discovery,jobs,builds,artifacts,queue,nodes,admin
  --timeout-ms <n>                单次请求超时（默认 30000）
  --concurrency <n>               每环境并发（默认 4）
  --log-level <level>             trace/debug/info/warn/error
  --log-format <json|pretty>
  --accept-legacy-env             允许回退读取 JENKINS_BASE_URL / JENKINS_USER / JENKINS_API_TOKEN

自检：
  --dry-run                       打印发现到的环境与生效配置（Token 掩码）
  --print-tools                   打印当前配置下注册的工具
  --probe-env <name>              连一次目标环境，输出版本/身份/能力后退出
  -h, --help                      显示帮助
  -v, --version                   显示版本
`;
}
