import { randomUUID } from 'node:crypto';
import type { CapabilityUI, DelegationGrant, Subject } from '@capability-ui/core';
import { DEFAULT_MAX_TURNS } from './constants.js';
import type { CupStore } from './cup-store.js';
import { installSubagentResourcePolicies } from './grants.js';
import { ensureHarnessLayout, loadHarnessState } from './harness-state.js';
import { coderSubject } from './host.js';
import { runAgentLoop, type LoopCallbacks, type LoopResult } from './loop.js';
import type { LanguageModel } from './provider.js';
import { registerMemoryResource } from './resources.js';
import { SessionLog } from './session.js';
import { loadSubagent, subagentSubject } from './subagent.js';
import type { Workspace } from './workspace.js';

export interface RunNamedSubagentResult extends LoopResult {
  name: string;
  subjectId: string;
  parentSessionId?: string;
  delegationIds: string[];
}

export async function runNamedSubagent(options: {
  workspace: Workspace;
  name: string;
  goal: string;
  cup: CapabilityUI;
  model: LanguageModel;
  store?: CupStore;
  parentSubject?: Subject;
  maxTurns?: number;
  ttlMs?: number;
  parentSessionId?: string;
  callbacks?: LoopCallbacks;
  signal?: AbortSignal;
}): Promise<RunNamedSubagentResult> {
  await ensureHarnessLayout(options.workspace);
  const { spec, prompt } = await loadSubagent(options.workspace, options.name);
  const sub = subagentSubject(spec.name, options.workspace.root);
  const parent = options.parentSubject ?? coderSubject(options.workspace.root);
  const ttlMs = options.ttlMs ?? 15 * 60_000;

  // Isolate subagent's own memory/session resources via CUP policies (read own only)
  installSubagentResourcePolicies(options.cup, sub.id);
  if (options.store) {
    registerMemoryResource(options.cup, options.store, sub.id);
  }

  // Delegate attenuated, time-boxed, non-redelegable capability grants from parent -> subagent
  const grants: DelegationGrant[] = [];
  try {
    for (const capId of spec.allow) {
      if (!options.cup.getResource(capId)) continue;
      const grant = await options.cup.delegate({
        from: parent,
        to: sub,
        capability: capId,
        operations: ['discover', 'inspect', 'execute'],
        purpose: 'coding',
        expiresInMs: ttlMs,
        maxDepth: 0,
      });
      grants.push(grant);
    }

    const state = await loadHarnessState(options.workspace, options.store, sub.id);
    state.prompt = prompt;
    const session = new SessionLog(options.workspace, randomUUID(), options.store, sub.id);
    const maxTurns = Math.max(1, Math.min(options.maxTurns ?? DEFAULT_MAX_TURNS, DEFAULT_MAX_TURNS));
    const result = await runAgentLoop({
      cup: options.cup,
      coder: sub,
      workspace: options.workspace,
      state,
      model: options.model,
      goal: options.goal,
      maxTurns,
      session,
      onBehalfOf: { id: parent.id, type: parent.type },
      callbacks: options.callbacks,
      signal: options.signal,
    });
    return {
      ...result,
      name: spec.name,
      subjectId: sub.id,
      parentSessionId: options.parentSessionId,
      delegationIds: grants.map(g => g.id),
    };
  } finally {
    // Always revoke temporary delegation grants when subagent finishes
    for (const grant of grants) {
      options.cup.revokeGrant(grant.id);
    }
  }
}
