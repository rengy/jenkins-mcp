import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listPlugins } from '../../services/admin-service.js';
import { bool, num, resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  filter: z.string().optional().describe('按短名/长名过滤'),
  onlyUpdates: z.boolean().optional(),
  limit: z.number().int().positive().max(500).optional(),
});

export const listPluginsTool: ToolDefinition = {
  name: 'jenkins_list_plugins',
  title: '插件清单',
  description: '列出已安装插件及版本（需要 Overall/Administer）；无权限时返回 supported:false 与原因。',
  toolset: 'admin',
  minMode: 'full',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const data = await listPlugins(ctx, env, {
        ...(str(args, 'filter') ? { filter: str(args, 'filter') as string } : {}),
        onlyUpdates: bool(args, 'onlyUpdates'),
        limit: num(args, 'limit', 200),
      });
      if (!data.supported) {
        return textResult(`无法读取插件清单：${data.reason ?? ''}`, { environment: env.name, ...data });
      }
      const lines = [`共 ${data.total} 个插件（环境 ${env.name}）`];
      for (const plugin of data.items.slice(0, 20)) {
        lines.push(`- ${plugin.shortName} ${plugin.version}${plugin.hasUpdate ? '（可更新）' : ''}`);
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
