import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, apiJson, formatCapabilityLabel, formatRelativeTime } from '../api';
import { startWavRecording, type ActiveRecording } from '../audio';
import type { AuthorizedViewDto } from '../grantbound-renderer';
import {
  APPROVAL_MODES,
  type AllowlistRuleDto,
  type ApprovalMode,
  type DelegationDto,
  type PolicyCatalogEntryDto,
  type PolicyCategory,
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
  type VoiceInstallProgressDto,
  type VoiceModelsSnapshotDto,
  type VoiceModelStatusDto,
} from '../types';
import { AllowlistEditor } from './AllowlistEditor';
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  KeyIcon,
  MicIcon,
  MoonIcon,
  PlusIcon,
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
  policyCatalog: PolicyCatalogEntryDto[];
  delegations: DelegationDto[];
  resources: ResourceDto[];
  receipts: ReceiptDto[];
  secrets: SecretMetaDto[];
  vars: VarDto[];
  onUpdateSettings: (patch: SettingsUpdatePatch) => Promise<void>;
  onRefreshSettings: () => Promise<void>;
  onCreateAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onCreateRule'];
  onUpdateAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onUpdateRule'];
  onDeleteAllowlistRule: Parameters<typeof AllowlistEditor>[0]['onDeleteRule'];
  onSaveSecret: (payload: { name: string; value: string; scope: 'workspace' | 'global'; allow: string[] }) => Promise<void>;
  onDeleteSecret: (name: string, scope: 'workspace' | 'global') => Promise<void>;
  onSaveVar: (payload: { name: string; value: string; scope: 'workspace' | 'global' }) => Promise<void>;
  onDeleteVar: (name: string, scope: 'workspace' | 'global') => Promise<void>;
  onReverseReceipt: (id: string) => Promise<void>;
  onAddPolicy: (policy: PolicyDto, persist: boolean) => Promise<void>;
  onRemovePolicy: (id: string) => Promise<void>;
  onRestorePolicy: (id: string) => Promise<void>;
  onRestoreDefaultPolicies: () => Promise<number>;
  onRevokeDelegation: (id: string) => Promise<void>;
}

interface ModelPreset {
  id: string;
  hint: string;
}

const MODEL_PRESETS: Record<ProviderKind, ModelPreset[]> = {
  anthropic: [
    { id: 'claude-opus-5-5', hint: 'Claude Opus 5.5 — Recommended for agentic coding & knowledge work (1M ctx)' },
    { id: 'claude-fable-5-2', hint: 'Claude Fable 5.2 — Flagship for demanding reasoning & long-horizon tasks (1M ctx)' },
    { id: 'claude-sonnet-5-5', hint: 'Claude Sonnet 5.5 — Best balance of speed and intelligence (1M ctx)' },
    { id: 'claude-haiku-5-5', hint: 'Claude Haiku 5.5 — Fastest for high-volume, latency-sensitive tasks (1M ctx)' },
  ],
  openai: [
    { id: 'gpt-6.3-astra', hint: 'GPT-6.3 Astra — Flagship for complex reasoning & coding (1.05M ctx)' },
    { id: 'gpt-6.2-sol', hint: 'GPT-6.2 Sol — Everyday coding & agents at scale (1.05M ctx)' },
    { id: 'gpt-6.1-terra', hint: 'GPT-6.1 Terra — Fast, efficient visual reasoning & writing (1.05M ctx)' },
    { id: 'gpt-6-luna', hint: 'GPT-6 Luna — Most efficient for focused, high-volume tasks (1.05M ctx)' },
  ],
  'claude-cli': [
    { id: 'opus', hint: 'Recommended coding default (resolves to Claude Opus 5.5)' },
    { id: 'fable', hint: 'Hardest & longest-running tasks (resolves to Claude Fable 5.2)' },
    { id: 'sonnet', hint: 'Lighter, well-scoped tasks (resolves to Claude Sonnet 5.5)' },
    { id: 'haiku', hint: 'Fast & efficient simple tasks (resolves to Claude Haiku 5.5)' },
    { id: 'opusplan', hint: 'Uses Opus during planning, switches to Sonnet for execution' },
  ],
  'codex-cli': [
    { id: 'gpt-6.3-astra', hint: 'GPT-6.3 Astra — Flagship for hardest end-to-end coding & debugging' },
    { id: 'gpt-6.2-sol', hint: 'GPT-6.2 Sol — Everyday coding default (500K ctx)' },
    { id: 'gpt-6.1-terra', hint: 'GPT-6.1 Terra — Fast, efficient coding & visual tasks' },
    { id: 'gpt-6-luna', hint: 'GPT-6 Luna — Most efficient for focused, high-volume coding' },
  ],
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
  policyCatalog,
  delegations,
  resources,
  receipts,
  secrets,
  vars,
  onUpdateSettings,
  onRefreshSettings,
  onCreateAllowlistRule,
  onUpdateAllowlistRule,
  onDeleteAllowlistRule,
  onSaveSecret,
  onDeleteSecret,
  onSaveVar,
  onDeleteVar,
  onReverseReceipt,
  onAddPolicy,
  onRemovePolicy,
  onRestorePolicy,
  onRestoreDefaultPolicies,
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
  const [modelTesting, setModelTesting] = useState(false);
  const [modelTestResult, setModelTestResult] = useState<{
    ok: boolean;
    provider: string;
    model: string;
    latencyMs?: number;
    replyPreview?: string;
    error?: string;
  } | null>(null);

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

  // 1-Click Local Voice Model catalog & download progress
  const [voiceModels, setVoiceModels] = useState<VoiceModelStatusDto[]>([]);
  const [voiceJob, setVoiceJob] = useState<VoiceInstallProgressDto | null>(null);
  const [busyVoiceModelId, setBusyVoiceModelId] = useState<string | null>(null);
  const lastCompletedJobRef = useRef<string | null>(null);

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

  // Policies catalog filter & custom policy form state
  const [policyQuery, setPolicyQuery] = useState('');
  const [policyStatusFilter, setPolicyStatusFilter] = useState<'all' | 'active' | 'removed'>('all');
  const [policyCategoryFilter, setPolicyCategoryFilter] = useState<'all' | PolicyCategory>('all');
  const [busyPolicyId, setBusyPolicyId] = useState<string | null>(null);
  const [showAddPolicyForm, setShowAddPolicyForm] = useState(false);
  const [newPolId, setNewPolId] = useState('');
  const [newPolEffect, setNewPolEffect] = useState<'allow' | 'deny'>('allow');
  const [newPolPrincipal, setNewPolPrincipal] = useState('agent:coder');
  const [newPolOperations, setNewPolOperations] = useState('discover, inspect, execute');
  const [newPolResourceId, setNewPolResourceId] = useState('workspace.read');
  const [newPolPriority, setNewPolPriority] = useState('15');
  const [newPolPersist, setNewPolPersist] = useState(true);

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

  const flash = useCallback((msg: string) => {
    setFormError(null);
    setSavedToast(msg);
    setTimeout(() => setSavedToast(null), 2600);
  }, []);

  const refreshVoiceModels = useCallback(async () => {
    try {
      const snap = await apiJson<VoiceModelsSnapshotDto>('/api/voice/models');
      setVoiceModels(snap.models ?? []);
      setVoiceJob(snap.activeJob ?? null);
      if (snap.activeJob?.phase === 'done') {
        const key = `${snap.activeJob.modelId}:${snap.activeJob.updatedAt}`;
        if (lastCompletedJobRef.current !== key) {
          lastCompletedJobRef.current = key;
          await onRefreshSettings();
          flash(snap.activeJob.message || 'Voice model installed and configured.');
        }
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to load voice models');
    }
  }, [flash, onRefreshSettings]);

  useEffect(() => {
    if (activeTab === 'voice') {
      void refreshVoiceModels();
    }
  }, [activeTab, refreshVoiceModels]);

  const isVoiceJobRunning = Boolean(
    voiceJob && ['preparing', 'installing-runtime', 'downloading-model', 'configuring'].includes(voiceJob.phase),
  );

  useEffect(() => {
    if (!isVoiceJobRunning) return;
    const timer = window.setInterval(() => {
      void refreshVoiceModels();
    }, 800);
    return () => window.clearInterval(timer);
  }, [isVoiceJobRunning, refreshVoiceModels]);

  const handleInstallVoiceModel = async (modelId: string) => {
    setFormError(null);
    setBusyVoiceModelId(modelId);
    try {
      const res = await apiFetch('/api/voice/models/install', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelId, autoConfigure: true }),
      });
      const data = await res.json().catch(() => ({})) as { job?: VoiceInstallProgressDto; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.job) setVoiceJob(data.job);
      await refreshVoiceModels();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to start download');
    } finally {
      setBusyVoiceModelId(null);
    }
  };

  const handleCancelVoiceInstall = async () => {
    await apiFetch('/api/voice/models/cancel', { method: 'POST' }).catch(() => {});
    await refreshVoiceModels();
  };

  const handleUseVoiceModel = async (m: VoiceModelStatusDto) => {
    setFormError(null);
    setBusyVoiceModelId(m.id);
    try {
      const res = await apiFetch('/api/voice/models/use', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelId: m.id }),
      });
      const data = await res.json().catch(() => ({})) as { models?: VoiceModelStatusDto[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.models) setVoiceModels(data.models);
      await onRefreshSettings();
      flash(`Switched dictation to ${m.name}.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to switch voice model');
    } finally {
      setBusyVoiceModelId(null);
    }
  };

  const handleDeleteVoiceModel = async (m: VoiceModelStatusDto) => {
    setFormError(null);
    setBusyVoiceModelId(m.id);
    try {
      const res = await apiFetch(`/api/voice/models/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({})) as { models?: VoiceModelStatusDto[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.models) setVoiceModels(data.models);
      flash(`Removed downloaded files for ${m.name}.`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to remove voice model');
    } finally {
      setBusyVoiceModelId(null);
    }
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

  const handleTestModelConnection = async () => {
    setFormError(null);
    setModelTestResult(null);
    setModelTesting(true);
    try {
      const res = await apiFetch('/api/config/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: model.trim() || undefined,
          baseUrl: isCliProvider ? undefined : (baseUrl.trim() || undefined),
          cliPath: isCliProvider ? (cliPath.trim() || undefined) : undefined,
          ...(!isCliProvider && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as {
        ok?: boolean;
        provider?: string;
        model?: string;
        latencyMs?: number;
        replyPreview?: string;
        error?: string;
      };
      if (res.ok && data.ok) {
        setModelTestResult({
          ok: true,
          provider: data.provider ?? provider,
          model: data.model ?? (model.trim() || 'default'),
          latencyMs: data.latencyMs,
          replyPreview: data.replyPreview,
        });
      } else {
        setModelTestResult({
          ok: false,
          provider: data.provider ?? provider,
          model: data.model ?? (model.trim() || 'default'),
          latencyMs: data.latencyMs,
          error: data.error ?? `Connection test failed (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      setModelTestResult({
        ok: false,
        provider,
        model: model.trim() || 'default',
        error: err instanceof Error ? err.message : 'Connection test failed',
      });
    } finally {
      setModelTesting(false);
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

  const effectiveCatalog: PolicyCatalogEntryDto[] =
    policyCatalog.length > 0
      ? policyCatalog
      : policies.map(pol => ({
          id: pol.id,
          policy: pol,
          active: true,
          builtIn: false,
          category: 'custom' as const,
          label: pol.id,
          description: `${pol.effect} on ${pol.resource.id}`,
        }));

  const activePolicyCount = effectiveCatalog.filter(e => e.active).length;
  const removedPolicyCount = effectiveCatalog.length - activePolicyCount;
  const missingBuiltInCount = effectiveCatalog.filter(e => e.builtIn && !e.active).length;

  const filteredCatalog = effectiveCatalog.filter(entry => {
    if (policyStatusFilter === 'active' && !entry.active) return false;
    if (policyStatusFilter === 'removed' && entry.active) return false;
    if (policyCategoryFilter !== 'all' && entry.category !== policyCategoryFilter) return false;
    const q = policyQuery.trim().toLowerCase();
    if (!q) return true;
    const ops = Array.isArray(entry.policy.operation)
      ? entry.policy.operation.join(' ')
      : entry.policy.operation;
    const principalText = Object.values(entry.policy.principal ?? {}).join(' ');
    return (
      entry.id.toLowerCase().includes(q)
      || entry.label.toLowerCase().includes(q)
      || entry.description.toLowerCase().includes(q)
      || entry.category.toLowerCase().includes(q)
      || entry.policy.resource.id.toLowerCase().includes(q)
      || ops.toLowerCase().includes(q)
      || principalText.toLowerCase().includes(q)
    );
  });

  const handleTogglePolicy = async (entry: PolicyCatalogEntryDto) => {
    setFormError(null);
    setBusyPolicyId(entry.id);
    try {
      if (entry.active) {
        await onRemovePolicy(entry.id);
        flash(`Removed "${entry.label}" — click Add anytime to re-enable.`);
      } else {
        await onRestorePolicy(entry.id);
        flash(`Added "${entry.label}" back.`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to update policy');
    } finally {
      setBusyPolicyId(null);
    }
  };

  const handleRestoreDefaults = async () => {
    setFormError(null);
    setBusyPolicyId('__restore_defaults__');
    try {
      const count = await onRestoreDefaultPolicies();
      flash(count > 0 ? `Restored ${count} default policy(ies).` : 'All default policies are already active.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to restore default policies');
    } finally {
      setBusyPolicyId(null);
    }
  };

  const handleCreateCustomPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const resourceId = newPolResourceId.trim();
    const ops = newPolOperations.split(',').map(s => s.trim()).filter(Boolean);
    const priority = Number(newPolPriority);
    if (!resourceId || ops.length === 0 || !Number.isFinite(priority)) {
      setFormError('Resource ID, at least one operation, and a valid numeric priority are required.');
      return;
    }
    const rawPrincipal = newPolPrincipal.trim() || 'agent:coder';
    const principal: Record<string, unknown> = rawPrincipal.startsWith('type:')
      ? { type: rawPrincipal.slice('type:'.length).trim() }
      : { id: rawPrincipal };
    const id =
      newPolId.trim()
      || `custom-${newPolEffect}-${resourceId.replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now().toString(36).slice(-4)}`;

    try {
      await onAddPolicy(
        {
          id,
          effect: newPolEffect,
          principal,
          operation: ops.length === 1 ? ops[0]! : ops,
          resource: { id: resourceId },
          priority,
        },
        newPolPersist,
      );
      setNewPolId('');
      setShowAddPolicyForm(false);
      flash(`Added policy "${id}".`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to add policy');
    }
  };

  const knownResourceSuggestions = Array.from(
    new Set([
      ...effectiveCatalog.map(e => e.policy.resource.id),
      ...(coderView?.capabilities ?? []).map(c => c.id),
      ...resources.map(r => r.id),
    ]),
  ).sort();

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
            {effectiveCatalog.length > 0 && (
              <span className="nav-badge">{activePolicyCount}/{effectiveCatalog.length}</span>
            )}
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
                    <select
                      value={provider}
                      onChange={e => {
                        const next = e.target.value as ProviderKind;
                        setProvider(next);
                        if (model && MODEL_PRESETS[provider].some(p => p.id === model) && !MODEL_PRESETS[next].some(p => p.id === model)) {
                          setModel('');
                        }
                      }}
                    >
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
                          ? 'claude-opus-5-5'
                          : provider === 'openai'
                            ? 'gpt-6.2-sol'
                            : provider === 'claude-cli'
                              ? 'opus (or leave blank)'
                              : 'gpt-6.2-sol (or leave blank)'
                      }
                    />
                  </label>
                </div>

                <div className="chip-row">
                  <span className="muted-tiny">Presets:</span>
                  {MODEL_PRESETS[provider].map(p => (
                    <button
                      key={p.id}
                      type="button"
                      title={p.hint}
                      className={`chip-btn ${model === p.id ? 'active' : ''}`}
                      onClick={() => setModel(p.id)}
                    >
                      {p.id}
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

                {modelTestResult && (
                  modelTestResult.ok ? (
                    <div className="callout-info" role="status">
                      <span className="status-dot ok" />
                      <div>
                        <strong>
                          Connected to {modelTestResult.provider} ({modelTestResult.model})
                          {typeof modelTestResult.latencyMs === 'number' ? ` in ${modelTestResult.latencyMs}ms` : ''}
                        </strong>
                        {modelTestResult.replyPreview && <p>&ldquo;{modelTestResult.replyPreview}&rdquo;</p>}
                      </div>
                    </div>
                  ) : (
                    <div className="alert-error" role="alert">
                      <strong>
                        Connection test failed ({modelTestResult.provider} · {modelTestResult.model}):
                      </strong>{' '}
                      {modelTestResult.error}
                    </div>
                  )
                )}

                <div className="form-footer">
                  <span className="muted-tiny">Saved to <code>{settings?.doctor.configPath ?? '~/.config/grantbound/config.json'}</code></span>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn subtle"
                      disabled={modelTesting}
                      onClick={() => void handleTestModelConnection()}
                    >
                      {modelTesting ? 'Testing…' : 'Test Connection'}
                    </button>
                    <button type="submit" className="btn primary" disabled={modelTesting}>
                      Save Settings
                    </button>
                  </div>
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
                          onClick={() => {
                            if (model && MODEL_PRESETS[provider].some(p => p.id === model) && !MODEL_PRESETS[cli.id].some(p => p.id === model)) {
                              setModel('');
                            }
                            setProvider(cli.id);
                          }}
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

          {/* VOICE & DICTATION (1-Click Download + Parakeet / Cohere / Whisper / CLI / Browser) */}
          {activeTab === 'voice' && (
            <div className="stack-list">
              <div className="callout-info">
                <MicIcon size={16} />
                <div>
                  <strong>Private, local microphone dictation — 1-click setup</strong>
                  <p>
                    Click <strong>Download &amp; Configure</strong> on any local speech model below to install its runtime
                    and model weights directly inside Grantbound Studio (no terminal required), then use the microphone
                    button in chat or press <code>Alt+M</code>.
                  </p>
                </div>
              </div>

              {voiceJob && isVoiceJobRunning && (
                <div className="voice-progress-wrap">
                  <div className="voice-progress-head">
                    <strong>{voiceJob.message}</strong>
                    <div className="row-actions">
                      <span className="badge mono">{voiceJob.percent}%</span>
                      <button type="button" className="btn subtle" onClick={() => void handleCancelVoiceInstall()}>
                        Cancel
                      </button>
                    </div>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${Math.max(4, voiceJob.percent)}%` }} />
                  </div>
                </div>
              )}

              {voiceJob && voiceJob.phase === 'error' && voiceJob.error && (
                <div className="alert-error">
                  <strong>Setup error ({voiceJob.modelId}):</strong> {voiceJob.error}
                </div>
              )}

              <div className="section-subhead">
                <span>One-Click Local Speech Models</span>
                <span className="muted-tiny">Downloaded to ~/.config/grantbound/voice/ and auto-configured</span>
              </div>
              <div className="card-grid">
                {voiceModels.map(m => {
                  const isInstallingThis = isVoiceJobRunning && voiceJob?.modelId === m.id;
                  const isBusy = isVoiceJobRunning || busyVoiceModelId === m.id;
                  return (
                    <div
                      key={m.id}
                      className={`panel-card voice-model-card ${m.active ? 'active-card' : ''} ${!m.supported ? 'unsupported' : ''}`}
                    >
                      <div className="form-stack">
                        <div className="panel-card-header">
                          <div className="connector-title-wrap">
                            <span className={`status-dot ${m.active ? 'ok' : m.installed ? 'warn' : 'off'}`} />
                            <strong>{m.name}</strong>
                          </div>
                          <div className="row-actions">
                            {m.recommended && <span className="badge allow">Recommended</span>}
                            <span className="badge mono">{m.sizeLabel}</span>
                          </div>
                        </div>
                        <p className="card-desc">{m.description}</p>
                      </div>

                      <div className="voice-model-footer">
                        <div className="row-actions">
                          <span className="badge">{m.provider}</span>
                          {m.active ? (
                            <span className="badge allow">Active</span>
                          ) : m.installed ? (
                            <span className="badge">Installed</span>
                          ) : null}
                        </div>
                        <div className="row-actions">
                          {m.canDelete && !isVoiceJobRunning && (
                            <button
                              type="button"
                              className="icon-btn"
                              title="Delete downloaded model files"
                              disabled={isBusy}
                              onClick={() => void handleDeleteVoiceModel(m)}
                            >
                              <TrashIcon size={13} />
                            </button>
                          )}
                          {!m.supported ? (
                            <button type="button" className="btn subtle" disabled title={m.unsupportedReason}>
                              {m.unsupportedReason ?? 'Unsupported'}
                            </button>
                          ) : isInstallingThis ? (
                            <button type="button" className="btn subtle" disabled>
                              Installing ({voiceJob?.percent ?? 0}%)…
                            </button>
                          ) : m.active ? (
                            <button type="button" className="btn subtle" disabled>
                              Active
                            </button>
                          ) : m.installed ? (
                            <button
                              type="button"
                              className="btn primary"
                              disabled={isBusy}
                              onClick={() => void handleUseVoiceModel(m)}
                            >
                              Use Model
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn primary"
                              disabled={isBusy}
                              onClick={() => void handleInstallVoiceModel(m.id)}
                            >
                              Download &amp; Configure
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="section-subhead">
                <span>External HTTP Servers &amp; Manual Presets</span>
                <span className="muted-tiny">For Cohere Transcribe, Speaches, NIM, or your own server</span>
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

          {/* ADVANCED: POLICIES CATALOG, DELEGATIONS, RESOURCES */}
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

              <div className="panel-card form-stack">
                <div className="panel-card-header">
                  <div>
                    <strong>Grantbound Policies ({activePolicyCount} active{removedPolicyCount > 0 ? ` · ${removedPolicyCount} removed` : ''})</strong>
                    <div className="muted-tiny">
                      All built-in and custom policies are listed below so you can remove or add any policy back in one click.
                    </div>
                  </div>
                  <div className="row-actions">
                    {missingBuiltInCount > 0 && (
                      <button
                        type="button"
                        className="btn subtle"
                        disabled={busyPolicyId !== null}
                        onClick={() => void handleRestoreDefaults()}
                      >
                        <UndoIcon size={13} /> Restore Defaults ({missingBuiltInCount})
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn ${showAddPolicyForm ? 'subtle' : 'primary'}`}
                      onClick={() => setShowAddPolicyForm(v => !v)}
                    >
                      <PlusIcon size={13} /> {showAddPolicyForm ? 'Cancel' : 'Add Custom Policy'}
                    </button>
                  </div>
                </div>

                {showAddPolicyForm && (
                  <form className="policy-create-form form-stack" onSubmit={e => void handleCreateCustomPolicy(e)}>
                    <div className="form-row-2">
                      <label className="field">
                        <span>Effect</span>
                        <select
                          value={newPolEffect}
                          onChange={e => setNewPolEffect(e.target.value as 'allow' | 'deny')}
                        >
                          <option value="allow">allow</option>
                          <option value="deny">deny</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>Principal <em className="muted">(subject ID or <code>type:agent</code>)</em></span>
                        <input
                          value={newPolPrincipal}
                          onChange={e => setNewPolPrincipal(e.target.value)}
                          placeholder="agent:coder"
                          required
                        />
                      </label>
                    </div>
                    <div className="form-row-2">
                      <label className="field">
                        <span>Resource / Capability ID</span>
                        <input
                          list="policy-resource-suggestions"
                          value={newPolResourceId}
                          onChange={e => setNewPolResourceId(e.target.value)}
                          placeholder="workspace.bash, workspace.write, artifact:file:**"
                          required
                        />
                        <datalist id="policy-resource-suggestions">
                          {knownResourceSuggestions.map(id => (
                            <option key={id} value={id} />
                          ))}
                        </datalist>
                      </label>
                      <label className="field">
                        <span>Operations <em className="muted">(comma-separated)</em></span>
                        <input
                          value={newPolOperations}
                          onChange={e => setNewPolOperations(e.target.value)}
                          placeholder="discover, inspect, execute"
                          required
                        />
                      </label>
                    </div>
                    <div className="form-row-2">
                      <label className="field">
                        <span>Policy ID <em className="muted">(optional — auto-generated if blank)</em></span>
                        <input
                          value={newPolId}
                          onChange={e => setNewPolId(e.target.value)}
                          placeholder="custom-deny-workspace.bash"
                        />
                      </label>
                      <label className="field">
                        <span>Priority <em className="muted">(higher wins; external-input guardrail is 50)</em></span>
                        <input
                          type="number"
                          value={newPolPriority}
                          onChange={e => setNewPolPriority(e.target.value)}
                          required
                        />
                      </label>
                    </div>
                    <div className="form-footer">
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={newPolPersist}
                          onChange={e => setNewPolPersist(e.target.checked)}
                        />
                        <span>Persist in workspace database (survives restarts)</span>
                      </label>
                      <button type="submit" className="btn primary">Save Policy</button>
                    </div>
                  </form>
                )}

                <div className="filter-row">
                  <input
                    value={policyQuery}
                    onChange={e => setPolicyQuery(e.target.value)}
                    placeholder="Filter policies by name, ID, resource, or principal…"
                  />
                  <span className="muted-tiny">{filteredCatalog.length} / {effectiveCatalog.length}</span>
                </div>

                <div className="policy-filter-bar">
                  <div className="chip-row">
                    <button
                      type="button"
                      className={`chip-btn ${policyStatusFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setPolicyStatusFilter('all')}
                    >
                      All ({effectiveCatalog.length})
                    </button>
                    <button
                      type="button"
                      className={`chip-btn ${policyStatusFilter === 'active' ? 'active' : ''}`}
                      onClick={() => setPolicyStatusFilter('active')}
                    >
                      Active ({activePolicyCount})
                    </button>
                    <button
                      type="button"
                      className={`chip-btn ${policyStatusFilter === 'removed' ? 'active' : ''}`}
                      onClick={() => setPolicyStatusFilter('removed')}
                    >
                      Removed ({removedPolicyCount})
                    </button>
                  </div>
                  <div className="chip-row">
                    {(
                      [
                        ['all', 'All types'],
                        ['capability', 'Tools'],
                        ['guardrail', 'Guardrails'],
                        ['resource', 'Resources'],
                        ['mode', 'Mode'],
                        ['allowlist', 'Allowlist'],
                        ['custom', 'Custom'],
                      ] as Array<['all' | PolicyCategory, string]>
                    ).map(([cat, label]) => {
                      const count = cat === 'all'
                        ? effectiveCatalog.length
                        : effectiveCatalog.filter(e => e.category === cat).length;
                      if (cat !== 'all' && count === 0) return null;
                      return (
                        <button
                          key={cat}
                          type="button"
                          className={`chip-btn ${policyCategoryFilter === cat ? 'active' : ''}`}
                          onClick={() => setPolicyCategoryFilter(cat)}
                        >
                          {label} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {filteredCatalog.length === 0 ? (
                <div className="empty-card">No policies match the current filter.</div>
              ) : (
                filteredCatalog.map(entry => {
                  const p = entry.policy;
                  const ops = Array.isArray(p.operation) ? p.operation.join(', ') : p.operation;
                  const principalText =
                    typeof p.principal?.id === 'string'
                      ? p.principal.id
                      : typeof p.principal?.type === 'string'
                        ? `type:${p.principal.type}`
                        : 'any';
                  const isBusy = busyPolicyId === entry.id || busyPolicyId === '__restore_defaults__';
                  return (
                    <div
                      key={entry.id}
                      className={`rule-card ${entry.active ? '' : 'inactive'}`}
                    >
                      <div className="rule-card-body">
                        <div className="connector-title-wrap">
                          <span className={`status-dot ${entry.active ? 'ok' : 'off'}`} />
                          <span className="rule-card-title">{entry.label}</span>
                          <span className={`badge ${entry.active ? 'allow' : ''}`}>
                            {entry.active ? 'Active' : 'Removed'}
                          </span>
                          <span className="badge">{entry.category}</span>
                          <span className={`badge mono ${p.effect === 'deny' ? 'danger' : ''}`}>
                            {p.effect} · P{p.priority}
                          </span>
                        </div>
                        <div className="muted-tiny">{entry.description}</div>
                        <div className="rule-card-meta">
                          <code className="policy-id-chip">{p.id}</code>
                          <span className="muted-tiny mono">
                            {principalText} · {ops} → {p.resource.id}
                          </span>
                          {(p.obligations?.length ?? 0) > 0 && (
                            <span className="badge warn">
                              {p.obligations!.map(o => o.type.replace(/_/g, ' ')).join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`btn ${entry.active ? 'subtle' : 'primary'}`}
                        disabled={isBusy}
                        onClick={() => void handleTogglePolicy(entry)}
                      >
                        {entry.active ? (
                          'Remove'
                        ) : (
                          <>
                            <PlusIcon size={13} /> Add
                          </>
                        )}
                      </button>
                    </div>
                  );
                })
              )}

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
