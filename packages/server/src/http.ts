import { timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createMCPServer, type MCPRequest, type Policy } from '@grantbound/core';
import type { ApprovalMode, SecretScope } from '@grantbound/harness-engine';
import type { HarnessSessionController } from './controller.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const LOCALHOST_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const SESSION_COOKIE_NAME = 'gb_session';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function isOriginAllowed(origin: string | undefined, allowedOrigins?: string[]): boolean {
  if (!origin) return true;
  if (allowedOrigins && allowedOrigins.includes(origin)) return true;
  return LOCALHOST_ORIGIN_RE.test(origin);
}

function setCors(req: IncomingMessage, res: ServerResponse, allowedOrigins?: string[]): void {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, allowedOrigins)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'Origin');
  }
  res.setHeader('access-control-allow-methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type,authorization');
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown, allowedOrigins?: string[]): void {
  setCors(req, res, allowedOrigins);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

class HttpClientError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpClientError(413, 'payload_too_large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpClientError(400, 'invalid_json_object');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpClientError) throw err;
    throw new HttpClientError(400, 'invalid_json');
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function requestAuthorized(req: IncomingMessage, urlObj: URL, expectedToken: string): boolean {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ') && constantTimeEquals(authHeader.slice(7), expectedToken)) {
    return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME] && constantTimeEquals(cookies[SESSION_COOKIE_NAME], expectedToken)) {
    return true;
  }
  const queryToken = urlObj.searchParams.get('token');
  if (queryToken && constantTimeEquals(queryToken, expectedToken)) {
    return true;
  }
  return false;
}

async function tryServeStatic(staticRoot: string, pathname: string, res: ServerResponse): Promise<boolean> {
  const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = resolve(staticRoot, cleanRel);
  const rel = relative(staticRoot, target);
  if (isAbsolute(rel) || rel.split(sep)[0] === '..') return false;

  let fileInfo = await stat(target).catch(() => undefined);
  if (!fileInfo || !fileInfo.isFile()) {
    // SPA fallback to index.html for client-side routes without file extension
    if (extname(cleanRel)) return false;
    target = resolve(staticRoot, 'index.html');
    fileInfo = await stat(target).catch(() => undefined);
    if (!fileInfo || !fileInfo.isFile()) return false;
  }

  const content = await readFile(target);
  const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = {
    'content-type': mime,
    'content-length': String(content.length),
  };
  if (extname(target) === '.html' || cleanRel === 'sw.js') {
    headers['cache-control'] = 'no-cache';
  } else {
    headers['cache-control'] = 'public, max-age=31536000, immutable';
  }
  res.writeHead(200, headers);
  res.end(content);
  return true;
}

export interface HarnessHttpServer {
  server: Server;
  url: string;
  port: number;
  authToken?: string;
  close(): Promise<void>;
}

export interface StartHarnessServerOptions {
  port?: number;
  host?: string;
  authToken?: string;
  allowedOrigins?: string[];
  /** Optional directory containing built GUI static assets (e.g. `packages/gui/dist`). */
  staticDir?: string;
}

export async function startHarnessServer(
  controller: HarnessSessionController,
  options: StartHarnessServerOptions = {},
): Promise<HarnessHttpServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4110;
  const authToken = options.authToken;
  const allowedOrigins = options.allowedOrigins;
  const staticRoot = options.staticDir ? resolve(options.staticDir) : undefined;
  const mcp = createMCPServer({
    grantbound: controller.grantbound,
    name: 'agent-harness',
    authenticate: () => controller.coder,
  });

  const server = createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin && !isOriginAllowed(origin, allowedOrigins)) {
        sendJson(req, res, 403, { error: 'forbidden_origin' }, allowedOrigins);
        return;
      }
      setCors(req, res, allowedOrigins);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const path = urlObj.pathname;
      const method = req.method ?? 'GET';

      // Token-to-HttpOnly-cookie handshake when launching GUI via `/?token=<authToken>`
      if (method === 'GET' && path === '/' && authToken) {
        const tokenParam = urlObj.searchParams.get('token');
        if (tokenParam && constantTimeEquals(tokenParam, authToken)) {
          res.writeHead(302, {
            location: '/',
            'set-cookie': `${SESSION_COOKIE_NAME}=${encodeURIComponent(authToken)}; HttpOnly; SameSite=Strict; Path=/`,
          });
          res.end();
          return;
        }
      }

      // Serve static GUI assets (index.html, JS/CSS, PWA manifest, icon, service worker)
      if (method === 'GET' && staticRoot && !path.startsWith('/api/') && path !== '/mcp') {
        const served = await tryServeStatic(staticRoot, path, res);
        if (served) return;
      }

      // Health (public)
      if (method === 'GET' && path === '/api/health') {
        sendJson(req, res, 200, { ok: true, workspace: controller.workspace.root, mode: controller.getMode(), policyVersion: controller.grantbound.policy.version() }, allowedOrigins);
        return;
      }

      // Optional Bearer / HttpOnly cookie authentication on all non-health API and MCP endpoints
      if (authToken && !requestAuthorized(req, urlObj, authToken)) {
        sendJson(req, res, 401, { error: 'unauthorized' }, allowedOrigins);
        return;
      }

      // Live Grantbound AuthorizedView
      if (method === 'GET' && path === '/api/view') {
        const subject = urlObj.searchParams.get('subject') === 'human' ? 'human' : 'coder';
        const goal = urlObj.searchParams.get('goal') ?? undefined;
        const view = await controller.getAuthorizedView(subject, goal);
        sendJson(req, res, 200, view, allowedOrigins);
        return;
      }

      // Global or per-session SSE stream
      if (method === 'GET' && (path === '/api/events' || /^\/api\/sessions\/[^/]+\/events$/.test(path))) {
        const filterSessionId = path.startsWith('/api/sessions/') ? path.split('/')[3] : undefined;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', mode: controller.getMode(), policyVersion: controller.grantbound.policy.version() })}\n\n`);
        const unsub = controller.subscribe(event => {
          if (filterSessionId && 'sessionId' in event && event.sessionId && event.sessionId !== filterSessionId) return;
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        });
        req.on('close', () => { unsub(); });
        return;
      }

      // Sessions
      if (method === 'GET' && path === '/api/sessions') {
        sendJson(req, res, 200, { sessions: await controller.listSessions() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/sessions') {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt ?? '').trim();
        if (!prompt) {
          sendJson(req, res, 400, { error: 'prompt is required' }, allowedOrigins);
          return;
        }
        const { sessionId, promise } = controller.startMessage({
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          prompt,
          maxTurns: typeof body.maxTurns === 'number' ? body.maxTurns : undefined,
        });
        // Prevent unhandled rejection when caller streams asynchronously
        promise.catch(() => {});
        sendJson(req, res, 202, { sessionId }, allowedOrigins);
        return;
      }
      const msgMatch = path.match(/^\/api\/sessions\/([^/]+)\/message$/);
      if (method === 'POST' && msgMatch) {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt ?? '').trim();
        if (!prompt) { sendJson(req, res, 400, { error: 'prompt is required' }, allowedOrigins); return; }
        const { sessionId, promise } = controller.startMessage({
          sessionId: msgMatch[1],
          prompt,
          maxTurns: typeof body.maxTurns === 'number' ? body.maxTurns : undefined,
        });
        promise.catch(() => {});
        sendJson(req, res, 202, { sessionId }, allowedOrigins);
        return;
      }
      const cancelMatch = path.match(/^\/api\/sessions\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        sendJson(req, res, 200, { cancelled: controller.cancelSession(cancelMatch[1]!) }, allowedOrigins);
        return;
      }
      const forkMatch = path.match(/^\/api\/sessions\/([^/]+)\/fork$/);
      if (method === 'POST' && forkMatch) {
        sendJson(req, res, 201, await controller.forkSession(forkMatch[1]!), allowedOrigins);
        return;
      }

      // Approvals
      if (method === 'GET' && path === '/api/approvals') {
        sendJson(req, res, 200, { approvals: controller.listPendingApprovals() }, allowedOrigins);
        return;
      }
      const approvalMatch = path.match(/^\/api\/approvals\/([^/]+)$/);
      if (method === 'POST' && approvalMatch) {
        const body = await readJsonBody(req);
        const resolved = await controller.resolveApproval(approvalMatch[1]!, {
          approved: Boolean(body.approved),
          reason: typeof body.reason === 'string' ? body.reason : undefined,
          alwaysAllow: body.alwaysAllow === 'session' || body.alwaysAllow === 'workspace' ? body.alwaysAllow : undefined,
          commandPrefix: typeof body.commandPrefix === 'string' ? body.commandPrefix : undefined,
        });
        sendJson(req, res, resolved ? 200 : 404, { resolved }, allowedOrigins);
        return;
      }

      // Policies & Approval Mode
      if (method === 'GET' && path === '/api/policies') {
        sendJson(req, res, 200, { mode: controller.getMode(), policyVersion: controller.grantbound.policy.version(), policies: controller.listPolicies() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/policies') {
        const body = await readJsonBody(req);
        try {
          await controller.addPolicy(body.policy as Policy, Boolean(body.persist));
        } catch (err) {
          sendJson(req, res, 400, { error: err instanceof Error ? err.message : 'invalid policy' }, allowedOrigins);
          return;
        }
        sendJson(req, res, 201, { policyVersion: controller.grantbound.policy.version() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/policies/mode') {
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '') as ApprovalMode;
        if (!['autonomous', 'ask', 'allowlist', 'turbo'].includes(mode)) {
          sendJson(req, res, 400, { error: 'invalid mode' }, allowedOrigins);
          return;
        }
        controller.setMode(mode);
        sendJson(req, res, 200, { mode: controller.getMode(), policyVersion: controller.grantbound.policy.version() }, allowedOrigins);
        return;
      }
      const policyDelMatch = path.match(/^\/api\/policies\/([^/]+)$/);
      if (method === 'DELETE' && policyDelMatch) {
        const removed = await controller.removePolicy(decodeURIComponent(policyDelMatch[1]!));
        sendJson(req, res, removed ? 200 : 404, { removed, policyVersion: controller.grantbound.policy.version() }, allowedOrigins);
        return;
      }

      // Receipts & Reversal (Undo)
      if (method === 'GET' && path === '/api/receipts') {
        sendJson(req, res, 200, { receipts: controller.listReceipts() }, allowedOrigins);
        return;
      }
      const reverseMatch = path.match(/^\/api\/receipts\/([^/]+)\/reverse$/);
      if (method === 'POST' && reverseMatch) {
        const receipt = await controller.reverseReceipt(reverseMatch[1]!);
        sendJson(req, res, 200, { receipt }, allowedOrigins);
        return;
      }

      // Resources, Delegations, Subagents, Views, Actions
      if (method === 'GET' && path === '/api/resources') {
        sendJson(req, res, 200, { resources: controller.listResources() }, allowedOrigins);
        return;
      }
      if (method === 'GET' && path === '/api/delegations') {
        sendJson(req, res, 200, { delegations: controller.listDelegations() }, allowedOrigins);
        return;
      }
      const delDelMatch = path.match(/^\/api\/delegations\/([^/]+)$/);
      if (method === 'DELETE' && delDelMatch) {
        controller.revokeDelegation(delDelMatch[1]!);
        sendJson(req, res, 200, { revoked: true }, allowedOrigins);
        return;
      }
      if (method === 'GET' && path === '/api/subagents') {
        sendJson(req, res, 200, { subagents: await controller.listSubagents() }, allowedOrigins);
        return;
      }
      if (method === 'GET' && path === '/api/views') {
        sendJson(req, res, 200, { views: controller.listViews() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/actions') {
        const body = await readJsonBody(req);
        if (typeof body.actionToken !== 'string' || !body.actionToken.trim()) {
          sendJson(req, res, 400, { error: 'actionToken is required (project /api/view?subject=human first)' }, allowedOrigins);
          return;
        }
        const out = await controller.executeAction({
          capability: String(body.capability ?? ''),
          input: body.input ?? {},
          actionToken: body.actionToken,
        });
        sendJson(req, res, 200, out, allowedOrigins);
        return;
      }

      // Encrypted Secrets (metadata only on GET/POST — never returns plaintext) & Plain Variables
      if (method === 'GET' && path === '/api/secrets') {
        sendJson(req, res, 200, { secrets: controller.listSecrets() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/secrets') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const value = typeof body.value === 'string' ? body.value : '';
        const scope: SecretScope = body.scope === 'global' ? 'global' : 'workspace';
        const allow = Array.isArray(body.allow)
          ? body.allow.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim())
          : undefined;
        if (!name || !value) {
          sendJson(req, res, 400, { error: 'name and non-empty value are required' }, allowedOrigins);
          return;
        }
        try {
          const secret = await controller.setSecret(name, value, { scope, allow });
          sendJson(req, res, 201, { secret }, allowedOrigins);
        } catch (err) {
          sendJson(req, res, 400, { error: err instanceof Error ? err.message : 'invalid secret' }, allowedOrigins);
        }
        return;
      }
      const secretDelMatch = path.match(/^\/api\/secrets\/([^/]+)$/);
      if (method === 'DELETE' && secretDelMatch) {
        const scope: SecretScope = urlObj.searchParams.get('scope') === 'global' ? 'global' : 'workspace';
        try {
          const deleted = await controller.deleteSecret(decodeURIComponent(secretDelMatch[1]!), scope);
          sendJson(req, res, deleted ? 200 : 404, { deleted }, allowedOrigins);
        } catch (err) {
          sendJson(req, res, 400, { error: err instanceof Error ? err.message : 'invalid secret name' }, allowedOrigins);
        }
        return;
      }

      if (method === 'GET' && path === '/api/vars') {
        sendJson(req, res, 200, { vars: controller.listVars() }, allowedOrigins);
        return;
      }
      if (method === 'POST' && path === '/api/vars') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const value = typeof body.value === 'string' ? body.value : undefined;
        const scope: SecretScope = body.scope === 'global' ? 'global' : 'workspace';
        if (!name || value === undefined) {
          sendJson(req, res, 400, { error: 'name and value are required' }, allowedOrigins);
          return;
        }
        try {
          await controller.setVar(name, value, scope);
          sendJson(req, res, 201, { ok: true, name, scope }, allowedOrigins);
        } catch (err) {
          sendJson(req, res, 400, { error: err instanceof Error ? err.message : 'invalid variable' }, allowedOrigins);
        }
        return;
      }
      const varDelMatch = path.match(/^\/api\/vars\/([^/]+)$/);
      if (method === 'DELETE' && varDelMatch) {
        const scope: SecretScope = urlObj.searchParams.get('scope') === 'global' ? 'global' : 'workspace';
        try {
          const deleted = await controller.deleteVar(decodeURIComponent(varDelMatch[1]!), scope);
          sendJson(req, res, deleted ? 200 : 404, { deleted }, allowedOrigins);
        } catch (err) {
          sendJson(req, res, 400, { error: err instanceof Error ? err.message : 'invalid variable name' }, allowedOrigins);
        }
        return;
      }

      // Grantbound MCP JSON-RPC endpoint
      if (method === 'POST' && path === '/mcp') {
        const body = await readJsonBody(req);
        const response = await mcp.handle(body as unknown as MCPRequest);
        sendJson(req, res, 200, response, allowedOrigins);
        return;
      }

      sendJson(req, res, 404, { error: 'not_found' }, allowedOrigins);
    } catch (error) {
      if (error instanceof HttpClientError) {
        sendJson(req, res, error.status, { error: error.message }, allowedOrigins);
        return;
      }
      sendJson(req, res, 500, { error: error instanceof Error ? error.message : String(error) }, allowedOrigins);
    }
  });

  await new Promise<void>(resolve => {
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    url,
    port: actualPort,
    authToken,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}
