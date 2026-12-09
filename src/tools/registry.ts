import type { McpServer } from '@modelcontextprotocol/server';
import type { AppContext } from '../app.js';
import type { AppConfig, Mode } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';
import { getSystemInfoTool } from './admin/get-system-info.js';
import { listPluginsTool } from './admin/list-plugins.js';
import { downloadArtifactTool } from './artifacts/download-artifact.js';
import { listArtifactsTool } from './artifacts/list-artifacts.js';
import { getBuildTool } from './builds/get-build.js';
import { getBuildLogTool } from './builds/get-build-log.js';
import { getBuildStagesTool } from './builds/get-build-stages.js';
import { getBuildTestsTool } from './builds/get-build-tests.js';
import { listBuildsTool } from './builds/list-builds.js';
import { stopBuildTool } from './builds/stop-build.js';
import { triggerBuildTool } from './builds/trigger-build.js';
import { triggerWebhookTool } from './builds/trigger-webhook.js';
import { listEnvironmentsTool } from './discovery/list-environments.js';
import { probeEnvironmentTool } from './discovery/probe-environment.js';
import { getJobTool } from './jobs/get-job.js';
import { getJobConfigTool } from './jobs/get-job-config.js';
import { getJobEnvTool } from './jobs/get-job-env.js';
import { getJobParametersTool } from './jobs/get-job-parameters.js';
import { listJobsTool } from './jobs/list-jobs.js';
import { listProjectsTool } from './jobs/list-projects.js';
import { searchJobsTool } from './jobs/search-jobs.js';
import { getNodeTool } from './nodes/get-node.js';
import { listNodesTool } from './nodes/list-nodes.js';
import { cancelQueueItemTool } from './queue/cancel-queue-item.js';
import { listQueueTool } from './queue/list-queue.js';
import { errorResult } from './shared/result.js';
import type { ToolDefinition, ToolManifestEntry } from './types.js';

const ALL_TOOLS: ToolDefinition[] = [
  listEnvironmentsTool,
  probeEnvironmentTool,
  listProjectsTool,
  listJobsTool,
  searchJobsTool,
  getJobTool,
  getJobParametersTool,
  getJobEnvTool,
  listBuildsTool,
  getBuildTool,
  getBuildLogTool,
  getBuildStagesTool,
  getBuildTestsTool,
  getJobConfigTool,
  listArtifactsTool,
  downloadArtifactTool,
  listQueueTool,
  listNodesTool,
  getNodeTool,
  triggerBuildTool,
  triggerWebhookTool,
  stopBuildTool,
  cancelQueueItemTool,
  listPluginsTool,
  getSystemInfoTool,
];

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
