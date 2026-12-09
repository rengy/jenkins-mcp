import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import type { EnvironmentConfig } from '../../src/config/schema.js';
import { JenkinsClient, profileFor } from '../../src/jenkins/client.js';

const environment: EnvironmentConfig = {
  name: 'test',
  aliases: [],
  baseUrl: 'https://jenkins.example.com',
  auth: { type: 'apiToken', username: 'jenkins-bot', token: 'secret' },
  tls: { verify: true },
  policy: { allowTrigger: true, allowStop: true, requireConfirm: false, strictOwnBuilds: false },
  timeoutMs: 5_000,
  concurrency: 2,
  source: 'env',
};

let mock: MockAgent | undefined;

afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

function clientWithMock(): JenkinsClient {
  mock = new MockAgent();
  mock.disableNetConnect();
  return new JenkinsClient(environment, { dispatcher: mock });
}

describe('JenkinsClient', () => {
  it('从 X-Jenkins 读出 2.479.1 并归为 mid', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    pool.intercept({ path: '/api/json?tree=jobs[name]{0,1}', method: 'GET' }).reply(200, '{"jobs":[]}', {
      headers: { 'x-jenkins': '2.479.1', 'x-jenkins-session': 'abc123' },
    });
    const version = await client.getVersion();
    expect(version.version).toBe('2.479.1');
    expect(version.profile).toBe('mid');
    expect(version.sessionId).toBe('abc123');
  });

  it('解析 whoAmI', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    pool
      .intercept({ path: '/whoAmI/api/json', method: 'GET' })
      .reply(
        200,
        JSON.stringify({ authenticated: true, anonymous: false, name: 'jenkins-bot', authorities: ['authenticated'] }),
      );
    const who = await client.whoAmI();
    expect(who?.name).toBe('jenkins-bot');
    expect(who?.authorities).toEqual(['authenticated']);
  });

  it('whoAmI 404 时返回 undefined 而不是抛错', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    pool.intercept({ path: '/whoAmI/api/json', method: 'GET' }).reply(404, 'Not found');
    await expect(client.whoAmI()).resolves.toBeUndefined();
  });

  it('401 映射为 AUTH_FAILED', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    pool.intercept({ path: '/api/json?tree=jobs[name]{0,1}', method: 'GET' }).reply(401, 'unauthorized');
    await expect(client.getVersion()).rejects.toMatchObject({ code: 'AUTH_FAILED' });
  });

  it('403 带 crumb 特征映射为 CSRF_FAILED', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    pool
      .intercept({ path: '/api/json?tree=jobs[name]{0,1}', method: 'GET' })
      .reply(403, 'No valid crumb was included in the request');
    await expect(client.getVersion()).rejects.toMatchObject({ code: 'CSRF_FAILED' });
  });

  it('带上 Basic 认证头', async () => {
    const client = clientWithMock();
    const pool = mock!.get('https://jenkins.example.com');
    const expected = `Basic ${Buffer.from('jenkins-bot:secret').toString('base64')}`;
    pool
      .intercept({ path: '/api/json?tree=jobs[name]{0,1}', method: 'GET', headers: { authorization: expected } })
      .reply(200, '{}', { headers: { 'x-jenkins': '2.387.1' } });
    await expect(client.getVersion()).resolves.toMatchObject({ version: '2.387.1', profile: 'legacy' });
  });
});

describe('profileFor', () => {
  it.each([
    ['2.387.1', 'legacy'],
    ['2.479.1', 'mid'],
    ['2.580.3', 'modern'],
    ['2.593', 'modern'],
    ['unknown', 'unknown'],
  ])('%s -> %s', (version, profile) => {
    expect(profileFor(version)).toBe(profile);
  });
});
