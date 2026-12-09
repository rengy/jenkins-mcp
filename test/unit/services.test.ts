import { describe, expect, it } from 'vitest';
import { artifactUrl, validateRelativePath } from '../../src/services/artifact-service.js';
import { redactXmlSecrets } from '../../src/services/job-service.js';

describe('产物路径', () => {
  it('接受普通相对路径', () => {
    expect(validateRelativePath('dist/app.tar.gz')).toBe('dist/app.tar.gz');
    expect(validateRelativePath('report.html')).toBe('report.html');
  });

  it('拒绝路径穿越与绝对路径', () => {
    expect(() => validateRelativePath('../etc/passwd')).toThrow();
    expect(() => validateRelativePath('/etc/passwd')).toThrow();
    expect(() => validateRelativePath('a/../../b')).toThrow();
    expect(() => validateRelativePath('C:\\x')).toThrow();
    expect(() => validateRelativePath('a//b')).toThrow();
    expect(() => validateRelativePath('a/./b')).toThrow();
  });

  it('拼接产物下载 URL 时逐段编码', () => {
    expect(artifactUrl('https://jenkins.example.com', 'team/app', 12, 'dist/app 1.tar.gz')).toBe(
      'https://jenkins.example.com/job/team/job/app/12/artifact/dist/app%201.tar.gz',
    );
  });
});

describe('配置脱敏', () => {
  const xml = [
    '<project>',
    '  <password>hunter2</password>',
    '  <token>abc123</token>',
    '  <credentialsId>gitlab-token</credentialsId>',
    '  <scm class="x" credentialsId="git-cred">',
    '</project>',
  ].join('\n');

  it('掩码密码、token 与 credentialsId', () => {
    const redacted = redactXmlSecrets(xml);
    expect(redacted).not.toContain('hunter2');
    expect(redacted).not.toContain('abc123');
    expect(redacted).not.toContain('gitlab-token');
    expect(redacted).not.toContain('git-cred');
    expect(redacted).toContain('<password>***</password>');
    expect(redacted).toContain('<credentialsId>***</credentialsId>');
  });
});
