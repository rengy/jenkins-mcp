import { createHash, randomBytes } from 'node:crypto';
import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import type { JenkinsResponse } from '../jenkins/client.js';
import { JenkinsError } from '../jenkins/errors.js';
import { jobPath } from '../jenkins/paths.js';

export interface WebhookOptions {
  job: string;
  ref?: string;
  branch?: string;
  commitSha?: string;
  userName?: string;
  projectId?: number;
  pathWithNamespace?: string;
  extraPayload?: Record<string, unknown>;
  dryRun: boolean;
  waitForBuildMs: number;
}

export interface WebhookResult {
  endpoint: string;
  httpStatus?: number;
  buildNumber?: number;
  matchedBy?: string;
  payloadHash?: string;
  warnings: string[];
  dryRun?: boolean;
  method?: 'POST';
  headers?: Record<string, string>;
  payload?: Record<string, unknown>;
}

function randomSha(): string {
  return randomBytes(20).toString('hex');
}

function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    const existing = result[key];
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      existing &&
      typeof existing === 'object' &&
      !Array.isArray(existing)
    ) {
      result[key] = deepMerge(existing as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function buildWebhookPayload(
  options: WebhookOptions,
  environment: EnvironmentConfig,
): {
  payload: Record<string, unknown>;
  userName: string;
  endpoint: string;
} {
  const branch = options.branch ?? 'master';
  const ref = options.ref ?? `refs/heads/${branch}`;
  const sha = options.commitSha ?? randomSha();
  const userName = options.userName ?? `mcp-${randomBytes(4).toString('hex')}`;
  const path = (options.pathWithNamespace ?? options.job).replace(/^\/+|\/+$/g, '');
  const segments = path.split('/');
  const name = segments[segments.length - 1] ?? path;
  const namespace = segments.slice(0, -1).join('/');
  const gitlabBase = environment.gitlab?.baseUrl?.replace(/\/+$/, '');
  const webUrl = gitlabBase ? `${gitlabBase}/${path}` : path;
  const gitHttp = gitlabBase ? `${gitlabBase}/${path}.git` : '';
  const gitSsh = '';
  const timestamp = new Date().toISOString();

  const payload: Record<string, unknown> = {
    object_kind: 'push',
    event_name: 'push',
    before: '0'.repeat(40),
    after: sha,
    ref,
    checkout_sha: sha,
    message: null,
    user_id: 1,
    user_name: userName,
    user_username: userName,
    user_email: 'mcp@jenkins-mcp.invalid',
    project_id: options.projectId ?? 1,
    project: {
      id: options.projectId ?? 1,
      name,
      description: '',
      web_url: webUrl,
      git_ssh_url: gitSsh,
      git_http_url: gitHttp,
      namespace,
      visibility_level: 0,
      path_with_namespace: path,
      default_branch: branch,
      ci_config_path: null,
      homepage: webUrl,
      url: gitSsh || gitHttp,
    },
    repository: {
      name,
      url: gitSsh || gitHttp,
      description: '',
      homepage: webUrl,
      git_http_url: gitHttp,
      git_ssh_url: gitSsh,
      visibility_level: 0,
    },
    commits: [
      {
        id: sha,
        message: 'triggered by jenkins-mcp',
        title: 'triggered by jenkins-mcp',
        timestamp,
        url: gitlabBase ? `${webUrl}/-/commit/${sha}` : sha,
        author: { name: 'jenkins-mcp', email: 'mcp@jenkins-mcp.invalid' },
        added: [],
        modified: [],
        removed: [],
      },
    ],
    total_commits_count: 1,
  };

  const merged = options.extraPayload ? deepMerge(payload, options.extraPayload) : payload;
  const endpoint = `${environment.baseUrl}/project/${path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
  return { payload: merged, userName, endpoint };
}

async function assertJobHasGitlabTrigger(ctx: AppContext, environment: EnvironmentConfig, job: string): Promise<void> {
  const client = ctx.environments.client(environment);
  // Preferred: read config.xml (works for jobs we can configure) and look for a GitLab trigger.
  try {
    const config = await client.fetch(`${jobPath(job)}/config.xml`);
    if (!/GitLabPushTrigger|GitLabConnectionProperty/.test(config.body)) {
      throw new JenkinsError('WEBHOOK_UNSUPPORTED', `任务 ${job} 没有 GitLab 触发器，无法通过 webhook 触发`, {
        hint: '在任务里勾选「Build when a change is pushed to GitLab」',
        environment: environment.name,
      });
    }
    return;
  } catch (error) {
    if (error instanceof JenkinsError && error.code === 'WEBHOOK_UNSUPPORTED') throw error;
    // 403/404: fall back to the property heuristic.
  }

  try {
    const data = await client.fetchJson<{ property?: { _class?: string }[] }>(
      `${jobPath(job)}/api/json?tree=property[_class]`,
    );
    const classes = (data.property ?? []).map((item) => item._class ?? '');
    if (!classes.some((name) => name.includes('GitLabConnectionProperty'))) {
      throw new JenkinsError('WEBHOOK_UNSUPPORTED', `任务 ${job} 没有 GitLab 连接配置，无法通过 webhook 触发`, {
        hint: '在任务里配置 GitLab 连接与「Build when a change is pushed to GitLab」触发器',
        environment: environment.name,
      });
    }
  } catch (error) {
    if (error instanceof JenkinsError) throw error;
    throw new JenkinsError('WEBHOOK_UNSUPPORTED', `无法读取任务 ${job} 的属性`, {
      hint: error instanceof Error ? error.message : String(error),
      environment: environment.name,
    });
  }
}

function mapWebhookError(error: unknown, environment: EnvironmentConfig, endpoint: string): never {
  if (error instanceof JenkinsError) {
    if (error.httpStatus === 401 || error.httpStatus === 403) {
      throw new JenkinsError('WEBHOOK_AUTH_FAILED', 'GitLab webhook 鉴权失败', {
        hint: '检查 JENKINS_MCP_<ENV>_GITLAB_WEBHOOK_TOKEN 是否与 Jenkins 侧 secret 一致',
        environment: environment.name,
        httpStatus: error.httpStatus,
      });
    }
    if (error.httpStatus === 404) {
      throw new JenkinsError('WEBHOOK_UNSUPPORTED', `webhook 端点不存在：${endpoint}`, {
        hint: '确认任务路径与 GitLab 触发配置',
        environment: environment.name,
        httpStatus: 404,
      });
    }
    if (error.httpStatus && error.httpStatus >= 400) {
      throw new JenkinsError('WEBHOOK_BAD_PAYLOAD', `Jenkins 拒绝了 webhook（${error.httpStatus}）`, {
        hint: 'payload 字段可能不全；用 dryRun 检查，或补 extraPayload',
        environment: environment.name,
        httpStatus: error.httpStatus,
      });
    }
    throw error;
  }
  throw new JenkinsError('WEBHOOK_BAD_PAYLOAD', '调用 webhook 失败', {
    hint: error instanceof Error ? error.message : String(error),
    environment: environment.name,
  });
}

async function correlateBuild(
  ctx: AppContext,
  environment: EnvironmentConfig,
  job: string,
  userName: string,
  timeoutMs: number,
): Promise<number | undefined> {
  if (timeoutMs <= 0) return undefined;
  const client = ctx.environments.client(environment);
  const deadline = Date.now() + Math.min(timeoutMs, 60_000);
  const tree = 'builds[number,actions[causes[_class,shortDescription]]]{0,5}';
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    try {
      const data = await client.fetchJson<{
        builds?: { number?: number; actions?: { causes?: { shortDescription?: string }[] }[] }[];
      }>(`${jobPath(job)}/api/json?tree=${encodeURIComponent(tree)}`);
      const match = (data.builds ?? []).find((build) =>
        (build.actions ?? []).some((action) =>
          (action.causes ?? []).some((cause) => (cause.shortDescription ?? '').includes(`by ${userName}`)),
        ),
      );
      if (match?.number !== undefined) return match.number;
    } catch {
      // keep polling until deadline
    }
  }
  return undefined;
}

export async function triggerWebhook(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: WebhookOptions,
): Promise<WebhookResult> {
  if (!environment.policy.allowWebhookTrigger) {
    throw new JenkinsError('WEBHOOK_DISABLED', `环境 ${environment.name} 未开启 webhook 触发`, {
      hint: '设置 policy.allowWebhookTrigger 或 JENKINS_MCP_<ENV>_ALLOW_WEBHOOK_TRIGGER=true',
      environment: environment.name,
    });
  }

  await assertJobHasGitlabTrigger(ctx, environment, options.job);
  const { payload, userName, endpoint } = buildWebhookPayload(options, environment);
  const payloadHash = `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)}`;
  const warnings: string[] = [];
  const token = environment.gitlab?.webhookToken;
  if (!token) warnings.push('未配置 GITLAB_WEBHOOK_TOKEN，请求未带 X-Gitlab-Token');

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'X-Gitlab-Event': 'Push Hook',
    ...(token ? { 'X-Gitlab-Token': token } : {}),
  };

  if (options.dryRun) {
    return {
      dryRun: true,
      endpoint,
      method: 'POST',
      headers: { ...headers, ...(token ? { 'X-Gitlab-Token': '***' } : {}) },
      payload,
      warnings,
    };
  }

  const client = ctx.environments.client(environment);
  let response: JenkinsResponse;
  try {
    response = await client.fetch(
      `/project/${options.job
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/')}`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        headers,
      },
    );
  } catch (error) {
    mapWebhookError(error, environment, endpoint);
  }

  const status = response.status;
  if (status >= 300 && status < 400) {
    throw new JenkinsError('WEBHOOK_REDIRECT', `webhook 发生重定向（${status}）`, {
      hint: 'webhook 地址必须使用 https，且不要依赖 301 跳转',
      environment: environment.name,
      httpStatus: status,
    });
  }
  if (status >= 400) {
    mapWebhookError(new JenkinsError('UPSTREAM_ERROR', 'webhook 失败', { httpStatus: status }), environment, endpoint);
  }

  const buildNumber = await correlateBuild(ctx, environment, options.job, userName, options.waitForBuildMs);
  if (options.waitForBuildMs > 0 && buildNumber === undefined) {
    throw new JenkinsError(
      'WEBHOOK_TIMEOUT',
      `webhook 已接受（${status}），但 ${options.waitForBuildMs}ms 内未关联到构建`,
      {
        hint: '稍后用 jenkins_list_builds 查看；或增大 waitForBuildMs',
        retryable: true,
        environment: environment.name,
        httpStatus: status,
      },
    );
  }

  return {
    endpoint,
    httpStatus: status,
    ...(buildNumber !== undefined
      ? { buildNumber, matchedBy: `cause:GitLabWebHookCause:Started by GitLab push by ${userName}` }
      : {}),
    payloadHash,
    warnings,
  };
}
