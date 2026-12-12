import { spawn, spawnSync } from 'node:child_process';
import type { ProgressChunk } from '@capability-ui/core';
import { BASH_TIMEOUT_MS } from './constants.js';
import type { Workspace } from './workspace.js';

const SECRET_ENV_PATTERNS = [
  /API_KEY$/i,
  /TOKEN$/i,
  /SECRET$/i,
  /PASSWORD$/i,
  /PRIVATE_KEY$/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^OPENROUTER_/i,
  /^GEMINI_/i,
  /^GOOGLE_API/i,
  /^CLOUDFLARE_/i,
  /^AWS_/i,
  /^GITHUB_/i,
  /^GH_TOKEN$/i,
  /^NPM_TOKEN$/i,
];

/** Return a scrubbed copy of process.env with credentials/secrets removed. */
export function scrubEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SECRET_ENV_PATTERNS.some(pattern => pattern.test(key))) continue;
    clean[key] = value;
  }
  clean.TERM = 'dumb';
  return clean;
}

export type OsSandboxKind = 'bwrap' | 'sandbox-exec' | 'none';

let cachedSandbox: OsSandboxKind | undefined;

export function detectOsSandbox(): OsSandboxKind {
  if (cachedSandbox !== undefined) return cachedSandbox;
  if (process.platform === 'linux') {
    const res = spawnSync('bwrap', ['--ro-bind', '/', '/', '--', 'true'], { stdio: 'ignore' });
    if (res.status === 0) {
      cachedSandbox = 'bwrap';
      return cachedSandbox;
    }
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('which', ['sandbox-exec'], { stdio: 'ignore' });
    if (res.status === 0) {
      cachedSandbox = 'sandbox-exec';
      return cachedSandbox;
    }
  }
  cachedSandbox = 'none';
  return cachedSandbox;
}

export interface SandboxedCommandOptions {
  workspace: Workspace;
  command: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (chunk: ProgressChunk) => void;
  osSandbox?: 'auto' | 'off';
  allowNetwork?: boolean;
}

export interface SandboxedCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  signal: NodeJS.Signals | null;
  timeoutMs: number;
  sandbox: OsSandboxKind;
  reason?: string;
}

export async function runSandboxedCommand(options: SandboxedCommandOptions): Promise<SandboxedCommandResult> {
  const { workspace, command, timeoutMs = BASH_TIMEOUT_MS, signal, onProgress, osSandbox = 'off', allowNetwork = false } = options;
  if (!command.trim()) throw new Error('COMMAND_REQUIRED');

  const env = scrubEnv(process.env);
  const sandbox: OsSandboxKind = osSandbox === 'auto' ? detectOsSandbox() : 'none';

  let bin = 'bash';
  let args = ['-lc', command];

  if (sandbox === 'bwrap') {
    bin = 'bwrap';
    args = [
      '--ro-bind', '/', '/',
      '--bind', workspace.root, workspace.root,
      '--dev', '/dev',
      '--proc', '/proc',
      '--tmpfs', '/tmp',
      '--chdir', workspace.root,
      ...(allowNetwork ? [] : ['--unshare-net']),
      '--',
      'bash', '-lc', command,
    ];
  } else if (sandbox === 'sandbox-exec') {
    const profile = allowNetwork
      ? `(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath "${workspace.root}") (subpath "/tmp") (subpath "/private/tmp"))`
      : `(version 1)(allow default)(deny network*)(deny file-write* (subpath "/"))(allow file-write* (subpath "${workspace.root}") (subpath "/tmp") (subpath "/private/tmp"))`;
    bin = 'sandbox-exec';
    args = ['-p', profile, 'bash', '-lc', command];
  }

  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) {
      resolvePromise({
        stdout: '',
        stderr: 'Aborted before start',
        exitCode: 130,
        timedOut: false,
        aborted: true,
        signal: 'SIGTERM',
        timeoutMs,
        sandbox,
        reason: 'ABORTED',
      });
      return;
    }

    const child = spawn(bin, args, { cwd: workspace.root, env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 500).unref();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      const text = String(chunk);
      stdout += text;
      onProgress?.({ stream: 'stdout', text });
    });
    child.stderr.on('data', chunk => {
      const text = String(chunk);
      stderr += text;
      onProgress?.({ stream: 'stderr', text });
    });
    child.on('error', error => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const result: SandboxedCommandResult = {
        stdout,
        stderr,
        exitCode: aborted ? 130 : timedOut ? 124 : (code ?? 1),
        timedOut,
        aborted,
        signal: exitSignal ?? null,
        timeoutMs,
        sandbox,
      };
      if (aborted) result.reason = 'ABORTED';
      else if (timedOut) result.reason = 'BASH_TIMEOUT';
      else if (exitSignal) result.reason = `SIGNAL_${exitSignal}`;
      resolvePromise(result);
    });
  });
}
