import type { CallToolResult } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { AppContext } from '../app.js';
import type { Mode, Toolset } from '../config/schema.js';

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  toolset: Toolset;
  minMode: Mode;
  inputSchema: z.ZodType;
  annotations: ToolAnnotations;
  handler: (args: Record<string, unknown>, ctx: AppContext) => Promise<CallToolResult>;
}

export interface ToolManifestEntry {
  name: string;
  title: string;
  toolset: Toolset;
  minMode: Mode;
  annotations: ToolAnnotations;
  description: string;
}
