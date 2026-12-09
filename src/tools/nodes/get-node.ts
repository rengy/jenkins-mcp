import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getNode } from '../../services/node-service.js';
import { resolveEnv, str } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  name: z.string().min(1).describe('节点显示名；(built-in) 表示内置节点'),
});

export const getNodeTool: ToolDefinition = {
  name: 'jenkins_get_node',
  title: '节点详情',
  description: '读取单个节点的状态、执行器与正在运行的任务。',
  toolset: 'nodes',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const name = str(args, 'name');
      if (!name) return textResult('需要 name 参数');
      const data = await getNode(ctx, env, name);
      const lines = [
        `${data.name}：${data.offline ? '离线' : '在线'}，执行器 ${data.busyExecutors}/${data.numExecutors} 忙`,
        data.offlineCause ? `离线原因：${data.offlineCause}` : '',
      ].filter(Boolean);
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
