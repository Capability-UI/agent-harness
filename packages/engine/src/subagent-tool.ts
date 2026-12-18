import {
  defineCapability,
  subject as makeSubject,
  type Capability,
  type ExecutionContext,
} from '@grantbound/core';
import { DEFAULT_MAX_TURNS } from './constants.js';
import { CODER_SUBJECT_ID } from './grantbound-store.js';
import { lookupActiveApprovalCallback } from './loop.js';
import { createModel } from './provider.js';
import type { HarnessRuntime } from './runtime.js';
import { runNamedSubagent } from './run-subagent.js';
import type { Workspace } from './workspace.js';

function asRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  return input as Record<string, unknown>;
}

function str(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === 'string' ? value : '';
}

export function subagentRunCapability(workspace: Workspace, runtime: HarnessRuntime): Capability {
  return defineCapability({
    id: 'harness.subagent.run',
    operation: 'execute',
    version: '1.0',
    sensitivity: 'confidential',
    schema: { type: 'object' },
    outputSchema: { type: 'object' },
    confirmation: 'none',
    idempotency: 'none',
    description:
      'Run a saved named subagent in-process with attenuated Grantbound delegation grants (revoked on completion). Returns child text, stop reason, session id, and delegation ids.',
    risk: 'high',
    sideEffects: ['process_spawn'],
    reversibility: 'irreversible',
    uiHints: { label: 'Spawn Subagent', group: 'subagents', previewFormat: 'json' },
    inputSchema: {
      type: 'object',
      required: ['name', 'goal'],
      properties: {
        name: { type: 'string', description: 'Saved subagent name (from harness subagent create).' },
        goal: { type: 'string', description: 'Goal prompt for this subagent session.' },
        maxTurns: { type: 'number', description: `Optional turn budget (default 20, cap ${DEFAULT_MAX_TURNS}).` },
      },
    },
    handler: async (input: unknown, context: ExecutionContext) => {
      const rec = asRecord(input);
      const name = str(rec, 'name');
      const goal = str(rec, 'goal');
      if (!name.trim()) throw new Error('SUBAGENT_NAME_REQUIRED');
      if (!goal.trim()) throw new Error('SUBAGENT_GOAL_REQUIRED');
      const grantbound = runtime.grantbound;
      if (!grantbound) throw new Error('SUBAGENT_RUN_NO_CUP');
      const model = runtime.model ?? createModel({});
      if (!model) throw new Error('SUBAGENT_RUN_NO_MODEL');
      const maxTurnsRaw = rec.maxTurns;
      const maxTurns = typeof maxTurnsRaw === 'number' && Number.isFinite(maxTurnsRaw) ? maxTurnsRaw : 20;
      const rawSessionId = (context as Record<string, unknown>).sessionId;
      const ctxSessionId = typeof rawSessionId === 'string' ? rawSessionId : undefined;
      const actorId = context.actorId ?? CODER_SUBJECT_ID;
      const parentSubject = makeSubject(
        actorId,
        { role: actorId === CODER_SUBJECT_ID ? 'coder' : 'subagent', workspaceId: workspace.root },
        true,
      );
      const subResourceId = `subagent:${name.trim()}`;
      const subResource = grantbound.getResource(subResourceId);
      if (subResource) {
        const subAuth = await grantbound.authorize({
          subject: parentSubject,
          operation: 'execute',
          resource: subResource,
          purpose: context.purpose ?? 'coding',
          context: { channel: context.channel, workspace: workspace.root, provenance: context.provenance },
        });
        if (subAuth.effect !== 'allow') {
          throw new Error(`GB_NOT_AUTHORIZED:${subAuth.reasonCode}:${subResourceId}`);
        }
      }
      const parentApprovalCb = lookupActiveApprovalCallback(grantbound, ctxSessionId);
      const result = await runNamedSubagent({
        workspace,
        name,
        goal,
        grantbound,
        model,
        parentSubject,
        store: runtime.store,
        secrets: runtime.secrets,
        maxTurns,
        parentSessionId: ctxSessionId ?? (typeof context.requestId === 'string' ? context.requestId : undefined),
        initialProvenance: context.provenance,
        callbacks: parentApprovalCb ? { onApprovalRequired: parentApprovalCb } : undefined,
        signal: context.signal,
      });
      return {
        name: result.name,
        subjectId: result.subjectId,
        text: result.text,
        turns: result.turns,
        stopReason: result.stopReason,
        sessionId: result.sessionId,
        delegationIds: result.delegationIds,
        provenance: result.provenance ?? [],
        parentRequestId: context.requestId,
      };
    },
  });
}
