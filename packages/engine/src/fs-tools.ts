import { spawn } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { BASH_TIMEOUT_MS } from './constants.js';
import { capObservationSync } from './observations.js';
import { scrubEnv } from './sandbox.js';
import type { Workspace } from './workspace.js';

const SKIP_DIR = new Set(['.git', 'node_modules', 'dist', '.harness']);
const MAX_PATTERN_LENGTH = 256;

function matchGlob(relPath: string, pattern: string): boolean {
  const normalized = pattern.replace(/\\/g, '/');
  const value = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('**/')) {
    const rest = normalized.slice(3);
    // `**/*.md` matches root-level files as well as nested ones (globstar depth 0+).
    return matchGlob(value, rest) || globStar(value, normalized);
  }
  return globStar(value, normalized);
}

function globStar(value: string, pattern: string): boolean {
  const regex = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '::DOUBLE::')
      .replace(/\*/g, '[^/]*')
      .replace(/::DOUBLE::/g, '.*')}$`,
  );
  return regex.test(value);
}

export async function walkFiles(root: string, acc: string[] = [], dir = root): Promise<string[]> {
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (SKIP_DIR.has(name)) continue;
    const abs = join(dir, name);
    let info;
    try {
      info = await lstat(abs);
    } catch {
      continue;
    }
    // Skip symbolic links to prevent broken-link crashes, infinite cycles, and jail escapes
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await walkFiles(root, acc, abs);
    else if (info.isFile()) acc.push(abs);
  }
  return acc;
}

export async function globWorkspace(workspace: Workspace, pattern: string): Promise<string[]> {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new Error(`GLOB_PATTERN_TOO_LONG: max ${MAX_PATTERN_LENGTH} chars`);
  }
  const files = await walkFiles(workspace.root);
  const hits: string[] = [];
  for (const abs of files) {
    const rel = relative(workspace.root, abs).replace(/\\/g, '/');
    if (matchGlob(rel, pattern)) hits.push(rel);
  }
  return hits.slice(0, 200);
}

export async function grepWorkspace(workspace: Workspace, pattern: string, pathPrefix?: string): Promise<string[]> {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new Error(`GREP_PATTERN_TOO_LONG: max ${MAX_PATTERN_LENGTH} chars`);
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    throw new Error('INVALID_GREP_PATTERN');
  }
  const files = await walkFiles(workspace.root);
  const lines: string[] = [];
  const normalizedPrefix = pathPrefix?.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const abs of files) {
    const rel = relative(workspace.root, abs).replace(/\\/g, '/');
    if (normalizedPrefix && !rel.startsWith(normalizedPrefix)) continue;
    let text: string;
    try {
      text = await workspace.readText(rel);
    } catch {
      continue;
    }
    const fileLines = text.split('\n');
    for (let i = 0; i < fileLines.length; i++) {
      const line = fileLines[i];
      if (line !== undefined && regex.test(line)) {
        lines.push(`${rel}:${i + 1}:${line}`);
        if (lines.length >= 200) return lines;
      }
    }
  }
  return lines;
}

export interface BashResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  signal: NodeJS.Signals | null;
  timeoutMs: number;
  reason?: string;
}

export async function runBash(
  workspace: Workspace,
  command: string,
  timeoutMs = BASH_TIMEOUT_MS,
): Promise<BashResult> {
  if (!command.trim()) throw new Error('COMMAND_REQUIRED');
  return new Promise((resolvePromise, reject) => {
    const child = spawn('bash', ['--noprofile', '--norc', '-c', command], {
      cwd: workspace.root,
      env: scrubEnv(process.env),
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const result: BashResult = {
        stdout,
        stderr,
        exitCode: timedOut ? 124 : (code ?? 1),
        timedOut,
        signal: signal ?? null,
        timeoutMs,
      };
      if (timedOut) result.reason = 'BASH_TIMEOUT';
      else if (signal) result.reason = `SIGNAL_${signal}`;
      resolvePromise(result);
    });
  });
}

export async function formatBashObservation(workspace: Workspace, result: BashResult, label: string): Promise<string> {
  const timeoutLine = result.timedOut
    ? `timedOut=true reason=${result.reason ?? 'BASH_TIMEOUT'} timeoutMs=${result.timeoutMs}\n`
    : result.reason
      ? `reason=${result.reason}\n`
      : '';
  const raw = `${timeoutLine}exit ${result.exitCode}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
  return capObservationSync(raw, workspace, label);
}
