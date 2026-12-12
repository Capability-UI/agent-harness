import {
  conditions,
  previewChanges,
  requireConfirmation,
  requireHumanReview,
  type Grantbound,
  type DeclarativeCondition,
  type Operation,
} from '@grantbound/core';

export type ApprovalMode = 'autonomous' | 'ask' | 'allowlist' | 'turbo';

const GUARDED_CAPABILITIES = [
  'workspace.write',
  'workspace.edit',
  'workspace.bash',
  'workspace.exec',
  'harness.subagent.run',
];

/** Grant a subject discover/inspect/execute/delegate allow policies for a set of
 * capability ids. Deny-by-default ensures the subject gets nothing beyond
 * the ids passed here. */
export function allowCapabilitiesFor(
  grantbound: Grantbound,
  subjectId: string,
  capabilityIds: string[],
  options: { allowDelegate?: boolean; priority?: number } = {},
): void {
  const priority = options.priority ?? 10;
  const ops: Operation[] = options.allowDelegate
    ? ['discover', 'inspect', 'execute', 'delegate']
    : ['discover', 'inspect', 'execute'];
  for (const capabilityId of capabilityIds) {
    grantbound.policy.replace({
      id: `${subjectId}-cap-${capabilityId}`,
      effect: 'allow',
      principal: { id: subjectId },
      operation: ops,
      resource: { id: capabilityId },
      priority,
    });
  }
}

/** Install default Grantbound resource policies for the main coder and human owner. */
export function installDefaultResourcePolicies(grantbound: Grantbound, coderId: string, humanId = 'user:local'): void {
  // Main coder: discover/inspect/read/delegate on workspace artifacts, skills, subagents, views, and all memory/sessions
  const coderPatterns = ['artifact:file:**', 'memory:*', 'session:*', 'skill:*', 'subagent:*', 'view:*'];
  for (const pattern of coderPatterns) {
    grantbound.policy.replace({
      id: `${coderId}-res-${pattern}`,
      effect: 'allow',
      principal: { id: coderId },
      operation: ['discover', 'inspect', 'read', 'delegate'],
      resource: { id: pattern },
      priority: 10,
    });
  }

  // Human owner: full discover/inspect/read/execute/delegate on everything
  grantbound.policy.replace({
    id: `${humanId}-owner-all`,
    effect: 'allow',
    principal: { id: humanId },
    operation: ['discover', 'inspect', 'read', 'create', 'update', 'delete', 'execute', 'share', 'delegate'],
    resource: { id: '**' },
    priority: 100,
  });

  // Information-flow taint guardrail: if session context is tainted by untrusted external data,
  // require explicit human_review before running shell, exec, or spawning subagents for ANY agent
  // (priority 50 > normal 10 and > turbo 30).
  for (const capId of ['workspace.bash', 'workspace.exec', 'harness.subagent.run']) {
    grantbound.policy.replace({
      id: `taint-guard-${capId}`,
      effect: 'allow',
      principal: { type: 'agent' },
      operation: 'execute',
      resource: { id: capId },
      conditions: [conditions.taintPresent('untrusted_external')],
      obligations: [requireHumanReview()],
      priority: 50,
    });
  }
}

/** Install least-privilege resource policies for a subagent: may read ONLY its own memory & sessions. */
export function installSubagentResourcePolicies(grantbound: Grantbound, subagentId: string): void {
  grantbound.policy.replace({
    id: `${subagentId}-own-memory`,
    effect: 'allow',
    principal: { id: subagentId },
    operation: ['discover', 'inspect', 'read'],
    resource: { id: `memory:${subagentId}` },
    priority: 10,
  });
  grantbound.policy.replace({
    id: `${subagentId}-own-sessions`,
    effect: 'allow',
    principal: { id: subagentId },
    operation: ['discover', 'inspect', 'read'],
    resource: { id: `session:${subagentId}:*` },
    priority: 10,
  });
}

/** Express approval mode purely as Grantbound policies + obligations (no ad-hoc bypasses). */
export function applyApprovalMode(grantbound: Grantbound, mode: ApprovalMode, subjectId = 'agent:coder'): void {
  // Clear prior mode policies
  for (const capId of GUARDED_CAPABILITIES) {
    grantbound.policy.remove(`mode-${subjectId}-${capId}`);
    grantbound.policy.remove(`mode-turbo-${subjectId}-${capId}`);
  }
  grantbound.policy.remove(`mode-turbo-${subjectId}`);

  if (mode === 'ask' || mode === 'allowlist') {
    for (const capId of GUARDED_CAPABILITIES) {
      grantbound.policy.replace({
        id: `mode-${subjectId}-${capId}`,
        effect: 'allow',
        principal: { id: subjectId },
        operation: 'execute',
        resource: { id: capId },
        obligations: capId === 'workspace.write' || capId === 'workspace.edit'
          ? [previewChanges(), requireConfirmation('preview')]
          : [requireConfirmation('explicit')],
        priority: 20,
      });
    }
  } else if (mode === 'turbo') {
    // High-priority turbo allow without confirmation obligations, strictly scoped to GUARDED_CAPABILITIES
    // (never `**`, so unauthorized/restricted capabilities remain denied; still below taint guard priority 50!)
    for (const capId of GUARDED_CAPABILITIES) {
      grantbound.policy.replace({
        id: `mode-turbo-${subjectId}-${capId}`,
        effect: 'allow',
        principal: { id: subjectId },
        operation: 'execute',
        resource: { id: capId },
        obligations: [],
        priority: 30,
      });
    }
  }
  // 'autonomous' relies on the base priority-10 allow policies with no confirmation obligations
}

/** Add a declarative Grantbound allowlist rule (e.g. always allow `workspace.write` or `workspace.bash` with prefix `npm test`). */
export function addAllowlistRule(
  grantbound: Grantbound,
  options: {
    id: string;
    subjectId?: string;
    capabilityId: string;
    condition?: DeclarativeCondition;
    priority?: number;
  },
): void {
  grantbound.policy.replace({
    id: options.id,
    effect: 'allow',
    principal: { id: options.subjectId ?? 'agent:coder' },
    operation: 'execute',
    resource: { id: options.capabilityId },
    conditions: options.condition ? [options.condition] : [],
    obligations: [],
    priority: options.priority ?? 25,
  });
}
