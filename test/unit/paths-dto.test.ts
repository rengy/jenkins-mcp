import { describe, expect, it } from 'vitest';
import { paginate } from '../../src/infra/async.js';
import { toIso } from '../../src/infra/time.js';
import { extractCauses, extractParameters, jobTypeOf, normalizeUrl, statusOfColor } from '../../src/jenkins/dto.js';
import { buildPath, jobPath, parseBuildRef } from '../../src/jenkins/paths.js';

describe('jobPath', () => {
  it('把 fullName 转成 job 路径', () => {
    expect(jobPath('team/app/deploy')).toBe('/job/team/job/app/job/deploy');
    expect(jobPath('/team/app')).toBe('/job/team/job/app');
  });

  it('接受 job/a/job/b 形态', () => {
    expect(jobPath('job/team/job/app')).toBe('/job/team/job/app');
  });

  it('对每段做 URL 编码', () => {
    expect(jobPath('team a/app+b')).toBe('/job/team%20a/job/app%2Bb');
  });

  it('拒绝 .. 与 ?/#', () => {
    expect(() => jobPath('a/../b')).toThrow();
    expect(() => jobPath('a/b?c')).toThrow();
  });

  it('buildPath 拼接构建号', () => {
    expect(buildPath('a/b', 12)).toBe('/job/a/job/b/12');
    expect(buildPath('a/b', 'lastBuild')).toBe('/job/a/job/b/lastBuild');
  });
});

describe('parseBuildRef', () => {
  it('接受数字与关键字', () => {
    expect(parseBuildRef(12)).toBe(12);
    expect(parseBuildRef('12')).toBe(12);
    expect(parseBuildRef('lastSuccessfulBuild')).toBe('lastSuccessfulBuild');
  });

  it('拒绝非法值', () => {
    expect(() => parseBuildRef(-1)).toThrow();
    expect(() => parseBuildRef('abc')).toThrow();
    expect(() => parseBuildRef('12x')).toThrow();
  });
});

describe('dto', () => {
  it('识别任务类型', () => {
    expect(jobTypeOf('org.jenkinsci.plugins.workflow.job.WorkflowJob')).toBe('pipeline');
    expect(jobTypeOf('org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject')).toBe('multibranch');
    expect(jobTypeOf('hudson.matrix.MatrixProject')).toBe('matrix');
    expect(jobTypeOf('hudson.model.FreeStyleProject')).toBe('freestyle');
    expect(jobTypeOf('com.cloudbees.hudson.plugins.folder.Folder')).toBe('folder');
  });

  it('把 color 解析为 status + building', () => {
    expect(statusOfColor('blue')).toEqual({ status: 'success', building: false });
    expect(statusOfColor('red_anime')).toEqual({ status: 'failure', building: true });
    expect(statusOfColor('disabled')).toEqual({ status: 'disabled', building: false });
    expect(statusOfColor(undefined)).toEqual({ status: 'unknown', building: false });
  });

  it('把 Jenkins 返回的 http URL 归一化到 baseUrl', () => {
    expect(normalizeUrl('http://jenkins.dev/job/a/', 'https://jenkins.prod')).toBe('https://jenkins.prod/job/a/');
    expect(normalizeUrl(undefined, 'https://x')).toBeNull();
  });

  it('解析构建参数与触发原因', () => {
    const actions = [
      { _class: 'hudson.model.ParametersAction', parameters: [{ name: 'BRANCH', value: 'main' }] },
      {
        _class: 'hudson.model.CauseAction',
        causes: [
          {
            _class: 'hudson.model.Cause$UserIdCause',
            userId: 'guzm',
            userName: 'gzm',
            shortDescription: 'Started by guzm',
          },
        ],
      },
    ];
    expect(extractParameters(actions)).toEqual([{ name: 'BRANCH', value: 'main' }]);
    expect(extractCauses(actions)).toEqual([
      { type: 'user', userId: 'guzm', userName: 'gzm', description: 'Started by guzm' },
    ]);
  });
});

describe('time', () => {
  it('输出带时区的 ISO 时间', () => {
    expect(toIso(0, 'Asia/Shanghai')).toBe('1970-01-01T08:00:00+08:00');
    expect(toIso(Date.UTC(2026, 11, 8, 14, 14, 3), 'Asia/Shanghai')).toBe('2026-12-08T22:14:03+08:00');
    expect(toIso(null, 'Asia/Shanghai')).toBeNull();
  });
});

describe('paginate', () => {
  it('切片并给出 nextOffset', () => {
    expect(paginate([1, 2, 3, 4], 2, 0)).toEqual({ items: [1, 2], total: 4, hasMore: true, nextOffset: 2 });
    expect(paginate([1, 2, 3, 4], 2, 2)).toEqual({ items: [3, 4], total: 4, hasMore: false });
  });
});
