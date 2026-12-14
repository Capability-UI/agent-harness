import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiJson, basenamePath, eventsToFeed, summarizeToolAction } from './api';
import { ChatView } from './components/ChatView';
import { Sidebar } from './components/Sidebar';
import { WorkspaceModal, type WorkspaceModalMode } from './components/WorkspaceModal';

const ConnectorsPage = lazy(() => import('./components/ConnectorsPage').then(m => ({ default: m.ConnectorsPage })));
const MemoriesPage = lazy(() => import('./components/MemoriesPage').then(m => ({ default: m.MemoriesPage })));
const SettingsPage = lazy(() => import('./components/SettingsPage').then(m => ({ default: m.SettingsPage })));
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
  const [workspaceModal, setWorkspaceModal] = useState<WorkspaceModalMode | null>(null);

  // Auth & global banners
  const [authNeeded, setAuthNeeded] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);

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
  const streamingTextRef = useRef('');
  streamingTextRef.current = streamingText;
  const userInteractedRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setGlobalNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setGlobalNotice(null), 3200);
  }, []);

  const reportError = useCallback((err: unknown, fallback: string) => {
    const message = err instanceof Error ? err.message : fallback;
    if (message.toLowerCase().includes('unauthorized')) {
      setAuthNeeded(true);
    }
    setGlobalError(message);
  }, []);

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

    let h: HealthDto;
    try {
      h = await apiJson<HealthDto>('/api/health');
    } catch (err) {
      setGlobalError(err instanceof Error ? `Cannot reach Grantbound Studio server: ${err.message}` : 'Cannot reach Grantbound Studio server');
      return null;
    }

    setHealth(h);
    if (h.authRequired && h.authenticated === false) {
      setAuthNeeded(true);
      return { health: h, sessions: [] as SessionSummaryDto[], receipts: [] as ReceiptDto[] };
    }
    setAuthNeeded(false);

    const [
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
      apiJson<StudioSettingsDto>('/api/config').catch(() => null),
      apiJson<{ sessions: SessionSummaryDto[] }>('/api/sessions').catch(() => ({ sessions: [] })),
      apiJson<AuthorizedViewDto>(viewQuery).catch(() => null),
      apiJson<AuthorizedViewDto>('/api/view?subject=human').catch(() => null),
      apiJson<{ rules: AllowlistRuleDto[] }>('/api/allowlist').catch(() => ({ rules: [] })),
      apiJson<{ policies: PolicyDto[]; catalog?: PolicyCatalogEntryDto[] }>('/api/policies').catch(() => ({
        policies: [],
        catalog: [],
      })),
      apiJson<{ receipts: ReceiptDto[] }>('/api/receipts?limit=250').catch(() => ({ receipts: [] })),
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

    if (cfg) {
      setSettings(cfg);
      if (cfg.config.theme === 'dark' || cfg.config.theme === 'light') {
        setTheme(cfg.config.theme);
      }
      if (!sid) {
        setDraftMode(cfg.defaultMode || h.mode);
      }
    }
    const nextSessions = sessRes.sessions ?? [];
    const nextReceipts = r.receipts ?? [];
    setSessions(nextSessions);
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
    setReceipts(nextReceipts.slice().reverse());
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

    return { health: h, sessions: nextSessions, receipts: nextReceipts };
  }, []);

  /**
   * Lightweight runtime refresh invoked by SSE events during active runs.
   * Avoids re-fetching /api/config (runDoctor), connectors, secrets, vars, and instructions on every tool call.
   */
  const runtimeRefreshTimerRef = useRef<number | null>(null);
  const refreshRuntimeState = useCallback(async (includePolicies = false) => {
    const sid = activeSessionRef.current;
    const viewQuery = sid ? `/api/view?sessionId=${encodeURIComponent(sid)}` : '/api/view';
    const [sessRes, v, r, vw, ap, al] = await Promise.all([
      apiJson<{ sessions: SessionSummaryDto[] }>('/api/sessions').catch(() => null),
      apiJson<AuthorizedViewDto>(viewQuery).catch(() => null),
      apiJson<{ receipts: ReceiptDto[] }>('/api/receipts?limit=250').catch(() => null),
      apiJson<{ views: AgentViewDto[] }>('/api/views').catch(() => null),
      apiJson<{ approvals: PendingApproval[] }>('/api/approvals').catch(() => null),
      includePolicies ? apiJson<{ rules: AllowlistRuleDto[] }>('/api/allowlist').catch(() => null) : Promise.resolve(null),
    ]);
    if (sessRes) setSessions(sessRes.sessions ?? []);
    if (v) setCoderView(v);
    if (r) setReceipts((r.receipts ?? []).slice().reverse());
    if (vw) setViews(vw.views ?? []);
    if (ap) setApprovals(ap.approvals ?? []);
    if (al) setAllowlistRules(al.rules ?? []);
  }, []);

  const scheduleRuntimeRefresh = useCallback((includePolicies = false) => {
    if (runtimeRefreshTimerRef.current !== null) {
      window.clearTimeout(runtimeRefreshTimerRef.current);
    }
    runtimeRefreshTimerRef.current = window.setTimeout(() => {
      runtimeRefreshTimerRef.current = null;
      void refreshRuntimeState(includePolicies);
    }, 150);
  }, [refreshRuntimeState]);

  const loadSession = useCallback(async (sessionId: string, knownReversible?: Set<string>) => {
    try {
      const detail = await apiJson<SessionDetailDto>(`/api/sessions/${encodeURIComponent(sessionId)}`);
      activeSessionRef.current = sessionId;
      setActiveSessionId(sessionId);
      setSessionTitle(detail.title || 'New Chat');
      setChatMode(detail.approvalMode);
      streamingTextRef.current = '';
      setStreamingText('');
      setStreamingReasoning('');
      setFeed(eventsToFeed(detail.events, knownReversible ?? reversibleIdsRef.current));
      setNav('chat');
      const v = await apiJson<AuthorizedViewDto>(`/api/view?sessionId=${encodeURIComponent(sessionId)}`).catch(() => null);
      if (v) setCoderView(v);
    } catch (err) {
      reportError(err, 'Failed to load chat session');
    }
  }, [reportError]);

  const resetForWorkspaceSwitch = useCallback(async (notice?: string) => {
    activeSessionRef.current = null;
    streamingTextRef.current = '';
    setActiveSessionId(null);
    setSessionTitle('New Chat');
    setFeed([]);
    setStreamingText('');
    setStreamingReasoning('');
    setRunningSessions(new Set());
    setApprovals([]);
    setViews([]);
    setGlobalError(null);
    setNav('chat');

    const snap = await refreshAll(null);
    if (snap?.health) {
      setDraftMode(snap.health.mode);
      setChatMode(snap.health.mode);
    }
    const first = snap?.sessions[0];
    if (first) {
      const revSet = new Set(
        (snap?.receipts ?? []).filter(r => r.reversibleBy && r.status === 'succeeded').map(r => r.id),
      );
      await loadSession(first.runId, revSet);
    }
    if (notice) flashNotice(notice);
  }, [flashNotice, loadSession, refreshAll]);

  // Initial load + SSE event stream
  useEffect(() => {
    let mounted = true;
    void (async () => {
      const snap = await refreshAll(null);
      if (!mounted || !snap) return;
      if (snap.health.authRequired && snap.health.authenticated === false) return;
      if (!userInteractedRef.current) {
        setDraftMode(snap.health.mode);
        setChatMode(snap.health.mode);
        const first = snap.sessions[0];
        if (first && !activeSessionRef.current) {
          const revSet = new Set(
            snap.receipts.filter(r => r.reversibleBy && r.status === 'succeeded').map(r => r.id),
          );
          await loadSession(first.runId, revSet);
        }
      }
    })();

    // Coalesce high-frequency streaming deltas to animation frames (~60fps)
    let pendingTextDelta = '';
    let pendingReasoningDelta = '';
    let deltaRafId: number | null = null;
    const flushDeltas = () => {
      deltaRafId = null;
      if (pendingTextDelta) {
        const chunk = pendingTextDelta;
        pendingTextDelta = '';
        setStreamingText(prev => prev + chunk);
      }
      if (pendingReasoningDelta) {
        const chunk = pendingReasoningDelta;
        pendingReasoningDelta = '';
        setStreamingReasoning(prev => prev + chunk);
      }
    };
    const scheduleDeltaFlush = () => {
      if (deltaRafId === null) {
        deltaRafId = window.requestAnimationFrame(flushDeltas);
      }
    };

    const es = new EventSource('/api/events', { withCredentials: true });
    es.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        const currentSid = activeSessionRef.current;

        if (msg.type === 'workspace_changed') {
          void resetForWorkspaceSwitch(msg.workspaceName ? `Opened ${msg.workspaceName}` : undefined);
        } else if (msg.type === 'session_started' && msg.sessionId) {
          setRunningSessions(prev => new Set(prev).add(msg.sessionId));
          if (msg.sessionId === currentSid && msg.mode) {
            setChatMode(msg.mode as ApprovalMode);
          }
        } else if (msg.type === 'text_delta' && msg.sessionId === currentSid) {
          streamingTextRef.current += msg.text;
          pendingTextDelta += msg.text;
          scheduleDeltaFlush();
        } else if (msg.type === 'reasoning_delta' && msg.sessionId === currentSid) {
          pendingReasoningDelta += msg.text;
          scheduleDeltaFlush();
        } else if (msg.type === 'tool_start' && msg.sessionId === currentSid) {
          // Commit any assistant text emitted prior to this tool call so multi-turn text is preserved
          pendingTextDelta = '';
          const pendingText = streamingTextRef.current.trim();
          if (pendingText) {
            streamingTextRef.current = '';
            setStreamingText('');
            setFeed(prev => [
              ...prev,
              { id: `pre-tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, kind: 'assistant', text: pendingText },
              {
                id: `tool-${msg.callId}`,
                kind: 'tool',
                text: summarizeToolAction(msg.name, msg.arguments),
                toolName: msg.name,
                toolArgs: msg.arguments,
                toolStatus: 'running',
              },
            ]);
          } else {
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
          }
        } else if (msg.type === 'tool_progress' && msg.sessionId === currentSid) {
          const chunkText = typeof msg.chunk?.text === 'string' ? msg.chunk.text : '';
          if (chunkText) {
            setFeed(prev => {
              const idx = prev.findIndex(item => item.id === `tool-${msg.callId}`);
              if (idx < 0) return prev;
              const existing = prev[idx]!;
              const combined = `${existing.toolOutput ?? ''}${chunkText}`;
              const capped = combined.length > 16000 ? combined.slice(-16000) : combined;
              const copy = [...prev];
              copy[idx] = { ...existing, toolOutput: capped };
              return copy;
            });
          }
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
          scheduleRuntimeRefresh(false);
        } else if (msg.type === 'approval_required') {
          setApprovals(prev => {
            if (prev.some(a => a.approval.requestId === msg.approval.requestId)) return prev;
            return [...prev, { sessionId: msg.sessionId, approval: msg.approval }];
          });
        } else if (msg.type === 'approval_resolved') {
          setApprovals(prev => prev.filter(a => a.approval.requestId !== msg.requestId));
          scheduleRuntimeRefresh(true);
        } else if (msg.type === 'view_emitted') {
          setViews(prev => [...prev, msg.view]);
          scheduleRuntimeRefresh(false);
        } else if (msg.type === 'view_invalidated') {
          scheduleRuntimeRefresh(true);
        } else if (msg.type === 'run_finished') {
          if (msg.sessionId) {
            setRunningSessions(prev => {
              const next = new Set(prev);
              next.delete(msg.sessionId);
              return next;
            });
          }
          if (msg.sessionId === currentSid) {
            pendingTextDelta = '';
            pendingReasoningDelta = '';
            const finalText = (typeof msg.result?.text === 'string' && msg.result.text.trim())
              ? msg.result.text
              : streamingTextRef.current.trim();
            streamingTextRef.current = '';
            setStreamingText('');
            setStreamingReasoning('');
            if (finalText) {
              setFeed(prev => [...prev, { id: `fin-${Date.now()}`, kind: 'assistant', text: finalText }]);
            }
          }
          scheduleRuntimeRefresh(false);
        } else if (msg.type === 'error') {
          if (msg.sessionId) {
            setRunningSessions(prev => {
              const next = new Set(prev);
              next.delete(msg.sessionId);
              return next;
            });
          }
          if (!msg.sessionId || msg.sessionId === currentSid) {
            pendingTextDelta = '';
            pendingReasoningDelta = '';
            streamingTextRef.current = '';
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
      if (deltaRafId !== null) window.cancelAnimationFrame(deltaRafId);
      if (runtimeRefreshTimerRef.current !== null) window.clearTimeout(runtimeRefreshTimerRef.current);
      es.close();
    };
  }, [refreshAll, scheduleRuntimeRefresh, loadSession, resetForWorkspaceSwitch, sseEpoch]);

  // Unlock session with token if browser opened without /?token=...
  const handleUnlockSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      await apiJson('/api/auth/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: trimmed }),
      });
      setTokenInput('');
      setAuthNeeded(false);
      setGlobalError(null);
      setSseEpoch(n => n + 1);
      await refreshAll(null);
      flashNotice('Session unlocked.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid session token');
    } finally {
      setAuthSubmitting(false);
    }
  };

  // Workspace switching & project creation
  const handleSwitchWorkspace = async (path: string, options?: { create?: boolean }) => {
    setGlobalError(null);
    const res = await apiJson<{ workspace: string; workspaceName: string }>('/api/workspace/switch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path, create: options?.create }),
    });
    await resetForWorkspaceSwitch(`Opened ${res.workspaceName}`);
  };

  const handleCreateProject = async (payload: { parentDir: string; name: string; initGit: boolean }) => {
    setGlobalError(null);
    const res = await apiJson<{ workspace: string; workspaceName: string; gitInitialized?: boolean }>('/api/workspace/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await resetForWorkspaceSwitch(
      res.gitInitialized
        ? `Created project ${res.workspaceName} (git initialized)`
        : `Created project ${res.workspaceName}`,
    );
  };

  const handleOpenFolder = () => {
    if (window.grantboundDesktop?.openWorkspace) {
      void window.grantboundDesktop.openWorkspace().then(
        res => {
          if (res && !res.canceled && res.workspace) {
            void resetForWorkspaceSwitch(`Opened ${basenamePath(res.workspace)}`);
          }
        },
        err => reportError(err, 'Failed to open folder'),
      );
      return;
    }
    setWorkspaceModal('open');
  };

  const handleNewProject = () => {
    setWorkspaceModal('create');
  };

  const handleSwitchWorkspaceFromSidebar = (dir: string) => {
    void handleSwitchWorkspace(dir).catch(err => reportError(err, `Failed to switch to ${dir}`));
  };

  // Chat Actions
  const handleNewChat = () => {
    userInteractedRef.current = true;
    const defaultM = settings?.defaultMode ?? health?.mode ?? 'ask';
    activeSessionRef.current = null;
    streamingTextRef.current = '';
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
    userInteractedRef.current = true;
    setGlobalError(null);
    const effectiveMode: ApprovalMode = activeSessionId ? chatMode : draftMode;
    let targetSessionId = activeSessionId;
    let appendedUserBubble = false;

    try {
      if (!targetSessionId) {
        const created = await apiJson<{ session: { runId: string; approvalMode?: ApprovalMode } }>('/api/sessions/new', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: trimmed.replace(/\s+/g, ' ').slice(0, 72),
            approvalMode: effectiveMode,
          }),
        });
        targetSessionId = created.session.runId;
        activeSessionRef.current = targetSessionId;
        setActiveSessionId(targetSessionId);
        setSessionTitle(trimmed.replace(/\s+/g, ' ').slice(0, 72));
        setChatMode(created.session.approvalMode ?? effectiveMode);
      }

      setFeed(prev => [...prev, { id: `u-${Date.now()}`, kind: 'user', text: trimmed }]);
      appendedUserBubble = true;
      setRunningSessions(prev => new Set(prev).add(targetSessionId!));

      await apiJson(`/api/sessions/${encodeURIComponent(targetSessionId)}/message`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: trimmed, approvalMode: effectiveMode }),
      });
      void refreshAll(targetSessionId);
    } catch (err) {
      if (targetSessionId) {
        setRunningSessions(prev => {
          const next = new Set(prev);
          next.delete(targetSessionId!);
          return next;
        });
      }
      const message = err instanceof Error ? err.message : 'Failed to send message';
      if (message.toLowerCase().includes('unauthorized')) {
        setAuthNeeded(true);
      }
      setGlobalError(message);
      setFeed(prev => [...prev, { id: `err-${Date.now()}`, kind: 'error', text: message }]);
      if (!appendedUserBubble) {
        throw err;
      }
    }
  };

  const handleCancelRun = async () => {
    if (!activeSessionId) return;
    try {
      await apiJson(`/api/sessions/${encodeURIComponent(activeSessionId)}/cancel`, { method: 'POST' });
      setRunningSessions(prev => {
        const next = new Set(prev);
        next.delete(activeSessionId);
        return next;
      });
    } catch (err) {
      reportError(err, 'Failed to stop run');
    }
  };

  const handleChangeChatMode = async (mode: ApprovalMode) => {
    setChatMode(mode);
    if (!activeSessionId) {
      setDraftMode(mode);
      return;
    }
    try {
      await apiJson(`/api/sessions/${encodeURIComponent(activeSessionId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approvalMode: mode }),
      });
      await refreshAll(activeSessionId);
    } catch (err) {
      reportError(err, 'Failed to change approval mode');
    }
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    try {
      await apiJson(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (sessionId === activeSessionId) setSessionTitle(title);
      await refreshAll();
    } catch (err) {
      reportError(err, 'Failed to rename chat');
    }
  };

  const handleForkSession = async (sessionId: string) => {
    try {
      const res = await apiJson<{ sessionId: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
        method: 'POST',
      });
      await refreshAll(res.sessionId);
      await loadSession(res.sessionId);
      flashNotice('Forked chat.');
    } catch (err) {
      reportError(err, 'Failed to fork chat');
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await apiJson(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      if (sessionId === activeSessionId) {
        handleNewChat();
      }
      await refreshAll();
    } catch (err) {
      reportError(err, 'Failed to delete chat');
    }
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
    try {
      await apiJson(`/api/approvals/${encodeURIComponent(requestId)}`, {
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
    } catch (err) {
      reportError(err, 'Failed to submit approval decision');
    }
  };

  const handleReverseReceipt = async (receiptId: string) => {
    try {
      await apiJson(`/api/receipts/${encodeURIComponent(receiptId)}/reverse`, { method: 'POST' });
      setFeed(prev =>
        prev.map(item => (item.receiptId === receiptId ? { ...item, reversible: false } : item)),
      );
      await refreshAll();
      flashNotice('Change undone via Grantbound checkpoint.');
    } catch (err) {
      reportError(err, 'Failed to undo change');
    }
  };

  const handleRunViewAction = async (capability: string, input: Record<string, unknown>, actionToken?: string) => {
    try {
      await apiJson('/api/actions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ capability, input, actionToken }),
      });
      await refreshAll();
    } catch (err) {
      reportError(err, `Failed to execute ${capability}`);
    }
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
    await apiJson(`/api/allowlist/${encodeURIComponent(id)}`, { method: 'DELETE' });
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
    await apiJson(`/api/connectors/${encodeURIComponent(name)}`, { method: 'DELETE' });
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
    await apiJson(`/api/secrets/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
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
    await apiJson(`/api/vars/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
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
        onSelectSession={id => {
          userInteractedRef.current = true;
          void loadSession(id);
        }}
        onRenameSession={handleRenameSession}
        onForkSession={handleForkSession}
        onDeleteSession={handleDeleteSession}
        onSelectNav={next => setNav(next)}
        onOpenFolder={handleOpenFolder}
        onNewProject={handleNewProject}
        onSwitchWorkspace={handleSwitchWorkspaceFromSidebar}
      />

      <main className="studio-main">
        {authNeeded && (
          <form className="studio-banner warn" onSubmit={e => void handleUnlockSession(e)}>
            <div className="studio-banner-text">
              <strong>Session authentication required.</strong>{' '}
              <span>Reopen Studio from the launch URL printed in your terminal, or paste the session token below.</span>
              {authError && <span className="studio-banner-err"> ({authError})</span>}
            </div>
            <div className="row-actions">
              <input
                type="password"
                value={tokenInput}
                onChange={e => setTokenInput(e.target.value)}
                placeholder="Paste session token"
                className="banner-token-input"
              />
              <button type="submit" className="btn primary" disabled={authSubmitting || !tokenInput.trim()}>
                {authSubmitting ? 'Unlocking…' : 'Unlock'}
              </button>
            </div>
          </form>
        )}

        {globalError && !authNeeded && (
          <div className="studio-banner err" role="alert">
            <span className="studio-banner-text">{globalError}</span>
            <button type="button" className="btn subtle" onClick={() => setGlobalError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {globalNotice && !globalError && (
          <div className="studio-banner ok" role="status">
            <span className="studio-banner-text">{globalNotice}</span>
            <button type="button" className="btn subtle" onClick={() => setGlobalNotice(null)}>
              Dismiss
            </button>
          </div>
        )}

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
          <Suspense fallback={<div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading connectors…</div>}>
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
          </Suspense>
        )}

        {nav === 'memories' && (
          <Suspense fallback={<div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading memories…</div>}>
            <MemoriesPage
              memorySnapshot={memorySnapshot}
              instructions={instructions}
              subagents={subagents}
              onSaveMemory={handleSaveMemory}
              onSaveInstructions={handleSaveInstructions}
            />
          </Suspense>
        )}

        {nav === 'settings' && (
          <Suspense fallback={<div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading settings…</div>}>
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
              onRefreshSettings={async () => {
                await refreshAll();
              }}
              onCreateAllowlistRule={handleCreateAllowlistRule}
              onUpdateAllowlistRule={handleUpdateAllowlistRule}
              onDeleteAllowlistRule={handleDeleteAllowlistRule}
              onSaveSecret={handleSaveSecret}
              onDeleteSecret={handleDeleteSecret}
              onSaveVar={handleSaveVar}
              onDeleteVar={handleDeleteVar}
              onReverseReceipt={handleReverseReceipt}
              onAddPolicy={async (policy, persist) => {
                await apiJson('/api/policies', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ policy, persist }),
                });
                await refreshAll();
              }}
              onRemovePolicy={async id => {
                await apiJson(`/api/policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
                await refreshAll();
              }}
              onRestorePolicy={async id => {
                await apiJson(`/api/policies/${encodeURIComponent(id)}/restore`, { method: 'POST' });
                await refreshAll();
              }}
              onRestoreDefaultPolicies={async () => {
                const data = await apiJson<{ restored?: number }>('/api/policies/restore-defaults', { method: 'POST' });
                await refreshAll();
                return data.restored ?? 0;
              }}
              onRevokeDelegation={async id => {
                await apiJson(`/api/delegations/${encodeURIComponent(id)}`, { method: 'DELETE' });
                await refreshAll();
              }}
            />
          </Suspense>
        )}
      </main>

      {workspaceModal && (
        <WorkspaceModal
          mode={workspaceModal}
          currentWorkspace={workspacePath}
          onChangeMode={setWorkspaceModal}
          onClose={() => setWorkspaceModal(null)}
          onSwitchWorkspace={handleSwitchWorkspace}
          onCreateProject={handleCreateProject}
        />
      )}
    </div>
  );
}
