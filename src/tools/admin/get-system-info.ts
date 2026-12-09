import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { getSystemInfo } from '../../services/admin-service.js';
import { arr, resolveEnv } from '../shared/context.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional(),
  sections: z.array(z.string()).optional().describe('只保留指定标题的段落'),
});

export const getSystemInfoTool: ToolDefinition = {
  name: 'jenkins_get_system_info',
  title: '系统信息',
  description:
    '读取 Jenkins 系统信息（系统属性/环境变量等，需要 Overall/Administer）。HTML 结构未知时返回空段落而不是崩溃。',
  toolset: 'admin',
  minMode: 'full',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const env = resolveEnv(ctx, args);
      const data = await getSystemInfo(ctx, env, { sections: arr<string>(args, 'sections', []) });
      if (!data.supported) {
        return textResult(`无法读取系统信息：${data.reason ?? ''}`, { environment: env.name, ...data });
      }
      const lines = [`系统信息 ${data.sections.length} 个段落（环境 ${env.name}）`];
      for (const section of data.sections.slice(0, 5)) {
        lines.push(`- ${section.title}：${Object.keys(section.entries).length} 项`);
      }
      return textResult(lines.join('\n'), { environment: env.name, ...data });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
