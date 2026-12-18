import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  MCPClient,
  mountMCPAsync,
  type Grantbound,
  type MCPRequest,
  type MCPResponse,
  type MountedRemote,
} from '@grantbound/core';
import { HARNESS_DIR } from './constants.js';
import { allowCapabilitiesFor, installExternalInputGuardrailForCapability } from './grants.js';
import { SecretManager } from './secrets.js';
import type { Workspace } from './workspace.js';

export interface McpServerConfig {
  url: string;
  headers?: Record<string, string>;
  allow?: string[];
  defaultConfirmation?: 'none' | 'explicit' | 'human_review';
  enabled?: boolean;
  description?: string;
}

export interface McpConfigFile {
  servers?: Record<string, McpServerConfig>;
}

/** Read `.harness/mcp.json` without interpolating secrets (preserves `${secret:NAME}` placeholders). */
export async function readMcpConfigFile(workspace: Workspace): Promise<McpConfigFile> {
  const configPath = workspace.join(HARNESS_DIR, 'mcp.json');
  try {
    const raw = await readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { servers: {} };
    const rec = parsed as McpConfigFile;
    return { servers: rec.servers && typeof rec.servers === 'object' ? rec.servers : {} };
  } catch {
    return { servers: {} };
  }
}

/** Persist `.harness/mcp.json` cleanly inside the workspace. */
export async function writeMcpConfigFile(workspace: Workspace, config: McpConfigFile): Promise<void> {
  const configPath = workspace.join(HARNESS_DIR, 'mcp.json');
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify({ servers: config.servers ?? {} }, null, 2)}\n`, 'utf8');
}

/** Create an HTTP JSON-RPC MCPClient for an external streamable-HTTP MCP server. */
export function createHttpMcpClient(url: string, headers: Record<string, string> = {}, timeoutMs = 30_000): MCPClient {
  return new MCPClient({
    async send(request: MCPRequest): Promise<MCPResponse> {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        return { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: `HTTP ${res.status}` } };
      }
      return (await res.json()) as MCPResponse;
    },
  });
}

/** Mount a single external MCP server onto Grantbound, applying secret interpolation, Priority-50 guardrails, and allow-list grants. */
export async function mountSingleMcpServer(
  namespace: string,
  cfg: McpServerConfig,
  grantbound: Grantbound,
  subjectId = 'agent:coder',
  secrets: SecretManager,
): Promise<MountedRemote> {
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
  for (const cap of mounted.capabilities) {
    installExternalInputGuardrailForCapability(grantbound, cap.id);
  }
  if (cfg.allow && cfg.allow.length > 0) {
    const ids = cfg.allow.map(name => (name.startsWith(`${namespace}.`) ? name : `${namespace}.${name}`));
    allowCapabilitiesFor(grantbound, subjectId, ids);
    for (const id of ids) {
      installExternalInputGuardrailForCapability(grantbound, id);
    }
  }
  return mounted;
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
  const parsed = await readMcpConfigFile(workspace);
  const mountedList: MountedRemote[] = [];
  for (const [namespace, cfg] of Object.entries(parsed.servers ?? {})) {
    if (!cfg?.url || cfg.enabled === false) continue;
    try {
      const mounted = await mountSingleMcpServer(namespace, cfg, grantbound, subjectId, secrets);
      mountedList.push(mounted);
    } catch {
      // Keep booting other connectors even if one remote MCP endpoint is temporarily unreachable
    }
  }
  return mountedList;
}
