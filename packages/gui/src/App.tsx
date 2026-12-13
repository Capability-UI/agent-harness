import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, apiJson, basenamePath, eventsToFeed, summarizeToolAction } from './api';
import { ChatView } from './components/ChatView';
import { ConnectorsPage } from './components/ConnectorsPage';
import { MemoriesPage } from './components/MemoriesPage';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar } from './components/Sidebar';
import type { AgentViewDto, AuthorizedViewDto } from './grantbound-renderer';
import type {
  AllowlistRuleDto,
  ApprovalMode,
  BeforeInstallPromptEvent,
  ConnectorDto,
  DelegationDto,
  FeedItem,
  HealthDto,
  InstructionsSnapshotDto,
  MemorySnapshotDto,
  NavSection,
  PendingApproval,
  PolicyCatalogEntryDto,
  PolicyDto,
  ReceiptDto,
  ResourceDto,
  SecretMetaDto,
  SessionDetailDto,
  SessionSummaryDto,
  SettingsTab,
  StudioSettingsDto,
  SubagentDto,
  VarDto,
} from './types';

export function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = window.localStorage.getItem('gb-studio-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch { /* ignore */ }
    return 'dark';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [nav, setNav] = useState<NavSection>('chat');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');

  // Core workspace data
  const [health, setHealth] = useState<HealthDto | null>(null);
  const [settings, setSettings] = useState<StudioSettingsDto | null>(null);
  const [sessions, setSessions] = useState<SessionSummaryDto[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState<ApprovalMode>('ask');
  const [sessionTitle, setSessionTitle] = useState('New Chat');
  const [chatMode, setChatMode] = useState<ApprovalMode>('ask');
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [runningSessions, setRunningSessions] = useState<Set<string>>(() => new Set());

  // Grantbound state
  const [coderView, setCoderView] = useState<AuthorizedViewDto | null>(null);
  const [humanView, setHumanView] = useState<AuthorizedViewDto | null>(null);
  const [allowlistRules, setAllowlistRules] = useState<AllowlistRuleDto[]>([]);
  const [policies, setPolicies] = useState<PolicyDto[]>([]);
  const [policyCatalog, setPolicyCatalog] = useState<PolicyCatalogEntryDto[]>([]);
  const [delegations, setDelegations] = useState<DelegationDto[]>([]);
  const [receipts, setReceipts] = useState<ReceiptDto[]>([]);
  const [resources, setResources] = useState<ResourceDto[]>([]);
  const [views, setViews] = useState<AgentViewDto[]>([]);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [secrets, setSecrets] = useState<SecretMetaDto[]>([]);
  const [vars, setVars] = useState<VarDto[]>([]);

  // Connectors & Memories
  const [connectors, setConnectors] = useState<ConnectorDto[]>([]);
  const [memorySnapshot, setMemorySnapshot] = useState<MemorySnapshotDto | null>(null);
  const [instructions, setInstructions] = useState<InstructionsSnapshotDto | null>(null);
  const [subagents, setSubagents] = useState<SubagentDto[]>([]);

  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);

  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('gb-studio-theme', theme);
    } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    const onInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onInstallPrompt);
  }, []);

  const reversibleIds = useMemo(
    () => new Set(receipts.filter(r => r.reversibleBy && r.status === 'succeeded').map(r => r.id)),
    [receipts],
  );
  const reversibleIdsRef = useRef<Set<string>>(reversibleIds);
  reversibleIdsRef.current = reversibleIds;

  const refreshAll = useCallback(async (sessionOverride?: string | null) => {
    const sid = sessionOverride !== undefined ? sessionOverride : activeSessionRef.current;
    const viewQuery = sid ? `/api/view?sessionId=${encodeURIComponent(sid)}` : '/api/view';

    const [
      h,
      cfg,
      sessRes,
      v,
      hv,
      al,
      p,
      r,
      res,
      d,
      vw,
      ap,
      sc,
      vr,
      conn,
      mem,
      inst,
      sub,
    ] = await Promise.all([
      apiJson<HealthDto>('/api/health'),
      apiJson<StudioSettingsDto>('/api/config').catch(() => null),
      apiJson<{ sessions: SessionSummaryDto[] }>('/api/sessions').catch(() => ({ sessions: [] })),
      apiJson<AuthorizedViewDto>(viewQuery).catch(() => null),
      apiJson<AuthorizedViewDto>('/api/view?subject=human').catch(() => null),
      apiJson<{ rules: AllowlistRuleDto[] }>('/api/allowlist').catch(() => ({ rules: [] })),
      apiJson<{ policies: PolicyDto[]; catalog?: PolicyCatalogEntryDto[] }>('/api/policies').catch(() => ({
        policies: [],
        catalog: [],
      })),
      apiJson<{ receipts: ReceiptDto[] }>('/api/receipts').catch(() => ({ receipts: [] })),
      apiJson<{ resources: ResourceDto[] }>('/api/resources').catch(() => ({ resources: [] })),
      apiJson<{ delegations: DelegationDto[] }>('/api/delegations').catch(() => ({ delegations: [] })),
      apiJson<{ views: AgentViewDto[] }>('/api/views').catch(() => ({ views: [] })),
      apiJson<{ approvals: PendingApproval[] }>('/api/approvals').catch(() => ({ approvals: [] })),
      apiJson<{ secrets: SecretMetaDto[] }>('/api/secrets').catch(() => ({ secrets: [] })),
      apiJson<{ vars: VarDto[] }>('/api/vars').catch(() => ({ vars: [] })),
      apiJson<{ connectors: ConnectorDto[] }>('/api/connectors').catch(() => ({ connectors: [] })),
      apiJson<MemorySnapshotDto>('/api/memory').catch(() => null),
      apiJson<InstructionsSnapshotDto>('/api/instructions').catch(() => null),
      apiJson<{ subagents: SubagentDto[] }>('/api/subagents').catch(() => ({ subagents: [] })),
    ]);

    setHealth(h);
    if (cfg) {
      setSettings(cfg);
      if (cfg.config.theme === 'dark' || cfg.config.theme === 'light') {
        setTheme(cfg.config.theme);
      }
      if (!sid) {
        setDraftMode(prev => prev || cfg.defaultMode || h.mode);
      }
    }
    setSessions(sessRes.sessions ?? []);
    setCoderView(v);
    setHumanView(hv);
    setAllowlistRules(al.rules ?? []);
    setPolicies(p.policies ?? []);
    setPolicyCatalog(
      p.catalog
      ?? (p.policies ?? []).map(pol => ({
        id: pol.id,
        policy: pol,
        active: true,
        builtIn: false,
        category: 'custom' as const,
        label: pol.id,
        description: `${pol.effect} on ${pol.resource.id}`,
      })),
    );
    setReceipts((r.receipts ?? []).slice().reverse());
    setResources(res.resources ?? []);
    setDelegations(d.delegations ?? []);
    setViews(vw.views ?? []);
    setApprovals(ap.approvals ?? []);
    setSecrets(sc.secrets ?? []);
    setVars(vr.vars ?? []);
    setConnectors(conn.connectors ?? []);
    setMemorySnapshot(mem);
    setInstructions(inst);
    setSubagents(sub.subagents ?? []);
  }, []);

  const loadSession = useCallback(async (sessionId: string, knownReversible?: Set<string>) => {
    const detail = await apiJson<SessionDetailDto>(`/api/sessions/${encodeURIComponent(sessionId)}`);
    setActiveSessionId(sessionId);
    setSessionTitle(detail.title || 'New Chat');
    setChatMode(detail.approvalMode);
    setStreamingText('');
    setStreamingReasoning('');
    setFeed(eventsToFeed(detail.events, knownReversible ?? reversibleIdsRef.current));
    setNav('chat');
    // Refresh AuthorizedView scoped to this chat
    const v = await apiJson<AuthorizedViewDto>(`/api/view?sessionId=${encodeURIComponent(sessionId)}`).catch(() => null);
    if (v) setCoderView(v);
  }, []);

  // Initial load + SSE event stream
  useEffect(() => {
    let mounted = true;
    void (async () => {
      await refreshAll(null);
      if (!mounted) return;
      const [h, sessRes, recRes] = await Promise.all([
        apiJson<HealthDto>('/api/health').catch(() => null),
        apiJson<{ sessions: SessionSummaryDto[] }>('/api/sessions').catch(() => ({ sessions: [] })),
        apiJson<{ receipts: ReceiptDto[] }>('/api/receipts').catch(() => ({ receipts: [] })),
      ]);
      if (!mounted) return;
      if (h) {
        setDraftMode(h.mode);
        setChatMode(h.mode);
      }
      const first = (sessRes.sessions ?? [])[0];
      if (first) {
        const revSet = new Set(
          (recRes.receipts ?? []).filter(r => r.reversibleBy && r.status === 'succeeded').map(r => r.id),
        );
        await loadSession(first.runId, revSet);
      }
    })();

    const es = new EventSource('/api/events', { withCredentials: true });
    es.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        const currentSid = activeSessionRef.current;

        if (msg.type === 'session_started' && msg.sessionId) {
          setRunningSessions(prev => new Set(prev).add(msg.sessionId));
          if (msg.sessionId === currentSid && msg.mode) {
            setChatMode(msg.mode as ApprovalMode);
          }
        } else if (msg.type === 'text_delta' && msg.sessionId === currentSid) {
          setStreamingText(prev => prev + msg.text);
        } else if (msg.type === 'reasoning_delta' && msg.sessionId === currentSid) {
          setStreamingReasoning(prev => prev + msg.text);
        } else if (msg.type === 'tool_start' && msg.sessionId === currentSid) {
          setFeed(prev => [
            ...prev,
            {
              id: `tool-${msg.callId}`,
              kind: 'tool',
              text: summarizeToolAction(msg.name, msg.arguments),
              toolName: msg.name,
              toolArgs: msg.arguments,
              toolStatus: 'running',
            },
          ]);
        } else if (msg.type === 'tool_end') {
          if (msg.sessionId === currentSid) {
            setFeed(prev => {
              const idx = prev.findIndex(item => item.id === `tool-${msg.callId}`);
              const updated: FeedItem = {
                id: `tool-${msg.callId}`,
                kind: 'tool',
                text: summarizeToolAction(msg.name, idx >= 0 ? prev[idx]!.toolArgs : undefined),
                toolName: msg.name,
                toolArgs: idx >= 0 ? prev[idx]!.toolArgs : undefined,
                toolOutput: msg.observation,
                toolStatus:
                  msg.receipt?.status === 'succeeded'
                    ? 'succeeded'
                    : msg.receipt?.status === 'denied'
                      ? 'denied'
                      : 'failed',
                receiptId: msg.receipt?.id,
                reversible: Boolean(msg.receipt?.reversibleBy && msg.receipt?.status === 'succeeded'),
              };
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = updated;
                return copy;
              }
              return [...prev, updated];
            });
          }
          void refreshAll();
        } else if (msg.type === 'approval_required') {
          setApprovals(prev => {
            if (prev.some(a => a.approval.requestId === msg.approval.requestId)) return prev;
            return [...prev, { sessionId: msg.sessionId, approval: msg.approval }];
          });
        } else if (msg.type === 'approval_resolved') {
          setApprovals(prev => prev.filter(a => a.approval.requestId !== msg.requestId));
          void refreshAll();
        } else if (msg.type === 'view_emitted') {
          setViews(prev => [...prev, msg.view]);
          void refreshAll();
        } else if (msg.type === 'view_invalidated') {
          void refreshAll();
        } else if (msg.type === 'run_finished') {
          if (msg.sessionId) {
            setRunningSessions(prev => {
              const next = new Set(prev);
              next.delete(msg.sessionId);
              return next;
            });
          }
          if (msg.sessionId === currentSid) {
            setStreamingText('');
            setStreamingReasoning('');
            if (msg.result?.text) {
              setFeed(prev => [...prev, { id: `fin-${Date.now()}`, kind: 'assistant', text: msg.result.text }]);
            }
          }
          void refreshAll();
        } else if (msg.type === 'error') {
          if (msg.sessionId) {
            setRunningSessions(prev => {
              const next = new Set(prev);
              next.delete(msg.sessionId);
              return next;
            });
          }
          if (!msg.sessionId || msg.sessionId === currentSid) {
            setStreamingText('');
            setStreamingReasoning('');
            setFeed(prev => [...prev, { id: `err-${Date.now()}`, kind: 'error', text: msg.message }]);
          }
        }
      } catch {
        // ignore SSE parse errors
      }
    };
    return () => {
      mounted = false;
      es.close();
    };
  }, [refreshAll, loadSession]);

  // Actions
  const handleNewChat = () => {
    const defaultM = settings?.defaultMode ?? health?.mode ?? 'ask';
    setActiveSessionId(null);
    setSessionTitle('New Chat');
    setDraftMode(defaultM);
    setChatMode(defaultM);
    setFeed([]);
    setStreamingText('');
    setStreamingReasoning('');
    setNav('chat');
  };

  const handleSendPrompt = async (trimmed: string) => {
    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      const created = await apiJson<{ session: { runId: string; approvalMode?: ApprovalMode } }>('/api/sessions/new', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: trimmed.replace(/\s+/g, ' ').slice(0, 72),
          approvalMode: draftMode,
        }),
      });
      targetSessionId = created.session.runId;
      activeSessionRef.current = targetSessionId;
      setActiveSessionId(targetSessionId);
      setSessionTitle(trimmed.replace(/\s+/g, ' ').slice(0, 72));
      setChatMode(created.session.approvalMode ?? draftMode);
    }

    setFeed(prev => [...prev, { id: `u-${Date.now()}`, kind: 'user', text: trimmed }]);
    setRunningSessions(prev => new Set(prev).add(targetSessionId!));

    await apiFetch(`/api/sessions/${encodeURIComponent(targetSessionId)}/message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: trimmed, approvalMode: chatMode }),
    });
    void refreshAll(targetSessionId);
  };

  const handleCancelRun = async () => {
    if (!activeSessionId) return;
    await apiFetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/cancel`, { method: 'POST' });
    setRunningSessions(prev => {
      const next = new Set(prev);
      next.delete(activeSessionId);
      return next;
    });
  };

  const handleChangeChatMode = async (mode: ApprovalMode) => {
    setChatMode(mode);
    if (!activeSessionId) {
      setDraftMode(mode);
      return;
    }
    await apiJson(`/api/sessions/${encodeURIComponent(activeSessionId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalMode: mode }),
    });
    await refreshAll(activeSessionId);
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    await apiJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    if (sessionId === activeSessionId) setSessionTitle(title);
    await refreshAll();
  };

  const handleForkSession = async (sessionId: string) => {
    const res = await apiJson<{ sessionId: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST',
    });
    await refreshAll(res.sessionId);
    await loadSession(res.sessionId);
  };

  const handleDeleteSession = async (sessionId: string) => {
    await apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    if (sessionId === activeSessionId) {
      handleNewChat();
    }
    await refreshAll();
  };

  const handleResolveApproval = async (
    requestId: string,
    body: {
      approved: boolean;
      alwaysAllow?: 'session' | 'workspace';
      commandPrefix?: string;
      pathPrefix?: string;
    },
  ) => {
    await apiFetch(`/api/approvals/${requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Reload active chat mode in case "Always allow" transitioned strict `ask` -> `allowlist`
    if (activeSessionId) {
      const detail = await apiJson<SessionDetailDto>(`/api/sessions/${encodeURIComponent(activeSessionId)}`).catch(() => null);
      if (detail) setChatMode(detail.approvalMode);
    }
    await refreshAll();
  };

  const handleReverseReceipt = async (receiptId: string) => {
    await apiFetch(`/api/receipts/${encodeURIComponent(receiptId)}/reverse`, { method: 'POST' });
    setFeed(prev =>
      prev.map(item => (item.receiptId === receiptId ? { ...item, reversible: false } : item)),
    );
    await refreshAll();
  };

  const handleRunViewAction = async (capability: string, input: Record<string, unknown>, actionToken?: string) => {
    await apiFetch('/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capability, input, actionToken }),
    });
    await refreshAll();
  };

  // Allowlist CRUD
  const handleCreateAllowlistRule = async (input: {
    capabilityId: string;
    commandPrefix?: string;
    pathPrefix?: string;
    scope: 'workspace' | 'session';
    sessionId?: string;
  }) => {
    await apiJson('/api/allowlist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    await refreshAll();
  };

  const handleUpdateAllowlistRule = async (
    id: string,
    input: {
      capabilityId: string;
      commandPrefix?: string;
      pathPrefix?: string;
      scope: 'workspace' | 'session';
      sessionId?: string;
    },
  ) => {
    await apiJson(`/api/allowlist/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    await refreshAll();
  };

  const handleDeleteAllowlistRule = async (id: string) => {
    await apiFetch(`/api/allowlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await refreshAll();
  };

  // Connectors CRUD
  const handleSaveConnector = async (payload: {
    name: string;
    url: string;
    headers: Record<string, string>;
    allow: string[];
    defaultConfirmation: 'none' | 'explicit' | 'human_review';
    enabled: boolean;
    description?: string;
    isEdit?: boolean;
  }) => {
    const endpoint = payload.isEdit
      ? `/api/connectors/${encodeURIComponent(payload.name)}`
      : '/api/connectors';
    await apiJson(endpoint, {
      method: payload.isEdit ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await refreshAll();
  };

  const handleDeleteConnector = async (name: string) => {
    await apiFetch(`/api/connectors/${encodeURIComponent(name)}`, { method: 'DELETE' });
    await refreshAll();
  };

  const handleTestConnector = async (name: string) => {
    await apiJson(`/api/connectors/${encodeURIComponent(name)}/test`, { method: 'POST' });
    await refreshAll();
  };

  const handleReloadConnectors = async () => {
    await apiJson('/api/connectors/reload', { method: 'POST' });
    await refreshAll();
  };

  // Memories & Instructions
  const handleSaveMemory = async (patch: { memory?: unknown; progress?: string; subject?: string }) => {
    const updated = await apiJson<MemorySnapshotDto>('/api/memory', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    setMemorySnapshot(updated);
  };

  const handleSaveInstructions = async (patch: { agentsMd?: string; systemPrompt?: string }) => {
    const updated = await apiJson<InstructionsSnapshotDto>('/api/instructions', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    setInstructions(updated);
  };

  // Settings, Secrets, Vars
  const handleUpdateSettings = async (patch: Parameters<typeof SettingsPage>[0]['onUpdateSettings'] extends (p: infer P) => Promise<void> ? P : never) => {
    const updated = await apiJson<StudioSettingsDto>('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    setSettings(updated);
    await refreshAll();
  };

  const handleSaveSecret = async (payload: { name: string; value: string; scope: 'workspace' | 'global'; allow: string[] }) => {
    await apiJson('/api/secrets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await refreshAll();
  };

  const handleDeleteSecret = async (name: string, scope: 'workspace' | 'global') => {
    await apiFetch(`/api/secrets/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
    await refreshAll();
  };

  const handleSaveVar = async (payload: { name: string; value: string; scope: 'workspace' | 'global' }) => {
    await apiJson('/api/vars', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await refreshAll();
  };

  const handleDeleteVar = async (name: string, scope: 'workspace' | 'global') => {
    await apiFetch(`/api/vars/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
    await refreshAll();
  };

  const workspacePath = settings?.workspace ?? health?.workspace ?? '';
  const workspaceName = settings?.workspaceName ?? basenamePath(workspacePath || 'Workspace');
  const providerDisplay = (p?: string) =>
    p === 'claude-cli' ? 'Claude Code CLI' : p === 'codex-cli' ? 'Codex CLI' : p ?? 'model';
  const modelLabel = settings?.config.model
    ? `${providerDisplay(settings.config.provider)} · ${settings.config.model}`
    : settings?.config.provider
      ? providerDisplay(settings.config.provider)
      : 'Default model';
  const modelConfigured = Boolean(settings?.activeModelConfigured ?? settings?.doctor.providerConfigured);
  const isRunning = Boolean(activeSessionId && runningSessions.has(activeSessionId));

  return (
    <div className="studio-shell">
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(v => !v)}
        workspacePath={workspacePath}
        recentWorkspaces={settings?.recentWorkspaces ?? []}
        sessions={sessions}
        activeSessionId={activeSessionId}
        activeNav={nav}
        connectorsCount={connectors.filter(c => c.enabled).length}
        pendingApprovalCount={approvals.length}
        installEvent={installEvent}
        onTriggerInstall={() => {
          if (!installEvent) return;
          void installEvent.prompt().then(() => setInstallEvent(null));
        }}
        onNewChat={handleNewChat}
        onSelectSession={id => void loadSession(id)}
        onRenameSession={handleRenameSession}
        onForkSession={handleForkSession}
        onDeleteSession={handleDeleteSession}
        onSelectNav={next => setNav(next)}
        onOpenFolder={window.grantboundDesktop?.openWorkspace ? () => void window.grantboundDesktop?.openWorkspace?.() : undefined}
        onSwitchWorkspace={window.grantboundDesktop?.switchWorkspace ? dir => void window.grantboundDesktop?.switchWorkspace?.(dir) : undefined}
      />

      <main className="studio-main">
        {nav === 'chat' && (
          <ChatView
            workspaceName={workspaceName}
            sessionId={activeSessionId}
            sessionTitle={sessionTitle}
            chatMode={chatMode}
            allowlistCount={allowlistRules.length}
            modelLabel={modelLabel}
            modelConfigured={modelConfigured}
            voiceConfig={settings?.config.voice}
            isRunning={isRunning}
            feed={feed}
            streamingText={streamingText}
            streamingReasoning={streamingReasoning}
            approvals={approvals}
            views={views}
            humanView={humanView}
            receipts={receipts}
            onSendPrompt={handleSendPrompt}
            onCancelRun={handleCancelRun}
            onChangeChatMode={handleChangeChatMode}
            onRenameChat={title => (activeSessionId ? handleRenameSession(activeSessionId, title) : Promise.resolve())}
            onResolveApproval={handleResolveApproval}
            onReverseReceipt={handleReverseReceipt}
            onRunViewAction={handleRunViewAction}
            onOpenAllowlistSettings={() => {
              setSettingsTab('permissions');
              setNav('settings');
            }}
            onOpenModelSettings={() => {
              setSettingsTab('general');
              setNav('settings');
            }}
            onOpenVoiceSettings={() => {
              setSettingsTab('voice');
              setNav('settings');
            }}
          />
        )}

        {nav === 'connectors' && (
          <ConnectorsPage
            connectors={connectors}
            secrets={secrets}
            onSaveConnector={handleSaveConnector}
            onDeleteConnector={handleDeleteConnector}
            onTestConnector={handleTestConnector}
            onReloadConnectors={handleReloadConnectors}
            onOpenSecretsSettings={() => {
              setSettingsTab('secrets');
              setNav('settings');
            }}
          />
        )}

        {nav === 'memories' && (
          <MemoriesPage
            memorySnapshot={memorySnapshot}
            instructions={instructions}
            subagents={subagents}
            onSaveMemory={handleSaveMemory}
            onSaveInstructions={handleSaveInstructions}
          />
        )}

        {nav === 'settings' && (
          <SettingsPage
            activeTab={settingsTab}
            onSelectTab={setSettingsTab}
            theme={theme}
            onChangeTheme={setTheme}
            settings={settings}
            activeSessionId={activeSessionId}
            coderView={coderView}
            allowlistRules={allowlistRules}
            policies={policies}
            policyCatalog={policyCatalog}
            delegations={delegations}
            resources={resources}
            receipts={receipts}
            secrets={secrets}
            vars={vars}
            onUpdateSettings={handleUpdateSettings}
            onRefreshSettings={() => refreshAll()}
            onCreateAllowlistRule={handleCreateAllowlistRule}
            onUpdateAllowlistRule={handleUpdateAllowlistRule}
            onDeleteAllowlistRule={handleDeleteAllowlistRule}
            onSaveSecret={handleSaveSecret}
            onDeleteSecret={handleDeleteSecret}
            onSaveVar={handleSaveVar}
            onDeleteVar={handleDeleteVar}
            onReverseReceipt={handleReverseReceipt}
            onAddPolicy={async (policy, persist) => {
              const res = await apiFetch('/api/policies', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ policy, persist }),
              });
              if (!res.ok) {
                const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as { error?: string };
                throw new Error(err.error ?? `HTTP ${res.status}`);
              }
              await refreshAll();
            }}
            onRemovePolicy={async id => {
              await apiFetch(`/api/policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
              await refreshAll();
            }}
            onRestorePolicy={async id => {
              const res = await apiFetch(`/api/policies/${encodeURIComponent(id)}/restore`, { method: 'POST' });
              if (!res.ok) {
                const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as { error?: string };
                throw new Error(err.error ?? `HTTP ${res.status}`);
              }
              await refreshAll();
            }}
            onRestoreDefaultPolicies={async () => {
              const res = await apiFetch('/api/policies/restore-defaults', { method: 'POST' });
              const data = await res.json().catch(() => ({ restored: 0 })) as { restored?: number };
              await refreshAll();
              return data.restored ?? 0;
            }}
            onRevokeDelegation={async id => {
              await apiFetch(`/api/delegations/${encodeURIComponent(id)}`, { method: 'DELETE' });
              await refreshAll();
            }}
          />
        )}
      </main>
    </div>
  );
}
