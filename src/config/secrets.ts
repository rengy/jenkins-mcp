import { readFileSync } from 'node:fs';
import type { AuthConfig } from './schema.js';

export interface TokenResolution {
  token?: string;
  /** Name of the variable or file the token came from, for error messages. */
  origin?: string;
  problem?: { message: string; hint?: string };
}

export function resolveToken(
  auth: AuthConfig,
  env: NodeJS.ProcessEnv,
  envName: string,
  envPrefix: string,
  tokenSource?: 'env' | 'file',
): TokenResolution {
  if (auth.type === 'none') return {};

  if (auth.token) {
    if (tokenSource === 'env') return { token: auth.token, origin: 'env' };
    return {
      token: auth.token,
      origin: 'inline',
      problem: {
        message: `环境 ${envName} 的 Token 以明文写在配置里`,
        hint: '建议改用 tokenEnv 或对应的环境变量',
      },
    };
  }

  if (auth.tokenEnv) {
    const value = env[auth.tokenEnv];
    if (value) return { token: value, origin: auth.tokenEnv };
    return {
      token: undefined,
      origin: auth.tokenEnv,
      problem: {
        message: `环境 ${envName} 的 Token 变量 ${auth.tokenEnv} 未设置或为空`,
        hint: `export ${auth.tokenEnv}="<token>"`,
      },
    };
  }

  if (auth.tokenFile) {
    try {
      const value = readFileSync(auth.tokenFile, 'utf8').trim();
      if (value) return { token: value, origin: auth.tokenFile };
      return {
        token: undefined,
        origin: auth.tokenFile,
        problem: { message: `环境 ${envName} 的 Token 文件为空：${auth.tokenFile}` },
      };
    } catch (error) {
      return {
        token: undefined,
        origin: auth.tokenFile,
        problem: {
          message: `环境 ${envName} 的 Token 文件不可读：${auth.tokenFile}`,
          hint: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  // Convention fallback: JENKINS_MCP_<ENV>_API_TOKEN (already handled by discovery), then bare names.
  const conventional = env[`${envPrefix}_API_TOKEN`] ?? env[`${envPrefix}_TOKEN`];
  if (conventional) return { token: conventional, origin: `${envPrefix}_API_TOKEN` };

  return {
    token: undefined,
    problem: {
      message: `环境 ${envName} 缺少 API Token`,
      hint: `设置 ${envPrefix}_API_TOKEN`,
    },
  };
}
