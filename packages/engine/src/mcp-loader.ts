import { readFile } from 'node:fs/promises';
import {
  MCPClient,
  mountMCPAsync,
  type Grantbound,
  type MCPRequest,
  type MCPResponse,
  type MountedRemote,
} from '@grantbound/core';
import { HARNESS_DIR } from './constants.js';
import { allowCapabilitiesFor } from './grants.js';
import { SecretManager } from './secrets.js';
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
 * Load `.harness/mcp.json`, mount each external MCP server onto Grantbound via `mountMCPAsync`,
 * and grant only explicitly allow-listed tools to `subjectId` (deny-by-default otherwise).
 * Supports `${secret:NAME}` and `${var:NAME}` interpolation in server URLs and headers;
 * secrets must explicitly allow `mcp:<namespace>` (or `mcp:*` / `*`) or mounting fails closed.
 */
export async function loadAndMountWorkspaceMcp(
  workspace: Workspace,
  grantbound: Grantbound,
  subjectId = 'agent:coder',
  secrets: SecretManager = new SecretManager(workspace.root),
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
    const target = `mcp:${namespace}`;
    const resolvedUrl = secrets.interpolate(cfg.url, target);
    const resolvedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(cfg.headers ?? {})) {
      resolvedHeaders[k] = secrets.interpolate(v, target);
    }
    const client = createHttpMcpClient(resolvedUrl, resolvedHeaders);
    const mounted = await mountMCPAsync(grantbound, client, {
      namespace,
      defaultConfirmation: cfg.defaultConfirmation ?? 'explicit',
    });
    if (cfg.allow && cfg.allow.length > 0) {
      const ids = cfg.allow.map(name => (name.startsWith(`${namespace}.`) ? name : `${namespace}.${name}`));
      allowCapabilitiesFor(grantbound, subjectId, ids);
    }
    mountedList.push(mounted);
  }
  return mountedList;
}
