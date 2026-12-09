import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type AppConfig,
  type AuthConfig,
  type AuthType,
  type ConfigFile,
  configFileSchema,
  DEFAULT_TOOLSETS,
  DEFAULTS,
  type EnvironmentConfig,
  LOG_FORMATS,
  LOG_LEVELS,
  type LogFormat,
  type LogLevel,
  MODES,
  type Mode,
  RESERVED_ENV_NAMES,
  TOOLSETS,
  type Toolset,
  TRANSPORTS,
  type Transport,
} from './schema.js';
import { resolveToken } from './secrets.js';

export interface ConfigProblem {
  code: string;
  message: string;
  hint?: string;
}

export interface CliOverrides {
  transport?: Transport;
  host?: string;
  port?: number;
  path?: string;
  config?: string;
  env?: string;
  environments?: string[];
  mode?: Mode;
  toolsets?: Toolset[];
  logLevel?: LogLevel;
  logFormat?: LogFormat;
  timezone?: string;
  timeoutMs?: number;
  concurrency?: number;
  authToken?: string;
  authTokenEnv?: string;
  allowedHosts?: string[];
  corsOrigins?: string[];
  allowInsecureHttp?: boolean;
  trustProxy?: boolean;
  allowRequestCredentials?: boolean;
  confirmSecret?: string;
  acceptLegacyEnv?: boolean;
  maxLogBytes?: number;
  maxScanBytes?: number;
  maxListItems?: number;
  httpsProxy?: string;
}

export interface LoadedConfig {
  config: AppConfig;
  problems: ConfigProblem[];
  sources: { configFile?: string; environments: Record<string, 'env' | 'file' | 'merged'> };
}

interface DraftEnvironment {
  name: string;
  baseUrl?: string;
  username?: string;
  token?: string;
  authType?: AuthType;
  tokenEnv?: string;
  tokenFile?: string;
  label?: string;
  aliases: string[];
  allowTrigger?: boolean;
  allowStop?: boolean;
  requireConfirm?: boolean;
  strictOwnBuilds?: boolean;
  allowWebhookTrigger?: boolean;
  gitlabWebhookToken?: string;
  gitlabBaseUrl?: string;
  verifySsl?: boolean;
  caFile?: string;
  timeoutMs?: number;
  concurrency?: number;
  tokenFrom?: 'env' | 'file';
  fromEnv: boolean;
  fromFile: boolean;
}

const ENV_PREFIX = 'JENKINS_MCP';
const CUSTOM_ENV_RE = /^JENKINS_MCP_([A-Z0-9_]+)_BASE_URL$/i;

function envKey(name: string, suffix: string): string {
  return name === 'default' ? `${ENV_PREFIX}_${suffix}` : `${ENV_PREFIX}_${name.toUpperCase()}_${suffix}`;
}

function parseBool(raw: string | undefined, name: string, problems: ConfigProblem[]): boolean | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  problems.push({ code: 'CONFIG_ERROR', message: `${name} 不是合法布尔值：${raw}`, hint: '可选 true/false' });
  return undefined;
}

function parseIntEnv(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
  problems: ConfigProblem[],
): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `${name} 需要 ${min}..${max} 的整数，收到：${raw}`,
    });
    return undefined;
  }
  return value;
}

function normalizeBaseUrl(raw: string | undefined): { url?: string; problem?: ConfigProblem } {
  if (!raw) return {};
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      problem: {
        code: 'CONFIG_ERROR',
        message: `baseUrl 不是合法 URL：${raw}`,
        hint: '需要形如 https://jenkins.example.com',
      },
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { problem: { code: 'CONFIG_ERROR', message: `baseUrl 只支持 http/https：${raw}` } };
  }
  if (/(^|\/)job(\/|$)/.test(parsed.pathname) || /(^|\/)view(\/|$)/.test(parsed.pathname)) {
    return {
      problem: {
        code: 'CONFIG_ERROR',
        message: `baseUrl 不能带 /job 或 /view 路径：${raw}`,
        hint: '填 Jenkins 根地址即可',
      },
    };
  }
  return { url: `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}` };
}

function discoverFromEnv(env: NodeJS.ProcessEnv, problems: ConfigProblem[]): Map<string, DraftEnvironment> {
  const drafts = new Map<string, DraftEnvironment>();

  const defaultBaseUrl = env[`${ENV_PREFIX}_BASE_URL`];
  if (defaultBaseUrl) {
    drafts.set('default', {
      name: 'default',
      baseUrl: defaultBaseUrl,
      username: env[`${ENV_PREFIX}_USER`] ?? env[`${ENV_PREFIX}_USERNAME`],
      token: env[`${ENV_PREFIX}_API_TOKEN`] ?? env[`${ENV_PREFIX}_TOKEN`],
      tokenFrom: 'env',
      ...(env[`${ENV_PREFIX}_LABEL`]?.trim() ? { label: env[`${ENV_PREFIX}_LABEL`]?.trim() } : {}),
      aliases: parseList(env[`${ENV_PREFIX}_ALIASES`]) ?? [],
      fromEnv: true,
      fromFile: false,
    });
  }

  for (const [key, value] of Object.entries(env)) {
    const match = CUSTOM_ENV_RE.exec(key);
    if (!match) continue;
    const rawName = (match[1] ?? '').toLowerCase();
    if (!rawName) continue;
    if (RESERVED_ENV_NAMES.has(rawName)) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `环境名 "${rawName}" 被保留，不能用于 ${key}`,
        hint: '改用其它前缀，例如 JENKINS_MCP_JHTTP_BASE_URL',
      });
      continue;
    }
    if (drafts.has(rawName)) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `环境 ${rawName} 被重复定义（检查大小写不同的 *_BASE_URL 变量）`,
      });
      continue;
    }
    drafts.set(rawName, {
      name: rawName,
      baseUrl: value,
      username: env[envKey(rawName, 'USER')] ?? env[envKey(rawName, 'USERNAME')],
      token: env[envKey(rawName, 'API_TOKEN')] ?? env[envKey(rawName, 'TOKEN')],
      tokenFrom: 'env',
      ...(env[envKey(rawName, 'LABEL')]?.trim() ? { label: env[envKey(rawName, 'LABEL')]?.trim() } : {}),
      aliases: parseList(env[envKey(rawName, 'ALIASES')]) ?? [],
      fromEnv: true,
      fromFile: false,
    });
  }

  for (const draft of drafts.values()) {
    draft.allowTrigger = parseBool(
      env[envKey(draft.name, 'ALLOW_TRIGGER')],
      envKey(draft.name, 'ALLOW_TRIGGER'),
      problems,
    );
    draft.allowStop = parseBool(env[envKey(draft.name, 'ALLOW_STOP')], envKey(draft.name, 'ALLOW_STOP'), problems);
    draft.requireConfirm = parseBool(
      env[envKey(draft.name, 'REQUIRE_CONFIRM')],
      envKey(draft.name, 'REQUIRE_CONFIRM'),
      problems,
    );
    draft.strictOwnBuilds = parseBool(
      env[envKey(draft.name, 'STRICT_OWN_BUILDS')],
      envKey(draft.name, 'STRICT_OWN_BUILDS'),
      problems,
    );
    draft.allowWebhookTrigger = parseBool(
      env[envKey(draft.name, 'ALLOW_WEBHOOK_TRIGGER')],
      envKey(draft.name, 'ALLOW_WEBHOOK_TRIGGER'),
      problems,
    );
    draft.gitlabWebhookToken =
      env[envKey(draft.name, 'GITLAB_WEBHOOK_TOKEN')] ?? env[envKey(draft.name, 'GITLAB_WEBHOOK_SECRET')];
    draft.gitlabBaseUrl = env[envKey(draft.name, 'GITLAB_BASE_URL')];
    draft.verifySsl = parseBool(env[envKey(draft.name, 'VERIFY_SSL')], envKey(draft.name, 'VERIFY_SSL'), problems);
    draft.caFile = env[envKey(draft.name, 'CA_FILE')];
    draft.timeoutMs = parseIntEnv(
      env[envKey(draft.name, 'TIMEOUT_MS')],
      envKey(draft.name, 'TIMEOUT_MS'),
      1_000,
      600_000,
      problems,
    );
    draft.concurrency = parseIntEnv(
      env[envKey(draft.name, 'CONCURRENCY')],
      envKey(draft.name, 'CONCURRENCY'),
      1,
      32,
      problems,
    );
  }

  return drafts;
}

function applyLegacyFallback(drafts: Map<string, DraftEnvironment>, env: NodeJS.ProcessEnv): void {
  const legacyUrl = env.JENKINS_BASE_URL;
  if (!legacyUrl) return;
  const existing = drafts.get('default');
  if (existing?.baseUrl) return;
  drafts.set('default', {
    name: 'default',
    baseUrl: legacyUrl,
    username: env.JENKINS_USER,
    token: env.JENKINS_API_TOKEN,
    tokenFrom: 'env',
    aliases: [],
    fromEnv: true,
    fromFile: false,
  });
}

function findConfigFile(cli: CliOverrides, env: NodeJS.ProcessEnv): string | undefined {
  const explicit = cli.config ?? env[`${ENV_PREFIX}_CONFIG`];
  if (explicit) return explicit;
  const candidates = [
    join(process.cwd(), 'jenkins-mcp.config.json'),
    join(homedir(), '.config', 'jenkins-mcp', 'config.json'),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function readConfigFile(path: string, problems: ConfigProblem[]): ConfigFile | undefined {
  try {
    const raw = readFileSync(path, 'utf8');
    const parsed = configFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `配置文件 ${path} 校验失败：${issue.path.join('.')} ${issue.message}`,
        });
      }
      return undefined;
    }
    return parsed.data;
  } catch (error) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `无法读取配置文件 ${path}`,
      hint: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

function mergeFileEnv(drafts: Map<string, DraftEnvironment>, file: ConfigFile, problems: ConfigProblem[]): void {
  for (const [name, envFile] of Object.entries(file.environments ?? {})) {
    const existing = drafts.get(name);
    const draft: DraftEnvironment = existing ?? {
      name,
      aliases: [],
      fromEnv: false,
      fromFile: false,
    };
    draft.label = draft.label ?? envFile.label;
    draft.aliases = draft.aliases.length > 0 ? draft.aliases : envFile.aliases;
    // Environment variables win over the file for connection/auth fields.
    draft.baseUrl = draft.baseUrl ?? envFile.baseUrl;
    draft.authType = draft.authType ?? envFile.auth.type;
    draft.username = draft.username ?? envFile.auth.username;
    if (!draft.token) {
      draft.token = envFile.auth.token;
      if (draft.token) draft.tokenFrom = 'file';
    }
    draft.tokenEnv = draft.tokenEnv ?? envFile.auth.tokenEnv;
    draft.tokenFile = draft.tokenFile ?? envFile.auth.tokenFile;
    draft.verifySsl = draft.verifySsl ?? envFile.tls.verify;
    draft.caFile = draft.caFile ?? envFile.tls.caFile;
    draft.timeoutMs = draft.timeoutMs ?? envFile.timeoutMs;
    draft.concurrency = draft.concurrency ?? envFile.concurrency;
    // Policy: file is the base, environment variables override.
    draft.allowTrigger = draft.allowTrigger ?? envFile.policy.allowTrigger;
    draft.allowStop = draft.allowStop ?? envFile.policy.allowStop;
    draft.requireConfirm = draft.requireConfirm ?? envFile.policy.requireConfirm;
    draft.strictOwnBuilds = draft.strictOwnBuilds ?? envFile.policy.strictOwnBuilds;
    draft.allowWebhookTrigger = draft.allowWebhookTrigger ?? envFile.policy.allowWebhookTrigger;
    draft.gitlabWebhookToken = draft.gitlabWebhookToken ?? envFile.gitlab.webhookToken;
    draft.gitlabBaseUrl = draft.gitlabBaseUrl ?? envFile.gitlab.baseUrl;
    draft.fromFile = true;
    if (!drafts.has(name)) drafts.set(name, draft);
  }
  if (file.environments) {
    for (const name of Object.keys(file.environments)) {
      if (RESERVED_ENV_NAMES.has(name)) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `配置文件里的环境名 "${name}" 被保留`,
        });
      }
    }
  }
}

function pick<T>(...values: (T | undefined)[]): T | undefined {
  for (const value of values) if (value !== undefined) return value;
  return undefined;
}

function expandHome(input: string): string {
  if (input === '~') return homedir();
  if (input.startsWith('~/')) return join(homedir(), input.slice(2));
  return input;
}

function parseList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function validateEnvironmentNames(drafts: Map<string, DraftEnvironment>, problems: ConfigProblem[]): void {
  const owner = new Map<string, string>();
  for (const draft of drafts.values()) {
    owner.set(draft.name.toLowerCase(), draft.name);
  }
  for (const draft of drafts.values()) {
    const seen = new Set<string>();
    for (const rawAlias of draft.aliases) {
      const alias = rawAlias.trim().toLowerCase();
      if (!alias || alias === draft.name.toLowerCase()) continue;
      if (seen.has(alias)) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `环境 ${draft.name} 的别名 "${rawAlias}" 重复`,
          hint: `检查 ${envKey(draft.name, 'ALIASES')} 是否写了多次`,
        });
        continue;
      }
      seen.add(alias);
      const clash = owner.get(alias);
      if (clash && clash !== draft.name) {
        problems.push({
          code: 'CONFIG_ERROR',
          message: `环境 ${draft.name} 的别名 "${rawAlias}" 与其他环境（${clash}）重名`,
          hint: '别名必须唯一，避免模型选错环境',
        });
      }
    }
  }
}

export function loadConfig(cli: CliOverrides = {}, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const problems: ConfigProblem[] = [];

  const acceptLegacyEnv =
    cli.acceptLegacyEnv ??
    parseBool(env[`${ENV_PREFIX}_ACCEPT_LEGACY_ENV`], `${ENV_PREFIX}_ACCEPT_LEGACY_ENV`, problems) ??
    false;

  const drafts = discoverFromEnv(env, problems);

  const configFile = findConfigFile(cli, env);
  let file: ConfigFile | undefined;
  if (configFile) {
    file = readConfigFile(configFile, problems);
    if (file) mergeFileEnv(drafts, file, problems);
  }

  if (acceptLegacyEnv) applyLegacyFallback(drafts, env);

  const enabledFilter = cli.environments ?? parseList(env[`${ENV_PREFIX}_ENVIRONMENTS`]);
  const timeoutDefault =
    cli.timeoutMs ??
    parseIntEnv(env[`${ENV_PREFIX}_TIMEOUT_MS`], `${ENV_PREFIX}_TIMEOUT_MS`, 1_000, 600_000, problems) ??
    DEFAULTS.timeoutMs;
  const concurrencyDefault =
    cli.concurrency ??
    parseIntEnv(env[`${ENV_PREFIX}_CONCURRENCY`], `${ENV_PREFIX}_CONCURRENCY`, 1, 32, problems) ??
    DEFAULTS.concurrency;
  const verifySslDefault = parseBool(env[`${ENV_PREFIX}_VERIFY_SSL`], `${ENV_PREFIX}_VERIFY_SSL`, problems) ?? true;
  const caFileDefault = env[`${ENV_PREFIX}_CA_FILE`];

  validateEnvironmentNames(drafts, problems);

  const environments: EnvironmentConfig[] = [];
  for (const draft of drafts.values()) {
    if (enabledFilter && !enabledFilter.includes(draft.name)) continue;

    const normalized = normalizeBaseUrl(draft.baseUrl);
    if (normalized.problem) {
      problems.push({ ...normalized.problem, message: `环境 ${draft.name}：${normalized.problem.message}` });
      continue;
    }
    if (!normalized.url) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `环境 ${draft.name} 缺少 JENKINS_MCP${draft.name === 'default' ? '' : `_${draft.name.toUpperCase()}`}_BASE_URL`,
      });
      continue;
    }

    const authType: AuthType = draft.authType ?? (draft.token ? 'apiToken' : 'apiToken');
    const username = draft.username;
    if (authType === 'apiToken' && !username) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `环境 ${draft.name} 缺少用户名`,
        hint: `设置 ${envKey(draft.name, 'USER')}`,
      });
      continue;
    }

    const resolved = resolveToken(
      {
        type: authType,
        username,
        token: draft.token,
        tokenEnv: draft.tokenEnv,
        tokenFile: draft.tokenFile,
      },
      env,
      draft.name,
      draft.name === 'default' ? ENV_PREFIX : `${ENV_PREFIX}_${draft.name.toUpperCase()}`,
      draft.tokenFrom,
    );
    if (resolved.problem) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: resolved.problem.message,
        ...(resolved.problem.hint ? { hint: resolved.problem.hint } : {}),
      });
      continue;
    }
    if (authType !== 'none' && !resolved.token) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `环境 ${draft.name} 缺少 Token`,
        hint: `设置 ${envKey(draft.name, 'API_TOKEN')}`,
      });
      continue;
    }

    const auth: AuthConfig = {
      type: authType,
      ...(username ? { username } : {}),
      ...(resolved.token ? { token: resolved.token } : {}),
    };

    environments.push({
      name: draft.name,
      ...(draft.label ? { label: draft.label } : {}),
      aliases: draft.aliases,
      baseUrl: normalized.url,
      auth,
      tls: {
        verify: draft.verifySsl ?? verifySslDefault,
        ...((draft.caFile ?? caFileDefault) ? { caFile: draft.caFile ?? caFileDefault } : {}),
      },
      policy: {
        allowTrigger: draft.allowTrigger ?? true,
        allowStop: draft.allowStop ?? true,
        allowWebhookTrigger: draft.allowWebhookTrigger ?? false,
        requireConfirm: draft.requireConfirm ?? false,
        strictOwnBuilds: draft.strictOwnBuilds ?? false,
      },
      gitlab: {
        ...(draft.gitlabWebhookToken ? { webhookToken: draft.gitlabWebhookToken } : {}),
        ...(draft.gitlabBaseUrl ? { baseUrl: draft.gitlabBaseUrl } : {}),
      },
      timeoutMs: draft.timeoutMs ?? timeoutDefault,
      concurrency: draft.concurrency ?? concurrencyDefault,
      source: draft.fromEnv && draft.fromFile ? 'merged' : draft.fromEnv ? 'env' : 'file',
    });
  }

  if (environments.length === 0) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: '未发现任何 Jenkins 环境',
      hint: '至少设置 JENKINS_MCP_BASE_URL / JENKINS_MCP_USER / JENKINS_MCP_API_TOKEN，或 JENKINS_MCP_CONFIG',
    });
  }

  const defaultEnvironment =
    pick(
      cli.env,
      env[`${ENV_PREFIX}_DEFAULT_ENV`],
      file?.defaultEnvironment,
      environments.find((item) => item.name === 'default')?.name,
      environments.length === 1 ? environments[0]?.name : undefined,
    ) ?? '';
  if (defaultEnvironment && !environments.some((item) => item.name === defaultEnvironment)) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `默认环境 "${defaultEnvironment}" 不存在`,
      hint: `可选：${environments.map((item) => item.name).join(', ') || '（无）'}`,
    });
  }
  if (!defaultEnvironment && environments.length > 1) {
    problems.push({
      code: 'ENV_REQUIRED',
      message: '配置了多个环境但没有默认环境',
      hint: '设置 JENKINS_MCP_DEFAULT_ENV，或在调用时传 environment',
    });
  }

  const mode = pick(
    cli.mode,
    (env[`${ENV_PREFIX}_MODE`] as Mode | undefined) ?? undefined,
    file?.mode,
    'standard' as Mode,
  ) as Mode;
  if (!MODES.includes(mode)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知模式：${mode}`, hint: `可选 ${MODES.join(' / ')}` });
  }

  const toolsetsRaw = cli.toolsets ?? parseList(env[`${ENV_PREFIX}_TOOLSETS`]) ?? file?.toolsets;
  const toolsets: Toolset[] = (toolsetsRaw as Toolset[] | undefined) ?? [...DEFAULT_TOOLSETS];
  for (const toolset of toolsets) {
    if (!TOOLSETS.includes(toolset)) {
      problems.push({
        code: 'CONFIG_ERROR',
        message: `未知 toolset：${toolset}`,
        hint: `可选 ${TOOLSETS.join(' / ')}`,
      });
    }
  }

  const transport = (pick(
    cli.transport,
    env[`${ENV_PREFIX}_TRANSPORT`] as Transport | undefined,
    'stdio' as Transport,
  ) ?? 'stdio') as Transport;
  if (!TRANSPORTS.includes(transport)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知传输：${transport}` });
  }

  const host = pick(cli.host, env[`${ENV_PREFIX}_HOST`], file?.http?.host, DEFAULTS.host) as string;
  const port =
    cli.port ??
    parseIntEnv(env[`${ENV_PREFIX}_PORT`], `${ENV_PREFIX}_PORT`, 1, 65_535, problems) ??
    file?.http?.port ??
    DEFAULTS.httpPort;
  const path = pick(cli.path, env[`${ENV_PREFIX}_PATH`], file?.http?.path, DEFAULTS.httpPath) as string;

  const authTokenEnv = cli.authTokenEnv ?? file?.http?.authTokenEnv;
  const authTokenFromEnv = authTokenEnv ? env[authTokenEnv] : env[`${ENV_PREFIX}_HTTP_TOKEN`];
  const authToken = cli.authToken ?? authTokenFromEnv ?? file?.http?.authToken;

  const allowInsecureHttp = cli.allowInsecureHttp ?? false;
  const isLoopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (transport === 'http' && !isLoopback && !authToken && !allowInsecureHttp) {
    problems.push({
      code: 'CONFIG_ERROR',
      message: `监听 ${host} 需要 HTTP Bearer 令牌`,
      hint: '设置 JENKINS_MCP_HTTP_TOKEN，或加 --allow-insecure-http（仅受控内网）',
    });
  }

  const timezone = pick(cli.timezone, env[`${ENV_PREFIX}_TIMEZONE`], file?.timezone, DEFAULTS.timezone) as string;

  const limits = {
    maxLogBytes:
      cli.maxLogBytes ??
      parseIntEnv(env[`${ENV_PREFIX}_MAX_LOG_BYTES`], `${ENV_PREFIX}_MAX_LOG_BYTES`, 1_024, 16_777_216, problems) ??
      file?.limits?.maxLogBytes ??
      DEFAULTS.maxLogBytes,
    maxScanBytes:
      cli.maxScanBytes ??
      parseIntEnv(
        env[`${ENV_PREFIX}_MAX_SCAN_BYTES`],
        `${ENV_PREFIX}_MAX_SCAN_BYTES`,
        1_048_576,
        1_073_741_824,
        problems,
      ) ??
      file?.limits?.maxScanBytes ??
      DEFAULTS.maxScanBytes,
    maxListItems:
      cli.maxListItems ??
      parseIntEnv(env[`${ENV_PREFIX}_MAX_LIST_ITEMS`], `${ENV_PREFIX}_MAX_LIST_ITEMS`, 1, 5_000, problems) ??
      file?.limits?.maxListItems ??
      DEFAULTS.maxListItems,
    maxArtifactMb:
      parseIntEnv(env[`${ENV_PREFIX}_MAX_ARTIFACT_MB`], `${ENV_PREFIX}_MAX_ARTIFACT_MB`, 1, 512, problems) ??
      file?.limits?.maxArtifactMb ??
      DEFAULTS.maxArtifactMb,
  };

  const proxyUrl = cli.httpsProxy ?? env[`${ENV_PREFIX}_HTTPS_PROXY`] ?? env.HTTPS_PROXY ?? env.https_proxy;
  const noProxyRaw = parseList(env[`${ENV_PREFIX}_NO_PROXY`]) ?? parseList(env.NO_PROXY ?? env.no_proxy) ?? [];

  const downloadDir = expandHome(
    pick(
      env[`${ENV_PREFIX}_DOWNLOAD_DIR`],
      file?.http?.downloadDir,
      join(homedir(), 'Downloads', 'jenkins-mcp'),
    ) as string,
  );
  const allowedDirsRaw = parseList(env[`${ENV_PREFIX}_ALLOWED_DOWNLOAD_DIRS`]) ?? file?.http?.allowedDownloadDirs;
  const allowedDirs = (allowedDirsRaw ?? (transport === 'stdio' ? [homedir(), process.cwd()] : [])).map((item) =>
    expandHome(item),
  );

  const logLevel = (pick(
    cli.logLevel,
    env[`${ENV_PREFIX}_LOG_LEVEL`] as LogLevel | undefined,
    file?.log?.level,
    'info' as LogLevel,
  ) ?? 'info') as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知日志级别：${logLevel}` });
  }
  const logFormat = (pick(
    cli.logFormat,
    env[`${ENV_PREFIX}_LOG_FORMAT`] as LogFormat | undefined,
    file?.log?.format,
    'json' as LogFormat,
  ) ?? 'json') as LogFormat;
  if (!LOG_FORMATS.includes(logFormat)) {
    problems.push({ code: 'CONFIG_ERROR', message: `未知日志格式：${logFormat}` });
  }

  const allowRequestCredentials =
    cli.allowRequestCredentials ??
    parseBool(env[`${ENV_PREFIX}_ALLOW_REQUEST_CREDENTIALS`], `${ENV_PREFIX}_ALLOW_REQUEST_CREDENTIALS`, problems) ??
    file?.http?.allowRequestCredentials ??
    false;

  const config: AppConfig = {
    environments,
    defaultEnvironment,
    mode,
    toolsets,
    transport,
    http: {
      host,
      port,
      path: path.startsWith('/') ? path : `/${path}`,
      ...(authToken ? { authToken } : {}),
      allowedHosts: cli.allowedHosts ?? parseList(env[`${ENV_PREFIX}_ALLOWED_HOSTS`]) ?? file?.http?.allowedHosts ?? [],
      corsOrigins: cli.corsOrigins ?? parseList(env[`${ENV_PREFIX}_CORS_ORIGINS`]) ?? file?.http?.corsOrigins ?? [],
      allowRequestCredentials,
      trustProxy: cli.trustProxy ?? file?.http?.trustProxy ?? false,
      allowInsecureHttp,
    },
    limits,
    proxy: { ...(proxyUrl ? { url: proxyUrl } : {}), noProxy: noProxyRaw },
    download: { dir: downloadDir, allowedDirs },
    log: { level: logLevel, format: logFormat },
    timezone,
    confirmSecret: cli.confirmSecret ?? env[`${ENV_PREFIX}_CONFIRM_SECRET`] ?? randomUUID(),
    ...(configFile ? { configFile } : {}),
    acceptLegacyEnv,
  };

  return {
    config,
    problems,
    sources: {
      ...(configFile ? { configFile } : {}),
      environments: Object.fromEntries(environments.map((item) => [item.name, item.source])),
    },
  };
}
