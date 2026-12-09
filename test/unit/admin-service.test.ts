import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/app.js';
import { loadConfig } from '../../src/config/load.js';
import type { AppConfig, EnvironmentConfig } from '../../src/config/schema.js';
import { silentLogger } from '../../src/infra/logger.js';
import { JenkinsClient } from '../../src/jenkins/client.js';
import { getSystemInfo, listPlugins, parseSystemInfoHtml } from '../../src/services/admin-service.js';
import { EnvironmentResolver } from '../../src/services/environment-resolver.js';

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

function makeContext(): { ctx: AppContext; config: AppConfig; environment: EnvironmentConfig } {
  const { config } = loadConfig({}, baseEnv);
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
  return { ctx, config, environment: config.environments[0] as EnvironmentConfig };
}

describe('插件清单', () => {
  it('解析插件列表并按名称过滤', async () => {
    const { ctx, environment } = makeContext();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/pluginManager/api/json?depth=1', method: 'GET' })
      .reply(
        200,
        JSON.stringify({
          plugins: [
            { shortName: 'workflow-api', longName: 'Pipeline: API', version: '1.0', enabled: true, hasUpdate: false },
            { shortName: 'git', longName: 'Git plugin', version: '5.0', enabled: true, hasUpdate: true },
          ],
        }),
      );
    const result = await listPlugins(ctx, environment, { filter: 'git', onlyUpdates: false, limit: 10 });
    expect(result.supported).toBe(true);
    expect(result.items.map((plugin) => plugin.shortName)).toEqual(['git']);
    expect(result.items[0]?.hasUpdate).toBe(true);
    expect(result.total).toBe(1);
  });

  it('403 时返回 supported:false', async () => {
    const { ctx, environment } = makeContext();
    mock!
      .get('https://jenkins.example.com')
      .intercept({ path: '/pluginManager/api/json?depth=1', method: 'GET' })
      .reply(403, 'forbidden');
    const result = await listPlugins(ctx, environment, { onlyUpdates: false, limit: 10 });
    expect(result.supported).toBe(false);
    expect(result.reason).toContain('Overall/Administer');
  });
});

describe('系统信息', () => {
  it('从 systemInfo HTML 解析段落', async () => {
    const { ctx, environment } = makeContext();
    const html = `
      <h2>System Properties</h2>
      <table><tr><td>java.version</td><td>17.0.11</td></tr>
      <tr><td>os.name</td><td>Linux</td></tr></table>
      <h2>Environment Variables</h2>
      <table><tr><td>PATH</td><td>/usr/bin</td></tr></table>
    `;
    mock!.get('https://jenkins.example.com').intercept({ path: '/systemInfo', method: 'GET' }).reply(200, html);
    const result = await getSystemInfo(ctx, environment, { sections: [] });
    expect(result.supported).toBe(true);
    expect(result.sections.map((section) => section.title)).toEqual(['System Properties', 'Environment Variables']);
    expect(result.sections[0]?.entries['java.version']).toBe('17.0.11');
  });

  it('403 时返回 supported:false', async () => {
    const { ctx, environment } = makeContext();
    mock!.get('https://jenkins.example.com').intercept({ path: '/systemInfo', method: 'GET' }).reply(403, 'forbidden');
    const result = await getSystemInfo(ctx, environment, { sections: [] });
    expect(result.supported).toBe(false);
  });

  it('HTML 结构未知时返回空段落', () => {
    expect(parseSystemInfoHtml('<html><body>nothing</body></html>')).toEqual([]);
  });
});
