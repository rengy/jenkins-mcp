import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listJobs } from '../../services/job-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('环境名；省略时用默认环境'),
  folder: z.string().optional().describe('限定文件夹的 fullName，如 team/app'),
  recursive: z.boolean().optional().describe('递归展开子文件夹'),
  nameContains: z.string().optional().describe('任务名包含（不区分大小写）'),
  status: z.enum(['success', 'failure', 'running', 'unstable', 'disabled', 'any']).optional(),
  includeLastBuild: z.boolean().optional().describe('补最近一次构建（默认 true）'),
  limit: z.number().int().positive().max(500).optional(),
  offset: z.number().int().min(0).optional(),
});

const STATUS_LABEL: Record<string, string> = {
  success: '成功',
  failure: '失败',
  running: '构建中',
  unstable: '不稳定',
  disabled: '已禁用',
  notbuilt: '未构建',
  unknown: '未知',
};

export const listJobsTool: ToolDefinition = {
  name: 'jenkins_list_jobs',
  title: '列出任务',
  description: '列出任务（job），支持按文件夹、名称、状态过滤与分页。返回状态、类型与最近一次构建。',
  toolset: 'jobs',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const limit = Math.min(num(args, 'limit', 50), ctx.config.limits.maxListItems);
      const offset = num(args, 'offset', 0);
      const folder = str(args, 'folder');
      const status = str(args, 'status') as
        | 'success'
        | 'failure'
        | 'running'
        | 'unstable'
        | 'disabled'
        | 'any'
        | undefined;
      const data = await listJobs(ctx, env, {
        ...(folder ? { folder } : {}),
        recursive: bool(args, 'recursive'),
        ...(str(args, 'nameContains') ? { nameContains: str(args, 'nameContains') } : {}),
        ...(status ? { status } : {}),
        includeLastBuild: bool(args, 'includeLastBuild', true),
        limit,
        offset,
      });
      const lines = [`共 ${data.total} 个任务，返回 ${data.items.length} 个（环境 ${env.name}）`];
      for (const item of data.items.slice(0, 20)) {
        const build = item.lastBuild
          ? ` · #${item.lastBuild.number ?? '?'} ${STATUS_LABEL[item.status] ?? item.status}`
          : '';
        lines.push(`- ${item.fullName} [${item.type}] ${STATUS_LABEL[item.status] ?? item.status}${build}`);
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
