import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { JenkinsError } from '../../src/jenkins/errors.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';

const env = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.devx.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'token-default',
  JENKINS_MCP_TEST_BASE_URL: 'https://jenkins.test.example.com',
  JENKINS_MCP_TEST_USER: 'tester',
  JENKINS_MCP_TEST_API_TOKEN: 'token-test',
};

function resolver(): EnvironmentResolver {
  const { config } = loadConfig({}, env);
  return new EnvironmentResolver(config);
}

describe('环境解析', () => {
  it('未指定时用默认环境', () => {
    expect(resolver().resolve({}).name).toBe('default');
  });

  it('显式参数优先', () => {
    expect(resolver().resolve({ environment: 'test' }).name).toBe('test');
  });

  it('大小写不敏感', () => {
    expect(resolver().resolve({ environment: 'TEST' }).name).toBe('test');
  });

  it('label 与别名都能命中', () => {
    const { config } = loadConfig(
      {},
      { ...env, JENKINS_MCP_TEST_LABEL: '测试环境', JENKINS_MCP_TEST_ALIASES: 'qa,testing' },
    );
    const local = new EnvironmentResolver(config);
    expect(local.resolve({ environment: '测试环境' }).name).toBe('test');
    expect(local.resolve({ environment: 'QA' }).name).toBe('test');
  });

  it('别名可命中', () => {
    const { config } = loadConfig({}, env);
    const test = config.environments.find((item) => item.name === 'test');
    if (test) test.aliases = ['testing', '测试'];
    const local = new EnvironmentResolver(config);
    expect(local.resolve({ environment: '测试' }).name).toBe('test');
  });

  it('未知环境报 ENV_NOT_FOUND 并列出候选', () => {
    try {
      resolver().resolve({ environment: 'prod' });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(JenkinsError);
      const jenkinsError = error as JenkinsError;
      expect(jenkinsError.code).toBe('ENV_NOT_FOUND');
      expect(jenkinsError.hint).toContain('default');
      expect(jenkinsError.hint).toContain('test');
    }
  });

  it('同一环境复用同一个 client', () => {
    const local = resolver();
    const first = local.client(local.resolve({ environment: 'test' }));
    const second = local.client(local.resolve({ environment: 'test' }));
    expect(first).toBe(second);
  });
});
