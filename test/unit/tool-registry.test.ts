import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { selectTools, toolManifest } from '../../src/tools/registry.js';

const env = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'rengy',
  JENKINS_MCP_API_TOKEN: 'secret',
};

describe('工具注册', () => {
  it('默认注册 discovery/jobs/builds/artifacts/queue 的 16 个工具', () => {
    const { config } = loadConfig({}, env);
    const names = selectTools(config).map((tool) => tool.name);
    expect(names).toHaveLength(16);
    expect(names.slice(0, 2)).toEqual(['jenkins_list_environments', 'jenkins_probe_environment']);
    expect(names).toContain('jenkins_list_jobs');
    expect(names).toContain('jenkins_get_build_log');
    expect(names).not.toContain('jenkins_trigger_build');
  });

  it('toolsets 只留 jobs 时注册 6 个', () => {
    const { config } = loadConfig({ toolsets: ['jobs'] }, env);
    expect(selectTools(config)).toHaveLength(6);
  });

  it('read-only 模式把 download_artifact 也算可见（无写工具）', () => {
    const { config } = loadConfig({ mode: 'read-only' }, env);
    expect(selectTools(config)).toHaveLength(16);
  });

  it('full 模式加上 admin 的 get_job_config', () => {
    const { config } = loadConfig({ mode: 'full', toolsets: ['admin'] }, env);
    expect(selectTools(config).map((tool) => tool.name)).toEqual(['jenkins_get_job_config']);
  });

  it('清单包含注解与 toolset', () => {
    const { config } = loadConfig({}, env);
    const manifest = toolManifest(config);
    expect(manifest[0]?.toolset).toBe('discovery');
    expect(manifest[0]?.annotations.readOnlyHint).toBe(true);
    const jobs = manifest.filter((item) => item.toolset === 'jobs');
    expect(jobs).toHaveLength(6);
  });
});
