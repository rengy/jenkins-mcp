import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/config/load.js';
import type { EnvironmentConfig } from '../../src/config/schema.js';
import { silentLogger } from '../../src/infra/logger.js';
import { JenkinsClient } from '../../src/jenkins/client.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';
import { buildWebhookPayload, triggerWebhook, type WebhookOptions } from '../../src/services/webhook-service.js';
import { triggerWebhookTool } from '../../src/tools/builds/trigger-webhook.js';

const baseEnv = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'secret',
};

const REPO_URL = 'https://git.example.com/team/app.git';
const REPO_URL_NO_GIT = 'https://git.example.com/team/app';
const SSH_URL = 'ssh://git@git.example.com:8022/team/app.git';
const SCP_URL = 'git@git.example.com:team/app.git';
const GITLAB_BASE = 'https://git.example.com';

let mock: MockAgent | undefined;

afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

function makeContext(extra: Record<string, string> = {}): { ctx: AppContext; environment: EnvironmentConfig } {
  const { config } = loadConfig({}, { ...baseEnv, ...extra });
  mock = new MockAgent();
  mock.disableNetConnect();
  const agent = mock;
  const resolver = new EnvironmentResolver(
    config,
    undefined,
    (environment) => new JenkinsClient(environment, { dispatcher: agent }),
  );
  const ctx: AppContext = {
    config,
    logger: silentLogger(),
    environments: resolver,
    startedAt: Date.now(),
    lastProbes: new Map(),
  };
  return { ctx, environment: config.environments[0] as EnvironmentConfig };
}

const PROPERTY_PATH = `/job/team/job/app/api/json?tree=${encodeURIComponent('property[_class]')}`;

function mockGitlabJob(): void {
  mock!
    .get('https://jenkins.example.com')
    .intercept({ path: PROPERTY_PATH, method: 'GET' })
    .reply(
      200,
      JSON.stringify({ property: [{ _class: 'com.dabsquared.gitlabjenkins.connection.GitLabConnectionProperty' }] }),
    );
}

function webhookOptions(overrides: Partial<WebhookOptions> = {}): WebhookOptions {
  return {
    job: 'team/app',
    repositoryUrl: REPO_URL,
    projectId: 7,
    dryRun: true,
    waitForBuildMs: 0,
    ...overrides,
  };
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected function to throw');
}

describe('payload 构造', () => {
  const { config } = loadConfig({}, baseEnv);
  const environment = config.environments[0] as EnvironmentConfig;

  it('包含 project / repository / commits 等必需字段', () => {
    const { payload } = buildWebhookPayload(webhookOptions(), environment);
    const project = payload.project as Record<string, unknown>;
    const repository = payload.repository as Record<string, unknown>;
    expect(payload.object_kind).toBe('push');
    expect(payload.ref).toBe('refs/heads/master');
    expect(payload.project_id).toBe(7);
    expect(project).toBeTruthy();
    expect(repository).toBeTruthy();
    expect(Array.isArray(payload.commits)).toBe(true);
    expect(project.id).toBe(7);
    expect(project.path_with_namespace).toBe('team/app');
    expect(project.default_branch).toBe('master');
    expect(repository.url).toBe(REPO_URL);
    expect(repository.git_http_url).toBe(REPO_URL);
    expect(repository.git_ssh_url).toBe('git@git.example.com:team/app.git');
    expect(project.git_ssh_url).toBe('git@git.example.com:team/app.git');
  });

  it('按 repositoryUrl 生成仓库字段，与 Jenkins job 路径解耦', () => {
    const { payload } = buildWebhookPayload(
      webhookOptions({
        job: 'mbd/00.k8s/004.mbd-elastic',
        repositoryUrl: 'https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack.git',
        projectId: 1696,
        branch: '8.0',
        commitSha: '6c573628e0e8abe1d7614aaa92ad982e756122a8',
      }),
      environment,
    );
    const repository = payload.repository as Record<string, unknown>;
    const project = payload.project as Record<string, unknown>;
    expect(repository.url).toBe('https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack.git');
    expect(repository.name).toBe('elastic-stack');
    expect(repository.homepage).toBe('https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack');
    expect(repository.git_ssh_url).toBe('git@git.fzyun.io:media/bdc/mbd/cicd/public/elastic-stack.git');
    expect(project.name).toBe('elastic-stack');
    expect(project.namespace).toBe('media/bdc/mbd/cicd/public');
    expect(project.path_with_namespace).toBe('media/bdc/mbd/cicd/public/elastic-stack');
    expect(project.web_url).toBe('https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack');
    expect(project.git_http_url).toBe('https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack.git');
    expect(project.git_ssh_url).toBe('git@git.fzyun.io:media/bdc/mbd/cicd/public/elastic-stack.git');
    expect(project.url).toBe('https://git.fzyun.io/media/bdc/mbd/cicd/public/elastic-stack.git');
    expect(project.default_branch).toBe('8.0');
    expect(payload.project_id).toBe(1696);
    expect(payload.ref).toBe('refs/heads/8.0');
    expect(payload.after).toBe('6c573628e0e8abe1d7614aaa92ad982e756122a8');
  });

  it('HTTP 地址可省略 .git 并得到一致的 Web/HTTP 字段', () => {
    const { payload } = buildWebhookPayload(webhookOptions({ repositoryUrl: REPO_URL_NO_GIT }), environment);
    const repository = payload.repository as Record<string, unknown>;
    const project = payload.project as Record<string, unknown>;
    expect(repository.url).toBe(REPO_URL_NO_GIT);
    expect(repository.git_http_url).toBe(REPO_URL_NO_GIT);
    expect(repository.git_ssh_url).toBe('git@git.example.com:team/app.git');
    expect(project.web_url).toBe(REPO_URL_NO_GIT);
    expect(project.path_with_namespace).toBe('team/app');
    expect(project.git_ssh_url).toBe('git@git.example.com:team/app.git');
  });

  it('HTTP 地址支持 sshRepositoryUrl 覆盖自动派生的 SSH 地址', () => {
    const explicitSsh = 'ssh://git@git.example.com:2222/team/app.git';
    const { payload } = buildWebhookPayload(webhookOptions({ sshRepositoryUrl: explicitSsh }), environment);
    const repository = payload.repository as Record<string, unknown>;
    const project = payload.project as Record<string, unknown>;
    expect(repository.url).toBe(REPO_URL);
    expect(repository.git_http_url).toBe(REPO_URL);
    expect(repository.git_ssh_url).toBe(explicitSsh);
    expect(project.git_ssh_url).toBe(explicitSsh);
  });

  it('sshRepositoryUrl 必须为 SSH 地址且路径与 repositoryUrl 一致', () => {
    expect(
      captureError(() =>
        buildWebhookPayload(webhookOptions({ sshRepositoryUrl: 'https://git.example.com/team/app.git' }), environment),
      ),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(
      captureError(() =>
        buildWebhookPayload(webhookOptions({ sshRepositoryUrl: 'git@git.example.com:team/other.git' }), environment),
      ),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('SSH 地址生成 HTTP/Web 派生字段', () => {
    const { payload } = buildWebhookPayload(
      webhookOptions({ repositoryUrl: SSH_URL, gitlabBaseUrl: GITLAB_BASE }),
      environment,
    );
    const repository = payload.repository as Record<string, unknown>;
    const project = payload.project as Record<string, unknown>;
    expect(repository.url).toBe(SSH_URL);
    expect(repository.git_ssh_url).toBe(SSH_URL);
    expect(repository.git_http_url).toBe('https://git.example.com/team/app.git');
    expect(project.url).toBe(SSH_URL);
    expect(project.git_ssh_url).toBe(SSH_URL);
    expect(project.git_http_url).toBe('https://git.example.com/team/app.git');
    expect(project.web_url).toBe('https://git.example.com/team/app');
    expect(project.path_with_namespace).toBe('team/app');
  });

  it('SCP 形式与带子路径的 gitlabBaseUrl 正确拼接', () => {
    const { payload } = buildWebhookPayload(
      webhookOptions({ repositoryUrl: SCP_URL, gitlabBaseUrl: 'https://git.example.com/gitlab/' }),
      environment,
    );
    const repository = payload.repository as Record<string, unknown>;
    const project = payload.project as Record<string, unknown>;
    expect(repository.url).toBe(SCP_URL);
    expect(repository.git_http_url).toBe('https://git.example.com/gitlab/team/app.git');
    expect(project.git_http_url).toBe('https://git.example.com/gitlab/team/app.git');
    expect(project.web_url).toBe('https://git.example.com/gitlab/team/app');
  });

  it('SSH 地址缺少 gitlabBaseUrl 报 WEBHOOK_BAD_PARAM', () => {
    expect(
      captureError(() => buildWebhookPayload(webhookOptions({ repositoryUrl: SSH_URL }), environment)),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('pathWithNamespace 必须与 repositoryUrl 解析结果一致', () => {
    const { payload } = buildWebhookPayload(webhookOptions({ pathWithNamespace: 'team/app' }), environment);
    expect((payload.project as Record<string, unknown>).path_with_namespace).toBe('team/app');
    expect(
      captureError(() => buildWebhookPayload(webhookOptions({ pathWithNamespace: 'team/other' }), environment)),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('projectId 必须为正整数，不再默认 1', () => {
    expect(captureError(() => buildWebhookPayload(webhookOptions({ projectId: 0 }), environment))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
    expect(captureError(() => buildWebhookPayload(webhookOptions({ projectId: -1 }), environment))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
    expect(captureError(() => buildWebhookPayload(webhookOptions({ projectId: 1.5 }), environment))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
  });

  it('branch 与 ref 同时传入时必须一致，仅传 ref 时推导 default_branch', () => {
    const onlyRef = buildWebhookPayload(webhookOptions({ ref: 'refs/heads/8.0' }), environment).payload;
    expect(onlyRef.ref).toBe('refs/heads/8.0');
    expect((onlyRef.project as Record<string, unknown>).default_branch).toBe('8.0');
    const both = buildWebhookPayload(webhookOptions({ branch: '8.0', ref: 'refs/heads/8.0' }), environment).payload;
    expect(both.ref).toBe('refs/heads/8.0');
    expect((both.project as Record<string, unknown>).default_branch).toBe('8.0');
    expect(
      captureError(() => buildWebhookPayload(webhookOptions({ branch: '8.0', ref: 'refs/heads/dev' }), environment)),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    const onlyBranch = buildWebhookPayload(webhookOptions({ branch: '8.0' }), environment).payload;
    expect(onlyBranch.ref).toBe('refs/heads/8.0');
  });

  it('extraPayload 允许补充非核心字段，但拒绝改写核心仓库字段', () => {
    const { payload } = buildWebhookPayload(
      webhookOptions({ extraPayload: { project: { description: 'custom' } } }),
      environment,
    );
    const project = payload.project as Record<string, unknown>;
    expect(project.description).toBe('custom');
    expect(project.name).toBe('app');
    expect(
      captureError(() => buildWebhookPayload(webhookOptions({ extraPayload: { project: { id: 9 } } }), environment)),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(
      captureError(() =>
        buildWebhookPayload(webhookOptions({ extraPayload: { repository: { url: '' } } }), environment),
      ),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(
      captureError(() =>
        buildWebhookPayload(webhookOptions({ extraPayload: { repository: { git_ssh_url: '' } } }), environment),
      ),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(
      captureError(() =>
        buildWebhookPayload(
          webhookOptions({ extraPayload: { project: { git_ssh_url: 'git@host:other/app.git' } } }),
          environment,
        ),
      ),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('非法仓库地址返回 WEBHOOK_BAD_PARAM', () => {
    for (const repositoryUrl of [
      '',
      'file:///tmp/repo.git',
      '/tmp/repo.git',
      'ftp://git.example.com/team/app.git',
      'https://user:secret@git.example.com/team/app.git',
      'https://git.example.com/onlyone',
      'https://git.example.com/team/app.git?token=secret',
      SSH_URL,
    ]) {
      expect(
        captureError(() => buildWebhookPayload(webhookOptions({ repositoryUrl }), environment)),
        repositoryUrl,
      ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    }
    const error = captureError(() =>
      buildWebhookPayload(
        webhookOptions({ repositoryUrl: 'https://user:secret@git.example.com/team/app.git' }),
        environment,
      ),
    ) as Error;
    expect(error.message).not.toContain('secret');
  });

  it('endpoint 由 job 路径拼出，与 repositoryUrl 无关', () => {
    const { endpoint, payload } = buildWebhookPayload(webhookOptions(), environment);
    expect(endpoint).toBe('https://jenkins.example.com/project/team/app');
    expect((payload.repository as Record<string, unknown>).url).toBe(REPO_URL);
  });
});

describe('工具 schema', () => {
  it('要求 repositoryUrl 与 projectId，projectId 必须为正整数', () => {
    const schema = triggerWebhookTool.inputSchema;
    expect(schema.safeParse({ job: 'team/app' }).success).toBe(false);
    expect(schema.safeParse({ job: 'team/app', repositoryUrl: REPO_URL, projectId: 7 }).success).toBe(true);
    expect(
      schema.safeParse({
        job: 'team/app',
        repositoryUrl: REPO_URL,
        projectId: 7,
        sshRepositoryUrl: 'git@git.example.com:team/app.git',
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ job: 'team/app', repositoryUrl: REPO_URL, projectId: 7, sshRepositoryUrl: 123 }).success,
    ).toBe(false);
    expect(schema.safeParse({ job: 'team/app', repositoryUrl: REPO_URL, projectId: 0 }).success).toBe(false);
  });
});

describe('webhook 触发', () => {
  it('未开启时 WEBHOOK_DISABLED', async () => {
    const { ctx, environment } = makeContext();
    await expect(triggerWebhook(ctx, environment, webhookOptions())).rejects.toMatchObject({
      code: 'WEBHOOK_DISABLED',
    });
  });

  it('dryRun 不发 POST', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    const result = await triggerWebhook(ctx, environment, webhookOptions());
    expect(result.dryRun).toBe(true);
    expect(result.method).toBe('POST');
    expect(result.headers?.['X-Gitlab-Event']).toBe('Push Hook');
    expect(result.payload?.ref).toBe('refs/heads/master');
    expect(result.payload?.repository).toMatchObject({
      url: REPO_URL,
      git_ssh_url: 'git@git.example.com:team/app.git',
    });
    expect(result.payloadHash).toMatch(/^sha256:/);
  });

  it('任务没有 GitLab 连接时 WEBHOOK_UNSUPPORTED', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: PROPERTY_PATH, method: 'GET' })
      .reply(200, JSON.stringify({ property: [] }));
    await expect(triggerWebhook(ctx, environment, webhookOptions())).rejects.toMatchObject({
      code: 'WEBHOOK_UNSUPPORTED',
    });
  });

  it('200 后关联构建号', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!.get('https://jenkins.example.com').intercept({ path: '/project/team/app', method: 'POST' }).reply(200, '');
    const tree = 'builds[number,actions[causes[_class,shortDescription]]]{0,5}';
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: `/job/team/job/app/api/json?tree=${encodeURIComponent(tree)}`, method: 'GET' })
      .reply(
        200,
        JSON.stringify({
          builds: [
            { number: 7, actions: [{ causes: [{ shortDescription: 'Started by user foo' }] }] },
            { number: 8, actions: [{ causes: [{ shortDescription: 'Started by GitLab push by mcp-test' }] }] },
          ],
        }),
      );
    const result = await triggerWebhook(
      ctx,
      environment,
      webhookOptions({ dryRun: false, userName: 'mcp-test', waitForBuildMs: 1_500 }),
    );
    expect(result.httpStatus).toBe(200);
    expect(result.buildNumber).toBe(8);
    expect(result.matchedBy).toContain('mcp-test');
  });

  it('403 映射为 WEBHOOK_AUTH_FAILED', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/project/team/app', method: 'POST' })
      .reply(403, 'forbidden');
    await expect(triggerWebhook(ctx, environment, webhookOptions({ dryRun: false }))).rejects.toMatchObject({
      code: 'WEBHOOK_AUTH_FAILED',
    });
  });

  it('500 映射为 WEBHOOK_BAD_PAYLOAD', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/project/team/app', method: 'POST' })
      .reply(500, 'boom');
    await expect(triggerWebhook(ctx, environment, webhookOptions({ dryRun: false }))).rejects.toMatchObject({
      code: 'WEBHOOK_BAD_PAYLOAD',
    });
  });

  it('301 映射为 WEBHOOK_REDIRECT', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/project/team/app', method: 'POST' })
      .reply(301, '', { headers: { location: 'https://jenkins.example.com/project/team/app' } });
    await expect(triggerWebhook(ctx, environment, webhookOptions({ dryRun: false }))).rejects.toMatchObject({
      code: 'WEBHOOK_REDIRECT',
    });
  });

  it('参数校验失败时不发送 POST', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    await expect(
      triggerWebhook(ctx, environment, webhookOptions({ dryRun: false, extraPayload: { project: { id: 9 } } })),
    ).rejects.toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });
});
