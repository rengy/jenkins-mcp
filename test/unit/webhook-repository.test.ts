import { describe, expect, it } from 'vitest';
import { parseRepositoryUrl } from '../../src/services/webhook-repository.js';

const HTTP_URL = 'https://git.example.com/team/app.git';
const SSH_URL = 'ssh://git@git.example.com:8022/team/app.git';
const SCP_URL = 'git@git.example.com:team/app.git';
const GITLAB_BASE = 'https://git.example.com';

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected function to throw');
}

describe('仓库地址解析', () => {
  it('HTTP(S) 地址解析仓库路径并派生 SSH/Web 地址', () => {
    const parsed = parseRepositoryUrl(HTTP_URL);
    expect(parsed).toMatchObject({
      kind: 'http',
      url: HTTP_URL,
      pathWithNamespace: 'team/app',
      name: 'app',
      namespace: 'team',
      webUrl: 'https://git.example.com/team/app',
      httpUrl: HTTP_URL,
      sshUrl: 'git@git.example.com:team/app.git',
    });
  });

  it('HTTP 地址省略 .git 时 Web 地址不带 .git', () => {
    const parsed = parseRepositoryUrl('https://git.example.com/team/app');
    expect(parsed.pathWithNamespace).toBe('team/app');
    expect(parsed.webUrl).toBe('https://git.example.com/team/app');
    expect(parsed.httpUrl).toBe('https://git.example.com/team/app');
    expect(parsed.sshUrl).toBe('git@git.example.com:team/app.git');
  });

  it('HTTP 地址配合带子路径的 gitlabBaseUrl 时剥离前缀', () => {
    const parsed = parseRepositoryUrl('https://git.example.com/gitlab/team/app.git', 'https://git.example.com/gitlab/');
    expect(parsed.pathWithNamespace).toBe('team/app');
    expect(parsed.webUrl).toBe('https://git.example.com/gitlab/team/app');
    expect(parsed.httpUrl).toBe('https://git.example.com/gitlab/team/app.git');
    expect(parsed.sshUrl).toBe('git@git.example.com:team/app.git');
  });

  it('HTTP 地址支持调用级 sshRepositoryUrl 覆盖派生 SSH 地址', () => {
    const explicitSsh = 'ssh://git@git.example.com:2222/team/app.git';
    expect(parseRepositoryUrl(HTTP_URL, GITLAB_BASE, explicitSsh)).toMatchObject({
      kind: 'http',
      url: HTTP_URL,
      httpUrl: HTTP_URL,
      sshUrl: explicitSsh,
    });
  });

  it('sshRepositoryUrl 必须是 SSH 地址且仓库路径与 repositoryUrl 一致', () => {
    expect(
      captureError(() => parseRepositoryUrl(HTTP_URL, undefined, 'https://git.example.com/team/app.git')),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(captureError(() => parseRepositoryUrl(HTTP_URL, undefined, ''))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
    expect(
      captureError(() => parseRepositoryUrl(HTTP_URL, undefined, 'git@git.example.com:team/other.git')),
    ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('SSH URL 需要 gitlabBaseUrl 并派生 HTTP/Web 字段', () => {
    expect(parseRepositoryUrl(SSH_URL, GITLAB_BASE)).toMatchObject({
      kind: 'ssh',
      url: SSH_URL,
      pathWithNamespace: 'team/app',
      name: 'app',
      namespace: 'team',
      webUrl: 'https://git.example.com/team/app',
      httpUrl: 'https://git.example.com/team/app.git',
      sshUrl: SSH_URL,
    });
  });

  it('SCP 形式支持子路径 gitlabBaseUrl', () => {
    expect(parseRepositoryUrl(SCP_URL, 'https://git.example.com/gitlab')).toMatchObject({
      kind: 'ssh',
      url: SCP_URL,
      pathWithNamespace: 'team/app',
      webUrl: 'https://git.example.com/gitlab/team/app',
      httpUrl: 'https://git.example.com/gitlab/team/app.git',
      sshUrl: SCP_URL,
    });
  });

  it('SSH 地址缺少 gitlabBaseUrl 时报错', () => {
    expect(captureError(() => parseRepositoryUrl(SSH_URL))).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    expect(captureError(() => parseRepositoryUrl(SCP_URL))).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
  });

  it('拒绝非法地址、带凭据地址与单段路径', () => {
    for (const value of [
      '',
      'file:///tmp/repo.git',
      '/tmp/repo.git',
      'ftp://git.example.com/team/app.git',
      'https://user:secret@git.example.com/team/app.git',
      'https://git.example.com/onlyone',
      'https://git.example.com/team/app.git?token=secret',
      'https://git.example.com/team/app.git#fragment',
    ]) {
      expect(
        captureError(() => parseRepositoryUrl(value)),
        value,
      ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    }
  });

  it('仓库地址与 gitlabBaseUrl 的主机、端口或路径不一致时报错', () => {
    expect(captureError(() => parseRepositoryUrl(HTTP_URL, 'https://other.example.com'))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
    expect(captureError(() => parseRepositoryUrl(HTTP_URL, 'https://git.example.com:8443'))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
    expect(captureError(() => parseRepositoryUrl(HTTP_URL, 'https://git.example.com/gitlab'))).toMatchObject({
      code: 'WEBHOOK_BAD_PARAM',
    });
  });

  it('gitlabBaseUrl 本身必须是合法的 http(s) 地址', () => {
    for (const base of [
      'not-a-url',
      'ftp://git.example.com',
      'https://user:secret@git.example.com',
      'https://git.example.com?x=1',
    ]) {
      expect(
        captureError(() => parseRepositoryUrl(SSH_URL, base)),
        base,
      ).toMatchObject({ code: 'WEBHOOK_BAD_PARAM' });
    }
  });
});
