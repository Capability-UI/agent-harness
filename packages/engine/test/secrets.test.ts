import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { test } from 'node:test';
import { createHarnessCup } from '../src/host.js';
import { ensureHarnessLayout, loadHarnessState } from '../src/harness-state.js';
import { runAgentLoop } from '../src/loop.js';
import { resolveModelConfig, type LanguageModel } from '../src/provider.js';
import { SecretManager, secretVaultPath } from '../src/secrets.js';
import { SessionLog } from '../src/session.js';
import { runDoctor } from '../src/user-config.js';
import { Workspace } from '../src/workspace.js';

test('SecretManager encrypts at rest outside workspace with 0600 perms and enforces per-target allow-lists', async () => {
  const cfgDir = join(tmpdir(), `gb-sec-cfg-${randomUUID()}`);
  const wsDir = join(tmpdir(), `gb-sec-ws-${randomUUID()}`);
  await mkdir(cfgDir, { recursive: true });
  await mkdir(wsDir, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, GRANTBOUND_CONFIG_DIR: cfgDir };

  try {
    const sm = new SecretManager(wsDir, env);
    const secretVal = 'ghp_superSecretTokenValue987654321';
    const meta = await sm.setSecret('GITHUB_TOKEN', secretVal, {
      scope: 'workspace',
      allow: ['mcp:github'],
    });
    assert.equal(meta.name, 'GITHUB_TOKEN');
    assert.equal(meta.scope, 'workspace');
    assert.deepEqual(meta.allow, ['mcp:github']);
    assert.ok(!JSON.stringify(meta).includes(secretVal));

    // Stored strictly outside the workspace directory
    const vaultPath = secretVaultPath('workspace', wsDir, env);
    const relToWs = relative(wsDir, vaultPath);
    assert.ok(isAbsolute(relToWs) || relToWs.startsWith('..'), 'vault must never live inside git workspace');

    // File permissions are 0600 (on POSIX) and plaintext does not appear on disk
    if (process.platform !== 'win32') {
      const vaultStat = await stat(vaultPath);
      assert.equal(vaultStat.mode & 0o777, 0o600);
      const keyStat = await stat(join(cfgDir, 'master.key'));
      assert.equal(keyStat.mode & 0o777, 0o600);
    }
    const rawVault = await readFile(vaultPath, 'utf8');
    assert.ok(!rawVault.includes(secretVal), 'plaintext secret must never be written to disk');

    // listSecrets returns metadata only
    const listed = sm.listSecrets();
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes(secretVal));

    // Per-target authorization & interpolation
    assert.equal(sm.getSecretForTarget('GITHUB_TOKEN', 'mcp:github'), secretVal);
    assert.equal(sm.getSecretForTarget('GITHUB_TOKEN', 'workspace.bash'), undefined);
    assert.equal(sm.interpolate('Bearer ${secret:GITHUB_TOKEN}', 'mcp:github'), `Bearer ${secretVal}`);
    assert.throws(
      () => sm.interpolate('Bearer ${secret:GITHUB_TOKEN}', 'mcp:evil'),
      /SECRET_NOT_AUTHORIZED/,
    );

    // Invalid names rejected
    await assert.rejects(() => sm.setSecret('bad-name', 'abc'), /INVALID_NAME/);
    await assert.rejects(() => sm.setSecret('123_BAD', 'abc'), /INVALID_NAME/);

    // Plain vars: workspace overrides global and interpolates cleanly
    await sm.setVar('API_ENV', 'global-dev', 'global');
    await sm.setVar('API_ENV', 'ws-staging', 'workspace');
    assert.equal(sm.resolveVars().API_ENV, 'ws-staging');
    assert.equal(sm.interpolate('https://${var:API_ENV}.example.com', 'mcp:github'), 'https://ws-staging.example.com');

    // Dotenv parser handles comments, export prefix, and quotes
    const parsed = SecretManager.parseDotenv(`
      # comment
      export FOO_KEY="bar_val"
      PLAIN_KEY='single_quoted'
      BARE_KEY=hello123
      bad-key=ignored
    `);
    assert.deepEqual(parsed, [
      { name: 'FOO_KEY', value: 'bar_val' },
      { name: 'PLAIN_KEY', value: 'single_quoted' },
      { name: 'BARE_KEY', value: 'hello123' },
    ]);
  } finally {
    await rm(cfgDir, { recursive: true, force: true });
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('workspace.bash injects only allowed secrets and auto-redacts leaked secret values from stdout and loop observations', async () => {
  const cfgDir = join(tmpdir(), `gb-sec-bash-cfg-${randomUUID()}`);
  const wsDir = join(tmpdir(), `gb-sec-bash-ws-${randomUUID()}`);
  await mkdir(cfgDir, { recursive: true });
  await mkdir(wsDir, { recursive: true });
  const prevCfgDir = process.env.GRANTBOUND_CONFIG_DIR;
  process.env.GRANTBOUND_CONFIG_DIR = cfgDir;

  try {
    const workspace = new Workspace(wsDir);
    await ensureHarnessLayout(workspace);
    const secrets = new SecretManager(wsDir);

    const bashSecret = 'sk_live_bash_allowed_secret_99999';
    const mcpOnlySecret = 'ghp_mcp_only_never_in_bash_88888';
    await secrets.setSecret('DEPLOY_KEY', bashSecret, { scope: 'workspace', allow: ['workspace.bash'] });
    await secrets.setSecret('GITHUB_TOKEN', mcpOnlySecret, { scope: 'workspace', allow: ['mcp:github'] });
    await secrets.setVar('BUILD_TARGET', 'canary', 'workspace');

    const { grantbound, coder, runtime } = createHarnessCup(workspace, {
      approvalMode: 'autonomous',
      secrets,
    });

    // Registered as restricted Grantbound resources
    const secretRes = grantbound.getResource('secret:DEPLOY_KEY');
    assert.equal(secretRes?.sensitivity, 'restricted');

    // 1. Allowed secret IS present (checked by length), plain var IS present, MCP-only secret is ABSENT
    const check = await grantbound.executeWithResult({
      subject: coder,
      capability: 'workspace.bash',
      input: {
        command: `node -e 'console.log(JSON.stringify({ deployLen: (process.env.DEPLOY_KEY || "").length, ghPresent: Boolean(process.env.GITHUB_TOKEN), target: process.env.BUILD_TARGET }))'`,
      },
      purpose: 'coding',
      context: { purpose: 'coding', channel: 'cli', workspace: wsDir },
    });
    assert.equal(check.receipt.status, 'succeeded');
    const out1 = check.result as { stdout: string };
    const parsed = JSON.parse(out1.stdout.trim()) as { deployLen: number; ghPresent: boolean; target: string };
    assert.equal(parsed.deployLen, bashSecret.length);
    assert.equal(parsed.ghPresent, false);
    assert.equal(parsed.target, 'canary');

    // 2. Attempting to echo $DEPLOY_KEY is automatically scrubbed from stdout and from runAgentLoop observations
    let turn = 0;
    const seenToolMessages: string[] = [];
    const mockModel: LanguageModel = {
      async complete(messages) {
        for (const m of messages) {
          if (m.role === 'tool') seenToolMessages.push(m.content);
        }
        turn++;
        if (turn === 1) {
          return {
            text: '',
            toolCalls: [{
              id: 'call_leak',
              name: 'workspace.bash',
              arguments: JSON.stringify({ command: 'echo "leak=$DEPLOY_KEY"' }),
            }],
          };
        }
        return { text: 'done', toolCalls: [] };
      },
    };

    const state = await loadHarnessState(workspace);
    const session = new SessionLog(workspace, randomUUID());
    await runAgentLoop({
      grantbound,
      coder,
      workspace,
      state,
      model: mockModel,
      goal: 'check env',
      maxTurns: 4,
      session,
      secrets: runtime.secrets,
    });

    assert.equal(seenToolMessages.length, 1);
    assert.ok(!seenToolMessages[0]!.includes(bashSecret), 'raw secret must never reach the LLM');
    assert.ok(seenToolMessages[0]!.includes('[REDACTED:SECRET:DEPLOY_KEY]'), 'redaction marker expected');
  } finally {
    if (prevCfgDir === undefined) delete process.env.GRANTBOUND_CONFIG_DIR;
    else process.env.GRANTBOUND_CONFIG_DIR = prevCfgDir;
    await rm(cfgDir, { recursive: true, force: true });
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('resolveModelConfig and runDoctor recognize LLM keys stored in encrypted vault', async () => {
  const cfgDir = join(tmpdir(), `gb-sec-llm-${randomUUID()}`);
  await mkdir(cfgDir, { recursive: true });
  const prevCfgDir = process.env.GRANTBOUND_CONFIG_DIR;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;

  try {
    process.env.GRANTBOUND_CONFIG_DIR = cfgDir;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    const sm = new SecretManager();
    await sm.setSecret('OPENAI_API_KEY', 'sk-vault-test-key-000111', { scope: 'global', allow: [] });

    const resolved = resolveModelConfig();
    assert.equal(resolved?.apiKey, 'sk-vault-test-key-000111');

    const report = await runDoctor();
    assert.equal(report.providerConfigured, true);
    assert.equal(report.providerSource, 'vault');
    assert.equal(report.secretsCount, 1);
  } finally {
    if (prevCfgDir === undefined) delete process.env.GRANTBOUND_CONFIG_DIR;
    else process.env.GRANTBOUND_CONFIG_DIR = prevCfgDir;
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    await rm(cfgDir, { recursive: true, force: true });
  }
});
