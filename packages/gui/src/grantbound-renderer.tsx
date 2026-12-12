import React from 'react';

export interface AuthorizedCapabilityDto {
  id: string;
  operation: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  risk: string;
  sideEffects: string[];
  confirmation: string;
  uiHints?: { label?: string; group?: string; previewFormat?: string; destructive?: boolean };
  obligations: Array<{ type: string }>;
  actionToken?: string;
}

export interface AuthorizedResourceDto {
  ref: { id: string; version?: string };
  type?: string;
  visibility: string;
  sensitivity?: string;
  description?: string;
  metadata?: Record<string, unknown>;
}

export interface AuthorizedViewDto {
  viewId: string;
  subjectId: string;
  policyVersion: string;
  resources: AuthorizedResourceDto[];
  capabilities: AuthorizedCapabilityDto[];
}

export interface AgentViewDto {
  id: string;
  title: string;
  kind: 'form' | 'table' | 'card' | 'diff' | 'checklist';
  description?: string;
  data?: unknown;
  actions?: Array<{ label: string; capabilityId: string; presetInput?: Record<string, unknown> }>;
  createdAt: string;
}

/**
 * React Grantbound RendererAdapter: renders agent-generated `view` resources
 * and schema-driven capability actions bound to AuthorizedView `actionToken`s.
 */
export function GenerativeViewCard({
  view,
  authorizedView,
  onRunAction,
}: {
  view: AgentViewDto;
  authorizedView: AuthorizedViewDto | null;
  onRunAction: (capabilityId: string, input: Record<string, unknown>, actionToken?: string) => void;
}) {
  const capMap = new Map((authorizedView?.capabilities ?? []).map(c => [c.id, c]));

  return (
    <div className="card" style={{ borderColor: '#58a6ff' }}>
      <div className="card-header">
        <strong>{view.title}</strong>
        <span className="pill">{view.kind}</span>
      </div>
      {view.description && <div style={{ color: 'var(--muted)', fontSize: 12 }}>{view.description}</div>}

      {view.kind === 'table' && Array.isArray(view.data) && view.data.length > 0 && typeof view.data[0] === 'object' ? (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr>
              {Object.keys(view.data[0] as Record<string, unknown>).map(col => (
                <th key={col} style={{ textAlign: 'left', borderBottom: '1px solid var(--border)', padding: '4px 6px' }}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(view.data as Array<Record<string, unknown>>).map((row, idx) => (
              <tr key={idx}>
                {Object.values(row).map((val, cIdx) => (
                  <td key={cIdx} style={{ borderBottom: '1px solid #21262d', padding: '4px 6px' }}>{String(val)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : view.data !== undefined ? (
        <pre className="code">{JSON.stringify(view.data, null, 2)}</pre>
      ) : null}

      {view.actions && view.actions.length > 0 && (
        <div className="approval-actions">
          {view.actions.map((act, idx) => {
            const authCap = capMap.get(act.capabilityId);
            return (
              <button
                key={idx}
                className="btn accent"
                disabled={!authCap}
                title={authCap ? `Authorized (${authCap.risk} risk)` : 'Not authorized in current Grantbound AuthorizedView'}
                onClick={() => onRunAction(act.capabilityId, act.presetInput ?? {}, authCap?.actionToken)}
              >
                {act.label} {authCap ? '' : '(Unauthorized)'}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
