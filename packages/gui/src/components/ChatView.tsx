import React, { useEffect, useRef, useState } from 'react';
import {
  apiFetch,
  formatCapabilityLabel,
  formatRelativeTime,
  suggestCommandPrefix,
} from '../api';
import {
  startBrowserSpeechRecognition,
  startWavRecording,
  type ActiveRecording,
} from '../audio';
import {
  GenerativeViewCard,
  type AgentViewDto,
  type AuthorizedViewDto,
} from '../grantbound-renderer';
import {
  APPROVAL_MODES,
  MODE_BY_ID,
  type ApprovalMode,
  type FeedItem,
  type PendingApproval,
  type ReceiptDto,
  type VoiceConfigDto,
} from '../types';
import {
  ActivityIcon,
  CheckIcon,
  CheckListIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GrantboundLogo,
  InfoIcon,
  MicIcon,
  SendIcon,
  ShieldIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
  UndoIcon,
  ZapIcon,
} from './Icons';
import { DiffPreview, MarkdownContent } from './Markdown';

interface ChatViewProps {
  workspaceName: string;
  sessionId: string | null;
  sessionTitle: string;
  chatMode: ApprovalMode;
  allowlistCount: number;
  modelLabel: string;
  modelConfigured: boolean;
  voiceConfig?: VoiceConfigDto;
  isRunning: boolean;
  feed: FeedItem[];
  streamingText: string;
  streamingReasoning: string;
  approvals: PendingApproval[];
  views: AgentViewDto[];
  humanView: AuthorizedViewDto | null;
  receipts: ReceiptDto[];
  onSendPrompt: (prompt: string) => Promise<void>;
  onCancelRun: () => Promise<void>;
  onChangeChatMode: (mode: ApprovalMode) => Promise<void>;
  onRenameChat: (title: string) => Promise<void>;
  onResolveApproval: (
    requestId: string,
    body: {
      approved: boolean;
      alwaysAllow?: 'session' | 'workspace';
      commandPrefix?: string;
      pathPrefix?: string;
    },
  ) => Promise<void>;
  onReverseReceipt: (receiptId: string) => Promise<void>;
  onRunViewAction: (capability: string, input: Record<string, unknown>, actionToken?: string) => Promise<void>;
  onOpenAllowlistSettings: () => void;
  onOpenModelSettings: () => void;
  onOpenVoiceSettings: () => void;
}

const STARTER_PROMPTS = [
  'Summarize the architecture of this repository',
  'Run the test suite and diagnose any failures',
  'Review recent git changes for potential bugs',
  'Find TODOs or tech debt worth addressing',
];

function ModeIcon({ mode, size = 14 }: { mode: ApprovalMode; size?: number }) {
  if (mode === 'ask') return <ShieldIcon size={size} />;
  if (mode === 'allowlist') return <CheckListIcon size={size} />;
  if (mode === 'turbo') return <ZapIcon size={size} />;
  return <SparklesIcon size={size} />;
}

function ApprovalPromptCard({
  item,
  onResolve,
}: {
  item: PendingApproval;
  onResolve: ChatViewProps['onResolveApproval'];
}) {
  const { approval } = item;
  const capId = approval.capability.id;
  const inputObj = (approval.input && typeof approval.input === 'object' ? approval.input : {}) as Record<string, unknown>;
  const rawCommand = typeof inputObj.command === 'string' ? inputObj.command : '';
  const rawPath = typeof inputObj.path === 'string' ? inputObj.path : '';
  const isBash = capId === 'workspace.bash';
  const isEdit = capId === 'workspace.edit' && typeof inputObj.oldString === 'string' && typeof inputObj.newString === 'string';
  const isWrite = capId === 'workspace.write' && typeof inputObj.content === 'string';

  const [cmdPrefix, setCmdPrefix] = useState(() => (isBash ? suggestCommandPrefix(rawCommand) : ''));
  const [showFullWrite, setShowFullWrite] = useState(false);
  const writeContent = isWrite ? String(inputObj.content) : '';
  const writeBytes = isWrite ? new TextEncoder().encode(writeContent).length : 0;
  const writeTruncated = isWrite && !showFullWrite && writeContent.length > 1200;

  return (
    <div className="approval-card">
      <div className="approval-head">
        <div className="approval-title">
          <ShieldIcon size={16} />
          <strong>
            {formatCapabilityLabel(capId)}
            {rawPath ? ` · ${rawPath}` : ''}
          </strong>
        </div>
        <div className="approval-badges">
          <span className={`risk-pill risk-${approval.preview.risk}`}>{approval.preview.risk} risk</span>
          {approval.preview.sideEffects.map(se => (
            <span key={se} className="badge">{se.replace(/_/g, ' ')}</span>
          ))}
        </div>
      </div>

      {isBash ? (
        <div className="terminal-preview">
          <div className="terminal-preview-bar"><TerminalIcon size={12} /> Shell command ({new TextEncoder().encode(rawCommand).length} bytes)</div>
          <pre className="code"><code>$ {rawCommand}</code></pre>
        </div>
      ) : isEdit ? (
        <DiffPreview path={rawPath} oldString={String(inputObj.oldString)} newString={String(inputObj.newString)} />
      ) : isWrite ? (
        <div className="terminal-preview">
          <div className="terminal-preview-bar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Write {rawPath} ({writeBytes} bytes)</span>
            {writeContent.length > 1200 && (
              <button type="button" className="btn subtle" onClick={() => setShowFullWrite(v => !v)}>
                {showFullWrite ? 'Collapse' : `Show all ${writeBytes} bytes`}
              </button>
            )}
          </div>
          <pre className="code">
            <code>
              {writeTruncated
                ? `${writeContent.slice(0, 1200)}\n... [truncated: showing 1200 of ${writeContent.length} chars (${writeBytes} bytes total)]`
                : writeContent}
            </code>
          </pre>
        </div>
      ) : (
        <pre className="code"><code>{JSON.stringify(approval.input, null, 2)}</code></pre>
      )}

      {isBash && (
        <label className="approval-prefix-row">
          <span>Prefix for &ldquo;Always allow&rdquo;:</span>
          <input
            value={cmdPrefix}
            onChange={e => setCmdPrefix(e.target.value)}
            placeholder="Command prefix (blank = any command)"
          />
        </label>
      )}

      <div className="approval-actions">
        <button
          type="button"
          className="btn primary"
          onClick={() => void onResolve(approval.requestId, { approved: true })}
        >
          Approve once
        </button>
        <button
          type="button"
          className="btn secondary"
          title="Allows matching actions for the rest of this chat only"
          onClick={() =>
            void onResolve(approval.requestId, {
              approved: true,
              alwaysAllow: 'session',
              ...(isBash && cmdPrefix.trim() ? { commandPrefix: cmdPrefix.trim() } : {}),
            })
          }
        >
          Allow in this chat
        </button>
        <button
          type="button"
          className="btn subtle"
          title="Saves an editable Allowlist rule for this workspace"
          onClick={() =>
            void onResolve(approval.requestId, {
              approved: true,
              alwaysAllow: 'workspace',
              ...(isBash && cmdPrefix.trim() ? { commandPrefix: cmdPrefix.trim() } : {}),
            })
          }
        >
          {isBash && cmdPrefix.trim() ? `Always allow "${cmdPrefix.trim()}*"` : 'Add to workspace Allowlist'}
        </button>
        <button
          type="button"
          className="btn danger-outline"
          onClick={() => void onResolve(approval.requestId, { approved: false })}
        >
          Deny
        </button>
      </div>
    </div>
  );
}

const ToolActivityRow = React.memo(function ToolActivityRow({
  item,
  onUndo,
}: {
  item: FeedItem;
  onUndo: (receiptId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const status = item.toolStatus ?? 'succeeded';
  const toolOutBytes = expanded && item.toolOutput ? new TextEncoder().encode(item.toolOutput).length : 0;

  return (
    <div className={`tool-row status-${status}`}>
      <button type="button" className="tool-row-toggle" onClick={() => setExpanded(v => !v)}>
        {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        <span className={`tool-dot status-${status}`} />
        <span className="tool-row-summary">{item.text}</span>
        <span className={`tool-status-label status-${status}`}>
          {status === 'running' ? 'Running…' : status === 'succeeded' ? 'Done' : status}
        </span>
      </button>

      {item.reversible && item.receiptId && (
        <button
          type="button"
          className="mini-undo-btn"
          title="Undo this file change via Grantbound checkpoint"
          onClick={() => onUndo(item.receiptId!)}
        >
          <UndoIcon size={12} /> Undo
        </button>
      )}

      {expanded && (
        <div className="tool-row-details">
          {item.toolArgs && (
            <div className="tool-detail-block">
              <div className="tool-detail-label">Input</div>
              <pre className="code"><code>{item.toolArgs}</code></pre>
            </div>
          )}
          {item.toolOutput && (
            <div className="tool-detail-block">
              <div className="tool-detail-label">Output ({toolOutBytes} bytes)</div>
              <pre className="code">
                <code>
                  {item.toolOutput.length > 2400
                    ? `${item.toolOutput.slice(0, 2400)}\n... [truncated: showing 2400 of ${item.toolOutput.length} chars (${toolOutBytes} bytes total)]`
                    : item.toolOutput}
                </code>
              </pre>
            </div>
          )}
          {item.receiptId && (
            <div className="tool-detail-meta">
              Receipt ID: <code>{item.receiptId}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function ChatView({
  workspaceName,
  sessionId,
  sessionTitle,
  chatMode,
  allowlistCount,
  modelLabel,
  modelConfigured,
  voiceConfig,
  isRunning,
  feed,
  streamingText,
  streamingReasoning,
  approvals,
  views,
  humanView,
  receipts,
  onSendPrompt,
  onCancelRun,
  onChangeChatMode,
  onRenameChat,
  onResolveApproval,
  onReverseReceipt,
  onRunViewAction,
  onOpenAllowlistSettings,
  onOpenModelSettings,
  onOpenVoiceSettings,
}: ChatViewProps) {
  const [prompt, setPrompt] = useState('');
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modeInfoOpen, setModeInfoOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(sessionTitle);
  const [reasoningOpen, setReasoningOpen] = useState(false);

  // Voice dictation state
  const [voiceState, setVoiceState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recorderRef = useRef<ActiveRecording | null>(null);
  const browserRecRef = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const voiceTranscriptRef = useRef('');
  const voiceBasePromptRef = useRef('');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setTitleDraft(sessionTitle);
  }, [sessionTitle]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [feed.length, streamingText, approvals.length]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (modeRef.current && !modeRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
        setModeInfoOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    if (voiceState !== 'recording') return;
    setVoiceSeconds(0);
    const secTimer = window.setInterval(() => setVoiceSeconds(s => s + 1), 1000);
    const lvlTimer = window.setInterval(() => {
      if (recorderRef.current) setVoiceLevel(recorderRef.current.getLevel());
    }, 90);
    return () => {
      window.clearInterval(secTimer);
      window.clearInterval(lvlTimer);
      setVoiceLevel(0);
    };
  }, [voiceState]);

  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
      browserRecRef.current?.cancel();
    };
  }, []);

  const handleTextareaChange = (val: string) => {
    setPrompt(val);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  };

  const applyTranscript = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const base = voiceBasePromptRef.current.trim();
    const combined = base ? `${base} ${clean}` : clean;
    if (voiceConfig?.autoSend) {
      handleTextareaChange('');
      void onSendPrompt(combined);
    } else {
      handleTextareaChange(combined);
      textareaRef.current?.focus();
    }
  };

  const startDictation = async () => {
    setVoiceError(null);
    voiceBasePromptRef.current = prompt;
    voiceTranscriptRef.current = '';
    const engine = voiceConfig?.engine ?? 'local-http';

    if (engine === 'browser') {
      try {
        setVoiceState('recording');
        browserRecRef.current = startBrowserSpeechRecognition(
          voiceConfig?.language,
          text => {
            voiceTranscriptRef.current = text;
            const base = voiceBasePromptRef.current.trim();
            handleTextareaChange(base ? `${base} ${text}` : text);
          },
          err => {
            setVoiceError(err);
            setVoiceState('idle');
            browserRecRef.current = null;
          },
          () => {
            setVoiceState('idle');
            browserRecRef.current = null;
            if (voiceConfig?.autoSend && voiceTranscriptRef.current.trim()) {
              const base = voiceBasePromptRef.current.trim();
              const combined = base ? `${base} ${voiceTranscriptRef.current.trim()}` : voiceTranscriptRef.current.trim();
              handleTextareaChange('');
              void onSendPrompt(combined);
            }
          },
        );
      } catch (err) {
        setVoiceState('idle');
        setVoiceError(err instanceof Error ? err.message : 'Failed to start browser speech recognition.');
      }
      return;
    }

    try {
      recorderRef.current = await startWavRecording();
      setVoiceState('recording');
    } catch (err) {
      setVoiceState('idle');
      setVoiceError(err instanceof Error ? err.message : 'Could not access microphone.');
    }
  };

  const stopAndTranscribe = async () => {
    if (browserRecRef.current) {
      browserRecRef.current.stop();
      browserRecRef.current = null;
      setVoiceState('idle');
      return;
    }
    const rec = recorderRef.current;
    if (!rec) {
      setVoiceState('idle');
      return;
    }
    recorderRef.current = null;
    setVoiceState('transcribing');
    try {
      const wavBlob = await rec.stop();
      const res = await apiFetch('/api/voice/transcribe', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: wavBlob,
      });
      const data = await res.json().catch(() => ({})) as { text?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? `Transcription failed (${res.status})`);
      }
      if (!data.text?.trim()) {
        setVoiceError('No speech detected in recording.');
      } else {
        applyTranscript(data.text);
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Local transcription failed.');
    } finally {
      setVoiceState('idle');
    }
  };

  const cancelDictation = () => {
    if (recorderRef.current) {
      recorderRef.current.cancel();
      recorderRef.current = null;
    }
    if (browserRecRef.current) {
      browserRecRef.current.cancel();
      browserRecRef.current = null;
    }
    setVoiceState('idle');
  };

  const [submitting, setSubmitting] = useState(false);

  const sendSafe = async (text: string, restoreOnFailure = false) => {
    if (submitting || isRunning) return;
    setSubmitting(true);
    try {
      await onSendPrompt(text);
    } catch {
      if (restoreOnFailure) {
        handleTextareaChange(text);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || submitting || isRunning) return;
    setPrompt('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    await sendSafe(trimmed, true);
  };

  const formatTimer = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const voiceEngineLabel =
    voiceConfig?.model?.trim()
    || voiceConfig?.binaryPath?.trim()
    || (voiceConfig?.engine === 'browser' ? 'Browser Speech' : 'Parakeet / Local STT');

  const modeMeta = MODE_BY_ID[chatMode] ?? MODE_BY_ID.ask;
  const sessionApprovals = sessionId
    ? approvals.filter(a => a.sessionId === sessionId)
    : approvals;

  const isEmpty = feed.length === 0 && !streamingText && !streamingReasoning && sessionApprovals.length === 0 && views.length === 0;

  return (
    <div className="chat-stage">
      {/* Minimal Clean Top Header */}
      <header className="chat-header">
        <div className="chat-header-left">
          {editingTitle && sessionId ? (
            <input
              className="chat-title-input"
              autoFocus
              value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={() => {
                setEditingTitle(false);
                if (titleDraft.trim() && titleDraft.trim() !== sessionTitle) {
                  void onRenameChat(titleDraft.trim());
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  setEditingTitle(false);
                  if (titleDraft.trim() && titleDraft.trim() !== sessionTitle) {
                    void onRenameChat(titleDraft.trim());
                  }
                }
                if (e.key === 'Escape') {
                  setEditingTitle(false);
                  setTitleDraft(sessionTitle);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="chat-title-btn"
              title={sessionId ? 'Click to rename chat' : workspaceName}
              onClick={() => {
                if (sessionId) setEditingTitle(true);
              }}
            >
              <span>{sessionTitle || 'New Chat'}</span>
            </button>
          )}
          <span className="header-sep">/</span>
          <span className="header-project">{workspaceName}</span>
        </div>

        <div className="chat-header-right">
          <button
            type="button"
            className={`header-pill ${modelConfigured ? '' : 'warn'}`}
            onClick={onOpenModelSettings}
            title={modelConfigured ? 'Model settings' : 'Configure your API key to start chatting'}
          >
            <span className={`status-dot ${modelConfigured ? 'ok' : 'warn'}`} />
            <span>{modelConfigured ? modelLabel : 'Configure Model'}</span>
          </button>

          <button
            type="button"
            className={`header-pill ${activityOpen ? 'active' : ''}`}
            onClick={() => setActivityOpen(v => !v)}
            title="Toggle recent tool activity & undo history"
          >
            <ActivityIcon size={14} />
            <span>Activity</span>
            {receipts.length > 0 && <span className="pill-count">{receipts.length}</span>}
          </button>
        </div>
      </header>

      <div className="chat-body-wrap">
        <div className="chat-main-col">
          {/* Conversation Stream */}
          <div className="chat-scroll" ref={scrollRef}>
            <div className="chat-column">
              {!modelConfigured && (
                <div className="setup-banner">
                  <div>
                    <strong>Connect a model to start coding</strong>
                    <p>Add your OpenAI, Anthropic, or local Ollama/OpenRouter key in Settings. Keys are encrypted at rest in your Grantbound vault.</p>
                  </div>
                  <button type="button" className="btn primary" onClick={onOpenModelSettings}>
                    Configure Model
                  </button>
                </div>
              )}

              {isEmpty ? (
                <div className="welcome-state">
                  <div className="welcome-mark">
                    <GrantboundLogo size={44} />
                  </div>
                  <h1>What are we building in {workspaceName}?</h1>
                  <p className="welcome-sub">
                    Every file edit, shell command, and connector runs through Grantbound&rsquo;s policy boundary.
                    This chat is set to <strong>{modeMeta.label}</strong> mode.
                  </p>
                  <div className="starter-grid">
                    {STARTER_PROMPTS.map(sp => (
                      <button
                        key={sp}
                        type="button"
                        className="starter-card"
                        disabled={submitting || isRunning}
                        onClick={() => void sendSafe(sp, false)}
                      >
                        {sp}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {feed.map(item => {
                    if (item.kind === 'user') {
                      return (
                        <div key={item.id} className="bubble-row user">
                          <div className="bubble user">{item.text}</div>
                        </div>
                      );
                    }
                    if (item.kind === 'tool') {
                      return (
                        <ToolActivityRow
                          key={item.id}
                          item={item}
                          onUndo={id => void onReverseReceipt(id)}
                        />
                      );
                    }
                    if (item.kind === 'error') {
                      const needsModelConfig =
                        item.text.includes('MODEL_NOT_CONFIGURED') || item.text.includes('CLI_NOT_FOUND');
                      return (
                        <div key={item.id} className="alert-error error-with-action">
                          <span>{item.text}</span>
                          {needsModelConfig && (
                            <button type="button" className="btn primary" onClick={onOpenModelSettings}>
                              Open Model Settings
                            </button>
                          )}
                        </div>
                      );
                    }
                    return (
                      <div key={item.id} className="bubble-row assistant">
                        <div className="assistant-avatar">
                          <GrantboundLogo size={20} />
                        </div>
                        <div className="bubble assistant">
                          <MarkdownContent text={item.text} />
                        </div>
                      </div>
                    );
                  })}

                  {views.map(v => (
                    <GenerativeViewCard
                      key={v.id}
                      view={v}
                      authorizedView={humanView}
                      onRunAction={(c, i, t) => void onRunViewAction(c, i, t)}
                    />
                  ))}

                  {sessionApprovals.map(item => (
                    <ApprovalPromptCard
                      key={item.approval.requestId}
                      item={item}
                      onResolve={onResolveApproval}
                    />
                  ))}

                  {streamingReasoning && (
                    <div className="reasoning-block">
                      <button
                        type="button"
                        className="reasoning-toggle"
                        onClick={() => setReasoningOpen(v => !v)}
                      >
                        {reasoningOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                        <span>Thinking…</span>
                      </button>
                      {reasoningOpen && <pre className="reasoning-text">{streamingReasoning}</pre>}
                    </div>
                  )}

                  {(streamingText || isRunning) && (
                    <div className="bubble-row assistant">
                      <div className="assistant-avatar">
                        <GrantboundLogo size={20} />
                      </div>
                      <div className="bubble assistant">
                        {streamingText ? (
                          <MarkdownContent text={`${streamingText}▌`} />
                        ) : (
                          <span className="thinking-dots">Working…</span>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Floating Composer with Per-Chat Mode Picker + Voice Dictation */}
          <div className="composer-wrap">
            {voiceError && (
              <div className="voice-error-banner">
                <span>{voiceError}</span>
                <div className="row-actions">
                  <button type="button" className="btn subtle" onClick={onOpenVoiceSettings}>
                    Voice Settings →
                  </button>
                  <button type="button" className="btn subtle" onClick={() => setVoiceError(null)}>
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className={`composer-box ${voiceState === 'recording' ? 'recording' : ''}`}>
              {voiceState !== 'idle' && (
                <div className="voice-recording-bar">
                  {voiceState === 'recording' ? (
                    <>
                      <span className="rec-pulse" />
                      <strong>Listening</strong>
                      <span className="mono muted-tiny">{formatTimer(voiceSeconds)}</span>
                      <div className="voice-meter" aria-hidden="true">
                        {[0.25, 0.5, 0.75, 1, 0.65, 0.35].map((weight, idx) => (
                          <span
                            key={idx}
                            className="voice-meter-bar"
                            style={{ height: `${Math.max(4, Math.round(16 * Math.min(1, voiceLevel * weight + 0.15)))}px` }}
                          />
                        ))}
                      </div>
                      <span className="muted-tiny voice-engine-tag">{voiceEngineLabel}</span>
                      <div className="row-actions" style={{ marginLeft: 'auto' }}>
                        <button type="button" className="btn subtle" onClick={cancelDictation}>
                          Cancel
                        </button>
                        <button type="button" className="btn primary" onClick={() => void stopAndTranscribe()}>
                          <CheckIcon size={13} /> Transcribe
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="rec-pulse transcribing" />
                      <span>Transcribing with <strong>{voiceEngineLabel}</strong>…</span>
                    </>
                  )}
                </div>
              )}

              <textarea
                ref={textareaRef}
                rows={1}
                value={prompt}
                onChange={e => handleTextareaChange(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void submit();
                  } else if (e.key === 'Escape' && voiceState === 'recording') {
                    cancelDictation();
                  } else if (e.key === 'Escape' && isRunning) {
                    void onCancelRun();
                  } else if (e.altKey && e.key.toLowerCase() === 'm') {
                    e.preventDefault();
                    if (voiceState === 'idle') void startDictation();
                    else if (voiceState === 'recording') void stopAndTranscribe();
                  }
                }}
                placeholder={`Ask Grantbound to inspect, edit, or test ${workspaceName}…`}
              />

              <div className="composer-bar">
                {/* Per-Chat Approval Mode Picker + Tooltip Info */}
                <div className="composer-controls" ref={modeRef}>
                  <div className="mode-picker-wrap">
                    <button
                      type="button"
                      className={`mode-pill tone-${modeMeta.tone}`}
                      onClick={() => {
                        setModeMenuOpen(v => !v);
                        setModeInfoOpen(false);
                      }}
                      title={`${modeMeta.label} (this chat): ${modeMeta.tagline}`}
                    >
                      <ModeIcon mode={chatMode} size={13} />
                      <span>{modeMeta.shortLabel}</span>
                      {chatMode === 'allowlist' && (
                        <span className="mode-pill-count">{allowlistCount}</span>
                      )}
                      <ChevronDownIcon size={12} />
                    </button>

                    <button
                      type="button"
                      className={`mode-info-btn ${modeInfoOpen ? 'active' : ''}`}
                      aria-label="Explain approval modes"
                      title="Compare Ask, Allowlist, Turbo, and Autonomous modes"
                      onClick={() => {
                        setModeInfoOpen(v => !v);
                        setModeMenuOpen(false);
                      }}
                    >
                      <InfoIcon size={14} />
                    </button>

                    {/* Mode Selection Menu (per-chat) */}
                    {modeMenuOpen && (
                      <div className="mode-popover" role="menu">
                        <div className="mode-popover-header">
                          <span>Approval mode for this chat</span>
                          <span className="badge">Per-chat policy</span>
                        </div>
                        {APPROVAL_MODES.map(m => {
                          const active = chatMode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={active}
                              className={`mode-option ${active ? 'active' : ''}`}
                              onClick={() => {
                                setModeMenuOpen(false);
                                void onChangeChatMode(m.id);
                              }}
                            >
                              <div className={`mode-option-icon tone-${m.tone}`}>
                                <ModeIcon mode={m.id} size={15} />
                              </div>
                              <div className="mode-option-body">
                                <div className="mode-option-title">
                                  <strong>{m.label}</strong>
                                  {active && <span className="badge allow">Active</span>}
                                </div>
                                <div className="mode-option-desc">{m.tagline}</div>
                              </div>
                            </button>
                          );
                        })}
                        <div className="mode-popover-footer">
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              setModeMenuOpen(false);
                              onOpenAllowlistSettings();
                            }}
                          >
                            Edit Allowlist rules ({allowlistCount}) →
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Detailed Info Popover explaining every mode */}
                    {modeInfoOpen && (
                      <div className="mode-popover mode-info-popover" role="dialog" aria-label="Approval mode guide">
                        <div className="mode-popover-header">
                          <strong>Per-chat approval modes</strong>
                          <span className="badge">Powered by Grantbound</span>
                        </div>
                        <p className="mode-info-intro">
                          Each chat has its own approval mode. Read-only tools (reading files, glob, grep) always run
                          freely. Changing modes here affects only this chat.
                        </p>
                        <div className="mode-info-list">
                          {APPROVAL_MODES.map(m => (
                            <div key={m.id} className={`mode-info-item ${chatMode === m.id ? 'current' : ''}`}>
                              <div className="mode-info-item-head">
                                <span className={`mode-dot tone-${m.tone}`} />
                                <strong>{m.label}</strong>
                                {chatMode === m.id && <span className="badge allow">Current</span>}
                              </div>
                              <p>{m.description}</p>
                              <div className="mode-info-guard">{m.guardrailNote}</div>
                            </div>
                          ))}
                        </div>
                        <div className="mode-popover-footer">
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                              setModeInfoOpen(false);
                              onOpenAllowlistSettings();
                            }}
                          >
                            Manage Allowlist &amp; Permissions →
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {chatMode === 'allowlist' && (
                    <button
                      type="button"
                      className="composer-subtle-link"
                      onClick={onOpenAllowlistSettings}
                    >
                      Edit allowlist
                    </button>
                  )}
                </div>

                <div className="composer-send-group">
                  <span className="composer-hint">Enter to send · Alt+M voice</span>
                  <button
                    type="button"
                    className={`mic-btn ${voiceState === 'recording' ? 'recording' : ''}`}
                    disabled={voiceState === 'transcribing'}
                    title={
                      voiceState === 'recording'
                        ? 'Stop & transcribe (Alt+M)'
                        : `Dictate with microphone (${voiceEngineLabel}) · Alt+M`
                    }
                    aria-label={voiceState === 'recording' ? 'Stop and transcribe voice input' : 'Start voice dictation'}
                    onClick={() => {
                      if (voiceState === 'idle') void startDictation();
                      else if (voiceState === 'recording') void stopAndTranscribe();
                    }}
                  >
                    <MicIcon size={15} />
                  </button>
                  {isRunning ? (
                    <button
                      type="button"
                      className="send-btn stop"
                      onClick={() => void onCancelRun()}
                      title="Stop run (Esc)"
                    >
                      <StopIcon size={13} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="send-btn"
                      disabled={!prompt.trim()}
                      onClick={() => void submit()}
                      title="Send message"
                    >
                      <SendIcon size={15} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Optional Slide-Over Activity / Undo Drawer (closed by default!) */}
        {activityOpen && (
          <aside className="activity-drawer" aria-label="Recent activity and undo">
            <div className="drawer-header">
              <strong>Activity &amp; Undo</strong>
              <button type="button" className="btn subtle" onClick={() => setActivityOpen(false)}>Close</button>
            </div>
            <div className="drawer-scroll">
              {receipts.length === 0 ? (
                <div className="sidebar-empty">
                  No tool executions recorded yet. Every action leaves a signed Grantbound receipt here, and file edits can be undone with one click.
                </div>
              ) : (
                receipts.slice(0, 40).map(rec => (
                  <div key={rec.id} className="activity-item">
                    <div className="activity-item-head">
                      <strong>{formatCapabilityLabel(rec.capability)}</strong>
                      <span className={`badge ${rec.status === 'succeeded' ? 'allow' : 'danger'}`}>{rec.status}</span>
                    </div>
                    <div className="activity-item-meta">
                      <span>{rec.decision.reasonCode}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(rec.createdAt)}</span>
                    </div>
                    {rec.reversibleBy && rec.status === 'succeeded' && (
                      <button
                        type="button"
                        className="btn subtle full-w"
                        onClick={() => void onReverseReceipt(rec.id)}
                      >
                        <UndoIcon size={12} /> Undo change
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
