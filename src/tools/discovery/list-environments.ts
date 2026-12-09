import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { textResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({});

interface EnvironmentView {
  name: string;
  label?: string;
  aliases: string[];
  baseUrl: string;
  authType: string;
  user?: string;
  policy: { allowTrigger: boolean; allowStop: boolean; requireConfirm: boolean };
  source: string;
  lastProbe?: {
    jenkinsVersion: string;
    profile: string;
    latencyMs: number;
    at: string;
    reachable: boolean;
  };
}

function describe(payload: { defaultEnvironment: string; environments: EnvironmentView[] }): string {
  const lines = [`共 ${payload.environments.length} 个环境，默认 ${payload.defaultEnvironment || '（未设置）'}`];
  for (const env of payload.environments) {
    const probe = env.lastProbe ? `${env.lastProbe.jenkinsVersion} / ${env.lastProbe.latencyMs}ms` : '未探测';
    const flags = [env.policy.allowTrigger ? '可触发' : '禁触发', env.policy.requireConfirm ? '需确认' : '免确认'];
    const extras = [env.label, env.aliases.length > 0 ? `别名 ${env.aliases.join('/')}` : undefined]
      .filter(Boolean)
      .join('，');
    lines.push(`- ${env.name}${extras ? `（${extras}）` : ''}: ${env.baseUrl} · ${probe} · ${flags.join(' / ')}`);
  }
  return lines.join('\n');
}

export const listEnvironmentsTool: ToolDefinition = {
  name: 'jenkins_list_environments',
  title: '列出 Jenkins 环境',
  description:
    '列出已配置的 Jenkins 环境（名称、地址、认证方式、写策略、最近一次探测结果）。不联网、不返回凭证，是所有操作的起点。',
  toolset: 'discovery',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler(_args, ctx: AppContext) {
    const environments: EnvironmentView[] = ctx.config.environments.map((env) => {
      const probe = ctx.lastProbes.get(env.name);
      return {
        name: env.name,
        ...(env.label ? { label: env.label } : {}),
        aliases: env.aliases,
        baseUrl: env.baseUrl,
        authType: env.auth.type,
        ...(env.auth.username ? { user: env.auth.username } : {}),
        policy: {
          allowTrigger: env.policy.allowTrigger,
          allowStop: env.policy.allowStop,
          requireConfirm: env.policy.requireConfirm,
        },
        source: env.source,
        ...(probe ? { lastProbe: probe } : {}),
      };
    });

    const payload = {
      defaultEnvironment: ctx.config.defaultEnvironment,
      mode: ctx.config.mode,
      toolsets: ctx.config.toolsets,
      environments,
    };
    return textResult(describe(payload), payload);
  },
};
