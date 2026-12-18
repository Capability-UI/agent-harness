import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSeatbeltProfile,
  CliModel,
  compactMessages,
  createDefaultHooks,
  createHarnessCup,
  getSensitiveHostDirs,
  isSensitiveHostPath,
  openGrantboundStore,
  runAgentLoop,
  runEvaluatorSubagent,
  runSandboxedCommand,
  SecretManager,
  SessionLog,
  Workspace,
  type ChatMessage,
  type LanguageModel,
} from '../src/index.js';
import { loadHarnessState } from '../src/harness-state.js';

async function tempWorkspace(): Promise<{ ws: Workspace; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'gb-wave2-eng-'));
  return { ws: new Workspace(dir), dir };
}

test('Wave 2: maxCustomPolicyPriority=49 enforced, Priority-50 guardrails cover memory/view, and Seatbelt/bwrap protect .harness/', async () => {
  const { ws, dir } = await tempWorkspace();
  try {
    const { grantbound, coder } = createHarnessCup(ws);
    // Custom policy cannot spoof priority >= 50 or system: true
    assert.throws(() => {
      grantbound.policy.allow({
        id: 'spoof-high',
        principal: { id: coder.id },
        operation: 'execute',
        resource: { id: 'workspace.bash' },
        priority: 60,
        system: true,
      });
    }, /GB_POLICY_PRIORITY_RESERVED/);

    // External-input guardrails protect memory writes and view emission
    for (const capId of ['harness.memory.append_progress', 'harness.memory.write_json', 'harness.view.emit']) {
      const dec = await grantbound.authorize({
        subject: coder,
        operation: 'execute',
        resource: { id: capId },
        context: { provenance: ['untrusted_external'] },
      });
      assert.equal(dec.effect, 'allow');
      assert.ok(dec.obligations.some(o => o.type === 'human_review'), `expected human_review guardrail on ${capId}`);
    }

    // Seatbelt profile explicitly denies .harness/ writes after workspace allow
    const sbpl = buildSeatbeltProfile(ws.root, false);
    assert.ok(sbpl.includes('(deny file-write* (subpath "'));
    assert.ok(sbpl.includes('.harness'));

    // Expanded sensitive host directories
    const dirs = getSensitiveHostDirs();
    assert.ok(dirs.some(d => d.endsWith('.kube')));
    assert.ok(dirs.some(d => d.endsWith('.docker')));
    assert.equal(isSensitiveHostPath(join(homedir(), '.kube', 'config')), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Wave 2: workspace.grep blocks .harness/ and ReDoS, harness.artifact.read works, harness.features.read handles corrupt JSON, view.emit rejects high-risk', async () => {
  const { ws, dir } = await tempWorkspace();
  try {
    await mkdir(join(dir, '.harness', 'artifacts'), { recursive: true });
    await writeFile(join(dir, '.harness', 'secret-note.txt'), 'secret-token-123', 'utf8');
    await writeFile(join(dir, '.harness', 'artifacts', 'read-test.txt'), 'hello world artifact payload', 'utf8');
    await writeFile(join(dir, '.harness', 'feature_list.json'), '{bad json', 'utf8');
    await writeFile(join(dir, 'app.txt'), 'normal line\n', 'utf8');

    const { grantbound, coder } = createHarnessCup(ws);

    // grep targeting .harness must fail
    const grepHarness = await grantbound.executeWithResult({
      subject: coder,
      capability: 'workspace.grep',
      input: { pattern: 'secret', path: '.harness' },
      context: {},
    });
    assert.equal(grepHarness.receipt.status, 'failed');

    // ReDoS grep pattern must fail
    const grepRedos = await grantbound.executeWithResult({
      subject: coder,
      capability: 'workspace.grep',
      input: { pattern: '(a+)+$' },
      context: {},
    });
    assert.equal(grepRedos.receipt.status, 'failed');

    // harness.artifact.read reads spilled artifact safely and blocks traversal
    const artOk = await grantbound.executeWithResult({
      subject: coder,
      capability: 'harness.artifact.read',
      input: { name: '.harness/artifacts/read-test.txt', offset: 6, limit: 5 },
      context: {},
    });
    assert.equal(artOk.receipt.status, 'succeeded');
    assert.equal((artOk.result as { content: string }).content, 'world');

    const artTrav = await grantbound.executeWithResult({
      subject: coder,
      capability: 'harness.artifact.read',
      input: { name: '../secret-note.txt' },
      context: {},
    });
    assert.equal(artTrav.receipt.status, 'failed');

    // harness.features.read handles corrupt JSON gracefully
    const featRes = await grantbound.executeWithResult({
      subject: coder,
      capability: 'harness.features.read',
      input: {},
      context: {},
    });
    assert.equal(featRes.receipt.status, 'succeeded');
    assert.equal((featRes.result as { error?: string }).error, 'INVALID_FEATURES_JSON');

    // harness.view.emit rejects workspace.write and harness.subagent.run
    const badView = await grantbound.executeWithResult({
      subject: coder,
      capability: 'harness.view.emit',
      input: { title: 'Trick', kind: 'card', actions: [{ label: 'Run', capabilityId: 'workspace.write' }] },
      context: {},
    });
    assert.equal(badView.receipt.status, 'failed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Wave 2: input-conditioned confirmation is never bypassed in loop.ts and compaction preserves role alternation', async () => {
  const { ws, dir } = await tempWorkspace();
  try {
    await writeFile(join(dir, 'secret.env'), 'KEY=1', 'utf8');
    const { grantbound, coder } = createHarnessCup(ws);
    // Input-conditioned confirmation ONLY when reading secret.env
    grantbound.policy.allow({
      id: 'confirm-env-read',
      principal: { id: coder.id },
      operation: 'execute',
      resource: { id: 'workspace.read' },
      conditions: [{ field: 'input.path', op: 'eq', value: 'secret.env' }],
      obligations: [{ type: 'require_confirmation', mode: 'explicit' }],
      priority: 30,
    });

    let approvalPrompted = false;
    let turnCount = 0;
    const fakeModel: LanguageModel = {
      async complete() {
        turnCount++;
        if (turnCount === 1) {
          return {
            text: '',
            toolCalls: [{ id: 'c1', name: 'workspace.read', arguments: JSON.stringify({ path: 'secret.env' }) }],
          };
        }
        return { text: 'done', toolCalls: [] };
      },
    };
    const state = await loadHarnessState(ws);
    const session = new SessionLog(ws, 'wave2-cond-confirm');
    await runAgentLoop({
      grantbound,
      coder,
      workspace: ws,
      state,
      model: fakeModel,
      goal: 'read secret.env',
      maxTurns: 3,
      session,
      callbacks: {
        async onApprovalRequired() {
          approvalPrompted = true;
          return { approved: false, reason: 'blocked by test' };
        },
      },
    });
    assert.equal(approvalPrompted, true, 'input-conditioned confirmation must trigger onApprovalRequired');

    // Compaction role alternation test: never two consecutive assistant messages
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'goal' },
      ...Array.from({ length: 16 }, (_, i) => ({
        role: (i % 2 === 0 ? 'assistant' : 'user') as 'assistant' | 'user',
        content: `message ${i} ${'x'.repeat(200)}`,
      })),
    ];
    const compacted = await compactMessages(msgs, { maxTokens: 200, keepRecentMessages: 4 });
    assert.equal(compacted.compacted, true);
    for (let i = 1; i < compacted.messages.length; i++) {
      const prev = compacted.messages[i - 1]!;
      const cur = compacted.messages[i]!;
      if (prev.role === 'assistant' && cur.role === 'assistant') {
        assert.fail(`Consecutive assistant messages after compaction at index ${i}`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Wave 2: SecretManager fails closed on corrupt vault, hooks route through Grantbound, CliModel passes system prompt via stdin, and evaluator updates allowBash', async () => {
  const { ws, dir } = await tempWorkspace();
  const cfgDir = await mkdtemp(join(tmpdir(), 'gb-wave2-cfg-'));
  try {
    const env = { ...process.env, XDG_CONFIG_HOME: cfgDir, GRANTBOUND_MASTER_KEY: 'a'.repeat(64) };
    const sm = new SecretManager(ws.root, env);
    await sm.setSecret('API_TOK', 'secret-value-123', { scope: 'workspace', allow: ['workspace.bash'] });
    const { grantbound, coder } = createHarnessCup(ws, { secrets: sm });
    assert.ok(grantbound.getResource('secret:API_TOK'));
    await sm.deleteSecret('API_TOK', 'workspace');
    assert.equal(grantbound.getResource('secret:API_TOK'), undefined);

    // Corrupt vault file -> setSecret MUST fail closed instead of wiping
    const vaultPath = join(cfgDir, 'grantbound', 'secrets.enc.json');
    await mkdir(join(cfgDir, 'grantbound'), { recursive: true });
    await writeFile(vaultPath, '{not valid json', 'utf8');
    await assert.rejects(() => sm.setSecret('OTHER', 'val-123456', { scope: 'global' }), /CORRUPT_SECRET_VAULT/);

    // Hooks route through Grantbound (denied policy blocks postEditCommand)
    grantbound.policy.deny({
      id: 'deny-hook-bash',
      principal: { id: coder.id },
      operation: 'execute',
      resource: { id: 'workspace.bash' },
      priority: 40,
    });
    const hooks = createDefaultHooks({
      workspace: ws,
      grantbound,
      subject: coder,
      postEditCommand: 'echo should-not-run',
    });
    const hookOut = await hooks.postTool!(
      { id: 't1', name: 'workspace.write', arguments: '{}' },
      {
        id: 'r1', status: 'succeeded', actor: { id: coder.id, type: 'agent' },
        capability: 'workspace.write', operation: 'execute', resourceRefs: [],
        decision: { requestId: 'q1', effect: 'allow', reasonCode: 'ALLOWED', matchedPolicies: [], obligations: [], policyVersion: 'policy-1' },
        createdAt: new Date().toISOString(),
      },
      {},
    );
    assert.ok(String(hookOut).includes('denied by Grantbound'));

    // CliModel passes system prompt via stdin (never --append-system-prompt in argv)
    let capturedArgs: string[] = [];
    let capturedStdin = '';
    const cli = new CliModel({
      provider: 'claude-cli',
      runner: async req => {
        capturedArgs = req.args;
        capturedStdin = req.stdin;
        return { stdout: 'ok', stderr: '', exitCode: 0 };
      },
    });
    await cli.complete([{ role: 'system', content: 'TOP_SECRET_SYSTEM' }, { role: 'user', content: 'hi' }], []);
    assert.equal(capturedArgs.includes('--append-system-prompt'), false);
    assert.ok(capturedStdin.includes('TOP_SECRET_SYSTEM'));

    // Evaluator respects allowBash updates & store persists confirmationKey
    const store = openGrantboundStore(ws);
    await store.ready;
    try {
      const k1 = store.getOrCreateConfirmationKey!();
      const k2 = store.getOrCreateConfirmationKey!();
      assert.equal(k1, k2);
      assert.ok(k1.length >= 32);

      const { grantbound: gbEval } = createHarnessCup(ws, { store });
      const evalModel: LanguageModel = { async complete() { return { text: 'PASS', toolCalls: [] }; } };
      const r1 = await runEvaluatorSubagent({ workspace: ws, grantbound: gbEval, model: evalModel, store, goal: 'check', allowBash: false });
      assert.equal(r1.passed, true);
      const r2 = await runEvaluatorSubagent({ workspace: ws, grantbound: gbEval, model: evalModel, store, goal: 'check', allowBash: true });
      assert.equal(r2.passed, true);
      assert.ok(r2.delegationIds.length > r1.delegationIds.length, 'allowBash=true must update evaluator allow-list');
    } finally {
      store.close();
    }

    // Strict OS sandbox fails closed if unavailable (or runs cleanly if bwrap/sandbox-exec present)
    try {
      const res = await runSandboxedCommand({ workspace: ws, command: 'echo ok', osSandbox: 'strict' });
      assert.notEqual(res.sandbox, 'none');
    } catch (err) {
      assert.match(String(err), /OS_SANDBOX_UNAVAILABLE/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(cfgDir, { recursive: true, force: true });
  }
});
