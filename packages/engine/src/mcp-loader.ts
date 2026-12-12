import { readFile } from 'node:fs/promises';
import {
  MCPClient,
  mountMCPAsync,
  type CapabilityUI,
  type MCPRequest,
  type MCPResponse,
  type MountedRemote,
} from '@capability-ui/core';
import { HARNESS_DIR } from './constants.js';
import { allowCapabilitiesFor } from './grants.js';
import type { Workspace } from './workspace.js';

export interface McpServerConfig {
  url: string;
  headers?: Record<string, string>;
  allow?: string[];
  defaultConfirmation?: 'none' | 'explicit' | 'human_review';
}

export interface McpConfigFile {
  servers?: Record<string, McpServerConfig>;
}

/** Create an HTTP JSON-RPC MCPClient for an external streamable-HTTP MCP server. */
export function createHttpMcpClient(url: string, headers: Record<string, string> = {}): MCPClient {
  return new MCPClient({
    async send(request: MCPRequest): Promise<MCPResponse> {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(request),
      });
      if (!res.ok) {
        return { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: `HTTP ${res.status}` } };
      }
      return (await res.json()) as MCPResponse;
    },
  });
}

/**
 * Load `.harness/mcp.json`, mount each external MCP server onto CUP via `mountMCPAsync`,
 * and grant only explicitly allow-listed tools to `subjectId` (deny-by-default otherwise).
 */
export async function loadAndMountWorkspaceMcp(
  workspace: Workspace,
  cup: CapabilityUI,
  subjectId = 'agent:coder',
): Promise<MountedRemote[]> {
  const configPath = workspace.join(HARNESS_DIR, 'mcp.json');
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch {
    return [];
  }
  let parsed: McpConfigFile;
  try {
    parsed = JSON.parse(raw) as McpConfigFile;
  } catch {
    return [];
  }
  const mountedList: MountedRemote[] = [];
  for (const [namespace, cfg] of Object.entries(parsed.servers ?? {})) {
    if (!cfg?.url) continue;
    const client = createHttpMcpClient(cfg.url, cfg.headers);
    const mounted = await mountMCPAsync(cup, client, {
      namespace,
      defaultConfirmation: cfg.defaultConfirmation ?? 'explicit',
    });
    if (cfg.allow && cfg.allow.length > 0) {
      const ids = cfg.allow.map(name => (name.startsWith(`${namespace}.`) ? name : `${namespace}.${name}`));
      allowCapabilitiesFor(cup, subjectId, ids);
    }
    mountedList.push(mounted);
  }
  return mountedList;
}
