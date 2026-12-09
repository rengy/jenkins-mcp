import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/load.js';
import { selectTools, toolManifest } from '../../src/tools/registry.js';

const env = {
  JENKINS_MCP_BASE_URL: 'https://jenkins.example.com',
  JENKINS_MCP_USER: 'rengy',
  JENKINS_MCP_API_TOKEN: 'secret',
};

describe('工具注册', () => {
  it('默认注册 discovery 的两个工具', () => {
    const { config } = loadConfig({}, env);
    expect(selectTools(config).map((tool) => tool.name)).toEqual([
      'jenkins_list_environments',
      'jenkins_probe_environment',
    ]);
    expect(toolManifest(config)).toHaveLength(2);
  });

  it('toolsets 不含 discovery 时为空', () => {
    const { config } = loadConfig({ toolsets: ['jobs'] }, env);
    expect(selectTools(config)).toEqual([]);
  });

  it('read-only 模式同样可见（两个工具都是只读）', () => {
    const { config } = loadConfig({ mode: 'read-only' }, env);
    expect(selectTools(config)).toHaveLength(2);
  });

  it('清单包含注解与 toolset', () => {
    const { config } = loadConfig({}, env);
    const manifest = toolManifest(config);
    expect(manifest[0]?.toolset).toBe('discovery');
    expect(manifest[0]?.annotations.readOnlyHint).toBe(true);
  });
});
