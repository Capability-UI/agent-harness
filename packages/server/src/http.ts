import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createMCPServer, type MCPRequest, type Policy } from '@grantbound/core';
import type { ApprovalMode } from '@grantbound/harness-engine';
import type { HarnessSessionController } from './controller.js';

function setCors(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type,authorization');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setCors(res);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export interface HarnessHttpServer {
  server: Server;
  url: string;
  port: number;
  close(): Promise<void>;
}

export async function startHarnessServer(
  controller: HarnessSessionController,
  options: { port?: number; host?: string } = {},
): Promise<HarnessHttpServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4110;
  const mcp = createMCPServer({
    grantbound: controller.grantbound,
    name: 'agent-harness',
    authenticate: () => controller.coder,
  });

  const server = createServer(async (req, res) => {
    try {
      setCors(res);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlObj = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const path = urlObj.pathname;
      const method = req.method ?? 'GET';

      // Health
      if (method === 'GET' && path === '/api/health') {
        sendJson(res, 200, { ok: true, workspace: controller.workspace.root, mode: controller.getMode(), policyVersion: controller.grantbound.policy.version() });
        return;
      }

      // Live Grantbound AuthorizedView
      if (method === 'GET' && path === '/api/view') {
        const subject = urlObj.searchParams.get('subject') === 'human' ? 'human' : 'coder';
        const goal = urlObj.searchParams.get('goal') ?? undefined;
        const view = await controller.getAuthorizedView(subject, goal);
        sendJson(res, 200, view);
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
        sendJson(res, 200, { sessions: await controller.listSessions() });
        return;
      }
      if (method === 'POST' && path === '/api/sessions') {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt ?? '').trim();
        if (!prompt) {
          sendJson(res, 400, { error: 'prompt is required' });
          return;
        }
        const { sessionId, promise } = controller.startMessage({
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          prompt,
          maxTurns: typeof body.maxTurns === 'number' ? body.maxTurns : undefined,
        });
        // Prevent unhandled rejection when caller streams asynchronously
        promise.catch(() => {});
        sendJson(res, 202, { sessionId });
        return;
      }
      const msgMatch = path.match(/^\/api\/sessions\/([^/]+)\/message$/);
      if (method === 'POST' && msgMatch) {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt ?? '').trim();
        if (!prompt) { sendJson(res, 400, { error: 'prompt is required' }); return; }
        const { sessionId, promise } = controller.startMessage({
          sessionId: msgMatch[1],
          prompt,
          maxTurns: typeof body.maxTurns === 'number' ? body.maxTurns : undefined,
        });
        promise.catch(() => {});
        sendJson(res, 202, { sessionId });
        return;
      }
      const cancelMatch = path.match(/^\/api\/sessions\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        sendJson(res, 200, { cancelled: controller.cancelSession(cancelMatch[1]!) });
        return;
      }
      const forkMatch = path.match(/^\/api\/sessions\/([^/]+)\/fork$/);
      if (method === 'POST' && forkMatch) {
        sendJson(res, 201, await controller.forkSession(forkMatch[1]!));
        return;
      }

      // Approvals
      if (method === 'GET' && path === '/api/approvals') {
        sendJson(res, 200, { approvals: controller.listPendingApprovals() });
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
        sendJson(res, resolved ? 200 : 404, { resolved });
        return;
      }

      // Policies & Approval Mode
      if (method === 'GET' && path === '/api/policies') {
        sendJson(res, 200, { mode: controller.getMode(), policyVersion: controller.grantbound.policy.version(), policies: controller.listPolicies() });
        return;
      }
      if (method === 'POST' && path === '/api/policies') {
        const body = await readJsonBody(req);
        await controller.addPolicy(body.policy as Policy, Boolean(body.persist));
        sendJson(res, 201, { policyVersion: controller.grantbound.policy.version() });
        return;
      }
      if (method === 'POST' && path === '/api/policies/mode') {
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '') as ApprovalMode;
        if (!['autonomous', 'ask', 'allowlist', 'turbo'].includes(mode)) {
          sendJson(res, 400, { error: 'invalid mode' });
          return;
        }
        controller.setMode(mode);
        sendJson(res, 200, { mode: controller.getMode(), policyVersion: controller.grantbound.policy.version() });
        return;
      }
      const policyDelMatch = path.match(/^\/api\/policies\/([^/]+)$/);
      if (method === 'DELETE' && policyDelMatch) {
        const removed = await controller.removePolicy(decodeURIComponent(policyDelMatch[1]!));
        sendJson(res, removed ? 200 : 404, { removed, policyVersion: controller.grantbound.policy.version() });
        return;
      }

      // Receipts & Reversal (Undo)
      if (method === 'GET' && path === '/api/receipts') {
        sendJson(res, 200, { receipts: controller.listReceipts() });
        return;
      }
      const reverseMatch = path.match(/^\/api\/receipts\/([^/]+)\/reverse$/);
      if (method === 'POST' && reverseMatch) {
        const receipt = await controller.reverseReceipt(reverseMatch[1]!);
        sendJson(res, 200, { receipt });
        return;
      }

      // Resources, Delegations, Subagents, Views, Actions
      if (method === 'GET' && path === '/api/resources') {
        sendJson(res, 200, { resources: controller.listResources() });
        return;
      }
      if (method === 'GET' && path === '/api/delegations') {
        sendJson(res, 200, { delegations: controller.listDelegations() });
        return;
      }
      const delDelMatch = path.match(/^\/api\/delegations\/([^/]+)$/);
      if (method === 'DELETE' && delDelMatch) {
        controller.revokeDelegation(delDelMatch[1]!);
        sendJson(res, 200, { revoked: true });
        return;
      }
      if (method === 'GET' && path === '/api/subagents') {
        sendJson(res, 200, { subagents: await controller.listSubagents() });
        return;
      }
      if (method === 'GET' && path === '/api/views') {
        sendJson(res, 200, { views: controller.listViews() });
        return;
      }
      if (method === 'POST' && path === '/api/actions') {
        const body = await readJsonBody(req);
        const out = await controller.executeAction({
          capability: String(body.capability ?? ''),
          input: body.input ?? {},
          actionToken: typeof body.actionToken === 'string' ? body.actionToken : undefined,
        });
        sendJson(res, 200, out);
        return;
      }

      // Grantbound MCP JSON-RPC endpoint
      if (method === 'POST' && path === '/mcp') {
        const body = await readJsonBody(req);
        const response = await mcp.handle(body as unknown as MCPRequest);
        sendJson(res, 200, response);
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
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
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}
