import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveModelConfig } from '../src/provider.js';
import {
  generateDaemonSpec,
  loadUserConfig,
  redactUserConfig,
  runDoctor,
  saveUserConfig,
} from '../src/user-config.js';

test('user config persists with 0600 permissions, redacts secrets, and feeds resolveModelConfig fallback', async () => {
  const cfgDir = join(tmpdir(), `gb-cfg-${randomUUID()}`);
  await mkdir(cfgDir, { recursive: true });
  const prevCfgDir = process.env.GRANTBOUND_CONFIG_DIR;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;

  try {
    process.env.GRANTBOUND_CONFIG_DIR = cfgDir;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    const { path } = await saveUserConfig({
      provider: 'anthropic',
      apiKey: 'sk-ant-test-1234567890',
      model: 'claude-sonnet-4-20250514',
      approvalMode: 'ask',
    });

    if (process.platform !== 'win32') {
      const info = await stat(path);
      assert.equal(info.mode & 0o777, 0o600);
    }

    const loaded = await loadUserConfig();
    assert.equal(loaded.provider, 'anthropic');
    assert.equal(redactUserConfig(loaded).apiKey, 'sk-a...7890');

    // Falls back to saved user config when env is unset
    const resolved = resolveModelConfig();
    assert.equal(resolved?.provider, 'anthropic');
    assert.equal(resolved?.apiKey, 'sk-ant-test-1234567890');

    // Env overrides saved config
    process.env.OPENAI_API_KEY = 'sk-env-override';
    const envResolved = resolveModelConfig();
    assert.equal(envResolved?.apiKey, 'sk-env-override');

    const report = await runDoctor();
    assert.equal(report.ok, true);
    assert.equal(report.nodeOk, true);
    assert.equal(report.sqliteOk, true);
    assert.equal(report.providerConfigured, true);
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

test('generateDaemonSpec produces valid launchd plist on macOS and systemd unit on Linux', () => {
  const mac = generateDaemonSpec({
    platform: 'darwin',
    binPath: '/usr/local/bin/grantbound',
    workspaceDir: '/Users/dev/project',
    port: 4110,
    mode: 'ask',
    homeDir: '/Users/dev',
  });
  assert.match(mac.unitPath, /LaunchAgents\/dev\.grantbound\.studio\.plist$/);
  assert.match(mac.content, /<string>serve<\/string>/);
  assert.match(mac.content, /<string>4110<\/string>/);

  const linux = generateDaemonSpec({
    platform: 'linux',
    binPath: '/home/dev/.local/bin/grantbound',
    workspaceDir: '/home/dev/project',
    port: 4115,
    mode: 'allowlist',
    homeDir: '/home/dev',
  });
  assert.match(linux.unitPath, /systemd\/user\/grantbound-studio\.service$/);
  assert.match(linux.content, /ExecStart=.*serve --workspace \/home\/dev\/project --port 4115 --mode allowlist/);
});
