import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/config/load.js';
import type { AppConfig, EnvironmentConfig } from '../../src/config/schema.js';
import { createConfirmToken, paramsHash, verifyConfirmToken } from '../../src/infra/confirm-token.js';
import { silentLogger } from '../../src/infra/logger.js';
import { JenkinsClient } from '../../src/jenkins/client.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';
import { cancelQueueItem, stopBuild, triggerBuild } from '../../src/services/write-service.js';

const baseEnv = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'secret',
};

let mock: MockAgent | undefined;

afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

function makeContext(envVars: Record<string, string> = {}): {
  ctx: AppContext;
  config: AppConfig;
  environment: EnvironmentConfig;
} {
  const { config } = loadConfig({}, { ...baseEnv, ...envVars });
  mock = new MockAgent();
  mock.disableNetConnect();
  const agent = mock;
  const resolver = new EnvironmentResolver(
    config,
    undefined,
    (environment) => new JenkinsClient(environment, { dispatcher: agent }),
  );
  const environment = config.environments[0] as EnvironmentConfig;
  const ctx: AppContext = {
    config,
    logger: silentLogger(),
    environments: resolver,
    startedAt: Date.now(),
    lastProbes: new Map(),
  };
  return { ctx, config, environment };
}

function pool(): ReturnType<MockAgent['get']> {
  return mock!.get('https://jenkins.example.com');
}

const PARAMS_PATH =
  '/job/team/job/app/api/json?tree=' +
  encodeURIComponent(
    'property[_class,parameterDefinitions[_class,name,type,description,defaultParameterValue[value],choices]]',
  );

function mockParams(body: unknown): void {
  pool().intercept({ path: PARAMS_PATH, method: 'GET' }).reply(200, JSON.stringify(body));
}

const parameterized = {
  property: [
    {
      _class: 'hudson.model.ParametersDefinitionProperty',
      parameterDefinitions: [
        { name: 'BRANCH', type: 'StringParameterDefinition', defaultParameterValue: { value: 'main' } },
        { name: 'TARGET', type: 'StringParameterDefinition' },
      ],
    },
  ],
};

describe('触发构建', () => {
  it('参数化任务走 buildWithParameters 并解析队列号', async () => {
    const { ctx, environment } = makeContext();
    mockParams(parameterized);
    pool()
      .intercept({ path: '/job/team/job/app/buildWithParameters', method: 'POST' })
      .reply(201, '', { headers: { location: 'https://jenkins.example.com/queue/item/77/' } });

    const result = await triggerBuild(ctx, environment, {
      job: 'team/app',
      params: { BRANCH: 'dev', TARGET: 'staging' },
      useDefaults: false,
      dryRun: false,
      waitForStartMs: 0,
    });
    expect(result.queued).toBe(true);
    expect(result.endpoint).toBe('buildWithParameters');
    expect(result.queueId).toBe(77);
  });

  it('非参数化任务走 build', async () => {
    const { ctx, environment } = makeContext();
    mockParams({ property: [] });
    pool()
      .intercept({ path: '/job/team/job/app/build', method: 'POST' })
      .reply(201, '', {
        headers: { location: 'https://jenkins.example.com/queue/item/78/' },
      });
    const result = await triggerBuild(ctx, environment, {
      job: 'team/app',
      params: {},
      useDefaults: false,
      dryRun: false,
      waitForStartMs: 0,
    });
    expect(result.endpoint).toBe('build');
    expect(result.queueId).toBe(78);
  });

  it('非参数化任务传参数报 NOT_PARAMETERIZED', async () => {
    const { ctx, environment } = makeContext();
    mockParams({ property: [] });
    await expect(
      triggerBuild(ctx, environment, {
        job: 'team/app',
        params: { X: '1' },
        useDefaults: false,
        dryRun: true,
        waitForStartMs: 0,
      }),
    ).rejects.toMatchObject({ code: 'NOT_PARAMETERIZED' });
  });

  it('未知参数报 UNKNOWN_PARAM 且列出合法参数', async () => {
    const { ctx, environment } = makeContext();
    mockParams(parameterized);
    await expect(
      triggerBuild(ctx, environment, {
        job: 'team/app',
        params: { NOPE: 'x' },
        useDefaults: false,
        dryRun: false,
        waitForStartMs: 0,
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_PARAM' });
  });

  it('缺必填参数报 MISSING_REQUIRED_PARAMS', async () => {
    const { ctx, environment } = makeContext();
    mockParams(parameterized);
    await expect(
      triggerBuild(ctx, environment, {
        job: 'team/app',
        params: { BRANCH: 'dev' },
        useDefaults: false,
        dryRun: false,
        waitForStartMs: 0,
      }),
    ).rejects.toMatchObject({ code: 'MISSING_REQUIRED_PARAMS' });
  });

  it('dryRun 不发 POST', async () => {
    const { ctx, environment } = makeContext();
    mockParams(parameterized);
    const result = await triggerBuild(ctx, environment, {
      job: 'team/app',
      params: { BRANCH: 'dev', TARGET: 'staging' },
      useDefaults: false,
      dryRun: true,
      waitForStartMs: 0,
    });
    expect(result.dryRun).toBe(true);
    expect(result.queued).toBe(false);
  });

  it('requireConfirm 环境首次调用只返回令牌，不触发', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_REQUIRE_CONFIRM: 'true' });
    mockParams(parameterized);
    const first = await triggerBuild(ctx, environment, {
      job: 'team/app',
      params: { BRANCH: 'dev', TARGET: 'staging' },
      useDefaults: false,
      dryRun: false,
      waitForStartMs: 0,
    });
    expect(first.queued).toBe(false);
    expect(first.confirmation?.required).toBe(true);
    expect(first.confirmation?.token).toBeTruthy();
  });

  it('带正确令牌时触发', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_REQUIRE_CONFIRM: 'true' });
    mockParams(parameterized);
    const params = { BRANCH: 'dev', TARGET: 'staging' };
    const { token } = createConfirmToken(ctx.config.confirmSecret, {
      environment: environment.name,
      job: 'team/app',
      paramsHash: paramsHash(params),
    });
    pool()
      .intercept({ path: '/job/team/job/app/buildWithParameters', method: 'POST' })
      .reply(201, '', { headers: { location: 'https://jenkins.example.com/queue/item/79/' } });
    const result = await triggerBuild(ctx, environment, {
      job: 'team/app',
      params,
      useDefaults: false,
      dryRun: false,
      waitForStartMs: 0,
      confirmToken: token,
    });
    expect(result.queueId).toBe(79);
  });

  it('令牌参数不一致时报 CONFIRM_INVALID', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_REQUIRE_CONFIRM: 'true' });
    mockParams(parameterized);
    const { token } = createConfirmToken(ctx.config.confirmSecret, {
      environment: environment.name,
      job: 'team/app',
      paramsHash: paramsHash({ BRANCH: 'other' }),
    });
    await expect(
      triggerBuild(ctx, environment, {
        job: 'team/app',
        params: { BRANCH: 'dev', TARGET: 'staging' },
        useDefaults: false,
        dryRun: false,
        waitForStartMs: 0,
        confirmToken: token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRM_INVALID' });
  });

  it('环境禁止触发时 POLICY_DENIED', async () => {
    const { ctx, environment } = makeContext({ JENKINS_MCP_ALLOW_TRIGGER: 'false' });
    await expect(
      triggerBuild(ctx, environment, {
        job: 'team/app',
        params: {},
        useDefaults: false,
        dryRun: true,
        waitForStartMs: 0,
      }),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  });
});

describe('停止构建', () => {
  const detailPath = `/job/team/job/app/12/api/json?tree=${encodeURIComponent('building,result,actions[_class,causes[_class,userId]]')}`;
  const statePath = `/job/team/job/app/12/api/json?tree=${encodeURIComponent('building,result')}`;

  it('先确认在跑再 stop', async () => {
    const { ctx, environment } = makeContext();
    pool()
      .intercept({ path: detailPath, method: 'GET' })
      .reply(200, JSON.stringify({ building: true, result: null }));
    pool().intercept({ path: '/job/team/job/app/12/stop', method: 'POST' }).reply(200, '');
    pool()
      .intercept({ path: statePath, method: 'GET' })
      .reply(200, JSON.stringify({ building: false, result: 'ABORTED' }));
    const result = await stopBuild(ctx, environment, { job: 'team/app', buildNumber: 12 });
    expect(result.stopped).toBe(true);
    expect(result.buildingAfter).toBe(false);
    expect(result.result).toBe('ABORTED');
  });

  it('已结束的构建报 BUILD_NOT_RUNNING', async () => {
    const { ctx, environment } = makeContext();
    pool()
      .intercept({ path: detailPath, method: 'GET' })
      .reply(200, JSON.stringify({ building: false, result: 'SUCCESS' }));
    await expect(stopBuild(ctx, environment, { job: 'team/app', buildNumber: 12 })).rejects.toMatchObject({
      code: 'BUILD_NOT_RUNNING',
    });
  });
});

describe('取消排队', () => {
  it('调用 cancelItem', async () => {
    const { ctx, environment } = makeContext();
    pool().intercept({ path: '/queue/cancelItem?id=55', method: 'POST' }).reply(200, '');
    await expect(cancelQueueItem(ctx, environment, 55)).resolves.toEqual({ cancelled: true, queueId: 55 });
  });
});

describe('确认令牌', () => {
  const payload = { environment: 'default', job: 'team/app', paramsHash: 'abc' };

  it('签名可验证', () => {
    const { token } = createConfirmToken('secret', payload);
    expect(verifyConfirmToken('secret', token, payload)).toEqual({ ok: true });
  });

  it('篡改签名失败', () => {
    const { token } = createConfirmToken('secret', payload);
    const tampered = `${token.slice(0, -2)}xx`;
    expect(verifyConfirmToken('secret', tampered, payload)).toMatchObject({ ok: false });
  });

  it('参数不一致失败', () => {
    const { token } = createConfirmToken('secret', payload);
    expect(verifyConfirmToken('secret', token, { ...payload, job: 'other' })).toMatchObject({ ok: false });
  });

  it('过期失败', () => {
    const { token } = createConfirmToken('secret', payload, -1000);
    expect(verifyConfirmToken('secret', token, payload)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('过期'),
    });
  });
});
