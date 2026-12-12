import {
  conditions,
  previewChanges,
  requireConfirmation,
  requireHumanReview,
  type CapabilityUI,
  type DeclarativeCondition,
  type Operation,
} from '@capability-ui/core';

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
  cup: CapabilityUI,
  subjectId: string,
  capabilityIds: string[],
  options: { allowDelegate?: boolean; priority?: number } = {},
): void {
  const priority = options.priority ?? 10;
  const ops: Operation[] = options.allowDelegate
    ? ['discover', 'inspect', 'execute', 'delegate']
    : ['discover', 'inspect', 'execute'];
  for (const capabilityId of capabilityIds) {
    cup.policy.replace({
      id: `${subjectId}-cap-${capabilityId}`,
      effect: 'allow',
      principal: { id: subjectId },
      operation: ops,
      resource: { id: capabilityId },
      priority,
    });
  }
}

/** Install default CUP resource policies for the main coder and human owner. */
export function installDefaultResourcePolicies(cup: CapabilityUI, coderId: string, humanId = 'user:local'): void {
  // Main coder: discover/inspect/read/delegate on workspace artifacts, skills, subagents, views, and all memory/sessions
  const coderPatterns = ['artifact:file:**', 'memory:*', 'session:*', 'skill:*', 'subagent:*', 'view:*'];
  for (const pattern of coderPatterns) {
    cup.policy.replace({
      id: `${coderId}-res-${pattern}`,
      effect: 'allow',
      principal: { id: coderId },
      operation: ['discover', 'inspect', 'read', 'delegate'],
      resource: { id: pattern },
      priority: 10,
    });
  }

  // Human owner: full discover/inspect/read/execute/delegate on everything
  cup.policy.replace({
    id: `${humanId}-owner-all`,
    effect: 'allow',
    principal: { id: humanId },
    operation: ['discover', 'inspect', 'read', 'create', 'update', 'delete', 'execute', 'share', 'delegate'],
    resource: { id: '**' },
    priority: 100,
  });

  // Information-flow taint guardrail: if session context is tainted by untrusted external data,
  // require explicit human_review before running shell or external MCP tools (priority 50 > normal 10).
  for (const capId of ['workspace.bash', 'workspace.exec']) {
    cup.policy.replace({
      id: `taint-guard-${capId}`,
      effect: 'allow',
      principal: { id: coderId },
      operation: 'execute',
      resource: { id: capId },
      conditions: [conditions.taintPresent('untrusted_external')],
      obligations: [requireHumanReview()],
      priority: 50,
    });
  }
}

/** Install least-privilege resource policies for a subagent: may read ONLY its own memory & sessions. */
export function installSubagentResourcePolicies(cup: CapabilityUI, subagentId: string): void {
  cup.policy.replace({
    id: `${subagentId}-own-memory`,
    effect: 'allow',
    principal: { id: subagentId },
    operation: ['discover', 'inspect', 'read'],
    resource: { id: `memory:${subagentId}` },
    priority: 10,
  });
  cup.policy.replace({
    id: `${subagentId}-own-sessions`,
    effect: 'allow',
    principal: { id: subagentId },
    operation: ['discover', 'inspect', 'read'],
    resource: { id: `session:${subagentId}:*` },
    priority: 10,
  });
}

/** Express approval mode purely as CUP policies + obligations (no ad-hoc bypasses). */
export function applyApprovalMode(cup: CapabilityUI, mode: ApprovalMode, subjectId = 'agent:coder'): void {
  // Clear prior mode policies
  for (const capId of GUARDED_CAPABILITIES) {
    cup.policy.remove(`mode-${subjectId}-${capId}`);
  }
  cup.policy.remove(`mode-turbo-${subjectId}`);

  if (mode === 'ask' || mode === 'allowlist') {
    for (const capId of GUARDED_CAPABILITIES) {
      cup.policy.replace({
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
    // High-priority turbo allow without confirmation obligations (still below taint guard priority 50!)
    cup.policy.replace({
      id: `mode-turbo-${subjectId}`,
      effect: 'allow',
      principal: { id: subjectId },
      operation: ['discover', 'inspect', 'execute'],
      resource: { id: '**' },
      obligations: [],
      priority: 30,
    });
  }
  // 'autonomous' relies on the base priority-10 allow policies with no confirmation obligations
}

/** Add a declarative CUP allowlist rule (e.g. always allow `workspace.write` or `workspace.bash` with prefix `npm test`). */
export function addAllowlistRule(
  cup: CapabilityUI,
  options: {
    id: string;
    subjectId?: string;
    capabilityId: string;
    condition?: DeclarativeCondition;
    priority?: number;
  },
): void {
  cup.policy.replace({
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
