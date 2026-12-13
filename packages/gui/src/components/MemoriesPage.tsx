import React, { useEffect, useState } from 'react';
import type { InstructionsSnapshotDto, MemorySnapshotDto, SubagentDto } from '../types';
import { BrainIcon, EditIcon, PlusIcon, TrashIcon } from './Icons';

interface MemoriesPageProps {
  memorySnapshot: MemorySnapshotDto | null;
  instructions: InstructionsSnapshotDto | null;
  subagents: SubagentDto[];
  onSaveMemory: (patch: { memory?: unknown; progress?: string; subject?: string }) => Promise<void>;
  onSaveInstructions: (patch: { agentsMd?: string; systemPrompt?: string }) => Promise<void>;
}

type MemoryTab = 'facts' | 'progress' | 'instructions' | 'skills';

function toRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function MemoriesPage({
  memorySnapshot,
  instructions,
  subagents,
  onSaveMemory,
  onSaveInstructions,
}: MemoriesPageProps) {
  const [tab, setTab] = useState<MemoryTab>('facts');
  const [rawJsonMode, setRawJsonMode] = useState(false);

  // Key-value facts editor
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [rawJsonDraft, setRawJsonDraft] = useState('');
  const [progressDraft, setProgressDraft] = useState('');
  const [agentsMdDraft, setAgentsMdDraft] = useState('');
  const [promptDraft, setPromptDraft] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const memoryRecord = toRecord(memorySnapshot?.memory);
  const memoryEntries = Object.entries(memoryRecord).filter(([k]) => k !== '_deprecated');

  useEffect(() => {
    setRawJsonDraft(JSON.stringify(memoryRecord, null, 2));
    setProgressDraft(memorySnapshot?.progress ?? '');
  }, [memorySnapshot]);

  useEffect(() => {
    setAgentsMdDraft(instructions?.agentsMd ?? '');
    setPromptDraft(instructions?.systemPrompt ?? '');
  }, [instructions]);

  const flashStatus = (msg: string) => {
    setErrorMsg(null);
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 2600);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = newKey.trim();
    if (!k) return;
    let parsedVal: unknown = newVal.trim();
    if (newVal.trim().startsWith('{') || newVal.trim().startsWith('[')) {
      try {
        parsedVal = JSON.parse(newVal.trim());
      } catch {
        parsedVal = newVal.trim();
      }
    }
    const next = { ...memoryRecord };
    if (editingKey && editingKey !== k) delete next[editingKey];
    delete next._deprecated;
    next[k] = parsedVal;
    try {
      await onSaveMemory({ memory: next });
      setNewKey('');
      setNewVal('');
      setEditingKey(null);
      flashStatus(`Saved memory "${k}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save memory.');
    }
  };

  const handleDeleteEntry = async (key: string) => {
    const next = { ...memoryRecord };
    delete next[key];
    try {
      await onSaveMemory({ memory: next });
      flashStatus(`Deleted memory "${key}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete memory.');
    }
  };

  const handleClearAllMemories = async () => {
    try {
      await onSaveMemory({ memory: {} });
      flashStatus('Cleared workspace memory.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear memory.');
    }
  };

  const handleSaveRawJson = async () => {
    setErrorMsg(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJsonDraft || '{}');
    } catch {
      setErrorMsg('Invalid JSON syntax — please fix before saving.');
      return;
    }
    try {
      await onSaveMemory({ memory: parsed });
      flashStatus('Saved raw memory JSON.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save memory JSON.');
    }
  };

  const handleSaveProgress = async () => {
    try {
      await onSaveMemory({ progress: progressDraft });
      flashStatus('Saved session progress log.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save progress log.');
    }
  };

  const handleSaveInstructions = async () => {
    try {
      await onSaveInstructions({ agentsMd: agentsMdDraft, systemPrompt: promptDraft });
      flashStatus('Saved workspace instructions.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save instructions.');
    }
  };

  return (
    <div className="page-stage">
      <header className="page-header">
        <div>
          <h1>Memories &amp; Instructions</h1>
          <p>Manage persistent project memories, progress notes, and workspace instructions loaded into every chat.</p>
        </div>
        {statusMsg && <span className="badge allow">{statusMsg}</span>}
      </header>

      <div className="subtab-bar">
        <button type="button" className={`subtab ${tab === 'facts' ? 'active' : ''}`} onClick={() => setTab('facts')}>
          Saved Memories ({memoryEntries.length})
        </button>
        <button type="button" className={`subtab ${tab === 'progress' ? 'active' : ''}`} onClick={() => setTab('progress')}>
          Progress Log
        </button>
        <button type="button" className={`subtab ${tab === 'instructions' ? 'active' : ''}`} onClick={() => setTab('instructions')}>
          Project Instructions
        </button>
        <button type="button" className={`subtab ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
          Skills &amp; Subagents ({(instructions?.skills.length ?? 0) + subagents.length})
        </button>
      </div>

      <div className="page-scroll">
        <div className="page-inner">
          {errorMsg && <div className="alert-error">{errorMsg}</div>}

          {tab === 'facts' && (
            <>
              <div className="callout-info">
                <BrainIcon size={16} />
                <div>
                  <strong>Durable Grantbound-governed memory</strong>
                  <p>
                    Memories are stored locally in <code>.harness/grantbound.db</code> as a Grantbound data resource
                    (<code>memory:agent:coder</code>) and automatically injected into context across chats in this project.
                  </p>
                </div>
                <button type="button" className="btn subtle" onClick={() => setRawJsonMode(v => !v)}>
                  {rawJsonMode ? 'Card View' : 'Edit Raw JSON'}
                </button>
              </div>

              {rawJsonMode ? (
                <div className="panel-card form-stack">
                  <div className="panel-card-header">
                    <strong>Raw Memory JSON</strong>
                    <button type="button" className="btn primary" onClick={() => void handleSaveRawJson()}>
                      Save JSON
                    </button>
                  </div>
                  <textarea
                    className="mono-area"
                    rows={14}
                    value={rawJsonDraft}
                    onChange={e => setRawJsonDraft(e.target.value)}
                  />
                </div>
              ) : (
                <>
                  <form className="panel-card form-stack" onSubmit={e => void handleSaveEntry(e)}>
                    <div className="panel-card-header">
                      <strong>{editingKey ? `Edit Memory: ${editingKey}` : 'Add Workspace Memory'}</strong>
                      {editingKey && (
                        <button
                          type="button"
                          className="btn subtle"
                          onClick={() => {
                            setEditingKey(null);
                            setNewKey('');
                            setNewVal('');
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                    <div className="form-row-2">
                      <label className="field">
                        <span>Key / Topic</span>
                        <input
                          value={newKey}
                          onChange={e => setNewKey(e.target.value)}
                          placeholder="e.g. test_command, coding_style, deploy_target"
                          required
                        />
                      </label>
                      <label className="field">
                        <span>Memory value</span>
                        <input
                          value={newVal}
                          onChange={e => setNewVal(e.target.value)}
                          placeholder="e.g. Always run pnpm test before finishing"
                          required
                        />
                      </label>
                    </div>
                    <div className="form-footer">
                      <span className="muted-tiny">Tip: You can enter plain text or a JSON array/object.</span>
                      <button type="submit" className="btn primary">
                        <PlusIcon size={14} /> {editingKey ? 'Update Memory' : 'Add Memory'}
                      </button>
                    </div>
                  </form>

                  <div className="section-subhead">
                    <span>Stored Memories ({memoryEntries.length})</span>
                    {memoryEntries.length > 0 && (
                      <button type="button" className="btn danger-outline" onClick={() => void handleClearAllMemories()}>
                        Clear All
                      </button>
                    )}
                  </div>

                  {memoryEntries.length === 0 ? (
                    <div className="empty-card">
                      No structured memories saved for this project yet. Add preferences, architecture notes, or conventions above.
                    </div>
                  ) : (
                    <div className="stack-list">
                      {memoryEntries.map(([k, v]) => {
                        const displayVal = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
                        return (
                          <div key={k} className="rule-card">
                            <div className="rule-card-body">
                              <div className="rule-card-title">{k}</div>
                              <div className="memory-value">{displayVal}</div>
                            </div>
                            <div className="rule-card-actions">
                              <button
                                type="button"
                                className="btn subtle"
                                onClick={() => {
                                  setEditingKey(k);
                                  setNewKey(k);
                                  setNewVal(displayVal);
                                }}
                              >
                                <EditIcon size={13} /> Edit
                              </button>
                              <button
                                type="button"
                                className="btn danger-outline"
                                onClick={() => void handleDeleteEntry(k)}
                              >
                                <TrashIcon size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {memorySnapshot && memorySnapshot.subagentMemories.length > 0 && (
                <>
                  <div className="section-subhead">
                    <span>Isolated Subagent Memories ({memorySnapshot.subagentMemories.length})</span>
                  </div>
                  <div className="stack-list">
                    {memorySnapshot.subagentMemories.map(sub => (
                      <div key={sub.subject} className="panel-card">
                        <div className="panel-card-header">
                          <strong>{sub.subject}</strong>
                          <span className="badge">isolated</span>
                        </div>
                        <pre className="code"><code>{JSON.stringify(sub.memory, null, 2)}</code></pre>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'progress' && (
            <div className="panel-card form-stack">
              <div className="panel-card-header">
                <div>
                  <strong>Workspace Progress Log</strong>
                  <div className="muted-tiny">Running journal of milestones across agent sessions in this project.</div>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn subtle"
                    onClick={() => {
                      setProgressDraft('');
                      void onSaveMemory({ progress: '' }).then(() => flashStatus('Cleared progress log.'));
                    }}
                  >
                    Clear
                  </button>
                  <button type="button" className="btn primary" onClick={() => void handleSaveProgress()}>
                    Save Progress
                  </button>
                </div>
              </div>
              <textarea
                className="mono-area"
                rows={16}
                value={progressDraft}
                onChange={e => setProgressDraft(e.target.value)}
                placeholder="# Progress notes across sessions..."
              />
            </div>
          )}

          {tab === 'instructions' && (
            <div className="stack-list">
              <div className="panel-card form-stack">
                <div className="panel-card-header">
                  <div>
                    <strong>AGENTS.md</strong>
                    <div className="muted-tiny">Repository-level engineering guidelines committed with your project.</div>
                  </div>
                  <button type="button" className="btn primary" onClick={() => void handleSaveInstructions()}>
                    Save Instructions
                  </button>
                </div>
                <textarea
                  className="mono-area"
                  rows={10}
                  value={agentsMdDraft}
                  onChange={e => setAgentsMdDraft(e.target.value)}
                  placeholder="# Project guidelines for coding agents..."
                />
              </div>

              <div className="panel-card form-stack">
                <div className="panel-card-header">
                  <div>
                    <strong>Custom System Prompt (<code>.harness/prompt.md</code>)</strong>
                    <div className="muted-tiny">Base persona and workflow instructions for the main coding agent.</div>
                  </div>
                  <button type="button" className="btn primary" onClick={() => void handleSaveInstructions()}>
                    Save Prompt
                  </button>
                </div>
                <textarea
                  className="mono-area"
                  rows={8}
                  value={promptDraft}
                  onChange={e => setPromptDraft(e.target.value)}
                />
              </div>
            </div>
          )}

          {tab === 'skills' && (
            <div className="stack-list">
              <div className="section-subhead">
                <span>Indexed Skills ({instructions?.skills.length ?? 0})</span>
                <span className="muted-tiny">Loaded from <code>skills/</code> and <code>.harness/skills/</code></span>
              </div>
              {(instructions?.skills.length ?? 0) === 0 ? (
                <div className="empty-card">
                  No skills found in this project. Add <code>SKILL.md</code> files under <code>.harness/skills/</code> or <code>skills/</code>.
                </div>
              ) : (
                <div className="card-grid">
                  {instructions!.skills.map(sk => (
                    <div key={sk.name} className="panel-card">
                      <strong>{sk.name}</strong>
                      <p className="card-desc">{sk.description || 'No description'}</p>
                      <div className="muted-tiny mono">{sk.path}</div>
                    </div>
                  ))}
                </div>
              )}

              <div className="section-subhead">
                <span>Configured Subagents ({subagents.length})</span>
                <span className="muted-tiny">Least-privilege agents in <code>.harness/agents/</code></span>
              </div>
              {subagents.length === 0 ? (
                <div className="empty-card">
                  No custom subagents configured yet. Create one via <code>grantbound subagent create</code>.
                </div>
              ) : (
                <div className="card-grid">
                  {subagents.map(sa => (
                    <div key={sa.name} className="panel-card">
                      <div className="panel-card-header">
                        <strong>{sa.displayName ?? sa.name}</strong>
                        <span className="badge mono">{sa.id}</span>
                      </div>
                      <div className="chip-row">
                        {sa.allow.map(a => <span key={a} className="badge mono">{a}</span>)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
