import { createHash, randomBytes } from 'node:crypto';
import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import type { JenkinsResponse } from '../jenkins/client.js';
import { JenkinsError } from '../jenkins/errors.js';
import { jobPath } from '../jenkins/paths.js';
import { normalizePathWithNamespace, parseRepositoryUrl } from './webhook-repository.js';

export interface WebhookOptions {
  job: string;
  repositoryUrl: string;
  gitlabBaseUrl?: string;
  projectId: number;
  ref?: string;
  branch?: string;
  commitSha?: string;
  userName?: string;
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

function badParam(message: string, hint?: string): JenkinsError {
  return new JenkinsError('WEBHOOK_BAD_PARAM', message, hint ? { hint } : {});
}

interface ResolvedRef {
  ref: string;
  defaultBranch: string;
}

function resolveRef(branchInput?: string, refInput?: string): ResolvedRef {
  const branch = branchInput?.trim();
  const ref = refInput?.trim();
  if (branchInput !== undefined && !branch) {
    throw badParam('branch 不能为空');
  }
  if (refInput !== undefined && !ref) {
    throw badParam('ref 不能为空');
  }
  if (branch && ref) {
    if (ref !== `refs/heads/${branch}`) {
      throw badParam('branch 与 ref 不一致', `branch=${branch} 时 ref 应为 refs/heads/${branch}`);
    }
    return { ref, defaultBranch: branch };
  }
  if (ref) {
    if (ref.startsWith('refs/heads/')) {
      const branchName = ref.slice('refs/heads/'.length);
      if (!branchName) {
        throw badParam('ref 不合法', 'refs/heads/ 后需要分支名');
      }
      return { ref, defaultBranch: branchName };
    }
    return { ref, defaultBranch: 'master' };
  }
  const resolvedBranch = branch ?? 'master';
  return { ref: `refs/heads/${resolvedBranch}`, defaultBranch: resolvedBranch };
}

function readPath(root: Record<string, unknown>, path: string): unknown {
  let current: unknown = root;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function displayValue(value: unknown): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function assertProtectedFields(payload: Record<string, unknown>, expected: Record<string, string | number>): void {
  for (const [path, value] of Object.entries(expected)) {
    const actual = readPath(payload, path);
    if (actual !== value) {
      throw badParam(
        `核心仓库字段 ${path} 的最终值与参数不一致`,
        `期望：${displayValue(value)}；实际：${displayValue(actual)}；extraPayload 不允许改写核心仓库字段`,
      );
    }
  }
  for (const path of ['project.git_ssh_url', 'repository.git_ssh_url']) {
    const value = readPath(payload, path);
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
      throw badParam(`${path} 必须为非空字符串`);
    }
  }
}

export function buildWebhookPayload(
  options: WebhookOptions,
  environment: EnvironmentConfig,
): {
  payload: Record<string, unknown>;
  userName: string;
  endpoint: string;
} {
  const repository = parseRepositoryUrl(options.repositoryUrl, options.gitlabBaseUrl);

  if (options.pathWithNamespace !== undefined) {
    const explicitPath = normalizePathWithNamespace(options.pathWithNamespace);
    if (explicitPath !== repository.pathWithNamespace) {
      throw badParam(
        'pathWithNamespace 与 repositoryUrl 解析出的项目路径不一致',
        `repositoryUrl 解析为 ${repository.pathWithNamespace}；pathWithNamespace 为 ${explicitPath}`,
      );
    }
  }

  if (!Number.isInteger(options.projectId) || options.projectId <= 0) {
    throw badParam('projectId 必须为正整数', 'projectId 是 GitLab 项目 ID，不是 Jenkins job 编号');
  }
  const projectId = options.projectId;
  const resolvedRef = resolveRef(options.branch, options.ref);
  const sha = options.commitSha ?? randomSha();
  const userName = options.userName ?? `mcp-${randomBytes(4).toString('hex')}`;
  const timestamp = new Date().toISOString();

  const payload: Record<string, unknown> = {
    object_kind: 'push',
    event_name: 'push',
    before: '0'.repeat(40),
    after: sha,
    ref: resolvedRef.ref,
    checkout_sha: sha,
    message: null,
    user_id: 1,
    user_name: userName,
    user_username: userName,
    user_email: 'mcp@jenkins-mcp.invalid',
    project_id: projectId,
    project: {
      id: projectId,
      name: repository.name,
      description: '',
      web_url: repository.webUrl,
      ...(repository.sshUrl ? { git_ssh_url: repository.sshUrl } : {}),
      git_http_url: repository.httpUrl,
      namespace: repository.namespace,
      visibility_level: 0,
      path_with_namespace: repository.pathWithNamespace,
      default_branch: resolvedRef.defaultBranch,
      ci_config_path: null,
      homepage: repository.webUrl,
      url: repository.url,
    },
    repository: {
      name: repository.name,
      url: repository.url,
      description: '',
      homepage: repository.webUrl,
      ...(repository.sshUrl ? { git_ssh_url: repository.sshUrl } : {}),
      git_http_url: repository.httpUrl,
      visibility_level: 0,
    },
    commits: [
      {
        id: sha,
        message: 'triggered by jenkins-mcp',
        title: 'triggered by jenkins-mcp',
        timestamp,
        url: `${repository.webUrl}/-/commit/${sha}`,
        author: { name: 'jenkins-mcp', email: 'mcp@jenkins-mcp.invalid' },
        added: [],
        modified: [],
        removed: [],
      },
    ],
    total_commits_count: 1,
  };

  const merged = options.extraPayload ? deepMerge(payload, options.extraPayload) : payload;
  assertProtectedFields(merged, {
    ref: resolvedRef.ref,
    project_id: projectId,
    'project.id': projectId,
    'project.name': repository.name,
    'project.namespace': repository.namespace,
    'project.path_with_namespace': repository.pathWithNamespace,
    'project.default_branch': resolvedRef.defaultBranch,
    'project.web_url': repository.webUrl,
    'project.homepage': repository.webUrl,
    'project.url': repository.url,
    'project.git_http_url': repository.httpUrl,
    'repository.name': repository.name,
    'repository.url': repository.url,
    'repository.homepage': repository.webUrl,
    'repository.git_http_url': repository.httpUrl,
    ...(repository.sshUrl
      ? {
          'project.git_ssh_url': repository.sshUrl,
          'repository.git_ssh_url': repository.sshUrl,
        }
      : {}),
  });

  const endpoint = `${environment.baseUrl}/project/${options.job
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
        hint: 'payload 字段可能不全；先用 dryRun 检查参数与仓库地址',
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
      payloadHash,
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
