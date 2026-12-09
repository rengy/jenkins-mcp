import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestOverrides {
  environment?: string;
  url?: string;
  username?: string;
  token?: string;
}

export const requestContext = new AsyncLocalStorage<RequestOverrides>();

type Headers = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Reads per-request Jenkins overrides; returns undefined when the feature is off or no header is present. */
export function parseRequestOverrides(headers: Headers, enabled: boolean): RequestOverrides | undefined {
  if (!enabled) return undefined;
  const environment = first(headers['x-jenkins-env'])?.trim();
  const url = first(headers['x-jenkins-url'])?.trim();
  const username = first(headers['x-jenkins-username'])?.trim();
  const token = first(headers['x-jenkins-token'])?.trim();
  if (!environment && !url) return undefined;
  return {
    ...(environment ? { environment } : {}),
    ...(url ? { url } : {}),
    ...(username ? { username } : {}),
    ...(token ? { token } : {}),
  };
}
