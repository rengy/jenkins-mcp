import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';

const base = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.devx.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'token-default',
};

describe('环境发现', () => {
  it('从默认变量发现 default 环境', () => {
    const { config, problems } = loadConfig({}, { ...base });
    expect(problems).toEqual([]);
    expect(config.environments).toHaveLength(1);
    expect(config.environments[0]?.name).toBe('default');
    expect(config.defaultEnvironment).toBe('default');
    expect(config.environments[0]?.auth.username).toBe('jenkins-bot');
  });

  it('从 {ENV}_BASE_URL 推导自定义环境', () => {
    const { config, problems } = loadConfig(
      {},
      {
        ...base,
        JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
        JENKINS_MCP_TEST_USER: 'tester',
        JENKINS_MCP_TEST_API_TOKEN: 'token-test',
        JENKINS_MCP_STAGE_BASE_URL: 'https://jenkins.stage.example.com',
        JENKINS_MCP_STAGE_USER: 'stager',
        JENKINS_MCP_STAGE_API_TOKEN: 'token-stage',
      },
    );
    expect(problems).toEqual([]);
    expect(config.environments.map((env) => env.name).sort()).toEqual(['default', 'stage', 'test']);
    const test = config.environments.find((env) => env.name === 'test');
    expect(test?.baseUrl).toBe('https://jenkins.test.example.com');
    expect(test?.auth.token).toBe('token-test');
  });

  it('从环境变量读取 label 与 aliases', () => {
    const { config, problems } = loadConfig(
      {},
      {
        ...base,
        JENKINS_MCP_LABEL: '开发环境',
        JENKINS_MCP_ALIASES: '开发,dev',
        JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
        JENKINS_MCP_TEST_USER: 'tester',
        JENKINS_MCP_TEST_API_TOKEN: 'token-test',
        JENKINS_MCP_TEST_LABEL: '测试环境',
        JENKINS_MCP_TEST_ALIASES: '测试,qa',
      },
    );
    expect(problems).toEqual([]);
    const def = config.environments.find((env) => env.name === 'default');
    const test = config.environments.find((env) => env.name === 'test');
    expect(def?.label).toBe('开发环境');
    expect(def?.aliases).toEqual(['开发', 'dev']);
    expect(test?.label).toBe('测试环境');
    expect(test?.aliases).toEqual(['测试', 'qa']);
  });

  it('别名与其他环境重名时报错', () => {
    const { problems } = loadConfig(
      {},
      {
        ...base,
        JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
        JENKINS_MCP_TEST_USER: 'tester',
        JENKINS_MCP_TEST_API_TOKEN: 'token-test',
        JENKINS_MCP_TEST_ALIASES: 'default',
      },
    );
    expect(problems.some((problem) => problem.message.includes('重名'))).toBe(true);
  });

  it('按失败信息点出缺失的变量名', () => {
    const { problems } = loadConfig({}, { JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com', ...base });
    expect(problems.some((problem) => problem.message.includes('缺少用户名'))).toBe(true);
    expect(problems.some((problem) => problem.hint?.includes('JENKINS_MCP_TEST_USER'))).toBe(true);
  });

  it('拒绝保留环境名', () => {
    const { problems } = loadConfig({}, { ...base, JENKINS_MCP_HTTP_BASE_URL: 'https://x.example.com' });
    expect(problems.some((problem) => problem.message.includes('被保留'))).toBe(true);
  });

  it('环境级覆盖优先于全局默认', () => {
    const { config } = loadConfig(
      {},
      {
        ...base,
        JENKINS_MCP_CONCURRENCY: '4',
        JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
        JENKINS_MCP_TEST_USER: 'tester',
        JENKINS_MCP_TEST_API_TOKEN: 'token-test',
        JENKINS_MCP_TEST_CONCURRENCY: '2',
        JENKINS_MCP_TEST_REQUIRE_CONFIRM: 'true',
        JENKINS_MCP_TEST_ALLOW_TRIGGER: 'false',
      },
    );
    const test = config.environments.find((env) => env.name === 'test');
    expect(test?.concurrency).toBe(2);
    expect(test?.policy.requireConfirm).toBe(true);
    expect(test?.policy.allowTrigger).toBe(false);
  });

  it('去掉 baseUrl 末尾斜杠', () => {
    const { config } = loadConfig({}, { ...base, JENKINS_MCP_BASE_URL: 'https://jenkins.example.com/' });
    expect(config.environments[0]?.baseUrl).toBe('https://jenkins.example.com');
  });

  it('拒绝带 /job 的 baseUrl', () => {
    const { problems } = loadConfig({}, { ...base, JENKINS_MCP_BASE_URL: 'https://jenkins.example.com/job/x' });
    expect(problems.some((problem) => problem.message.includes('/job'))).toBe(true);
  });

  it('缺省不读取 JENKINS_* 旧变量', () => {
    const { problems } = loadConfig({}, { JENKINS_BASE_URL: 'https://legacy.example.com' });
    expect(problems.some((problem) => problem.message.includes('未发现任何 Jenkins 环境'))).toBe(true);
  });

  it('开启 acceptLegacyEnv 后可回退旧变量', () => {
    const { config } = loadConfig(
      { acceptLegacyEnv: true },
      {
        JENKINS_BASE_URL: 'https://legacy.example.com',
        JENKINS_USER: 'legacy',
        JENKINS_API_TOKEN: 'legacy-token',
      },
    );
    expect(config.environments[0]?.baseUrl).toBe('https://legacy.example.com');
    expect(config.environments[0]?.auth.username).toBe('legacy');
  });

  it('支持 _USERNAME / _TOKEN 别名', () => {
    const { config, problems } = loadConfig(
      {},
      {
        JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
        JENKINS_MCP_USERNAME: 'alias-user',
        JENKINS_MCP_TOKEN: 'alias-token',
      },
    );
    expect(problems).toEqual([]);
    expect(config.environments[0]?.auth.username).toBe('alias-user');
    expect(config.environments[0]?.auth.token).toBe('alias-token');
  });

  it('ENVIRONMENTS 过滤生效', () => {
    const env = {
      ...base,
      JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
      JENKINS_MCP_TEST_USER: 'tester',
      JENKINS_MCP_TEST_API_TOKEN: 'token-test',
      JENKINS_MCP_ENVIRONMENTS: 'default',
    };
    const { config } = loadConfig({}, env);
    expect(config.environments.map((item) => item.name)).toEqual(['default']);
  });

  it('多环境无默认时报 ENV_REQUIRED', () => {
    const env = {
      JENKINS_MCP_DEFAULT_ENV: '',
      JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
      JENKINS_MCP_TEST_USER: 'tester',
      JENKINS_MCP_TEST_API_TOKEN: 'token-test',
      JENKINS_MCP_OTHER_BASE_URL: 'https://jenkins.other.example.com',
      JENKINS_MCP_OTHER_USER: 'other',
      JENKINS_MCP_OTHER_API_TOKEN: 'token-other',
    };
    const { problems } = loadConfig({}, env);
    expect(problems.some((problem) => problem.code === 'ENV_REQUIRED')).toBe(true);
  });

  it('非回环 HTTP 监听必须有令牌', () => {
    const { problems } = loadConfig({ transport: 'http', host: '0.0.0.0' }, { ...base });
    expect(problems.some((problem) => problem.message.includes('Bearer'))).toBe(true);
  });
});
