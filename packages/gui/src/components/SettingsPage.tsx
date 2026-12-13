import React, { useEffect, useRef, useState } from 'react';
import { apiFetch, formatCapabilityLabel, formatRelativeTime } from '../api';
import { startWavRecording, type ActiveRecording } from '../audio';
import type { AuthorizedViewDto } from '../grantbound-renderer';
import {
  APPROVAL_MODES,
  type AllowlistRuleDto,
  type ApprovalMode,
  type DelegationDto,
  type PolicyDto,
  type ProviderKind,
  type ReceiptDto,
  type ResourceDto,
  type SecretMetaDto,
  type SettingsTab,
  type StudioSettingsDto,
  type VarDto,
  type VoiceConfigDto,
  type VoiceEngineKind,
} from '../types';
import { AllowlistEditor } from './AllowlistEditor';
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  KeyIcon,
  MicIcon,
  MoonIcon,
  SettingsIcon,
  ShieldIcon,
  SunIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from './Icons';

export interface SettingsUpdatePatch {
  provider?: ProviderKind;
  model?: string;
  baseUrl?: string;
  cliPath?: string;
  apiKey?: string;
  approvalMode?: ApprovalMode;
  osSandbox?: 'auto' | 'off';
  theme?: 'dark' | 'light';
  voice?: VoiceConfigDto;
}

interface SettingsPageProps {
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  theme: 'dark' | 'light';
  onChangeTheme: (theme: 'dark' | 'light') => void;
  settings: StudioSettingsDto | null;
  activeSessionId: string | null;
  coderView: AuthorizedViewDto | null;
  allowlistRules: AllowlistRuleDto[];
  policies: PolicyDto[];
  delegations: DelegationDto[];
  resources: ResourceDto[];
  receipts: ReceiptDto[];
  secrets: SecretMetaDto[];
  vars: VarDto[];
  onUpdateSettings: (patch: SettingsUpdatePatch) => Promise<void>;
  onCreateAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onCreateRule'];
  onUpdateAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onUpdateRule'];
  onDeleteAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onDeleteRule'];
  onSaveSecret: (payload: { name: string; value: string; scope: 'workspace' | 'global'; allow: string[] }) => Promise<void>;
  onDeleteSecret: (name: string, scope: 'workspace' | 'global') => Promise<void>;
  onSaveVar: (payload: { name: string; value: string; scope: 'workspace' | 'global' }) => Promise<void>;
  onDeleteVar: (name: string, scope: 'workspace' | 'global') => Promise<void>;
  onReverseReceipt: (id: string) => Promise<void>;
  onRemovePolicy: (id: string) => Promise<void>;
  onRevokeDelegation: (id: string) => Promise<void>;
}

const MODEL_PRESETS: Record<ProviderKind, string[]> = {
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-3-5'],
  openai: ['gpt-4.1', 'gpt-4.1-mini', 'o3', 'o4-mini'],
  'claude-cli': ['sonnet', 'opus', 'haiku'],
  'codex-cli': ['gpt-5-codex', 'o3', 'o4-mini'],
};

interface VoicePreset {
  id: string;
  label: string;
  badge: string;
  description: string;
  config: VoiceConfigDto;
}

const VOICE_PRESETS: VoicePreset[] = [
  {
    id: 'parakeet-http',
    label: 'NVIDIA Parakeet (Local HTTP)',
    badge: 'Parakeet',
    description: 'Speaches, mlx-audio, or NVIDIA NIM OpenAI-compatible local server.',
    config: {
      engine: 'local-http',
      preset: 'parakeet-http',
      endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'nvidia/parakeet-tdt-0.6b-v2',
    },
  },
  {
    id: 'cohere-http',
    label: 'Cohere Transcribe (Local HTTP)',
    badge: 'Cohere',
    description: 'Local Cohere ASR / OpenAI-compatible transcription server.',
    config: {
      engine: 'local-http',
      preset: 'cohere-http',
      endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'cohere-transcribe',
    },
  },
  {
    id: 'whisper-http',
    label: 'Whisper.cpp / Faster-Whisper Server',
    badge: 'Whisper',
    description: 'Local whisper-server (/inference) or faster-whisper-server.',
    config: {
      engine: 'local-http',
      preset: 'whisper-http',
      endpoint: 'http://127.0.0.1:8080/inference',
      model: 'whisper-1',
    },
  },
  {
    id: 'parakeet-mlx',
    label: 'Parakeet MLX (Local CLI)',
    badge: 'Apple Silicon',
    description: 'Runs `parakeet-mlx` directly on-device with no server process.',
    config: {
      engine: 'local-cli',
      preset: 'parakeet-mlx',
      binaryPath: 'parakeet-mlx',
      model: 'mlx-community/parakeet-tdt-0.6b-v2',
    },
  },
  {
    id: 'whisper-cli',
    label: 'Whisper CLI (whisper.cpp / mlx_whisper)',
    badge: 'Local CLI',
    description: 'Runs `whisper-cli` or `mlx_whisper` directly on recorded 16 kHz WAV.',
    config: {
      engine: 'local-cli',
      preset: 'whisper-cli',
      binaryPath: 'whisper-cli',
      modelPath: '',
    },
  },
  {
    id: 'browser',
    label: 'Browser Speech Recognition',
    badge: 'Zero setup',
    description: 'Uses built-in browser dictation without running a local speech server.',
    config: {
      engine: 'browser',
      preset: 'browser',
    },
  },
];

export function SettingsPage({
  activeTab,
  onSelectTab,
  theme,
  onChangeTheme,
  settings,
  activeSessionId,
  coderView,
  allowlistRules,
  policies,
  delegations,
  resources,
  receipts,
  secrets,
  vars,
  onUpdateSettings,
  onCreateAllowlistRule,
  onUpdateAllowlistRule,
  onDeleteAllowlistRule,
  onSaveSecret,
  onDeleteSecret,
  onSaveVar,
  onDeleteVar,
  onReverseReceipt,
  onRemovePolicy,
  onRevokeDelegation,
}: SettingsPageProps) {
  // General & Models form state
  const [provider, setProvider] = useState<ProviderKind>('anthropic');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [cliPath, setCliPath] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [defaultMode, setDefaultMode] = useState<ApprovalMode>('ask');
  const [osSandbox, setOsSandbox] = useState<'auto' | 'off'>('off');
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Voice & Dictation form state
  const [voiceEngine, setVoiceEngine] = useState<VoiceEngineKind>('local-http');
  const [voicePreset, setVoicePreset] = useState('parakeet-http');
  const [voiceEndpoint, setVoiceEndpoint] = useState('http://127.0.0.1:8000/v1/audio/transcriptions');
  const [voiceModel, setVoiceModel] = useState('nvidia/parakeet-tdt-0.6b-v2');
  const [voiceBinary, setVoiceBinary] = useState('parakeet-mlx');
  const [voiceModelPath, setVoiceModelPath] = useState('');
  const [voiceCommand, setVoiceCommand] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState('auto');
  const [voiceApiKeySecret, setVoiceApiKeySecret] = useState('');
  const [voiceAutoSend, setVoiceAutoSend] = useState(false);
  const [voiceTestState, setVoiceTestState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [voiceTestResult, setVoiceTestResult] = useState<string | null>(null);
  const testRecorderRef = useRef<ActiveRecording | null>(null);

  // Collapsible AuthorizedView inside Permissions tab
  const [showCapabilities, setShowCapabilities] = useState(false);

  // Secrets & Vars form state
  const [secName, setSecName] = useState('');
  const [secValue, setSecValue] = useState('');
  const [secScope, setSecScope] = useState<'workspace' | 'global'>('workspace');
  const [secAllow, setSecAllow] = useState('workspace.bash');
  const [varName, setVarName] = useState('');
  const [varValue, setVarValue] = useState('');
  const [varScope, setVarScope] = useState<'workspace' | 'global'>('workspace');

  // Receipt filter
  const [receiptQuery, setReceiptQuery] = useState('');

  useEffect(() => {
    if (!settings) return;
    setProvider(settings.config.provider ?? 'anthropic');
    setModel(settings.config.model ?? '');
    setBaseUrl(settings.config.baseUrl ?? '');
    setCliPath(settings.config.cliPath ?? '');
    setDefaultMode(settings.defaultMode ?? settings.config.approvalMode ?? 'ask');
    setOsSandbox(settings.config.osSandbox ?? 'off');

    const v = settings.config.voice;
    if (v) {
      setVoiceEngine(v.engine ?? 'local-http');
      setVoicePreset(v.preset ?? '');
      if (v.endpoint !== undefined) setVoiceEndpoint(v.endpoint);
      if (v.model !== undefined) setVoiceModel(v.model);
      if (v.binaryPath !== undefined) setVoiceBinary(v.binaryPath);
      if (v.modelPath !== undefined) setVoiceModelPath(v.modelPath);
      if (v.commandTemplate !== undefined) setVoiceCommand(v.commandTemplate);
      setVoiceLanguage(v.language ?? 'auto');
      setVoiceApiKeySecret(v.apiKeySecret ?? '');
      setVoiceAutoSend(Boolean(v.autoSend));
    }
  }, [settings]);

  useEffect(() => {
    return () => {
      testRecorderRef.current?.cancel();
    };
  }, []);

  const flash = (msg: string) => {
    setFormError(null);
    setSavedToast(msg);
    setTimeout(() => setSavedToast(null), 2600);
  };

  const isCliProvider = provider === 'claude-cli' || provider === 'codex-cli';
  const detectedClis = settings?.doctor.detectedClis ?? [];
  const selectedCliInfo = isCliProvider ? detectedClis.find(c => c.id === provider) : undefined;
  const detectedVoiceBins = settings?.doctor.detectedVoiceBinaries ?? [];

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await onUpdateSettings({
        provider,
        model,
        baseUrl: isCliProvider ? '' : baseUrl,
        cliPath: isCliProvider ? cliPath : '',
        ...(!isCliProvider && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        approvalMode: defaultMode,
        osSandbox,
      });
      setApiKey('');
      flash('Model & general settings saved.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save settings');
    }
  };

  const applyVoicePreset = (p: VoicePreset) => {
    setVoicePreset(p.id);
    setVoiceEngine(p.config.engine ?? 'local-http');
    if (p.config.endpoint !== undefined) setVoiceEndpoint(p.config.endpoint);
    if (p.config.model !== undefined) setVoiceModel(p.config.model);
    if (p.config.binaryPath !== undefined) setVoiceBinary(p.config.binaryPath);
    if (p.config.modelPath !== undefined) setVoiceModelPath(p.config.modelPath);
    if (p.config.commandTemplate !== undefined) setVoiceCommand(p.config.commandTemplate);
  };

  const currentVoicePayload = (): VoiceConfigDto => ({
    engine: voiceEngine,
    preset: voicePreset || undefined,
    endpoint: voiceEndpoint.trim() || undefined,
    model: voiceModel.trim() || undefined,
    binaryPath: voiceBinary.trim() || undefined,
    modelPath: voiceModelPath.trim() || undefined,
    commandTemplate: voiceCommand.trim() || undefined,
    language: voiceLanguage.trim() || 'auto',
    apiKeySecret: voiceApiKeySecret.trim() || undefined,
    autoSend: voiceAutoSend,
  });

  const handleSaveVoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await onUpdateSettings({ voice: currentVoicePayload() });
      flash('Voice & transcription settings saved.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save voice settings');
    }
  };

  const toggleVoiceTest = async () => {
    setFormError(null);
    setVoiceTestResult(null);
    if (voiceTestState === 'idle') {
      try {
        testRecorderRef.current = await startWavRecording();
        setVoiceTestState('recording');
      } catch (err) {
        setFormError(err instanceof Error ? err.message : 'Microphone access failed');
      }
      return;
    }
    if (voiceTestState === 'recording' && testRecorderRef.current) {
      const rec = testRecorderRef.current;
      testRecorderRef.current = null;
      setVoiceTestState('transcribing');
      try {
        // Save current form values first so backend uses exact edited settings
        await onUpdateSettings({ voice: currentVoicePayload() });
        const wav = await rec.stop();
        const res = await apiFetch('/api/voice/transcribe', {
          method: 'POST',
          headers: { 'content-type': 'audio/wav' },
          body: wav,
        });
        const data = await res.json().catch(() => ({})) as { text?: string; durationMs?: number; model?: string; error?: string };
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setVoiceTestResult(
          data.text?.trim()
            ? `"${data.text.trim()}" (${data.durationMs ?? 0}ms · ${data.model ?? voiceEngine})`
            : '(No speech detected in sample)',
        );
      } catch (err) {
        setFormError(err instanceof Error ? err.message : 'Test transcription failed');
      } finally {
        setVoiceTestState('idle');
      }
    }
  };

  const handleSecretSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await onSaveSecret({
        name: secName.trim(),
        value: secValue,
        scope: secScope,
        allow: secAllow.split(',').map(s => s.trim()).filter(Boolean),
      });
      setSecName('');
      setSecValue('');
      flash('Secret encrypted and saved.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save secret');
    }
  };

  const handleVarSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      await onSaveVar({ name: varName.trim(), value: varValue, scope: varScope });
      setVarName('');
      setVarValue('');
      flash('Variable saved.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save variable');
    }
  };

  const filteredReceipts = receipts.filter(r => {
    const q = receiptQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      r.capability.toLowerCase().includes(q)
      || r.status.toLowerCase().includes(q)
      || r.decision.reasonCode.toLowerCase().includes(q)
    );
  });

  return (
    <div className="page-stage">
      <header className="page-header">
        <div>
          <h1>Settings</h1>
          <p>Configure models &amp; local CLIs, voice transcription, allowlists, secrets, audit history, and policies.</p>
        </div>
        {savedToast && <span className="badge allow">{savedToast}</span>}
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'general' ? 'active' : ''}`}
            onClick={() => onSelectTab('general')}
          >
            <SettingsIcon size={15} /> General &amp; Models
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'voice' ? 'active' : ''}`}
            onClick={() => onSelectTab('voice')}
          >
            <MicIcon size={15} /> Voice &amp; Dictation
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'permissions' ? 'active' : ''}`}
            onClick={() => onSelectTab('permissions')}
          >
            <ShieldIcon size={15} /> Permissions &amp; Allowlist
            {allowlistRules.length > 0 && <span className="nav-badge">{allowlistRules.length}</span>}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'secrets' ? 'active' : ''}`}
            onClick={() => onSelectTab('secrets')}
          >
            <KeyIcon size={15} /> Secrets &amp; Variables
            {secrets.length + vars.length > 0 && <span className="nav-badge">{secrets.length + vars.length}</span>}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'receipts' ? 'active' : ''}`}
            onClick={() => onSelectTab('receipts')}
          >
            <ActivityIcon size={15} /> Audit &amp; Undo
            {receipts.length > 0 && <span className="nav-badge">{receipts.length}</span>}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'advanced' ? 'active' : ''}`}
            onClick={() => onSelectTab('advanced')}
          >
            <ShieldIcon size={15} /> Policies &amp; Resources
          </button>
        </nav>

        <div className="settings-content">
          {formError && <div className="alert-error">{formError}</div>}

          {/* GENERAL & MODELS (API + Local CLIs: Claude Code & Codex) */}
          {activeTab === 'general' && (
            <div className="stack-list">
              <form className="panel-card form-stack" onSubmit={e => void handleSaveGeneral(e)}>
                <div className="panel-card-header">
                  <strong>Model Provider &amp; Local CLIs</strong>
                  <span className={`badge ${settings?.activeModelConfigured ? 'allow' : 'warn'}`}>
                    {settings?.activeModelConfigured
                      ? `Connected (${settings.doctor.providerSource})`
                      : 'Not configured'}
                  </span>
                </div>

                <div className="form-row-2">
                  <label className="field">
                    <span>Provider</span>
                    <select value={provider} onChange={e => setProvider(e.target.value as ProviderKind)}>
                      <optgroup label="LLM APIs">
                        <option value="anthropic">Anthropic API (Claude)</option>
                        <option value="openai">OpenAI / Compatible API (OpenRouter, Ollama, vLLM)</option>
                      </optgroup>
                      <optgroup label="Local Coding CLIs (No API key needed)">
                        <option value="claude-cli">Claude Code CLI (local `claude`)</option>
                        <option value="codex-cli">Codex CLI (local `codex`)</option>
                      </optgroup>
                    </select>
                  </label>
                  <label className="field">
                    <span>Model ID <em className="muted">{isCliProvider ? '(optional — blank uses CLI default)' : ''}</em></span>
                    <input
                      value={model}
                      onChange={e => setModel(e.target.value)}
                      placeholder={
                        provider === 'anthropic'
                          ? 'claude-sonnet-4-5'
                          : provider === 'openai'
                            ? 'gpt-4.1'
                            : provider === 'claude-cli'
                              ? 'sonnet (or leave blank)'
                              : 'gpt-5-codex (or leave blank)'
                      }
                    />
                  </label>
                </div>

                <div className="chip-row">
                  <span className="muted-tiny">Presets:</span>
                  {MODEL_PRESETS[provider].map(p => (
                    <button
                      key={p}
                      type="button"
                      className={`chip-btn ${model === p ? 'active' : ''}`}
                      onClick={() => setModel(p)}
                    >
                      {p}
                    </button>
                  ))}
                </div>

                {isCliProvider ? (
                  <>
                    <div className="callout-info">
                      <TerminalIcon size={16} />
                      <div>
                        <div className="connector-title-wrap">
                          <strong>{provider === 'claude-cli' ? 'Claude Code CLI' : 'Codex CLI'}</strong>
                          <span className={`badge ${selectedCliInfo?.available ? 'allow' : 'warn'}`}>
                            {selectedCliInfo?.available
                              ? `Detected (${selectedCliInfo.version ?? selectedCliInfo.binary})`
                              : `Not found on PATH (${provider === 'claude-cli' ? 'claude' : 'codex'})`}
                          </span>
                        </div>
                        <p>
                          Uses your existing local CLI subscription/auth—no API key required. Native CLI tools are
                          disabled/read-only so <strong>Grantbound still enforces</strong> your per-chat approval mode,
                          Allowlist, undo checkpoints, and Priority-50 guardrails on every action.
                        </p>
                      </div>
                    </div>

                    <label className="field">
                      <span>Custom CLI Binary Path <em className="muted">(optional — defaults to `{provider === 'claude-cli' ? 'claude' : 'codex'}` on PATH)</em></span>
                      <input
                        value={cliPath}
                        onChange={e => setCliPath(e.target.value)}
                        placeholder={provider === 'claude-cli' ? '/usr/local/bin/claude' : '/usr/local/bin/codex'}
                      />
                    </label>
                  </>
                ) : (
                  <div className="form-row-2">
                    <label className="field">
                      <span>API Key <em className="muted">(stored encrypted in vault — write-only)</em></span>
                      <input
                        type="password"
                        value={apiKey}
                        onChange={e => setApiKey(e.target.value)}
                        placeholder={settings?.activeModelConfigured ? '•••••••• (already configured — enter to replace)' : 'sk-...'}
                      />
                    </label>
                    <label className="field">
                      <span>Custom Base URL <em className="muted">(optional, e.g. Ollama / OpenRouter)</em></span>
                      <input
                        value={baseUrl}
                        onChange={e => setBaseUrl(e.target.value)}
                        placeholder="https://api.openai.com/v1 or http://localhost:11434/v1"
                      />
                    </label>
                  </div>
                )}

                <div className="form-row-2">
                  <label className="field">
                    <span>Default approval mode for new chats</span>
                    <select value={defaultMode} onChange={e => setDefaultMode(e.target.value as ApprovalMode)}>
                      {APPROVAL_MODES.map(m => (
                        <option key={m.id} value={m.id}>{m.label} — {m.tagline}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>OS Process Sandbox</span>
                    <select value={osSandbox} onChange={e => setOsSandbox(e.target.value as 'auto' | 'off')}>
                      <option value="off">Off (env scrubbing &amp; workspace jail only)</option>
                      <option value="auto">Auto ({settings?.doctor.osSandbox ?? 'detect'})</option>
                    </select>
                  </label>
                </div>

                <div className="form-footer">
                  <span className="muted-tiny">Saved to <code>{settings?.doctor.configPath ?? '~/.config/grantbound/config.json'}</code></span>
                  <button type="submit" className="btn primary">Save Settings</button>
                </div>
              </form>

              {/* Detected Local CLI Quick Switcher */}
              {detectedClis.length > 0 && (
                <div className="panel-card">
                  <div className="panel-card-header">
                    <strong>Local Coding CLIs on This Machine</strong>
                    <span className="muted-tiny">Use your local CLI directly as a model provider</span>
                  </div>
                  <div className="card-grid">
                    {detectedClis.map(cli => (
                      <div key={cli.id} className="rule-card">
                        <div className="rule-card-body">
                          <div className="connector-title-wrap">
                            <span className={`status-dot ${cli.available ? 'ok' : 'off'}`} />
                            <strong>{cli.label}</strong>
                          </div>
                          <div className="muted-tiny mono">
                            {cli.available ? (cli.version ?? cli.binary) : `${cli.binary} not found on PATH`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`btn ${provider === cli.id ? 'primary' : 'subtle'}`}
                          onClick={() => setProvider(cli.id)}
                        >
                          {provider === cli.id ? 'Selected' : 'Use CLI'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="panel-card">
                <div className="panel-card-header">
                  <div>
                    <strong>Appearance</strong>
                    <div className="muted-tiny">Choose between Grantbound Warm Dark and Warm Parchment Light.</div>
                  </div>
                  <div className="segmented-control">
                    <button
                      type="button"
                      className={theme === 'dark' ? 'active' : ''}
                      onClick={() => {
                        onChangeTheme('dark');
                        void onUpdateSettings({ theme: 'dark' });
                      }}
                    >
                      <MoonIcon size={13} /> Dark
                    </button>
                    <button
                      type="button"
                      className={theme === 'light' ? 'active' : ''}
                      onClick={() => {
                        onChangeTheme('light');
                        void onUpdateSettings({ theme: 'light' });
                      }}
                    >
                      <SunIcon size={13} /> Light
                    </button>
                  </div>
                </div>
              </div>

              {settings?.doctor && (
                <div className="panel-card">
                  <div className="panel-card-header">
                    <strong>Environment Diagnostics</strong>
                    <span className={`badge ${settings.doctor.ok ? 'allow' : 'warn'}`}>
                      {settings.doctor.ok ? 'Healthy' : 'Needs attention'}
                    </span>
                  </div>
                  <div className="diag-grid">
                    <div><span className="muted-tiny">Node.js</span><div className="mono">{settings.doctor.nodeVersion}</div></div>
                    <div><span className="muted-tiny">SQLite</span><div>{settings.doctor.sqliteOk ? 'Built-in node:sqlite' : 'Unavailable'}</div></div>
                    <div><span className="muted-tiny">OS Sandbox</span><div>{settings.doctor.osSandbox}</div></div>
                    <div><span className="muted-tiny">Secrets Vault</span><div>{settings.doctor.secretsCount} secret(s), {settings.doctor.varsCount} var(s)</div></div>
                  </div>
                  {settings.doctor.warnings.length > 0 && (
                    <ul className="diag-warnings">
                      {settings.doctor.warnings.map((w, i) => <li key={i}>{w}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* VOICE & DICTATION (Local Parakeet / Cohere / Whisper / CLI / Browser) */}
          {activeTab === 'voice' && (
            <div className="stack-list">
              <div className="callout-info">
                <MicIcon size={16} />
                <div>
                  <strong>Private, local microphone dictation</strong>
                  <p>
                    Click the microphone button in the chat composer (or press <code>Alt+M</code>) to record 16 kHz mono WAV
                    audio and transcribe locally using <strong>NVIDIA Parakeet</strong>, <strong>Cohere</strong>,{' '}
                    <strong>Whisper.cpp / Faster-Whisper / MLX Whisper</strong>, or any custom local speech command.
                  </p>
                </div>
              </div>

              <div className="section-subhead">
                <span>Quick-Select Local Speech Presets</span>
              </div>
              <div className="card-grid">
                {VOICE_PRESETS.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    className={`panel-card voice-preset-card ${voicePreset === p.id ? 'selected' : ''}`}
                    onClick={() => applyVoicePreset(p)}
                  >
                    <div className="panel-card-header">
                      <strong>{p.label}</strong>
                      <span className={`badge ${voicePreset === p.id ? 'allow' : ''}`}>{p.badge}</span>
                    </div>
                    <p className="card-desc">{p.description}</p>
                  </button>
                ))}
              </div>

              <form className="panel-card form-stack" onSubmit={e => void handleSaveVoice(e)}>
                <div className="panel-card-header">
                  <strong>Transcription Configuration</strong>
                  {voiceEngine !== 'browser' && (
                    <button
                      type="button"
                      className={`btn ${voiceTestState === 'recording' ? 'primary' : 'subtle'}`}
                      disabled={voiceTestState === 'transcribing'}
                      onClick={() => void toggleVoiceTest()}
                    >
                      <MicIcon size={13} />
                      {voiceTestState === 'recording'
                        ? 'Stop & Test Now'
                        : voiceTestState === 'transcribing'
                          ? 'Transcribing…'
                          : 'Test Microphone'}
                    </button>
                  )}
                </div>

                {voiceTestResult && (
                  <div className="callout-info">
                    <strong>Test transcript:</strong> <span>{voiceTestResult}</span>
                  </div>
                )}

                <div className="form-row-2">
                  <label className="field">
                    <span>Transcription Engine</span>
                    <select value={voiceEngine} onChange={e => setVoiceEngine(e.target.value as VoiceEngineKind)}>
                      <option value="local-http">Local HTTP Server (Parakeet / Cohere / Whisper / Speaches)</option>
                      <option value="local-cli">Local CLI Binary (parakeet-mlx / whisper-cli / mlx_whisper)</option>
                      <option value="custom-cmd">Custom Local Command (any model script)</option>
                      <option value="browser">Browser Built-in Speech Recognition</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Language</span>
                    <input
                      value={voiceLanguage}
                      onChange={e => setVoiceLanguage(e.target.value)}
                      placeholder="auto, en, es, fr, de, ja..."
                    />
                  </label>
                </div>

                {voiceEngine === 'local-http' && (
                  <>
                    <div className="form-row-2">
                      <label className="field">
                        <span>Local Endpoint URL</span>
                        <input
                          value={voiceEndpoint}
                          onChange={e => setVoiceEndpoint(e.target.value)}
                          placeholder="http://127.0.0.1:8000/v1/audio/transcriptions"
                          required
                        />
                      </label>
                      <label className="field">
                        <span>Model Name</span>
                        <input
                          value={voiceModel}
                          onChange={e => setVoiceModel(e.target.value)}
                          placeholder="nvidia/parakeet-tdt-0.6b-v2, whisper-1, cohere-transcribe"
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>Optional Auth Secret Name <em className="muted">(from Secrets Vault, allow target <code>voice:transcribe</code>)</em></span>
                      <input
                        value={voiceApiKeySecret}
                        onChange={e => setVoiceApiKeySecret(e.target.value)}
                        placeholder="Leave blank for unauthenticated local servers"
                      />
                    </label>
                  </>
                )}

                {voiceEngine === 'local-cli' && (
                  <div className="form-row-2">
                    <label className="field">
                      <span>CLI Binary</span>
                      <input
                        value={voiceBinary}
                        onChange={e => setVoiceBinary(e.target.value)}
                        placeholder="parakeet-mlx, whisper-cli, mlx_whisper, or whisper"
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Model ID or ggml Model Path <em className="muted">(optional)</em></span>
                      <input
                        value={voiceBinary.includes('whisper-cli') ? voiceModelPath : voiceModel}
                        onChange={e =>
                          voiceBinary.includes('whisper-cli')
                            ? setVoiceModelPath(e.target.value)
                            : setVoiceModel(e.target.value)
                        }
                        placeholder={
                          voiceBinary.includes('whisper-cli')
                            ? '/path/to/ggml-base.en.bin'
                            : 'mlx-community/parakeet-tdt-0.6b-v2'
                        }
                      />
                    </label>
                  </div>
                )}

                {voiceEngine === 'custom-cmd' && (
                  <label className="field">
                    <span>Command Template <em className="muted">(use <code>{'{file}'}</code> for recorded WAV path; executed without shell)</em></span>
                    <input
                      value={voiceCommand}
                      onChange={e => setVoiceCommand(e.target.value)}
                      placeholder="python3 /path/to/transcribe.py {file}"
                      required
                    />
                  </label>
                )}

                <div className="form-footer">
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={voiceAutoSend}
                      onChange={e => setVoiceAutoSend(e.target.checked)}
                    />
                    <span>Automatically send chat message after transcription</span>
                  </label>
                  <button type="submit" className="btn primary">Save Voice Settings</button>
                </div>
              </form>

              {detectedVoiceBins.length > 0 && (
                <div className="panel-card">
                  <div className="panel-card-header">
                    <strong>Detected Local Speech CLIs</strong>
                  </div>
                  <div className="card-grid">
                    {detectedVoiceBins.map(bin => (
                      <div key={bin.binary} className="rule-card">
                        <div className="rule-card-body">
                          <div className="connector-title-wrap">
                            <span className={`status-dot ${bin.available ? 'ok' : 'off'}`} />
                            <strong>{bin.label}</strong>
                          </div>
                          <div className="muted-tiny mono">
                            {bin.available ? `${bin.binary} ready on PATH` : `${bin.binary} not installed`}
                          </div>
                        </div>
                        {bin.available && (
                          <button
                            type="button"
                            className="btn subtle"
                            onClick={() => {
                              setVoiceEngine('local-cli');
                              setVoiceBinary(bin.binary);
                            }}
                          >
                            Use
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* PERMISSIONS & ALLOWLIST */}
          {activeTab === 'permissions' && (
            <div className="stack-list">
              <AllowlistEditor
                rules={allowlistRules}
                capabilities={coderView?.capabilities ?? []}
                activeSessionId={activeSessionId}
                onCreateRule={onCreateAllowlistRule}
                onUpdateRule={onUpdateAllowlistRule}
                onDeleteRule={onDeleteAllowlistRule}
              />

              <div className="section-subhead">
                <span>Approval Mode Reference</span>
                <span className="muted-tiny">Modes are set per chat inside the chat composer</span>
              </div>
              <div className="card-grid">
                {APPROVAL_MODES.map(m => (
                  <div key={m.id} className="panel-card">
                    <div className="panel-card-header">
                      <div className="connector-title-wrap">
                        <span className={`mode-dot tone-${m.tone}`} />
                        <strong>{m.label}</strong>
                      </div>
                      <span className="badge mono">{m.id}</span>
                    </div>
                    <p className="card-desc">{m.description}</p>
                    <div className="muted-tiny">{m.guardrailNote}</div>
                  </div>
                ))}
              </div>

              <div className="panel-card">
                <button
                  type="button"
                  className="collapse-header"
                  onClick={() => setShowCapabilities(v => !v)}
                >
                  <div className="connector-title-wrap">
                    {showCapabilities ? <ChevronDownIcon size={15} /> : <ChevronRightIcon size={15} />}
                    <strong>Effective Capabilities for Current Chat ({coderView?.capabilities.length ?? 0})</strong>
                  </div>
                  <span className="badge mono">{coderView?.policyVersion ?? ''}</span>
                </button>
                {showCapabilities && (
                  <div className="cap-list">
                    {(coderView?.capabilities ?? []).map(cap => (
                      <div key={cap.id} className="cap-row">
                        <div>
                          <div className="cap-row-title">
                            <strong>{formatCapabilityLabel(cap.id)}</strong>
                            <span className="muted-tiny mono">{cap.id}</span>
                          </div>
                          <div className="muted-tiny">{cap.description}</div>
                        </div>
                        <div className="cap-row-badges">
                          <span className={`risk-pill risk-${cap.risk}`}>{cap.risk}</span>
                          {cap.obligations.length === 0 ? (
                            <span className="badge allow">auto</span>
                          ) : (
                            cap.obligations.map((o, i) => (
                              <span key={i} className="badge warn">{o.type.replace(/_/g, ' ')}</span>
                            ))
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SECRETS & VARS */}
          {activeTab === 'secrets' && (
            <div className="stack-list">
              <div className="panel-card form-stack">
                <div className="panel-card-header">
                  <strong>Encrypted Secrets Vault (AES-256-GCM)</strong>
                  <span className="badge allow">never committed to git</span>
                </div>
                <p className="card-desc">
                  Secrets are encrypted under <code>~/.config/grantbound/</code>, injected only into explicitly allowed
                  targets (e.g. <code>workspace.bash</code>, <code>mcp:github</code>, <code>voice:transcribe</code>), and
                  automatically redacted from tool output.
                </p>
                <form className="form-stack" onSubmit={e => void handleSecretSubmit(e)}>
                  <div className="form-row-2">
                    <label className="field">
                      <span>Secret Name</span>
                      <input
                        value={secName}
                        onChange={e => setSecName(e.target.value)}
                        placeholder="GITHUB_TOKEN"
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Scope</span>
                      <select value={secScope} onChange={e => setSecScope(e.target.value as 'workspace' | 'global')}>
                        <option value="workspace">This workspace</option>
                        <option value="global">Global (all workspaces)</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-row-2">
                    <label className="field">
                      <span>Secret Value <em className="muted">(write-only)</em></span>
                      <input
                        type="password"
                        value={secValue}
                        onChange={e => setSecValue(e.target.value)}
                        placeholder="Paste secret value"
                        required
                      />
                    </label>
                    <label className="field">
                      <span>Allowed Targets <em className="muted">(comma-separated)</em></span>
                      <input
                        value={secAllow}
                        onChange={e => setSecAllow(e.target.value)}
                        placeholder="workspace.bash, mcp:github"
                      />
                    </label>
                  </div>
                  <div className="form-footer">
                    <span className="muted-tiny">Leave targets blank for LLM provider-only keys.</span>
                    <button type="submit" className="btn primary">Save Secret</button>
                  </div>
                </form>
              </div>

              {secrets.map(s => (
                <div key={`${s.scope}:${s.name}`} className="rule-card">
                  <div className="rule-card-body">
                    <div className="rule-card-title mono">{s.name}</div>
                    <div className="rule-card-meta">
                      <span className="badge">{s.scope}</span>
                      <span className="badge allow mono">{s.hint}</span>
                      <span className="muted-tiny">
                        Targets: {s.allow.length > 0 ? s.allow.join(', ') : 'provider-only'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn danger-outline"
                    onClick={() => void onDeleteSecret(s.name, s.scope)}
                  >
                    <TrashIcon size={13} /> Delete
                  </button>
                </div>
              ))}

              <div className="panel-card form-stack">
                <div className="panel-card-header">
                  <strong>Plain Variables</strong>
                  <span className="badge">non-secret env &amp; templates</span>
                </div>
                <form className="form-stack" onSubmit={e => void handleVarSubmit(e)}>
                  <div className="form-row-3">
                    <input
                      value={varName}
                      onChange={e => setVarName(e.target.value)}
                      placeholder="VAR_NAME (e.g. NODE_ENV)"
                      required
                    />
                    <input
                      value={varValue}
                      onChange={e => setVarValue(e.target.value)}
                      placeholder="Value"
                      required
                    />
                    <select value={varScope} onChange={e => setVarScope(e.target.value as 'workspace' | 'global')}>
                      <option value="workspace">Workspace</option>
                      <option value="global">Global</option>
                    </select>
                  </div>
                  <div className="form-footer">
                    <span className="muted-tiny">Reference in <code>.harness/mcp.json</code> as <code>{'${var:NAME}'}</code>.</span>
                    <button type="submit" className="btn secondary">Save Variable</button>
                  </div>
                </form>
              </div>

              {vars.map(v => (
                <div key={`${v.scope}:${v.name}`} className="rule-card">
                  <div className="rule-card-body">
                    <div className="rule-card-title mono">{v.name}</div>
                    <div className="rule-card-meta">
                      <span className="badge">{v.scope}</span>
                      <span className="mono">{v.value}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn danger-outline"
                    onClick={() => void onDeleteVar(v.name, v.scope)}
                  >
                    <TrashIcon size={13} /> Delete
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* AUDIT RECEIPTS & UNDO */}
          {activeTab === 'receipts' && (
            <div className="stack-list">
              <div className="filter-row">
                <input
                  value={receiptQuery}
                  onChange={e => setReceiptQuery(e.target.value)}
                  placeholder="Filter receipts by capability, status, or reason…"
                />
                <span className="muted-tiny">{filteredReceipts.length} receipt(s)</span>
              </div>

              {filteredReceipts.length === 0 ? (
                <div className="empty-card">No Grantbound execution receipts recorded yet.</div>
              ) : (
                filteredReceipts.map(rec => (
                  <div key={rec.id} className="rule-card">
                    <div className="rule-card-body">
                      <div className="rule-card-title">
                        {formatCapabilityLabel(rec.capability)}{' '}
                        <span className="muted-tiny mono">({rec.capability})</span>
                      </div>
                      <div className="rule-card-meta">
                        <span className={`badge ${rec.status === 'succeeded' ? 'allow' : 'danger'}`}>{rec.status}</span>
                        <span className="badge mono">{rec.decision.reasonCode}</span>
                        <span className="muted-tiny">
                          actor={rec.actor.id}
                          {rec.approvedBy ? ` · approvedBy=${rec.approvedBy}` : ''}
                          {' · '}{formatRelativeTime(rec.createdAt)}
                        </span>
                      </div>
                    </div>
                    {rec.reversibleBy && rec.status === 'succeeded' && (
                      <button type="button" className="btn subtle" onClick={() => void onReverseReceipt(rec.id)}>
                        <UndoIcon size={13} /> Undo
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {/* ADVANCED: RAW POLICIES, DELEGATIONS, RESOURCES */}
          {activeTab === 'advanced' && (
            <div className="stack-list">
              {delegations.length > 0 && (
                <div className="panel-card form-stack">
                  <strong>Active Delegations ({delegations.length})</strong>
                  {delegations.map(g => (
                    <div key={g.id} className="rule-card">
                      <div className="rule-card-body">
                        <div className="rule-card-title mono">{g.from.id} → {g.to.id}</div>
                        <div className="muted-tiny">{g.capability} · ops: {g.operations.join(', ')}</div>
                      </div>
                      <button type="button" className="btn danger-outline" onClick={() => void onRevokeDelegation(g.id)}>
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="section-subhead">
                <span>Raw Grantbound Policies ({policies.length})</span>
                <span className="muted-tiny">Prefer the Allowlist tab for editing allowlist rules</span>
              </div>
              {policies.map(p => (
                <div key={p.id} className="rule-card">
                  <div className="rule-card-body">
                    <div className="rule-card-title mono">{p.id}</div>
                    <div className="rule-card-meta">
                      <span className="badge mono">priority {p.priority}</span>
                      <span className="muted-tiny">
                        {p.effect} {Array.isArray(p.operation) ? p.operation.join(', ') : p.operation} on{' '}
                        <code>{p.resource.id}</code>
                      </span>
                    </div>
                  </div>
                  <button type="button" className="btn subtle" onClick={() => void onRemovePolicy(p.id)}>
                    Remove
                  </button>
                </div>
              ))}

              <div className="section-subhead">
                <span>Registered Workspace Resources ({resources.length})</span>
              </div>
              {resources.map(res => (
                <div key={res.id} className="rule-card">
                  <div className="rule-card-body">
                    <div className="rule-card-title mono">{res.id}</div>
                    <div className="rule-card-meta">
                      <span className="badge">{res.type}</span>
                      <span className={`badge ${res.sensitivity === 'restricted' ? 'danger' : ''}`}>
                        {res.sensitivity}
                      </span>
                      {res.owner && <span className="muted-tiny">owner: {res.owner}</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
