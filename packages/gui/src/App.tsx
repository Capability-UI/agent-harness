import React, { useEffect, useState } from 'react';
import {
  GenerativeViewCard,
  type AgentViewDto,
  type AuthorizedViewDto,
} from './grantbound-renderer';

type ApprovalMode = 'ask' | 'allowlist' | 'turbo' | 'autonomous';
type ControlTab = 'view' | 'resources' | 'policies' | 'receipts';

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

export function App() {
  const [health, setHealth] = useState<{ workspace: string; mode: ApprovalMode; policyVersion: string } | null>(null);
  const [view, setView] = useState<AuthorizedViewDto | null>(null);
  const [policies, setPolicies] = useState<PolicyDto[]>([]);
  const [delegations, setDelegations] = useState<DelegationDto[]>([]);
  const [receipts, setReceipts] = useState<ReceiptDto[]>([]);
  const [resources, setResources] = useState<Array<{ id: string; type: string; sensitivity: string; owner?: string }>>([]);
  const [views, setViews] = useState<AgentViewDto[]>([]);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [streaming, setStreaming] = useState('');
  const [prompt, setPrompt] = useState('');
  const [tab, setTab] = useState<ControlTab>('view');

  const refreshAll = async () => {
    const [h, v, p, r, res, d, vw, ap] = await Promise.all([
      fetch('/api/health').then(x => x.json()),
      fetch('/api/view').then(x => x.json()),
      fetch('/api/policies').then(x => x.json()),
      fetch('/api/receipts').then(x => x.json()),
      fetch('/api/resources').then(x => x.json()),
      fetch('/api/delegations').then(x => x.json()),
      fetch('/api/views').then(x => x.json()),
      fetch('/api/approvals').then(x => x.json()),
    ]);
    setHealth(h);
    setView(v);
    setPolicies(p.policies ?? []);
    setReceipts((r.receipts ?? []).slice().reverse());
    setResources(res.resources ?? []);
    setDelegations(d.delegations ?? []);
    setViews(vw.views ?? []);
    setApprovals(ap.approvals ?? []);
  };

  useEffect(() => {
    void refreshAll();
    const es = new EventSource('/api/events');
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

  const sendPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setFeed(prev => [...prev, { id: `u-${Date.now()}`, kind: 'user', text: trimmed }]);
    setPrompt('');
    await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: trimmed }),
    });
  };

  const switchMode = async (mode: ApprovalMode) => {
    await fetch('/api/policies/mode', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    void refreshAll();
  };

  const resolveApproval = async (requestId: string, body: Record<string, unknown>) => {
    await fetch(`/api/approvals/${requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    void refreshAll();
  };

  const reverseReceipt = async (id: string) => {
    await fetch(`/api/receipts/${id}/reverse`, { method: 'POST' });
    void refreshAll();
  };

  const runViewAction = async (capability: string, input: Record<string, unknown>, actionToken?: string) => {
    await fetch('/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capability, input, actionToken }),
    });
    void refreshAll();
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Grantbound Agent Harness Studio</span>
          {health && <span className="pill">{health.workspace}</span>}
          {health && <span className="pill">{health.policyVersion}</span>}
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
              <GenerativeViewCard key={v.id} view={v} authorizedView={view} onRunAction={(c, i, t) => void runViewAction(c, i, t)} />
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
                        <button className="btn danger" onClick={() => void fetch(`/api/delegations/${g.id}`, { method: 'DELETE' }).then(() => refreshAll())}>Revoke</button>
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
                        <button className="btn" onClick={() => void fetch(`/api/policies/${encodeURIComponent(p.id)}`, { method: 'DELETE' }).then(() => refreshAll())}>Remove</button>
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
          </div>
        </section>
      </main>
    </div>
  );
}
