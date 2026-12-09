import type { AppContext } from '../app.js';
import type { EnvironmentConfig } from '../config/schema.js';
import { JenkinsError } from '../jenkins/errors.js';

export interface PluginInfo {
  shortName: string;
  longName: string;
  version: string;
  enabled: boolean;
  hasUpdate: boolean;
  url: string | null;
}

export interface PluginListResult {
  supported: boolean;
  items: PluginInfo[];
  total: number;
  reason?: string;
}

export async function listPlugins(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { filter?: string; onlyUpdates: boolean; limit: number },
): Promise<PluginListResult> {
  const client = ctx.environments.client(environment);
  try {
    const data = await client.fetchJson<{
      plugins?: {
        shortName?: string;
        longName?: string;
        version?: string;
        enabled?: boolean;
        hasUpdate?: boolean;
        url?: string;
      }[];
    }>('/pluginManager/api/json?depth=1');
    let items = (data.plugins ?? []).map((plugin) => ({
      shortName: plugin.shortName ?? '',
      longName: plugin.longName ?? '',
      version: plugin.version ?? '',
      enabled: plugin.enabled !== false,
      hasUpdate: Boolean(plugin.hasUpdate),
      url: plugin.url ?? null,
    }));
    if (options.filter) {
      const needle = options.filter.toLowerCase();
      items = items.filter(
        (plugin) => plugin.shortName.toLowerCase().includes(needle) || plugin.longName.toLowerCase().includes(needle),
      );
    }
    if (options.onlyUpdates) items = items.filter((plugin) => plugin.hasUpdate);
    return { supported: true, items: items.slice(0, options.limit), total: items.length };
  } catch (error) {
    if (error instanceof JenkinsError && error.httpStatus === 403) {
      return {
        supported: false,
        items: [],
        total: 0,
        reason: '需要 Overall/Administer 权限才能读取插件清单',
      };
    }
    throw error;
  }
}

export interface SystemInfoSection {
  title: string;
  entries: Record<string, string>;
}

export interface SystemInfoResult {
  supported: boolean;
  sections: SystemInfoSection[];
  reason?: string;
}

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

function stripTags(input: string): string {
  const withoutTags = input.replace(/<[^>]*>/g, ' ');
  return withoutTags
    .replace(/&(lt|gt|amp|quot|#39|nbsp);/g, (match) => ENTITIES[match] ?? match)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Best-effort parser for Jenkins /systemInfo HTML tables; returns [] when the layout is unknown. */
export function parseSystemInfoHtml(html: string): SystemInfoSection[] {
  const headings = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)];
  const sections: SystemInfoSection[] = [];

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (!heading || heading.index === undefined) continue;
    const start = heading.index + heading[0].length;
    const end = headings[index + 1]?.index ?? html.length;
    const body = html.slice(start, end);
    const entries: Record<string, string> = {};
    for (const row of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...(row[1] ?? '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => stripTags(cell[1] ?? ''));
      if (cells.length >= 2 && cells[0] && cells[1] !== undefined) {
        const key = cells[0];
        const value = cells[1].slice(0, 500);
        if (key && entries[key] === undefined) entries[key] = value;
      }
    }
    if (Object.keys(entries).length > 0) sections.push({ title: stripTags(heading[1] ?? ''), entries });
  }

  return sections;
}

export async function getSystemInfo(
  ctx: AppContext,
  environment: EnvironmentConfig,
  options: { sections: string[] },
): Promise<SystemInfoResult> {
  const client = ctx.environments.client(environment);
  try {
    const response = await client.fetch('/systemInfo');
    let sections = parseSystemInfoHtml(response.body);
    if (options.sections.length > 0) {
      const wanted = new Set(options.sections.map((title) => title.toLowerCase()));
      sections = sections.filter((section) => wanted.has(section.title.toLowerCase()));
    }
    return { supported: true, sections };
  } catch (error) {
    if (error instanceof JenkinsError && error.httpStatus === 403) {
      return { supported: false, sections: [], reason: '需要 Overall/Administer 权限才能读取系统信息' };
    }
    throw error;
  }
}
