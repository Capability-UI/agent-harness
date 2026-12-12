#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { runCli, type ApprovalMode } from '@capability-ui/harness-engine';
import { HarnessSessionController, startHarnessServer } from '@capability-ui/harness-server';
import { runHarnessTui } from '@capability-ui/harness-tui';

const QUIET_FLAG = '--no-warnings=ExperimentalWarning';
const hasQuietFlag = process.execArgv.includes(QUIET_FLAG);

if (!hasQuietFlag) {
  const result = spawnSync(
    process.execPath,
    [...process.execArgv, QUIET_FLAG, ...process.argv.slice(1)],
    { stdio: 'inherit' },
  );
  process.exit(result.status ?? 1);
}

const args = process.argv.slice(2);
const verb = args[0];

function flagValue(flag: string, fallback: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1]! : fallback;
}

if (verb === 'serve') {
  const workspaceDir = flagValue('--workspace', flagValue('-C', process.cwd()));
  const port = Number(flagValue('--port', '4110'));
  const mode = flagValue('--mode', 'ask') as ApprovalMode;
  const controller = await HarnessSessionController.create({ workspaceDir, approvalMode: mode });
  const srv = await startHarnessServer(controller, { port });
  process.stdout.write(`CUP Agent Harness server listening on ${srv.url}\n  MCP: ${srv.url}/mcp\n  Workspace: ${controller.workspace.root}\n  Mode: ${controller.getMode()}\n`);
  process.on('SIGINT', async () => {
    await srv.close();
    controller.close();
    process.exit(0);
  });
} else if (verb === 'tui') {
  const workspaceDir = flagValue('--workspace', flagValue('-C', process.cwd()));
  const mode = flagValue('--mode', 'ask') as ApprovalMode;
  await runHarnessTui({ workspaceDir, approvalMode: mode });
  process.exit(0);
} else {
  const code = await runCli(args);
  process.exit(code);
}
