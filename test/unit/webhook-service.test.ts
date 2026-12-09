import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/config/load.js';
import type { AppConfig, EnvironmentConfig } from '../../src/config/schema.js';
import { silentLogger } from '../../src/infra/logger.js';
import { JenkinsClient } from '../../src/jenkins/client.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';
import { buildWebhookPayload, triggerWebhook } from '../../src/services/webhook-service.js';

const baseEnv = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'rengy',
  JENKINS_MCP_API_TOKEN: 'secret',
};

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

const PROPERTY_PATH = '/job/team/job/app/api/json?tree=' + encodeURIComponent('property[_class]');

function mockGitlabJob(): void {
  mock!
    .get('https://jenkins.example.com')
    .intercept({ path: PROPERTY_PATH, method: 'GET' })
    .reply(
      200,
      JSON.stringify({ property: [{ _class: 'com.dabsquared.gitlabjenkins.connection.GitLabConnectionProperty' }] }),
    );
}

describe('payload 构造', () => {
  const { config } = loadConfig({}, baseEnv);
  const environment = config.environments[0] as EnvironmentConfig;

  it('包含 project / repository / commits 等必需字段', () => {
    const { payload } = buildWebhookPayload(
      { job: 'team/app', branch: 'master', dryRun: true, waitForBuildMs: 0 },
      environment,
    );
    expect(payload.object_kind).toBe('push');
    expect(payload.ref).toBe('refs/heads/master');
    expect(payload.project).toBeTruthy();
    expect(payload.repository).toBeTruthy();
    expect(Array.isArray(payload.commits)).toBe(true);
  });

  it('ref 优先于 branch，extraPayload 深合并', () => {
    const { payload } = buildWebhookPayload(
      {
        job: 'team/app',
        branch: 'dev',
        ref: 'refs/heads/release',
        dryRun: true,
        waitForBuildMs: 0,
        extraPayload: { project: { id: 9 } },
      },
      environment,
    );
    expect(payload.ref).toBe('refs/heads/release');
    expect((payload.project as { id: number }).id).toBe(9);
    expect((payload.project as { name: string }).name).toBe('app');
  });

  it('endpoint 由 job 路径拼出', () => {
    const { endpoint } = buildWebhookPayload({ job: 'team/app', dryRun: true, waitForBuildMs: 0 }, environment);
    expect(endpoint).toBe('https://jenkins.example.com/project/team/app');
  });
});

describe('webhook 触发', () => {
  it('未开启时 WEBHOOK_DISABLED', async () => {
    const { ctx, environment } = makeContext();
    await expect(
      triggerWebhook(ctx, environment, { job: 'team/app', dryRun: true, waitForBuildMs: 0 }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_DISABLED' });
  });

  it('dryRun 不发 POST', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    const result = await triggerWebhook(ctx, environment, {
      job: 'team/app',
      branch: 'master',
      dryRun: true,
      waitForBuildMs: 0,
    });
    expect(result.dryRun).toBe(true);
    expect(result.method).toBe('POST');
    expect(result.headers?.['X-Gitlab-Event']).toBe('Push Hook');
    expect(result.payload?.ref).toBe('refs/heads/master');
  });

  it('任务没有 GitLab 连接时 WEBHOOK_UNSUPPORTED', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: PROPERTY_PATH, method: 'GET' })
      .reply(200, JSON.stringify({ property: [] }));
    await expect(
      triggerWebhook(ctx, environment, { job: 'team/app', dryRun: true, waitForBuildMs: 0 }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_UNSUPPORTED' });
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
    const result = await triggerWebhook(ctx, environment, {
      job: 'team/app',
      userName: 'mcp-test',
      dryRun: false,
      waitForBuildMs: 1_500,
    });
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
    await expect(
      triggerWebhook(ctx, environment, { job: 'team/app', dryRun: false, waitForBuildMs: 0 }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_AUTH_FAILED' });
  });

  it('500 映射为 WEBHOOK_BAD_PAYLOAD', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/project/team/app', method: 'POST' })
      .reply(500, 'boom');
    await expect(
      triggerWebhook(ctx, environment, { job: 'team/app', dryRun: false, waitForBuildMs: 0 }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_BAD_PAYLOAD' });
  });

  it('301 映射为 WEBHOOK_REDIRECT', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_WEBHOOK_TRIGGER: 'true' });
    mockGitlabJob();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/project/team/app', method: 'POST' })
      .reply(301, '', { headers: { location: 'https://jenkins.example.com/project/team/app' } });
    await expect(
      triggerWebhook(ctx, environment, { job: 'team/app', dryRun: false, waitForBuildMs: 0 }),
    ).rejects.toMatchObject({ code: 'WEBHOOK_REDIRECT' });
  });
});
