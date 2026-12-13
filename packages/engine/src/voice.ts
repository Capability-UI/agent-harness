import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { SecretManager } from './secrets.js';

export type VoiceEngineKind = 'local-http' | 'local-cli' | 'custom-cmd' | 'browser';

export interface VoiceConfig {
  engine?: VoiceEngineKind;
  preset?: string;
  endpoint?: string;
  model?: string;
  binaryPath?: string;
  modelPath?: string;
  commandTemplate?: string;
  language?: string;
  apiKeySecret?: string;
  autoSend?: boolean;
}

export interface DetectedVoiceBinary {
  binary: string;
  label: string;
  available: boolean;
  path?: string;
  version?: string;
}

export interface TranscribeResult {
  text: string;
  engine: VoiceEngineKind;
  model?: string;
  durationMs: number;
}

export interface TranscribeOptions {
  mimeType?: string;
  secrets?: SecretManager;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  execFileFn?: (binary: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string }>;
}

export function voiceDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.GRANTBOUND_CONFIG_DIR
    || (env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, 'grantbound') : join(homedir(), '.config', 'grantbound'));
  return join(base, 'voice');
}

export function voiceModelsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(voiceDataDir(env), 'models');
}

export function voiceVenvDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(voiceDataDir(env), 'venv');
}

export function voiceVenvBinDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return join(voiceVenvDir(env), platform === 'win32' ? 'Scripts' : 'bin');
}

/**
 * Resolve a CLI binary across Grantbound's managed voice venv, standard macOS/Linux
 * Homebrew/local bin directories (which Electron apps launched from Finder miss in PATH),
 * and the current process PATH.
 */
export function resolveVoiceBinary(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const trimmed = binary.trim();
  if (!trimmed) return null;
  if (isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return existsSync(trimmed) ? trimmed : null;
  }

  const exts = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const searchDirs: string[] = [
    voiceVenvBinDir(env, platform),
    join(homedir(), '.local', 'bin'),
  ];
  if (platform === 'darwin') {
    searchDirs.push('/opt/homebrew/bin', '/usr/local/bin');
  } else if (platform !== 'win32') {
    searchDirs.push('/usr/local/bin', '/usr/bin');
  }
  const pathSep = platform === 'win32' ? ';' : ':';
  for (const dir of (env.PATH ?? '').split(pathSep)) {
    if (dir && !searchDirs.includes(dir)) searchDirs.push(dir);
  }

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${trimmed}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const KNOWN_VOICE_BINARIES: Array<{ binary: string; label: string }> = [
  { binary: 'parakeet-mlx', label: 'Parakeet MLX (Apple Silicon)' },
  { binary: 'whisper-cli', label: 'whisper.cpp CLI' },
  { binary: 'mlx_whisper', label: 'MLX Whisper' },
  { binary: 'whisper', label: 'OpenAI Whisper CLI' },
];

/** Probe managed venv, Homebrew/local paths, and PATH for locally installed speech-to-text CLIs. */
export function detectLocalVoiceBinaries(env: NodeJS.ProcessEnv = process.env): DetectedVoiceBinary[] {
  return KNOWN_VOICE_BINARIES.map(item => {
    const resolved = resolveVoiceBinary(item.binary, env);
    if (resolved) {
      return { binary: item.binary, label: item.label, available: true, path: resolved };
    }
    try {
      const res = spawnSync(item.binary, ['--help'], {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!res.error) {
        return { binary: item.binary, label: item.label, available: true };
      }
    } catch {
      // not installed
    }
    return { binary: item.binary, label: item.label, available: false };
  });
}

/** Parse a command template into argv tokens without invoking a shell (supports single & double quotes). */
export function tokenizeCommandTemplate(template: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function defaultExecFile(binary: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          reject(new Error(`VOICE_CLI_NOT_FOUND: "${binary}" was not found on PATH. Install it or configure a local HTTP endpoint in Settings → Voice & Dictation.`));
          return;
        }
        const detail = (stderr || stdout || err.message).trim().slice(0, 400);
        reject(new Error(`VOICE_CLI_FAILED: ${detail}`));
        return;
      }
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

function extensionForMime(mimeType?: string): string {
  const m = (mimeType ?? '').toLowerCase();
  if (m.includes('wav')) return '.wav';
  if (m.includes('webm')) return '.webm';
  if (m.includes('ogg')) return '.ogg';
  if (m.includes('mp4') || m.includes('m4a')) return '.m4a';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  return '.wav';
}

function cleanTranscriptText(raw: string): string {
  return raw
    .replace(/\[\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\]\s*/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

/**
 * Transcribe recorded microphone audio using a local HTTP transcription server
 * (Parakeet, Cohere, Whisper.cpp, Faster-Whisper / Speaches, MLX-Audio) or a
 * local CLI binary (`parakeet-mlx`, `whisper-cli`, `mlx_whisper`, `whisper`, or custom command).
 */
export async function transcribeAudio(
  audio: Buffer,
  config: VoiceConfig,
  options: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (!audio || audio.length === 0) {
    throw new Error('EMPTY_AUDIO: No audio bytes received');
  }
  const start = Date.now();
  const engine: VoiceEngineKind = config.engine ?? 'local-http';
  const timeoutMs = options.timeoutMs ?? 60_000;
  const ext = extensionForMime(options.mimeType);

  if (engine === 'browser') {
    throw new Error('BROWSER_VOICE_MODE: Browser speech recognition runs client-side; choose a local HTTP server or local CLI to transcribe on the backend.');
  }

  if (engine === 'local-http') {
    const endpoint = config.endpoint?.trim() || 'http://127.0.0.1:8000/v1/audio/transcriptions';
    const model = config.model?.trim() || 'nvidia/parakeet-tdt-0.6b-v2';
    const form = new FormData();
    const blob = new Blob([new Uint8Array(audio)], { type: options.mimeType || 'audio/wav' });
    form.append('file', blob, `recording${ext}`);
    form.append('model', model);
    form.append('response_format', 'json');
    if (config.language && config.language !== 'auto') {
      form.append('language', config.language);
    }

    const headers: Record<string, string> = {};
    if (config.apiKeySecret && options.secrets) {
      const secretVal = options.secrets.getSecretForTarget(config.apiKeySecret, 'voice:transcribe');
      if (secretVal) headers.Authorization = `Bearer ${secretVal}`;
    }

    const fetchImpl = options.fetchFn ?? fetch;
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`VOICE_HTTP_${res.status}: ${detail.slice(0, 400) || endpoint}`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    let text = '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as { text?: string; transcript?: string; result?: string };
      text = String(json.text ?? json.transcript ?? json.result ?? '');
    } else {
      const raw = await res.text();
      try {
        const json = JSON.parse(raw) as { text?: string; transcript?: string };
        text = String(json.text ?? json.transcript ?? raw);
      } catch {
        text = raw;
      }
    }
    return {
      text: cleanTranscriptText(text),
      engine,
      model,
      durationMs: Date.now() - start,
    };
  }

  // Write audio to a private temporary directory for local CLI / custom command transcription
  const tmpDir = await mkdtemp(join(tmpdir(), 'gb-voice-'));
  const wavPath = join(tmpDir, `input${ext}`);
  const execImpl = options.execFileFn ?? defaultExecFile;

  try {
    await writeFile(wavPath, audio, { mode: 0o600 });

    let binary = '';
    let args: string[] = [];

    if (engine === 'custom-cmd') {
      const template = config.commandTemplate?.trim();
      if (!template) {
        throw new Error('VOICE_CMD_MISSING: Configure a command template with {file} in Settings → Voice & Dictation.');
      }
      const tokens = tokenizeCommandTemplate(template).map(tok =>
        tok.replace(/\{file\}/g, wavPath).replace(/\{dir\}/g, tmpDir),
      );
      if (tokens.length === 0) {
        throw new Error('VOICE_CMD_EMPTY: Command template is empty.');
      }
      binary = tokens[0]!;
      args = tokens.slice(1);
      if (!template.includes('{file}')) {
        args.push(wavPath);
      }
    } else {
      // local-cli
      binary = config.binaryPath?.trim() || 'whisper-cli';
      const base = binary.split(/[\\/]/).pop()?.toLowerCase() ?? binary.toLowerCase();
      if (base.includes('parakeet')) {
        args = [wavPath, '--output-format', 'txt', '--output-dir', tmpDir];
        if (config.model?.trim()) args.push('--model', config.model.trim());
      } else if (base.includes('mlx_whisper')) {
        args = [wavPath, '--output-format', 'txt', '--output-dir', tmpDir];
        if (config.model?.trim()) args.push('--model', config.model.trim());
        if (config.language && config.language !== 'auto') args.push('--language', config.language);
      } else if (base === 'whisper') {
        args = [wavPath, '--output_format', 'txt', '--output_dir', tmpDir];
        if (config.model?.trim()) args.push('--model', config.model.trim());
        if (config.language && config.language !== 'auto') args.push('--language', config.language);
      } else {
        // whisper.cpp (`whisper-cli` / `whisper-cpp`)
        args = ['-f', wavPath, '-nt'];
        if (config.modelPath?.trim()) args.push('-m', config.modelPath.trim());
        if (config.language && config.language !== 'auto') args.push('-l', config.language);
      }
    }

    const execBinary = options.execFileFn ? binary : (resolveVoiceBinary(binary) ?? binary);
    const { stdout } = await execImpl(execBinary, args, timeoutMs);
    let transcript = cleanTranscriptText(stdout);

    // Many CLIs (parakeet-mlx, mlx_whisper, whisper) write a `.txt` sidecar in tmpDir
    if (!transcript) {
      const files = await readdir(tmpDir).catch(() => []);
      const txtFile = files.find(f => f.endsWith('.txt'));
      if (txtFile) {
        const content = await readFile(join(tmpDir, txtFile), 'utf8').catch(() => '');
        transcript = cleanTranscriptText(content);
      }
    }

    return {
      text: transcript,
      engine,
      model: config.model?.trim() || binary,
      durationMs: Date.now() - start,
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
