import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { toIso } from '../infra/time.js';
import { normalizeUrl } from '../jenkins/dto.js';

export interface QueueItem {
  id: number | null;
  taskName: string | null;
  taskUrl: string | null;
  why: string | null;
  stuck: boolean;
  blocked: boolean;
  inQueueSince: string | null;
  params: string | null;
  executable: { number: number | null; url: string | null } | null;
}

export async function listQueue(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { limit: number },
): Promise<{ items: QueueItem[]; total: number }> {
  const client = ctx.environments.client(environment);
  const tree = 'items[id,task[name,url],why,stuck,blocked,inQueueSince,params,executable[number,url]]';
  const data = await client.fetchJson<{
    items?: {
      id?: number;
      task?: { name?: string; url?: string };
      why?: string;
      stuck?: boolean;
      blocked?: boolean;
      inQueueSince?: number;
      params?: string;
      executable?: { number?: number; url?: string };
    }[];
  }>(`/queue/api/json?tree=${encodeURIComponent(tree)}`);

  const items = (data.items ?? []).slice(0, options.limit).map((item) => ({
    id: item.id ?? null,
    taskName: item.task?.name ?? null,
    taskUrl: normalizeUrl(item.task?.url, environment.baseUrl),
    why: item.why ?? null,
    stuck: Boolean(item.stuck),
    blocked: Boolean(item.blocked),
    inQueueSince: toIso(item.inQueueSince, ctx.config.timezone),
    params: item.params ?? null,
    executable: item.executable
      ? { number: item.executable.number ?? null, url: normalizeUrl(item.executable.url, environment.baseUrl) }
      : null,
  }));

  return { items, total: data.items?.length ?? items.length };
}
