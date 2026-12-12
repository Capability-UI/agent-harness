import type { CapabilityUI, Subject } from '@capability-ui/core';
import type { CupStore } from './cup-store.js';
import type { LanguageModel } from './provider.js';
import { runNamedSubagent, type RunNamedSubagentResult } from './run-subagent.js';
import { createSubagent, loadSubagent } from './subagent.js';
import type { Workspace } from './workspace.js';

export const EVALUATOR_NAME = 'evaluator';

const EVALUATOR_PROMPT = `You are an independent verification evaluator.
You did NOT write the code. Your job is to objectively verify whether the goal and acceptance criteria are actually met.
- Inspect modified files with workspace.read / workspace.glob / workspace.grep.
- Do not assume tests pass; inspect test results and edge cases skeptically.
- End your response with a concise verdict starting with PASS or FAIL and concrete evidence.`;

/** Ensure the built-in read-only Evaluator subagent exists and run it with attenuated CUP grants. */
export async function runEvaluatorSubagent(options: {
  workspace: Workspace;
  cup: CapabilityUI;
  model: LanguageModel;
  store?: CupStore;
  parentSubject?: Subject;
  goal: string;
  allowBash?: boolean;
  maxTurns?: number;
  signal?: AbortSignal;
}): Promise<RunNamedSubagentResult & { passed: boolean }> {
  const allow = options.allowBash
    ? ['workspace.read', 'workspace.glob', 'workspace.grep', 'workspace.bash', 'harness.features.read']
    : ['workspace.read', 'workspace.glob', 'workspace.grep', 'harness.features.read'];

  try {
    await loadSubagent(options.workspace, EVALUATOR_NAME);
  } catch {
    await createSubagent(options.workspace, {
      name: EVALUATOR_NAME,
      displayName: 'Independent Evaluator',
      promptText: EVALUATOR_PROMPT,
      allow,
    });
  }

  const result = await runNamedSubagent({
    workspace: options.workspace,
    name: EVALUATOR_NAME,
    goal: `Verify the following goal independently:\n${options.goal}`,
    cup: options.cup,
    model: options.model,
    store: options.store,
    parentSubject: options.parentSubject,
    maxTurns: options.maxTurns ?? 10,
    signal: options.signal,
  });

  const passed = /\bPASS\b/i.test(result.text) && !/\bFAIL\b/i.test(result.text.split('\n').slice(-5).join('\n'));
  return { ...result, passed };
}
