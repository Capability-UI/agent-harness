import type { LifecycleHooks } from './loop.js';
import { runSandboxedCommand } from './sandbox.js';
import type { Workspace } from './workspace.js';

export interface DefaultHooksOptions {
  workspace: Workspace;
  /** Optional shell command run after workspace.write / workspace.edit (e.g. "npm run check"). */
  postEditCommand?: string;
  /** Optional verification command run before allowing model_halt (e.g. "npm test"). */
  verifyOnStopCommand?: string;
  /** Blocked bash command patterns (deterministic pre-tool guardrail). */
  blockedBashPatterns?: RegExp[];
  /** Optional secret redactor applied to hook command output. */
  redact?: (text: string) => string;
  /** OS sandbox policy for hook commands (defaults to 'auto'). */
  osSandbox?: 'auto' | 'off';
}

export function createDefaultHooks(options: DefaultHooksOptions): LifecycleHooks {
  const blocked = options.blockedBashPatterns ?? [
    /\brm\s+-rf\s+\/(?:\s|$)/,
    /:\(\)\{\s*:\|:&\s*\};:/,
  ];
  const osSandbox = options.osSandbox ?? 'auto';

  return {
    async preTool(call, input) {
      if (call.name === 'workspace.bash' && input && typeof input === 'object') {
        const cmd = String((input as Record<string, unknown>).command ?? '');
        for (const pat of blocked) {
          if (pat.test(cmd)) {
            return { allow: false, reason: `Matched blocked command pattern: ${pat.source}` };
          }
        }
      }
      return { allow: true };
    },

    async postTool(call, receipt) {
      if (!options.postEditCommand) return;
      if (receipt.status !== 'succeeded') return;
      if (call.name !== 'workspace.write' && call.name !== 'workspace.edit') return;
      const res = await runSandboxedCommand({
        workspace: options.workspace,
        command: options.postEditCommand,
        redact: options.redact,
        osSandbox,
        timeoutMs: 30_000,
      });
      if (res.exitCode !== 0) {
        return `Post-edit check (${options.postEditCommand}) failed (exit ${res.exitCode}):\n${(res.stderr || res.stdout).slice(0, 2000)}`;
      }
      return `Post-edit check (${options.postEditCommand}) passed.`;
    },

    async onStop() {
      if (!options.verifyOnStopCommand) return { allowStop: true };
      const res = await runSandboxedCommand({
        workspace: options.workspace,
        command: options.verifyOnStopCommand,
        redact: options.redact,
        osSandbox,
        timeoutMs: 60_000,
      });
      if (res.exitCode !== 0) {
        return {
          allowStop: false,
          feedback: `Stop-hook verification (${options.verifyOnStopCommand}) failed (exit ${res.exitCode}). Fix these failures before finishing:\n${(res.stderr || res.stdout).slice(0, 3000)}`,
        };
      }
      return { allowStop: true };
    },
  };
}
