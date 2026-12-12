import React, { useEffect, useState } from 'react';
import {
  GenerativeViewCard,
  type AgentViewDto,
  type AuthorizedViewDto,
} from './grantbound-renderer';

type ApprovalMode = 'ask' | 'allowlist' | 'turbo' | 'autonomous';
type ControlTab = 'view' | 'resources' | 'policies' | 'receipts' | 'secrets';

interface SecretMetaDto {
  name: string;
  scope: 'global' | 'workspace';
  allow: string[];
  updatedAt: string;
  hint: string;
}

interface VarDto {
  name: string;
  value: string;
  scope: 'global' | 'workspace';
}

interface FeedItem {
  id: string;
  kind: 'user' | 'assistant' | 'tool';
  text: string;
}

interface PendingApproval {
  sessionId: string;
  approval: {
    requestId: string;
    capability: { id: string; risk: string };
    input: unknown;
    preview: { capability: string; input: unknown; sideEffects: string[]; risk: string; uiHints?: { previewFormat?: string } };
  };
}

interface PolicyDto {
  id: string;
  effect: string;
  principal: Record<string, unknown>;
  operation: string | string[];
  resource: { id: string };
  priority: number;
  obligations?: Array<{ type: string }>;
}

interface ReceiptDto {
  id: string;
  status: string;
  actor: { id: string; type: string };
  onBehalfOf?: { id: string; type: string };
  approvedBy?: string;
  capability: string;
  operation?: string;
  reversibleBy?: string;
  createdAt: string;
  decision: { reasonCode: string };
}

interface DelegationDto {
  id: string;
  from: { id: string };
  to: { id: string };
  capability: string;
  operations: string[];
  expiresAt: string;
}

interface DesktopBridge {
  platform?: string;
  openWorkspace?: () => Promise<void>;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface Window {
    grantboundDesktop?: DesktopBridge;
  }
}

function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, credentials: 'same-origin' });
}

export function App() {
  const [health, setHealth] = useState<{ workspace: string; mode: ApprovalMode; policyVersion: string } | null>(null);
  const [view, setView] = useState<AuthorizedViewDto | null>(null);
  const [humanView, setHumanView] = useState<AuthorizedViewDto | null>(null);
  const [policies, setPolicies] = useState<PolicyDto[]>([]);
  const [delegations, setDelegations] = useState<DelegationDto[]>([]);
  const [receipts, setReceipts] = useState<ReceiptDto[]>([]);
  const [resources, setResources] = useState<Array<{ id: string; type: string; sensitivity: string; owner?: string }>>([]);
  const [views, setViews] = useState<AgentViewDto[]>([]);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [secrets, setSecrets] = useState<SecretMetaDto[]>([]);
  const [vars, setVars] = useState<VarDto[]>([]);
  const [secName, setSecName] = useState('');
  const [secValue, setSecValue] = useState('');
  const [secScope, setSecScope] = useState<'workspace' | 'global'>('workspace');
  const [secAllow, setSecAllow] = useState('workspace.bash');
  const [varName, setVarName] = useState('');
  const [varValue, setVarValue] = useState('');
  const [varScope, setVarScope] = useState<'workspace' | 'global'>('workspace');
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [streaming, setStreaming] = useState('');
  const [prompt, setPrompt] = useState('');
  const [tab, setTab] = useState<ControlTab>('view');
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);

  const refreshAll = async () => {
    const [h, v, hv, p, r, res, d, vw, ap, sc, vr] = await Promise.all([
      apiFetch('/api/health').then(x => x.json()),
      apiFetch('/api/view').then(x => x.json()),
      apiFetch('/api/view?subject=human').then(x => x.json()),
      apiFetch('/api/policies').then(x => x.json()),
      apiFetch('/api/receipts').then(x => x.json()),
      apiFetch('/api/resources').then(x => x.json()),
      apiFetch('/api/delegations').then(x => x.json()),
      apiFetch('/api/views').then(x => x.json()),
      apiFetch('/api/approvals').then(x => x.json()),
      apiFetch('/api/secrets').then(x => x.json()),
      apiFetch('/api/vars').then(x => x.json()),
    ]);
    setHealth(h);
    setView(v);
    setHumanView(hv);
    setPolicies(p.policies ?? []);
    setReceipts((r.receipts ?? []).slice().reverse());
    setResources(res.resources ?? []);
    setDelegations(d.delegations ?? []);
    setViews(vw.views ?? []);
    setApprovals(ap.approvals ?? []);
    setSecrets(sc.secrets ?? []);
    setVars(vr.vars ?? []);
  };

  useEffect(() => {
    const onInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onInstallPrompt);
  }, []);

  useEffect(() => {
    void refreshAll();
    const es = new EventSource('/api/events', { withCredentials: true });
    es.onmessage = ev => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'text_delta') {
          setStreaming(prev => prev + msg.text);
        } else if (msg.type === 'tool_start') {
          setFeed(prev => [...prev, { id: `ts-${msg.callId}`, kind: 'tool', text: `▶ ${msg.name}(${msg.arguments})` }]);
        } else if (msg.type === 'tool_end') {
          setFeed(prev => [...prev, { id: `te-${msg.callId}`, kind: 'tool', text: `✓ ${msg.name} [${msg.receipt.status}] receipt=${msg.receipt.id}` }]);
          void refreshAll();
        } else if (msg.type === 'approval_required') {
          setApprovals(prev => [...prev, { sessionId: msg.sessionId, approval: msg.approval }]);
        } else if (msg.type === 'approval_resolved') {
          setApprovals(prev => prev.filter(a => a.approval.requestId !== msg.requestId));
          void refreshAll();
        } else if (msg.type === 'view_emitted') {
          setViews(prev => [...prev, msg.view]);
          void refreshAll();
        } else if (msg.type === 'view_invalidated') {
          void refreshAll();
        } else if (msg.type === 'run_finished') {
          setStreaming('');
          if (msg.result?.text) {
            setFeed(prev => [...prev, { id: `fin-${Date.now()}`, kind: 'assistant', text: msg.result.text }]);
          }
          void refreshAll();
        } else if (msg.type === 'error') {
          setStreaming('');
          setFeed(prev => [...prev, { id: `err-${Date.now()}`, kind: 'tool', text: `Error: ${msg.message}` }]);
        }
      } catch { /* ignore parse errors */ }
    };
    return () => es.close();
  }, []);

  const triggerInstall = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    setInstallEvent(null);
  };

  const sendPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setFeed(prev => [...prev, { id: `u-${Date.now()}`, kind: 'user', text: trimmed }]);
    setPrompt('');
    await apiFetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: trimmed }),
    });
  };

  const switchMode = async (mode: ApprovalMode) => {
    await apiFetch('/api/policies/mode', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    void refreshAll();
  };

  const resolveApproval = async (requestId: string, body: Record<string, unknown>) => {
    await apiFetch(`/api/approvals/${requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    void refreshAll();
  };

  const reverseReceipt = async (id: string) => {
    await apiFetch(`/api/receipts/${id}/reverse`, { method: 'POST' });
    void refreshAll();
  };

  const runViewAction = async (capability: string, input: Record<string, unknown>, actionToken?: string) => {
    await apiFetch('/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capability, input, actionToken }),
    });
    void refreshAll();
  };

  const saveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    const allow = secAllow.split(',').map(s => s.trim()).filter(Boolean);
    const res = await apiFetch('/api/secrets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: secName.trim(), value: secValue, scope: secScope, allow }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to save secret' }));
      setVaultError(err.error ?? 'Failed to save secret');
      return;
    }
    setSecName('');
    setSecValue('');
    void refreshAll();
  };

  const deleteSecret = async (name: string, scope: 'workspace' | 'global') => {
    setVaultError(null);
    await apiFetch(`/api/secrets/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
    void refreshAll();
  };

  const saveVar = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultError(null);
    const res = await apiFetch('/api/vars', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: varName.trim(), value: varValue, scope: varScope }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Failed to save variable' }));
      setVaultError(err.error ?? 'Failed to save variable');
      return;
    }
    setVarName('');
    setVarValue('');
    void refreshAll();
  };

  const deleteVar = async (name: string, scope: 'workspace' | 'global') => {
    setVaultError(null);
    await apiFetch(`/api/vars/${encodeURIComponent(name)}?scope=${scope}`, { method: 'DELETE' });
    void refreshAll();
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Grantbound Studio</span>
          {health && <span className="pill">{health.workspace}</span>}
          {health && <span className="pill">{health.policyVersion}</span>}
          {window.grantboundDesktop?.openWorkspace && (
            <button className="btn" onClick={() => void window.grantboundDesktop?.openWorkspace?.()}>Open Folder</button>
          )}
          {installEvent && (
            <button className="btn accent" onClick={() => void triggerInstall()}>Install App</button>
          )}
        </div>
        <div className="mode-group">
          {(['ask', 'allowlist', 'turbo', 'autonomous'] as ApprovalMode[]).map(m => (
            <button
              key={m}
              className={`mode-btn ${health?.mode === m ? 'active' : ''}`}
              onClick={() => void switchMode(m)}
            >
              {m}
            </button>
          ))}
        </div>
      </header>

      <main className="workspace-grid">
        {/* Left Pane: Conversation + Approvals + Agent Views */}
        <section className="pane">
          <div className="scroll">
            {approvals.map(({ approval }) => (
              <div key={approval.requestId} className="approval-card">
                <div className="card-header">
                  <strong>Approval Required: {approval.capability.id}</strong>
                  <span className={`pill ${approval.preview.risk}`}>{approval.preview.risk} risk</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Preview format: {approval.preview.uiHints?.previewFormat ?? 'json'} · Side effects: {approval.preview.sideEffects.join(', ') || 'none'}
                </div>
                <pre className="code">{JSON.stringify(approval.input, null, 2)}</pre>
                <div className="approval-actions">
                  <button className="btn primary" onClick={() => void resolveApproval(approval.requestId, { approved: true })}>Approve Once</button>
                  <button className="btn accent" onClick={() => void resolveApproval(approval.requestId, { approved: true, alwaysAllow: 'session' })}>Always Allow (Session)</button>
                  <button className="btn" onClick={() => void resolveApproval(approval.requestId, { approved: true, alwaysAllow: 'workspace' })}>Persist Allowlist</button>
                  <button className="btn danger" onClick={() => void resolveApproval(approval.requestId, { approved: false })}>Deny</button>
                </div>
              </div>
            ))}

            {views.map(v => (
              <GenerativeViewCard key={v.id} view={v} authorizedView={humanView} onRunAction={(c, i, t) => void runViewAction(c, i, t)} />
            ))}

            {feed.map(item => (
              <div key={item.id} className={`msg ${item.kind}`}>{item.text}</div>
            ))}
            {streaming && <div className="msg assistant">{streaming}▌</div>}
          </div>

          <form className="composer" onSubmit={e => void sendPrompt(e)}>
            <input
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="Send a goal to agent:coder..."
            />
            <button type="submit" className="btn accent">Send</button>
          </form>
        </section>

        {/* Right Pane: Grantbound Control Plane */}
        <section className="pane">
          <nav className="tabs">
            <button className={`tab ${tab === 'view' ? 'active' : ''}`} onClick={() => setTab('view')}>AuthorizedView ({view?.capabilities.length ?? 0})</button>
            <button className={`tab ${tab === 'resources' ? 'active' : ''}`} onClick={() => setTab('resources')}>Resources ({resources.length})</button>
            <button className={`tab ${tab === 'policies' ? 'active' : ''}`} onClick={() => setTab('policies')}>Policies ({policies.length})</button>
            <button className={`tab ${tab === 'receipts' ? 'active' : ''}`} onClick={() => setTab('receipts')}>Receipts ({receipts.length})</button>
            <button className={`tab ${tab === 'secrets' ? 'active' : ''}`} onClick={() => setTab('secrets')}>Secrets &amp; Vars ({secrets.length + vars.length})</button>
          </nav>

          <div className="scroll">
            {tab === 'view' && (view?.capabilities ?? []).map(cap => (
              <div key={cap.id} className="card">
                <div className="card-header">
                  <strong>{cap.id}</strong>
                  <span className={`pill ${cap.risk}`}>{cap.risk}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{cap.description}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="pill">op: {cap.operation}</span>
                  {cap.obligations.map((o, i) => <span key={i} className="pill medium">{o.type}</span>)}
                </div>
              </div>
            ))}

            {tab === 'resources' && resources.map(res => (
              <div key={res.id} className="card">
                <div className="card-header">
                  <strong>{res.id}</strong>
                  <span className="pill">{res.type} · {res.sensitivity}</span>
                </div>
                {res.owner && <div style={{ fontSize: 12, color: 'var(--muted)' }}>owner: {res.owner}</div>}
              </div>
            ))}

            {tab === 'policies' && (
              <>
                {delegations.length > 0 && (
                  <div className="card">
                    <strong>Active Delegations ({delegations.length})</strong>
                    {delegations.map(g => (
                      <div key={g.id} className="card-header">
                        <span style={{ fontSize: 12 }}>{g.from.id} → {g.to.id} ({g.capability})</span>
                        <button className="btn danger" onClick={() => void apiFetch(`/api/delegations/${g.id}`, { method: 'DELETE' }).then(() => refreshAll())}>Revoke</button>
                      </div>
                    ))}
                  </div>
                )}
                {policies.map(p => (
                  <div key={p.id} className="card">
                    <div className="card-header">
                      <strong>{p.id}</strong>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <span className="pill">p={p.priority}</span>
                        <button className="btn" onClick={() => void apiFetch(`/api/policies/${encodeURIComponent(p.id)}`, { method: 'DELETE' }).then(() => refreshAll())}>Remove</button>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {p.effect} {Array.isArray(p.operation) ? p.operation.join(',') : p.operation} on {p.resource.id}
                    </div>
                  </div>
                ))}
              </>
            )}

            {tab === 'receipts' && receipts.map(rec => (
              <div key={rec.id} className="card">
                <div className="card-header">
                  <strong>{rec.capability}</strong>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className={`pill ${rec.status === 'succeeded' ? 'low' : 'high'}`}>{rec.status}</span>
                    {rec.reversibleBy && rec.status === 'succeeded' && (
                      <button className="btn" onClick={() => void reverseReceipt(rec.id)}>Undo</button>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  actor={rec.actor.id}
                  {rec.onBehalfOf ? ` · obo=${rec.onBehalfOf.id}` : ''}
                  {rec.approvedBy ? ` · approvedBy=${rec.approvedBy}` : ''}
                  {' · '}{rec.decision.reasonCode}
                </div>
              </div>
            ))}

            {tab === 'secrets' && (
              <>
                {vaultError && (
                  <div className="card" style={{ borderColor: '#ef4444', color: '#fca5a5' }}>
                    {vaultError}
                  </div>
                )}

                <div className="card">
                  <div className="card-header">
                    <strong>Encrypted Secrets Vault (AES-256-GCM)</strong>
                    <span className="pill low">never stored in git</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                    Secrets are encrypted under <code>~/.config/grantbound/</code>, injected only into allowed targets (e.g. <code>workspace.bash</code>, <code>mcp:github</code>), and auto-redacted from tool outputs. Reference in <code>.harness/mcp.json</code> as <code>{'${secret:NAME}'}</code>.
                  </div>
                  <form onSubmit={e => void saveSecret(e)} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={secName}
                        onChange={e => setSecName(e.target.value)}
                        placeholder="SECRET_NAME (e.g. GITHUB_TOKEN)"
                        style={{ flex: 1 }}
                      />
                      <select value={secScope} onChange={e => setSecScope(e.target.value as 'workspace' | 'global')}>
                        <option value="workspace">workspace</option>
                        <option value="global">global</option>
                      </select>
                    </div>
                    <input
                      type="password"
                      value={secValue}
                      onChange={e => setSecValue(e.target.value)}
                      placeholder="Secret value (write-only, never returned by API)"
                    />
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={secAllow}
                        onChange={e => setSecAllow(e.target.value)}
                        placeholder="Allowed targets (comma-separated: workspace.bash,mcp:github)"
                        style={{ flex: 1 }}
                      />
                      <button type="submit" className="btn accent">Save Secret</button>
                    </div>
                  </form>
                </div>

                {secrets.map(s => (
                  <div key={`${s.scope}:${s.name}`} className="card">
                    <div className="card-header">
                      <strong>{s.name}</strong>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="pill">{s.scope}</span>
                        <span className="pill low">{s.hint}</span>
                        <button className="btn danger" onClick={() => void deleteSecret(s.name, s.scope)}>Delete</button>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      allow: {s.allow.length > 0 ? s.allow.join(', ') : '(provider-only)'}
                    </div>
                  </div>
                ))}

                <div className="card">
                  <div className="card-header">
                    <strong>Plain Variables</strong>
                    <span className="pill">non-secret env &amp; templates</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
                    Injected into sandboxed commands and interpolated as <code>{'${var:NAME}'}</code> in <code>.harness/mcp.json</code>.
                  </div>
                  <form onSubmit={e => void saveVar(e)} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={varName}
                        onChange={e => setVarName(e.target.value)}
                        placeholder="VAR_NAME (e.g. NODE_ENV)"
                        style={{ flex: 1 }}
                      />
                      <select value={varScope} onChange={e => setVarScope(e.target.value as 'workspace' | 'global')}>
                        <option value="workspace">workspace</option>
                        <option value="global">global</option>
                      </select>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={varValue}
                        onChange={e => setVarValue(e.target.value)}
                        placeholder="Variable value"
                        style={{ flex: 1 }}
                      />
                      <button type="submit" className="btn primary">Save Var</button>
                    </div>
                  </form>
                </div>

                {vars.map(v => (
                  <div key={`${v.scope}:${v.name}`} className="card">
                    <div className="card-header">
                      <strong>{v.name}</strong>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span className="pill">{v.scope}</span>
                        <button className="btn danger" onClick={() => void deleteVar(v.name, v.scope)}>Delete</button>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>{v.value}</div>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
