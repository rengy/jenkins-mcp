import type { McpServer } from '@modelcontextprotocol/server';
import type { AppContext } from '../app.js';
import type { AppConfig, Mode } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';
import { listEnvironmentsTool } from './discovery/list-environments.js';
import { probeEnvironmentTool } from './discovery/probe-environment.js';
import { errorResult } from './shared/result.js';
import type { ToolDefinition, ToolManifestEntry } from './types.js';

const ALL_TOOLS: ToolDefinition[] = [listEnvironmentsTool, probeEnvironmentTool];

const MODE_RANK: Record<Mode, number> = { 'read-only': 0, standard: 1, full: 2 };

export function selectTools(config: AppConfig): ToolDefinition[] {
  const rank = MODE_RANK[config.mode];
  return ALL_TOOLS.filter((tool) => config.toolsets.includes(tool.toolset) && MODE_RANK[tool.minMode] <= rank);
}

export function registerTools(server: McpServer, ctx: AppContext): void {
  for (const tool of selectTools(ctx.config)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as never,
        annotations: tool.annotations,
      },
      (async (args: Record<string, unknown>) => {
        try {
          return await tool.handler(args ?? {}, ctx);
        } catch (error) {
          if (error instanceof JenkinsError) {
            return errorResult(error.code, error.message, error.hint, error.retryable, error.environment);
          }
          return errorResult(
            'UPSTREAM_ERROR',
            error instanceof Error ? error.message : String(error),
            '设置 JENKINS_MCP_LOG_LEVEL=debug 查看细节',
          );
        }
      }) as never,
    );
  }
}

export function toolManifest(config: AppConfig): ToolManifestEntry[] {
  return selectTools(config).map((tool) => ({
    name: tool.name,
    title: tool.title,
    toolset: tool.toolset,
    minMode: tool.minMode,
    annotations: tool.annotations,
    description: tool.description,
  }));
}
