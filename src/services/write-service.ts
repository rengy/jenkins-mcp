import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { createConfirmToken, paramsHash, verifyConfirmToken } from '../infra/confirm-token.js';
import { extractCauses } from '../jenkins/dto.js';
import { JenkinsError } from '../jenkins/errors.js';
import { buildPath, jobPath, parseBuildRef } from '../jenkins/paths.js';
import { getJobParameters } from './job-service.js';

export type ParamValue = string | string[];

export interface TriggerOptions {
  job: string;
  params: Record<string, unknown>;
  useDefaults: boolean;
  dryRun: boolean;
  waitForStartMs: number;
  confirmToken?: string;
}

interface ParamDefinition {
  name: string;
  defaultValue: unknown;
}

function normalizeValue(value: unknown): string | string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function normalizeParams(raw: Record<string, unknown>): Record<string, ParamValue> {
  const result: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    const normalized = normalizeValue(value);
    if (normalized !== undefined) result[key] = normalized;
  }
  return result;
}

function formBody(params: Record<string, ParamValue>): string {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const item of value) form.append(key, item);
    else form.append(key, value);
  }
  return form.toString();
}

function queueIdFromLocation(location: string | undefined): number | undefined {
  if (!location) return undefined;
  const match = /\/queue\/item\/(\d+)/.exec(location);
  return match?.[1] ? Number(match[1]) : undefined;
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const raw = headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

export interface TriggerResult {
  queued: boolean;
  endpoint: 'build' | 'buildWithParameters';
  dryRun?: boolean;
  usedParameters: Record<string, ParamValue>;
  warnings: string[];
  queueId?: number;
  queueUrl?: string;
  buildNumber?: number;
  buildUrl?: string;
  confirmation?: { required: true; token: string; expiresAt: string; preview: Record<string, unknown> };
  waitedMs?: number;
}

export async function triggerBuild(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: TriggerOptions,
): Promise<TriggerResult> {
  if (!environment.policy.allowTrigger) {
    throw new JenkinsError('POLICY_DENIED', `环境 ${environment.name} 禁止触发构建`, {
      hint: '由管理员在配置中设置 policy.allowTrigger / JENKINS_MCP_<ENV>_ALLOW_TRIGGER',
      environment: environment.name,
    });
  }

  const client = ctx.environments.client(environment);
  const definitions = await getJobParameters(ctx, environment, options.job);
  const params = normalizeParams(options.params);
  const known = new Set(definitions.parameters.map((item) => item.name));
  const warnings: string[] = [];

  if (!definitions.parameterized && Object.keys(params).length > 0) {
    throw new JenkinsError('NOT_PARAMETERIZED', `任务 ${options.job} 不是参数化任务`, {
      hint: '去掉 params，或改用参数化任务',
      environment: environment.name,
    });
  }
  const unknown = Object.keys(params).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new JenkinsError('UNKNOWN_PARAM', `未知参数：${unknown.join(', ')}`, {
      hint: `合法参数：${[...known].join(', ')}`,
      environment: environment.name,
    });
  }
  if (definitions.parameterized) {
    const missing = (definitions.parameters as ParamDefinition[])
      .filter((definition) => definition.defaultValue === null || definition.defaultValue === undefined)
      .filter((definition) => !(definition.name in params))
      .map((definition) => definition.name);
    if (missing.length > 0 && !options.useDefaults) {
      throw new JenkinsError('MISSING_REQUIRED_PARAMS', `缺少必填参数：${missing.join(', ')}`, {
        hint: '补齐参数，或显式传 useDefaults=true 使用默认值（若存在）',
        environment: environment.name,
      });
    }
    for (const definition of definitions.parameters as ParamDefinition[]) {
      if (!(definition.name in params) && definition.defaultValue !== null && definition.defaultValue !== undefined) {
        warnings.push(`参数 ${definition.name} 未提供，将使用默认值 ${String(definition.defaultValue)}`);
      }
    }
  }

  const endpoint = definitions.parameterized ? 'buildWithParameters' : 'build';
  const path = `${jobPath(options.job)}/${endpoint}`;
  const preview = {
    environment: environment.name,
    job: options.job,
    endpoint,
    params,
  };

  if (options.dryRun) {
    return { queued: false, dryRun: true, endpoint, usedParameters: params, warnings };
  }

  const hash = paramsHash(params);
  if (environment.policy.requireConfirm) {
    if (!options.confirmToken) {
      const confirmation = createConfirmToken(ctx.config.confirmSecret, {
        environment: environment.name,
        job: options.job,
        paramsHash: hash,
      });
      return {
        queued: false,
        endpoint,
        usedParameters: params,
        warnings,
        confirmation: {
          required: true,
          token: confirmation.token,
          expiresAt: confirmation.expiresAt,
          preview,
        },
      };
    }
    const verified = verifyConfirmToken(ctx.config.confirmSecret, options.confirmToken, {
      environment: environment.name,
      job: options.job,
      paramsHash: hash,
    });
    if (!verified.ok) {
      throw new JenkinsError('CONFIRM_INVALID', verified.reason, {
        hint: '重新调用以获取新的确认令牌',
        environment: environment.name,
      });
    }
  }

  const response = await client.postForm(path, definitions.parameterized ? formBody(params) : '');
  const queueId = queueIdFromLocation(headerValue(response.headers, 'location'));
  const result: TriggerResult = {
    queued: true,
    endpoint,
    usedParameters: params,
    warnings,
    ...(queueId ? { queueId, queueUrl: `${environment.baseUrl}/queue/item/${queueId}/` } : {}),
  };

  if (queueId && options.waitForStartMs > 0) {
    const deadline = Date.now() + Math.min(options.waitForStartMs, 60_000);
    let waitedMs = 0;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      waitedMs = Date.now() - (deadline - Math.min(options.waitForStartMs, 60_000));
      const item = await client.fetchJson<{ cancelled?: boolean; executable?: { number?: number; url?: string } }>(
        `/queue/item/${queueId}/api/json?tree=cancelled,executable[number,url]`,
      );
      if (item.executable?.number !== undefined) {
        return {
          ...result,
          buildNumber: item.executable.number,
          ...(item.executable.url ? { buildUrl: item.executable.url } : {}),
          waitedMs,
        };
      }
    }
    throw new JenkinsError('QUEUE_TIMEOUT', `等待 ${options.waitForStartMs}ms 仍未拿到构建号`, {
      hint: '稍后用 jenkins_list_queue 查询 queueId，或调大 waitForStartMs',
      retryable: true,
      environment: environment.name,
    });
  }

  return result;
}

export interface StopResult {
  stopped: boolean;
  buildNumber: number;
  buildingAfter: boolean;
  result: string | null;
}

export async function stopBuild(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { job: string; buildNumber: unknown },
): Promise<StopResult> {
  if (!environment.policy.allowStop) {
    throw new JenkinsError('POLICY_DENIED', `环境 ${environment.name} 禁止停止构建`, {
      hint: '由管理员设置 policy.allowStop / JENKINS_MCP_<ENV>_ALLOW_STOP',
      environment: environment.name,
    });
  }
  const client = ctx.environments.client(environment);
  const build = parseBuildRef(options.buildNumber);
  if (typeof build !== 'number') {
    throw new JenkinsError('BUILD_NOT_RUNNING', '停止构建必须指定具体构建号，不能使用 lastBuild 等关键字');
  }

  const detail = await client.fetchJson<{
    building?: boolean;
    result?: string | null;
    actions?: { _class?: string; causes?: { _class?: string; userId?: string }[] }[];
  }>(`${buildPath(options.job, build)}/api/json?tree=building,result,actions[_class,causes[_class,userId]]`);

  if (!detail.building) {
    throw new JenkinsError('BUILD_NOT_RUNNING', `构建 #${build} 已结束（${detail.result ?? 'unknown'}），无法停止`, {
      environment: environment.name,
    });
  }

  if (environment.policy.strictOwnBuilds) {
    const who = await client.whoAmI();
    const owner = extractCauses(detail.actions).find((cause) => cause.userId)?.userId;
    if (who?.name && owner && who.name !== owner) {
      throw new JenkinsError('NOT_BUILD_OWNER', `构建 #${build} 由 ${owner} 触发，当前用户 ${who.name} 不能停止`, {
        hint: '关闭 strictOwnBuilds，或由构建发起人停止',
        environment: environment.name,
      });
    }
  }

  await client.postForm(`${buildPath(options.job, build)}/stop`, '');
  const after = await client.fetchJson<{ building?: boolean; result?: string | null }>(
    `${buildPath(options.job, build)}/api/json?tree=building,result`,
  );
  return {
    stopped: true,
    buildNumber: build,
    buildingAfter: Boolean(after.building),
    result: after.result ?? null,
  };
}

export async function cancelQueueItem(
  ctx: AppContext,
  environment: EnvironmentConfig,
  queueId: number,
): Promise<{ cancelled: boolean; queueId: number }> {
  if (!environment.policy.allowStop) {
    throw new JenkinsError('POLICY_DENIED', `环境 ${environment.name} 禁止取消排队`, {
      environment: environment.name,
    });
  }
  const client = ctx.environments.client(environment);
  await client.postForm(`/queue/cancelItem?id=${queueId}`, '');
  return { cancelled: true, queueId };
}
