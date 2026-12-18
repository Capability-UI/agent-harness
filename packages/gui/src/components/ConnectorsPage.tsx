import React, { useState } from 'react';
import type { ConnectorDto, SecretMetaDto } from '../types';
import { EditIcon, KeyIcon, PlugIcon, PlusIcon, RefreshIcon, ShieldIcon, TrashIcon } from './Icons';

interface ConnectorsPageProps {
  connectors: ConnectorDto[];
  secrets: SecretMetaDto[];
  onSaveConnector: (payload: {
    name: string;
    url: string;
    headers: Record<string, string>;
    allow: string[];
    defaultConfirmation: 'none' | 'explicit' | 'human_review';
    enabled: boolean;
    description?: string;
    isEdit?: boolean;
  }) => Promise<void>;
  onDeleteConnector: (name: string) => Promise<void>;
  onTestConnector: (name: string) => Promise<void>;
  onReloadConnectors: () => Promise<void>;
  onOpenSecretsSettings: () => void;
}

interface ConnectorTemplate {
  name: string;
  label: string;
  description: string;
  url: string;
  headers: Record<string, string>;
  allow: string[];
  defaultConfirmation: 'none' | 'explicit' | 'human_review';
}

const TEMPLATES: ConnectorTemplate[] = [
  {
    name: 'github',
    label: 'GitHub MCP',
    description: 'Search repos, inspect pull requests, and manage issues via Streamable HTTP MCP.',
    url: 'https://api.githubcopilot.com/mcp/',
    headers: { Authorization: 'Bearer ${secret:GITHUB_TOKEN}' },
    allow: ['get_issue', 'list_pull_requests', 'get_file_contents'],
    defaultConfirmation: 'explicit',
  },
  {
    name: 'linear',
    label: 'Linear MCP',
    description: 'Read project issues, cycles, and update ticket states.',
    url: 'https://mcp.linear.app/mcp',
    headers: { Authorization: 'Bearer ${secret:LINEAR_API_KEY}' },
    allow: ['list_issues', 'get_issue'],
    defaultConfirmation: 'explicit',
  },
  {
    name: 'slack',
    label: 'Slack MCP',
    description: 'Read team channels and post updates with human review.',
    url: 'https://mcp.slack.example/mcp',
    headers: { Authorization: 'Bearer ${secret:SLACK_BOT_TOKEN}' },
    allow: ['list_channels', 'read_messages'],
    defaultConfirmation: 'human_review',
  },
  {
    name: 'local-mcp',
    label: 'Local HTTP MCP',
    description: 'Connect to any local or internal Streamable HTTP MCP server.',
    url: 'http://127.0.0.1:8080/mcp',
    headers: {},
    allow: [],
    defaultConfirmation: 'explicit',
  },
];

export function ConnectorsPage({
  connectors,
  secrets,
  onSaveConnector,
  onDeleteConnector,
  onTestConnector,
  onReloadConnectors,
  onOpenSecretsSettings,
}: ConnectorsPageProps) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [headersText, setHeadersText] = useState('');
  const [allowText, setAllowText] = useState('');
  const [defaultConfirmation, setDefaultConfirmation] = useState<'none' | 'explicit' | 'human_review'>('explicit');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDeleteName, setConfirmDeleteName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openNew = (tpl?: ConnectorTemplate) => {
    setError(null);
    setEditingName(null);
    setName(tpl?.name ?? '');
    setUrl(tpl?.url ?? '');
    setDescription(tpl?.description ?? '');
    setHeadersText(
      tpl && Object.keys(tpl.headers).length > 0
        ? Object.entries(tpl.headers).map(([k, v]) => `${k}: ${v}`).join('\n')
        : '',
    );
    setAllowText(tpl ? tpl.allow.join(', ') : '');
    setDefaultConfirmation(tpl?.defaultConfirmation ?? 'explicit');
    setEnabled(true);
    setFormOpen(true);
  };

  const openEdit = (conn: ConnectorDto) => {
    setError(null);
    setEditingName(conn.name);
    setName(conn.name);
    setUrl(conn.url);
    setDescription(conn.description ?? '');
    setHeadersText(Object.entries(conn.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n'));
    setAllowText((conn.allow ?? []).join(', '));
    setDefaultConfirmation(conn.defaultConfirmation ?? 'explicit');
    setEnabled(conn.enabled);
    setFormOpen(true);
  };

  const parseHeaders = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
    return out;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy('save');
    try {
      await onSaveConnector({
        name: name.trim(),
        url: url.trim(),
        description: description.trim() || undefined,
        headers: parseHeaders(headersText),
        allow: allowText.split(',').map(s => s.trim()).filter(Boolean),
        defaultConfirmation,
        enabled,
        isEdit: Boolean(editingName),
      });
      setFormOpen(false);
      setEditingName(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save connector');
    } finally {
      setBusy(null);
    }
  };

  const toggleAllowedTool = async (conn: ConnectorDto, fullToolId: string) => {
    const shortName = fullToolId.startsWith(`${conn.name}.`) ? fullToolId.slice(conn.name.length + 1) : fullToolId;
    const hasIt = conn.allow.includes(shortName) || conn.allow.includes(fullToolId);
    const nextAllow = hasIt
      ? conn.allow.filter(a => a !== shortName && a !== fullToolId)
      : [...conn.allow, shortName];
    setBusy(`toggle-${conn.name}`);
    setError(null);
    try {
      await onSaveConnector({
        name: conn.name,
        url: conn.url,
        headers: conn.headers,
        allow: nextAllow,
        defaultConfirmation: conn.defaultConfirmation,
        enabled: conn.enabled,
        description: conn.description,
        isEdit: true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update connector tools');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page-stage">
      <header className="page-header">
        <div>
          <h1>Connectors</h1>
          <p>Connect external MCP servers to this workspace under Grantbound&rsquo;s deny-by-default security boundary.</p>
        </div>
        <div className="page-header-actions">
          <button
            type="button"
            className="btn subtle"
            disabled={busy === 'reload'}
            onClick={async () => {
              setError(null);
              setBusy('reload');
              try {
                await onReloadConnectors();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Failed to refresh connectors');
              } finally {
                setBusy(null);
              }
            }}
          >
            <RefreshIcon size={14} /> Refresh All
          </button>
          <button type="button" className="btn primary" onClick={() => openNew()}>
            <PlusIcon size={14} /> Add Connector
          </button>
        </div>
      </header>

      <div className="page-scroll">
        <div className="page-inner">
          {error && !formOpen && <div className="alert-error">{error}</div>}
          <div className="callout-info">
            <ShieldIcon size={16} />
            <div>
              <strong>Deny-by-default MCP isolation</strong>
              <p>
                Remote tools are never exposed until you explicitly allow them. Reference encrypted API keys in headers
                using <code>{'${secret:NAME}'}</code> (scoped to <code>mcp:&lt;name&gt;</code> in Secrets Vault). External
                responses automatically trigger Grantbound&rsquo;s priority-50 untrusted-input guardrail.
              </p>
            </div>
            <button type="button" className="btn subtle" onClick={onOpenSecretsSettings}>
              <KeyIcon size={13} /> Secrets Vault
            </button>
          </div>

          {formOpen && (
            <form className="panel-card form-stack" onSubmit={e => void handleSubmit(e)}>
              <div className="panel-card-header">
                <strong>{editingName ? `Edit Connector: ${editingName}` : 'Add MCP Connector'}</strong>
                <button type="button" className="btn subtle" onClick={() => setFormOpen(false)}>Cancel</button>
              </div>
              {error && <div className="alert-error">{error}</div>}

              <div className="form-row-2">
                <label className="field">
                  <span>Connector name (namespace)</span>
                  <input
                    value={name}
                    onChange={e => setName(e.target.value)}
                    disabled={Boolean(editingName)}
                    placeholder="e.g. github, linear, postgres"
                    required
                  />
                </label>
                <label className="field">
                  <span>Default confirmation for its tools</span>
                  <select
                    value={defaultConfirmation}
                    onChange={e => setDefaultConfirmation(e.target.value as 'none' | 'explicit' | 'human_review')}
                  >
                    <option value="explicit">Ask for approval (explicit)</option>
                    <option value="human_review">Require human review</option>
                    <option value="none">Run automatically (no confirmation)</option>
                  </select>
                </label>
              </div>

              <label className="field">
                <span>Streamable HTTP MCP Endpoint URL</span>
                <input
                  value={url}
                  onChange={e => setUrl(e.target.value)}
                  placeholder="https://example.com/mcp"
                  required
                />
              </label>

              <label className="field">
                <span>Description <em className="muted">(optional)</em></span>
                <input
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="What this connector gives the agent access to"
                />
              </label>

              <div className="field">
                <span>HTTP Headers <em className="muted">(one per line: Header-Name: value — supports {'${secret:NAME}'})</em></span>
                <textarea
                  rows={3}
                  value={headersText}
                  onChange={e => setHeadersText(e.target.value)}
                  placeholder="Authorization: Bearer ${secret:GITHUB_TOKEN}"
                />
                {secrets.length > 0 && (
                  <div className="chip-row">
                    <span className="muted-tiny">Insert secret:</span>
                    {secrets.map(s => (
                      <button
                        key={`${s.scope}:${s.name}`}
                        type="button"
                        className="chip-btn"
                        onClick={() =>
                          setHeadersText(prev =>
                            `${prev.trim() ? `${prev.trim()}\n` : ''}Authorization: Bearer \${secret:${s.name}}`,
                          )
                        }
                      >
                        ${'{'}secret:{s.name}{'}'}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <label className="field">
                <span>Allowed tools <em className="muted">(comma-separated; leave empty to discover tools first with deny-by-default)</em></span>
                <input
                  value={allowText}
                  onChange={e => setAllowText(e.target.value)}
                  placeholder="list_issues, get_pull_request"
                />
              </label>

              <div className="form-footer">
                <label className="checkbox-row">
                  <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                  <span>Enabled</span>
                </label>
                <button type="submit" className="btn primary" disabled={busy === 'save'}>
                  {busy === 'save' ? 'Connecting…' : editingName ? 'Save & Reconnect' : 'Save & Connect'}
                </button>
              </div>
            </form>
          )}

          {/* Configured Connectors */}
          <div className="section-subhead">
            <span>Configured in this workspace ({connectors.length})</span>
            <span className="muted-tiny">Stored in <code>.harness/mcp.json</code></span>
          </div>

          {connectors.length === 0 ? (
            <div className="empty-card">
              No MCP connectors configured for this workspace yet. Pick a template below or add a custom HTTP MCP endpoint.
            </div>
          ) : (
            <div className="card-grid">
              {connectors.map(conn => (
                <div key={conn.name} className="panel-card connector-card">
                  <div className="panel-card-header">
                    <div className="connector-title-wrap">
                      <span className={`status-dot ${conn.status === 'connected' ? 'ok' : conn.status === 'error' ? 'err' : 'off'}`} />
                      <strong>{conn.name}</strong>
                      <span className={`badge ${conn.status === 'connected' ? 'allow' : conn.status === 'error' ? 'danger' : ''}`}>
                        {conn.status}
                      </span>
                    </div>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn subtle"
                        disabled={busy === `test-${conn.name}`}
                        onClick={async () => {
                          setError(null);
                          setBusy(`test-${conn.name}`);
                          try {
                            await onTestConnector(conn.name);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : `Failed to test connector "${conn.name}"`);
                          } finally {
                            setBusy(null);
                          }
                        }}
                      >
                        <RefreshIcon size={12} /> Test
                      </button>
                      <button type="button" className="btn subtle" onClick={() => openEdit(conn)}>
                        <EditIcon size={12} /> Edit
                      </button>
                      {confirmDeleteName === conn.name ? (
                        <>
                          <button
                            type="button"
                            className="btn danger tiny"
                            disabled={busy === `del-${conn.name}`}
                            onClick={async () => {
                              setError(null);
                              setBusy(`del-${conn.name}`);
                              try {
                                await onDeleteConnector(conn.name);
                                setConfirmDeleteName(null);
                              } catch (err) {
                                setError(err instanceof Error ? err.message : `Failed to delete connector "${conn.name}"`);
                              } finally {
                                setBusy(null);
                              }
                            }}
                          >
                            {busy === `del-${conn.name}` ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            className="btn subtle tiny"
                            onClick={() => setConfirmDeleteName(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn danger-outline"
                          title={`Delete connector ${conn.name}`}
                          onClick={() => setConfirmDeleteName(conn.name)}
                        >
                          <TrashIcon size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  {conn.description && <p className="card-desc">{conn.description}</p>}
                  <div className="connector-url mono">{conn.url}</div>

                  {conn.error && <div className="alert-error compact">{conn.error}</div>}

                  <div className="connector-meta-row">
                    <span className="badge">confirmation: {conn.defaultConfirmation}</span>
                    <span className="badge">{conn.allow.length} allowed tool{conn.allow.length === 1 ? '' : 's'}</span>
                  </div>

                  {conn.tools.length > 0 && (
                    <div className="tool-chip-section">
                      <div className="muted-tiny">Discovered tools (click to allow/revoke):</div>
                      <div className="chip-row">
                        {conn.tools.map(t => {
                          const shortName = t.startsWith(`${conn.name}.`) ? t.slice(conn.name.length + 1) : t;
                          const isAllowed = conn.allow.includes(shortName) || conn.allow.includes(t);
                          return (
                            <button
                              key={t}
                              type="button"
                              className={`chip-btn ${isAllowed ? 'active' : ''}`}
                              onClick={() => void toggleAllowedTool(conn, t)}
                              title={isAllowed ? 'Click to revoke agent access' : 'Click to grant agent access'}
                            >
                              {isAllowed ? '✓ ' : '+ '}
                              {shortName}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Templates */}
          <div className="section-subhead">
            <span>Quick-Start Templates</span>
          </div>
          <div className="card-grid">
            {TEMPLATES.map(tpl => (
              <div key={tpl.name} className="panel-card template-card">
                <div className="panel-card-header">
                  <div className="connector-title-wrap">
                    <PlugIcon size={15} />
                    <strong>{tpl.label}</strong>
                  </div>
                  <button type="button" className="btn subtle" onClick={() => openNew(tpl)}>
                    Configure
                  </button>
                </div>
                <p className="card-desc">{tpl.description}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
