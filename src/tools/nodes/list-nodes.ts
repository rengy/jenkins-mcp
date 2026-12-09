import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { listNodes } from '../../services/node-service.js';
import { bool, num, resolveEnv } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  includeOffline: z.boolean().optional().describe('默认 true'),
  limit: z.number().int().positive().max(500).optional(),
});

export const listNodesTool: ToolDefinition = {
  name: 'jenkins_list_nodes',
  title: '节点列表',
  description: '列出 Jenkins 节点/代理及其在线状态、执行器占用与标签。',
  toolset: 'nodes',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const data = await listNodes(ctx, env, {
        includeOffline: bool(args, 'includeOffline', true),
        limit: num(args, 'limit', 100),
      });
      const lines = [`共 ${data.total} 个节点（环境 ${env.name}）`];
      for (const node of data.items.slice(0, 20)) {
        lines.push(
          `- ${node.displayName}：${node.offline ? '离线' : '在线'}，执行器 ${node.busyExecutors}/${node.numExecutors} 忙`,
        );
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
