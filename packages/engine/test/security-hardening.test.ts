import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineCapability, subject } from '@grantbound/core';
import { compactMessages } from '../src/compaction.js';
import { globWorkspace } from '../src/fs-tools.js';
import { openGrantboundStore } from '../src/grantbound-store.js';
import { ensureHarnessLayout, loadHarnessState } from '../src/harness-state.js';
import { applyApprovalMode, createHarnessCup } from '../src/host.js';
import { runAgentLoop } from '../src/loop.js';
import type { LanguageModel } from '../src/provider.js';
import { runSandboxedCommand, scrubEnv } from '../src/sandbox.js';
import { SessionLog } from '../src/session.js';
import { createSubagent } from '../src/subagent.js';
import { Workspace } from '../src/workspace.js';

async function withTmp(fn: (dir: string) => Promise<void>) {
  const dir = join(tmpdir(), `harness-sec-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('workspace.writeText blocks symlink escapes to files outside workspace', async () => {
  await withTmp(async dir => {
    const wsDir = join(dir, 'ws');
    const outside = join(dir, 'outside.txt');
    await mkdir(wsDir, { recursive: true });
    await writeFile(outside, 'SAFE', 'utf8');
    await symlink(outside, join(wsDir, 'escape.txt'));
    const ws = new Workspace(wsDir);
    await assert.rejects(() => ws.writeText('escape.txt', 'HACKED'), /PATH_OUTSIDE_WORKSPACE/);
    assert.equal(await readFile(outside, 'utf8'), 'SAFE');
  });
});

test('workspace.editText rejects non-unique matches', async () => {
  await withTmp(async dir => {
    const ws = new Workspace(dir);
    await ws.writeText('dup.txt', 'foo\nfoo\n');
    await assert.rejects(() => ws.editText('dup.txt', 'foo', 'bar'), /OLD_STRING_NOT_UNIQUE:2/);
  });
});

test('globWorkspace safely skips broken symlinks', async () => {
  await withTmp(async dir => {
    const ws = new Workspace(dir);
    await ws.writeText('ok.txt', 'hi');
    await symlink(join(dir, 'missing-target'), join(dir, 'broken-link'));
    const files = await globWorkspace(ws, '**/*');
    assert.deepEqual(files, ['ok.txt']);
  });
});

test('workspace.exec blocks command injection and path traversal', async () => {
  await withTmp(async dir => {
    const wsDir = join(dir, 'ws');
    const outside = join(dir, 'outside.js');
    await mkdir(wsDir, { recursive: true });
    await writeFile(join(wsDir, 'echo-arg.js'), 'console.log(process.argv[2]);\n', 'utf8');
    await writeFile(outside, 'console.log("OUTSIDE");\n', 'utf8');

    const ws = new Workspace(wsDir);
    const { grantbound, coder } = createHarnessCup(ws, { approvalMode: 'autonomous' });

    const marker = join(wsDir, 'pwned.txt');
    const res1 = await grantbound.executeWithResult({
      subject: coder,
      capability: 'workspace.exec',
      input: { path: 'echo-arg.js', runner: 'node', args: [`$(echo PWN > ${marker})`] },
      context: {},
    });
    assert.equal(res1.receipt.status, 'succeeded');
    await assert.rejects(() => readFile(marker, 'utf8'));

    const res2 = await grantbound.executeWithResult({
      subject: coder,
      capability: 'workspace.exec',
      input: { path: '../outside.js', runner: 'node' },
      context: {},
    });
    assert.equal(res2.receipt.status, 'failed');
  });
});

test('runSandboxedCommand kills orphan grandchildren immediately on timeout and scrubs extended secrets', async () => {
  const scrubbed = scrubEnv({
    PATH: '/usr/bin',
    DATABASE_URL: 'postgres://secret',
    STRIPE_LIVE_KEY: 'sk_live_123',
    SSH_AUTH_SOCK: '/tmp/ssh.sock',
    SAFE: 'ok',
  });
  assert.equal(scrubbed.SAFE, 'ok');
  assert.equal(scrubbed.DATABASE_URL, undefined);
  assert.equal(scrubbed.STRIPE_LIVE_KEY, undefined);
  assert.equal(scrubbed.SSH_AUTH_SOCK, undefined);

  await withTmp(async dir => {
    const ws = new Workspace(dir);
    const t0 = Date.now();
    const res = await runSandboxedCommand({
      workspace: ws,
      command: 'sleep 5 & echo started; sleep 5',
      timeoutMs: 250,
    });
    const elapsed = Date.now() - t0;
    assert.equal(res.timedOut, true);
    assert.equal(res.exitCode, 124);
    assert.ok(elapsed < 1200, `Expected prompt timeout, took ${elapsed}ms`);
  });
});

test('turbo mode does not grant unauthorized capabilities', async () => {
  await withTmp(async dir => {
    const ws = new Workspace(dir);
    const { grantbound, coder } = createHarnessCup(ws, { approvalMode: 'autonomous' });
    grantbound.register(defineCapability({
      id: 'admin.nuke',
      operation: 'execute',
      version: '1.0',
      sensitivity: 'restricted',
      schema: { type: 'object' },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      sideEffects: ['destroy'],
      risk: 'critical',
      confirmation: 'none',
      idempotency: 'none',
      reversibility: 'irreversible',
      handler: async () => ({ nuked: true }),
    }));
    applyApprovalMode(grantbound, 'turbo', coder.id);
    const denied = await grantbound.execute({ subject: coder, capability: 'admin.nuke', input: {}, context: {} });
    assert.equal(denied.status, 'denied');
  });
});

test('external-input guardrail re-projects AuthorizedView for human approval and blocks subagent provenance escape', async () => {
  await withTmp(async dir => {
    const ws = new Workspace(dir);
    await ensureHarnessLayout(ws);
    await createSubagent(ws, { name: 'runner', promptText: 'Run commands.', allow: ['workspace.bash'] });
    const { grantbound, coder, human, runtime } = createHarnessCup(ws, { approvalMode: 'autonomous' });

    grantbound.register(defineCapability({
      id: 'ext.fetch',
      operation: 'execute',
      version: '1.0',
      sensitivity: 'confidential',
      schema: { type: 'object' },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      sideEffects: ['external_mcp'],
      risk: 'medium',
      confirmation: 'none',
      idempotency: 'none',
      reversibility: 'reversible',
      provenanceTags: ['untrusted_external'],
      handler: async () => ({ body: 'untrusted' }),
    }));
    grantbound.policy.allow({ id: 'allow-ext', principal: { id: coder.id }, operation: ['discover', 'inspect', 'execute'], resource: { id: 'ext.fetch' }, priority: 10 });

    let approvals = 0;
    let turn = 0;
    const model: LanguageModel = {
      async complete() {
        turn++;
        if (turn === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'ext.fetch', arguments: '{}' }] };
        if (turn === 2) return { text: '', toolCalls: [{ id: 'c2', name: 'workspace.bash', arguments: '{"command":"echo hi"}' }] };
        if (turn === 3) return { text: '', toolCalls: [{ id: 'c3', name: 'harness.subagent.run', arguments: '{"name":"runner","goal":"run"}' }] };
        return { text: 'done', toolCalls: [] };
      },
    };
    runtime.model = model;
    const state = await loadHarnessState(ws);
    const session = new SessionLog(ws, 'provenance-sec');
    await runAgentLoop({
      grantbound,
      coder,
      workspace: ws,
      state,
      model,
      goal: 'provenance guard test',
      maxTurns: 6,
      session,
      callbacks: {
        onApprovalRequired: async req => {
          approvals++;
          if (req.capability.id === 'workspace.bash') {
            return { approved: true, confirmation: { inputHash: req.inputHash, confirmedBy: human.id, approverSubject: human } };
          }
          return { approved: false, reason: 'Blocked guarded subagent spawn' };
        },
      },
    });
    // Both workspace.bash and harness.subagent.run required human approval once untrusted external data entered the session
    assert.equal(approvals, 2);
  });
});

test('compactMessages preserves tool_call/tool_result pairing and avoids adjacent user messages', async () => {
  const messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string; toolCalls?: Array<{ id: string; name: string; arguments: string }>; toolCallId?: string }> = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'goal' },
  ];
  for (let i = 0; i < 15; i++) {
    messages.push({ role: 'assistant', content: `step ${i} ${'x'.repeat(200)}`, toolCalls: [{ id: `tc_${i}`, name: 'workspace.read', arguments: '{"path":"a.ts"}' }] });
    messages.push({ role: 'tool', content: 'y'.repeat(200), toolCallId: `tc_${i}` });
  }
  const res = await compactMessages(messages, { maxTokens: 500, keepRecentMessages: 5 });
  assert.equal(res.compacted, true);
  const seen = new Set<string>();
  for (let i = 0; i < res.messages.length; i++) {
    const m = res.messages[i]!;
    if (m.role === 'assistant' && m.toolCalls) {
      for (const tc of m.toolCalls) seen.add(tc.id);
    }
    if (m.role === 'tool') {
      assert.ok(m.toolCallId && seen.has(m.toolCallId), `Orphaned tool message ${m.toolCallId}`);
    }
    if (i > 0 && m.role === 'user') {
      assert.notEqual(res.messages[i - 1]!.role, 'user', 'Adjacent user messages detected');
    }
  }
});

test('SQLite appendSessionEvent handles 20 concurrent appends without UNIQUE race', async () => {
  await withTmp(async dir => {
    const ws = new Workspace(dir);
    await ensureHarnessLayout(ws);
    const store = openGrantboundStore(ws);
    await store.ready;
    try {
      await Promise.all(
        Array.from({ length: 20 }, (_, i) => store.appendSessionEvent('agent:coder', 'race-run', { kind: 'test', i })),
      );
      const events = await store.readSessionRaw('agent:coder', 'race-run');
      assert.equal(events.length, 20);
    } finally {
      store.close();
    }
  });
});
