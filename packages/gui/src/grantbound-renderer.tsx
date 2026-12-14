import React, { useState } from 'react';

export interface AuthorizedCapabilityDto {
  id: string;
  operation: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  risk: string;
  sideEffects: string[];
  confirmation: string;
  uiHints?: { label?: string; group?: string; previewFormat?: string; destructive?: boolean };
  obligations: Array<{ type: string; mode?: string }>;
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

const READ_ONLY_CAPABILITIES = new Set([
  'workspace.read',
  'workspace.glob',
  'workspace.grep',
  'harness.memory.read',
  'harness.skill.read',
  'harness.features.read',
]);

function requiresActionConfirmation(cap: AuthorizedCapabilityDto): boolean {
  if (!READ_ONLY_CAPABILITIES.has(cap.id)) return true;
  if (cap.risk !== 'low') return true;
  if (cap.sideEffects.length > 0) return true;
  if (cap.confirmation !== 'none' || cap.obligations.length > 0) return true;
  return false;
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
  const [confirmingIdx, setConfirmingIdx] = useState<number | null>(null);

  return (
    <div className="panel-card view-card">
      <div className="panel-card-header">
        <strong>{view.title}</strong>
        <span className="badge">{view.kind}</span>
      </div>
      {view.description && <p className="card-desc">{view.description}</p>}

      {view.kind === 'table' && Array.isArray(view.data) && view.data.length > 0 && typeof view.data[0] === 'object' ? (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {Object.keys(view.data[0] as Record<string, unknown>).map(col => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(view.data as Array<Record<string, unknown>>).map((row, idx) => (
                <tr key={idx}>
                  {Object.values(row).map((val, cIdx) => (
                    <td key={cIdx}>{String(val)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view.data !== undefined ? (
        <pre className="code"><code>{JSON.stringify(view.data, null, 2)}</code></pre>
      ) : null}

      {view.actions && view.actions.length > 0 && (
        <div className="approval-actions" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
          {view.actions.map((act, idx) => {
            const authCap = capMap.get(act.capabilityId);
            const needsConfirm = authCap ? requiresActionConfirmation(authCap) : true;
            const isConfirming = confirmingIdx === idx;
            const formattedInput = JSON.stringify(act.presetInput ?? {}, null, 2);

            return (
              <div key={idx} className="view-action-item" style={{ border: '1px solid var(--border, #333)', borderRadius: '6px', padding: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <div>
                    <strong>{act.label}</strong>{' '}
                    <code className="mono">{act.capabilityId}</code>
                    {authCap && <span className={`risk-pill risk-${authCap.risk}`} style={{ marginLeft: '6px' }}>{authCap.risk} risk</span>}
                  </div>
                  {!isConfirming ? (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!authCap}
                      title={authCap ? `Capability: ${act.capabilityId} (${authCap.risk} risk)` : 'Not authorized in current Grantbound AuthorizedView'}
                      onClick={() => {
                        if (!authCap) return;
                        if (needsConfirm) {
                          setConfirmingIdx(idx);
                        } else {
                          onRunAction(act.capabilityId, act.presetInput ?? {}, authCap.actionToken);
                        }
                      }}
                    >
                      {!authCap ? `${act.label} (Unauthorized)` : needsConfirm ? `Review & Run` : act.label}
                    </button>
                  ) : (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        className="btn danger-outline"
                        onClick={() => setConfirmingIdx(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => {
                          setConfirmingIdx(null);
                          onRunAction(act.capabilityId, act.presetInput ?? {}, authCap?.actionToken);
                        }}
                      >
                        Confirm & Execute {act.capabilityId}
                      </button>
                    </div>
                  )}
                </div>
                <pre className="code" style={{ marginTop: '6px', marginBottom: 0 }}><code>{formattedInput}</code></pre>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
