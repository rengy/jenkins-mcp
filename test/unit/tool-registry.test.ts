import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { selectTools, toolManifest } from '../../src/tools/registry.js';

const env = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'jenkins-bot',
  JENKINS_MCP_API_TOKEN: 'secret',
};

describe('工具注册', () => {
  it('默认注册 discovery/jobs/builds/artifacts/queue，standard 下 20 个工具', () => {
    const { config } = loadConfig({}, env);
    const names = selectTools(config).map((tool) => tool.name);
    expect(names).toHaveLength(20);
    expect(names.slice(0, 2)).toEqual(['jenkins_list_environments', 'jenkins_probe_environment']);
    expect(names).toContain('jenkins_list_jobs');
    expect(names).toContain('jenkins_get_build_log');
    expect(names).toContain('jenkins_trigger_build');
  });

  it('toolsets 只留 jobs 时注册 6 个', () => {
    const { config } = loadConfig({ toolsets: ['jobs'] }, env);
    expect(selectTools(config)).toHaveLength(6);
  });

  it('read-only 模式看不到 3 个写工具（16 个）', () => {
    const { config } = loadConfig({ mode: 'read-only' }, env);
    expect(selectTools(config)).toHaveLength(16);
    expect(selectTools(config).some((tool) => tool.name === 'jenkins_trigger_build')).toBe(false);
  });

  it('full 模式注册 admin 的 3 个工具', () => {
    const { config } = loadConfig({ mode: 'full', toolsets: ['admin'] }, env);
    expect(
      selectTools(config)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(['jenkins_get_job_config', 'jenkins_get_system_info', 'jenkins_list_plugins']);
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
