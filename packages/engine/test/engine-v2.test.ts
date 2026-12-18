import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compactMessages } from '../src/compaction.js';
import { openGrantboundStore } from '../src/grantbound-store.js';
import { runEvaluatorSubagent } from '../src/evaluator.js';
import { ensureHarnessLayout, loadHarnessState } from '../src/harness-state.js';
import { createDefaultHooks } from '../src/hooks.js';
import { createHarnessCup } from '../src/host.js';
import { runAgentLoop } from '../src/loop.js';
import type { LanguageModel } from '../src/provider.js';
import { SessionLog } from '../src/session.js';
import { Workspace } from '../src/workspace.js';

async function mkWorkspace() {
  const root = join(tmpdir(), `harness-v2-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  const workspace = new Workspace(root);
  await ensureHarnessLayout(workspace);
  return workspace;
}

test('compactMessages preserves prefix (system + goal) and folds middle turns above token budget', async () => {
  const messages = [
    { role: 'system' as const, content: 'SYS' },
    { role: 'user' as const, content: 'GOAL' },
    ...Array.from({ length: 20 }, (_, i) => ({
      role: (i % 2 === 0 ? 'assistant' : 'user') as 'assistant' | 'user',
      content: `Turn ${i}: ${'x'.repeat(200)}`,
    })),
  ];
  const res = await compactMessages(messages, { maxTokens: 200, keepRecentMessages: 4 });
  assert.equal(res.compacted, true);
  assert.equal(res.messages[0]?.content, 'SYS');
  assert.equal(res.messages[1]?.content, 'GOAL');
  assert.match(res.messages[2]?.content ?? '', /Compacted history/);
  assert.ok(res.messages.length >= 6 && res.messages.length <= 7);
  for (let i = 1; i < res.messages.length; i++) {
    assert.notEqual(res.messages[i - 1]?.role, res.messages[i]?.role, 'compaction must preserve role alternation');
  }
});

test('stop-hook blocks premature model_halt and preTool blocks dangerous bash', async () => {
  const workspace = await mkWorkspace();
  const { grantbound, coder } = createHarnessCup(workspace);
  const state = await loadHarnessState(workspace);
  const session = new SessionLog(workspace, randomUUID());
  let calls = 0;
  let stopChecks = 0;
  const model: LanguageModel = {
    async complete() {
      calls++;
      if (calls === 1) {
        return { text: '', toolCalls: [{ id: 'b1', name: 'workspace.bash', arguments: JSON.stringify({ command: 'rm -rf /' }) }] };
      }
      if (calls === 2) return { text: 'done early', toolCalls: [] };
      return { text: 'fixed and verified', toolCalls: [] };
    },
  };
  const hooks = createDefaultHooks({ workspace });
  hooks.onStop = async () => {
    stopChecks++;
    if (stopChecks === 1) return { allowStop: false, feedback: 'Tests still failing!' };
    return { allowStop: true };
  };
  const res = await runAgentLoop({ grantbound, coder, workspace, state, model, goal: 'fix bug', maxTurns: 5, session, hooks });
  assert.equal(res.stopReason, 'model_halt');
  assert.equal(stopChecks, 2);
  assert.equal(res.text, 'fixed and verified');
});

test('runEvaluatorSubagent runs with read-only attenuated Grantbound delegation and revokes grants', async () => {
  const workspace = await mkWorkspace();
  const store = openGrantboundStore(workspace);
  try {
    const { grantbound } = createHarnessCup(workspace, { store });
    const model: LanguageModel = {
      async complete(_messages, tools) {
        assert.ok(tools.some(t => t.name === 'workspace.read'));
        assert.ok(!tools.some(t => t.name === 'workspace.write'));
        return { text: 'PASS — verified all files.', toolCalls: [] };
      },
    };
    const res = await runEvaluatorSubagent({ workspace, grantbound, model, store, goal: 'check math.ts' });
    assert.equal(res.passed, true);
    assert.equal(grantbound.listDelegations('agent:sub:evaluator').length, 0);
  } finally {
    store.close();
  }
});
