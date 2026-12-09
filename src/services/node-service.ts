import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';

interface RawComputer {
  displayName?: string;
  offline?: boolean;
  temporarilyOffline?: boolean;
  offlineCause?: { description?: string };
  numExecutors?: number;
  executors?: { idle?: boolean; currentExecutable?: { fullDisplayName?: string; url?: string } | null }[];
  assignedLabels?: { name?: string }[];
}

function mapComputer(raw: RawComputer) {
  const executors = raw.executors ?? [];
  const busy = executors.filter((executor) => !executor.idle).length;
  return {
    name: raw.displayName ?? '',
    displayName: raw.displayName ?? '',
    offline: Boolean(raw.offline),
    temporarilyOffline: Boolean(raw.temporarilyOffline),
    offlineCause: raw.offlineCause?.description ?? null,
    numExecutors: raw.numExecutors ?? executors.length,
    busyExecutors: busy,
    idleExecutors: executors.length - busy,
    labels: (raw.assignedLabels ?? []).map((label) => label.name ?? '').filter(Boolean),
  };
}

export async function listNodes(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { includeOffline: boolean; limit: number },
) {
  const client = ctx.environments.client(environment);
  const tree =
    'computer[displayName,offline,temporarilyOffline,offlineCause[description],numExecutors,executors[idle],assignedLabels[name]]';
  const data = await client.fetchJson<{ computer?: RawComputer[] }>(
    `/computer/api/json?tree=${encodeURIComponent(tree)}`,
  );
  let items = (data.computer ?? []).map(mapComputer);
  if (!options.includeOffline) items = items.filter((item) => !item.offline);
  return { items: items.slice(0, options.limit), total: items.length };
}

export async function getNode(ctx: AppContext, environment: EnvironmentConfig, name: string) {
  const client = ctx.environments.client(environment);
  const tree =
    'displayName,offline,temporarilyOffline,offlineCause[description],numExecutors,' +
    'executors[idle,currentExecutable[fullDisplayName,url]],assignedLabels[name]';
  const data = await client.fetchJson<RawComputer>(
    `/computer/${encodeURIComponent(name)}/api/json?tree=${encodeURIComponent(tree)}`,
  );
  const summary = mapComputer(data);
  const executors = (data.executors ?? []).map((executor, index) => ({
    id: index,
    idle: Boolean(executor.idle),
    currentBuild: executor.currentExecutable
      ? { displayName: executor.currentExecutable.fullDisplayName ?? null, url: executor.currentExecutable.url ?? null }
      : null,
  }));
  return { ...summary, name: name || summary.name, executors };
}
