import { Agent, ProxyAgent } from 'undici';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { createDispatcher, parseNoProxy, shouldBypassProxy } from '../../src/infra/proxy.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';
import { parseRequestOverrides, requestContext } from '../../src/transports/request-context.js';

const env = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.devx.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'secret',
};

function resolver(): EnvironmentResolver {
  const { config } = loadConfig({}, env);
  return new EnvironmentResolver(config);
}

describe('请求级环境', () => {
  it('只读请求头时不覆盖', () => {
    expect(parseRequestOverrides({}, true)).toBeUndefined();
    expect(parseRequestOverrides({ 'x-jenkins-env': 'test' }, false)).toBeUndefined();
  });

  it('解析 x-jenkins-env', () => {
    expect(parseRequestOverrides({ 'x-jenkins-env': 'test' }, true)).toEqual({ environment: 'test' });
  });

  it('解析临时凭证四件套', () => {
    const overrides = parseRequestOverrides(
      {
        'x-jenkins-url': 'https://jenkins.other.example.com',
        'x-jenkins-username': 'alice',
        'x-jenkins-token': 'tok',
      },
      true,
    );
    expect(overrides).toEqual({
      url: 'https://jenkins.other.example.com',
      username: 'alice',
      token: 'tok',
    });
  });

  it('用请求头构造临时环境（不落盘、不进配置）', () => {
    const local = resolver();
    const environment = requestContext.run(
      { url: 'https://jenkins.other.example.com/', username: 'alice', token: 'tok' },
      () => local.resolve({}),
    );
    expect(environment.name).toBe('request');
    expect(environment.baseUrl).toBe('https://jenkins.other.example.com');
    expect(environment.auth).toMatchObject({ type: 'apiToken', username: 'alice', token: 'tok' });
  });

  it('拒绝 http 的请求级 URL', () => {
    const local = resolver();
    expect(() =>
      requestContext.run({ url: 'http://jenkins.other.example.com', token: 'tok' }, () => local.resolve({})),
    ).toThrow();
  });

  it('缺 token 时报错', () => {
    const local = resolver();
    expect(() => requestContext.run({ url: 'https://jenkins.other.example.com' }, () => local.resolve({}))).toThrow();
  });

  it('不同临时用户拿到不同 client', () => {
    const local = resolver();
    const first = requestContext.run({ url: 'https://a.example.com', username: 'alice', token: 't1' }, () =>
      local.client(local.resolve({})),
    );
    const second = requestContext.run({ url: 'https://a.example.com', username: 'bob', token: 't2' }, () =>
      local.client(local.resolve({})),
    );
    expect(first).not.toBe(second);
  });

  it('x-jenkins-env 命中已配置环境', () => {
    const local = resolver();
    const environment = requestContext.run({ environment: 'default' }, () => local.resolve({}));
    expect(environment.name).toBe('default');
  });
});

describe('代理 dispatcher', () => {
  it('配置代理且未绕过时用 ProxyAgent', () => {
    const dispatcher = createDispatcher({
      baseUrl: 'https://jenkins.example.com',
      environment: 'default',
      tls: { verify: true },
      proxy: { url: 'http://proxy.example.com:3128', noProxy: [] },
    });
    expect(dispatcher).toBeInstanceOf(ProxyAgent);
  });

  it('命中 NO_PROXY 时用普通 Agent', () => {
    const dispatcher = createDispatcher({
      baseUrl: 'https://jenkins.corp.example.com',
      environment: 'default',
      tls: { verify: true },
      proxy: { url: 'http://proxy.example.com:3128', noProxy: ['.corp.example.com'] },
    });
    expect(dispatcher).toBeInstanceOf(Agent);
    expect(dispatcher).not.toBeInstanceOf(ProxyAgent);
  });
});

describe('代理绕过规则', () => {
  it('解析 NO_PROXY 列表', () => {
    expect(parseNoProxy('localhost, .corp.example.com ,*.internal')).toEqual([
      'localhost',
      '.corp.example.com',
      '*.internal',
    ]);
  });

  it('按后缀与通配匹配', () => {
    const list = parseNoProxy('localhost,.corp.example.com,*.internal');
    expect(shouldBypassProxy('localhost', list)).toBe(true);
    expect(shouldBypassProxy('jenkins.corp.example.com', list)).toBe(true);
    expect(shouldBypassProxy('a.internal', list)).toBe(true);
    expect(shouldBypassProxy('jenkins.example.com', list)).toBe(false);
    expect(shouldBypassProxy('anything', ['*'])).toBe(true);
  });
});
