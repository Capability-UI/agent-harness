import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conditions } from '@grantbound/core';
import { openGrantboundStore } from '../src/grantbound-store.js';
import { ensureHarnessLayout, loadHarnessState } from '../src/harness-state.js';
import { addAllowlistRule, applyApprovalMode, createHarnessCup } from '../src/host.js';
import { runAgentLoop } from '../src/loop.js';
import type { LanguageModel } from '../src/provider.js';
import { artifactResourceId } from '../src/resources.js';
import { scrubEnv } from '../src/sandbox.js';
import { SessionLog } from '../src/session.js';
import { Workspace } from '../src/workspace.js';

async function mkWorkspace() {
  const root = join(tmpdir(), `harness-grantbound-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  const workspace = new Workspace(root);
  await ensureHarnessLayout(workspace);
  return workspace;
}

test('ask mode pauses for human confirmation via grantbound.prepare and succeeds with OBO provenance', async () => {
  const workspace = await mkWorkspace();
  const store = openGrantboundStore(workspace);
  try {
    const { grantbound, coder, human, runtime } = createHarnessCup(workspace, { store, approvalMode: 'ask' });
    let approvalsSeen = 0;
    let calls = 0;
    const model: LanguageModel = {
      async complete() {
        calls++;
        if (calls === 1) {
          return {
            text: '',
            toolCalls: [{ id: 't1', name: 'workspace.write', arguments: JSON.stringify({ path: 'hello.txt', content: 'hi' }) }],
          };
        }
        return { text: 'wrote hello.txt', toolCalls: [] };
      },
    };
    const state = await loadHarnessState(workspace, store, coder.id);
    const session = new SessionLog(workspace, randomUUID(), store, coder.id);
    const result = await runAgentLoop({
      grantbound,
      coder,
      workspace,
      state,
      model,
      goal: 'write hello.txt',
      maxTurns: 4,
      session,
      channel: 'tui',
      onBehalfOf: { id: human.id, type: 'user' },
      checkpoints: runtime.checkpoints,
      callbacks: {
        async onApprovalRequired(req) {
          approvalsSeen++;
          assert.equal(req.preview.uiHints?.previewFormat, 'diff');
          return {
            approved: true,
            confirmation: { inputHash: req.inputHash, confirmedBy: human.id, approverSubject: human },
          };
        },
      },
    });
    assert.equal(result.stopReason, 'model_halt');
    assert.equal(approvalsSeen, 1);
    assert.equal(await workspace.readText('hello.txt'), 'hi');
    // File was registered as a Grantbound artifact resource
    assert.ok(grantbound.getResource(artifactResourceId('hello.txt')));

    // Reverse the write receipt via grantbound.reverse() -> deletes newly created file
    const writeReceipt = store.receiptSink.all().find(r => r.capability === 'workspace.write' && r.status === 'succeeded');
    assert.ok(writeReceipt);
    assert.equal(writeReceipt.approvedBy, human.id);
    const rev = await grantbound.reverse(writeReceipt.id, { subject: human, context: { channel: 'tui' } });
    assert.equal(rev.status, 'succeeded');
    await assert.rejects(() => workspace.readText('hello.txt'));
  } finally {
    store.close();
  }
});

test('allowlist rule and turbo mode work purely through Grantbound policies', async () => {
  const workspace = await mkWorkspace();
  const { grantbound, coder } = createHarnessCup(workspace, { approvalMode: 'ask' });

  // In ask mode, workspace.bash without confirmation is denied
  const denied = await grantbound.execute({ subject: coder, capability: 'workspace.bash', input: { command: 'echo ok' }, context: {} });
  assert.equal(denied.decision.reasonCode, 'CONFIRMATION_REQUIRED');

  // Adding a declarative prefix allowlist rule permits `echo ` without confirmation
  addAllowlistRule(grantbound, {
    id: 'allow-echo',
    capabilityId: 'workspace.bash',
    condition: conditions.inputPrefix('command', 'echo '),
  });
  const allowed = await grantbound.executeWithResult({ subject: coder, capability: 'workspace.bash', input: { command: 'echo ok' }, context: {} });
  assert.equal(allowed.receipt.status, 'succeeded');
  assert.match(String((allowed.result as { stdout?: string }).stdout), /ok/);

  // Non-matching command still requires confirmation
  const stillDenied = await grantbound.execute({ subject: coder, capability: 'workspace.bash', input: { command: 'pwd' }, context: {} });
  assert.equal(stillDenied.decision.reasonCode, 'CONFIRMATION_REQUIRED');

  // Switching to turbo clears confirmation obligation
  applyApprovalMode(grantbound, 'turbo', coder.id);
  const turboOk = await grantbound.executeWithResult({ subject: coder, capability: 'workspace.bash', input: { command: 'pwd' }, context: {} });
  assert.equal(turboOk.receipt.status, 'succeeded');
});

test('sandbox scrubs secret environment variables from shell execution', async () => {
  const cleaned = scrubEnv({ PATH: '/usr/bin', OPENAI_API_KEY: 'sk-secret', ANTHROPIC_API_KEY: 'sk-ant', SAFE_VAR: '1' });
  assert.equal(cleaned.SAFE_VAR, '1');
  assert.equal(cleaned.OPENAI_API_KEY, undefined);
  assert.equal(cleaned.ANTHROPIC_API_KEY, undefined);
});

test('harness.view.emit registers a Grantbound view resource and notifies runtime', async () => {
  const workspace = await mkWorkspace();
  const { grantbound, coder, runtime } = createHarnessCup(workspace);
  const emitted: string[] = [];
  runtime.onViewEmitted = v => emitted.push(v.title);

  const res = await grantbound.executeWithResult({
    subject: coder,
    capability: 'harness.view.emit',
    input: { title: 'Test Summary', kind: 'table', data: [{ name: 'unit', pass: true }] },
    context: {},
  });
  assert.equal(res.receipt.status, 'succeeded');
  assert.deepEqual(emitted, ['Test Summary']);
  const view = await grantbound.project({ subject: coder, context: {} });
  assert.ok(view.resources.some(r => r.type === 'view'));
});
