import type {
  ActorType,
  AuthorizedCapability,
  Grantbound,
  Confirmation,
  ProgressChunk,
  Receipt,
  Subject,
} from '@grantbound/core';
import type { CheckpointManager } from './checkpoints.js';
import { compactMessages } from './compaction.js';
import type { ChatMessage, ToolCall } from './context.js';
import { buildSystemPrompt } from './context.js';
import type { HarnessState } from './harness-state.js';
import type { LanguageModel, ToolSpec } from './provider.js';
import type { SecretManager } from './secrets.js';
import { nowIso, SessionLog, type SessionEvent } from './session.js';
import type { Workspace } from './workspace.js';

export interface LoopResult {
  text: string;
  turns: number;
  stopReason: string;
  sessionId: string;
  usage?: { inputTokens: number; outputTokens: number; cachedTokens: number };
  provenance?: string[];
}

export interface ApprovalRequest {
  requestId: string;
  capability: AuthorizedCapability;
  input: unknown;
  inputHash: string;
  preview: { capability: string; input: unknown; sideEffects: string[]; risk: string; uiHints?: AuthorizedCapability['uiHints'] };
  obligations: AuthorizedCapability['obligations'];
}

export type ApprovalResponse =
  | { approved: true; confirmation: Confirmation }
  | { approved: false; reason?: string };

export interface LoopCallbacks {
  onTextDelta?: (text: string) => void;
  onReasoningDelta?: (text: string) => void;
  onToolStart?: (call: ToolCall) => void;
  onToolProgress?: (callId: string, chunk: ProgressChunk) => void;
  onToolEnd?: (call: ToolCall, receipt: Receipt, observation: string) => void;
  onApprovalRequired?: (req: ApprovalRequest) => Promise<ApprovalResponse>;
  onProvenanceAdded?: (provenance: string[]) => void | Promise<void>;
}

/** Active approval-callback registry keyed by Grantbound instance & sessionId so nested subagents inherit human approval callbacks. */
const activeApprovalCallbacks = new WeakMap<Grantbound, Map<string, NonNullable<LoopCallbacks['onApprovalRequired']>>>();

export function lookupActiveApprovalCallback(
  grantbound: Grantbound,
  sessionId?: string,
): LoopCallbacks['onApprovalRequired'] | undefined {
  const bySession = activeApprovalCallbacks.get(grantbound);
  if (!bySession) return undefined;
  if (sessionId && bySession.has(sessionId)) return bySession.get(sessionId);
  return undefined;
}

export interface LifecycleHooks {
  preTool?: (call: ToolCall, input: unknown) => Promise<{ allow: boolean; reason?: string } | void>;
  postTool?: (call: ToolCall, receipt: Receipt, result: unknown) => Promise<string | void>;
  onStop?: (context: { turns: number; text: string; workspace: Workspace }) => Promise<{ allowStop: boolean; feedback?: string } | void>;
}

function argHint(inputSchema: unknown): string {
  if (!inputSchema || typeof inputSchema !== 'object') return '';
  const schema = inputSchema as {
    properties?: Record<string, { type?: unknown; description?: unknown }>;
    required?: unknown;
  };
  if (!schema.properties || typeof schema.properties !== 'object') return '';
  const required = new Set(
    Array.isArray(schema.required) ? (schema.required as unknown[]).map(String) : [],
  );
  const parts = Object.entries(schema.properties).map(([key, prop]) => {
    const type =
      prop && typeof prop === 'object' && typeof prop.type === 'string' ? prop.type : 'value';
    return required.has(key) ? `${key} (required, ${type})` : `${key} (${type})`;
  });
  if (parts.length === 0) return '';
  return `Args: { ${parts.join(', ')} }. Call with a single valid JSON object.`;
}

function toToolSpec(capability: AuthorizedCapability): ToolSpec {
  const base = capability.description
    ? `${capability.description} (${capability.risk} risk)`
    : `${capability.id} (${capability.risk} risk)`;
  const hint = argHint(capability.inputSchema);
  return {
    name: capability.id,
    description: hint ? `${base}. ${hint}` : base,
    inputSchema: (capability.inputSchema ?? { type: 'object' }) as Record<string, unknown>,
  };
}

function parseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { _invalid_json: raw };
  }
}

function formatObservation(receipt: Receipt, result: unknown): string {
  if (receipt.status === 'succeeded') {
    const payload = result !== undefined ? result : receipt.resultSummary;
    return typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}, null, 2);
  }
  const detail = result !== undefined ? result : (receipt.resultSummary ?? {});
  return `status=${receipt.status} reason=${receipt.decision.reasonCode} detail=${JSON.stringify(detail)}`;
}

function needsConfirmation(cap: AuthorizedCapability | undefined): boolean {
  if (!cap) return false;
  if (cap.confirmation !== 'none') return true;
  return cap.obligations.some(
    o => o.type === 'require_confirmation' || o.type === 'preview_changes' || o.type === 'human_review',
  );
}

export async function runAgentLoop(options: {
  grantbound: Grantbound;
  coder: Subject;
  workspace: Workspace;
  state: HarnessState;
  model: LanguageModel;
  goal: string;
  maxTurns: number;
  session: SessionLog;
  secrets?: SecretManager;
  channel?: string;
  onBehalfOf?: { id: string; type: ActorType };
  checkpoints?: CheckpointManager;
  signal?: AbortSignal;
  callbacks?: LoopCallbacks;
  hooks?: LifecycleHooks;
  initialMessages?: ChatMessage[];
  initialProvenance?: string[];
  maxConsecutiveFailures?: number;
  tokenBudget?: number;
}): Promise<LoopResult> {
  const {
    grantbound,
    coder,
    workspace,
    state,
    model,
    goal,
    maxTurns,
    session,
    secrets,
    channel = 'cli',
    onBehalfOf,
    checkpoints,
    signal,
    callbacks,
    hooks,
    maxConsecutiveFailures = 5,
    tokenBudget,
  } = options;

  const sessionProvenance = new Set<string>(options.initialProvenance ?? []);
  const provenanceKey = () => [...sessionProvenance].sort().join(',');
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

  // Register approval callback so in-process subagents spawned during this session inherit human approval prompts
  let registeredApprovalCallback = false;
  if (callbacks?.onApprovalRequired) {
    let bySession = activeApprovalCallbacks.get(grantbound);
    if (!bySession) {
      bySession = new Map();
      activeApprovalCallbacks.set(grantbound, bySession);
    }
    bySession.set(session.id, callbacks.onApprovalRequired);
    registeredApprovalCallback = true;
  }

  try {
    // Re-project AuthorizedView on demand so actionTokens and obligations always reflect live policies & provenance
    const projectView = async () => {
      const pKey = provenanceKey();
      const view = await grantbound.project({
        subject: coder,
        goal,
        context: {
          purpose: 'coding',
          channel,
          workspace: workspace.root,
          sessionId: session.id,
          provenance: [...sessionProvenance],
          onBehalfOf,
        },
      });
      const byId = new Map<string, AuthorizedCapability>();
      for (const cap of view.capabilities) byId.set(cap.id, cap);
      return { view, byId, tools: view.capabilities.map(toToolSpec), provenanceKey: pKey };
    };

    let projectedView = await projectView();
    const ensureFreshView = async () => {
      if (projectedView.view.policyVersion !== grantbound.policy.version() || projectedView.provenanceKey !== provenanceKey()) {
        projectedView = await projectView();
      }
      return projectedView;
    };
    const messages: ChatMessage[] = options.initialMessages
      ? [...options.initialMessages, { role: 'user', content: goal }]
      : [
          { role: 'system', content: buildSystemPrompt(state, workspace.root, goal) },
          { role: 'user', content: goal },
        ];
    await session.append({ kind: 'user', at: nowIso(), text: goal });

    let lastText = '';
    let consecutiveFailures = 0;
    let lastFailureSignature = '';

    for (let turn = 1; turn <= maxTurns; turn++) {
      if (signal?.aborted) {
        await session.append({ kind: 'stop', at: nowIso(), reason: 'aborted' });
        return { text: lastText, turns: turn - 1, stopReason: 'aborted', sessionId: session.id, usage, provenance: [...sessionProvenance] };
      }
      if (tokenBudget && usage.inputTokens + usage.outputTokens >= tokenBudget) {
        await session.append({ kind: 'stop', at: nowIso(), reason: 'budget_exceeded' });
        return { text: lastText, turns: turn - 1, stopReason: 'budget_exceeded', sessionId: session.id, usage, provenance: [...sessionProvenance] };
      }

      // Re-project if policy version or session provenance changed
      await ensureFreshView();

      const compacted = await compactMessages(messages);
      const masked = compacted.messages;
      const assistant = model.stream
        ? await model.stream(masked, projectedView.tools, {
            signal,
            onTextDelta: callbacks?.onTextDelta,
            onReasoningDelta: callbacks?.onReasoningDelta,
          })
        : await model.complete(masked, projectedView.tools);

      if (assistant.usage) {
        usage.inputTokens += assistant.usage.inputTokens;
        usage.outputTokens += assistant.usage.outputTokens;
        usage.cachedTokens += assistant.usage.cachedTokens ?? 0;
      }

      lastText = assistant.text;
      messages.push({
        role: 'assistant',
        content: assistant.text,
        toolCalls: assistant.toolCalls.length ? assistant.toolCalls : undefined,
      });
      await session.append({ kind: 'assistant', at: nowIso(), text: assistant.text });

      if (assistant.toolCalls.length === 0) {
        if (hooks?.onStop) {
          const decision = await hooks.onStop({ turns: turn, text: lastText, workspace });
          if (decision && !decision.allowStop && turn < maxTurns) {
            const feedback = decision.feedback ?? 'Verification failed. Please fix the remaining issues before stopping.';
            messages.push({ role: 'user', content: feedback });
            await session.append({ kind: 'user', at: nowIso(), text: `[stop-hook] ${feedback}` });
            continue;
          }
        }
        const stop: SessionEvent = { kind: 'stop', at: nowIso(), reason: 'model_halt' };
        await session.append(stop);
        return { text: lastText, turns: turn, stopReason: 'model_halt', sessionId: session.id, usage, provenance: [...sessionProvenance] };
      }

      const isParallelSafeReadOnly = (call: ToolCall): boolean => {
        const cap = projectedView.byId.get(call.name);
        if (!cap || needsConfirmation(cap)) return false;
        if (cap.sideEffects && cap.sideEffects.length > 0) return false;
        if (call.name === 'harness.subagent.run') return false;
        const res = grantbound.getResource(call.name);
        if (res?.provenanceTags && res.provenanceTags.length > 0) return false;
        return true;
      };

      for (let i = 0; i < assistant.toolCalls.length; ) {
        if (signal?.aborted) break;
        await ensureFreshView();

        // Group contiguous read-only tool calls (2+) to run concurrently for lower latency
        const batch: ToolCall[] = [assistant.toolCalls[i]!];
        if (isParallelSafeReadOnly(batch[0]!)) {
          while (i + batch.length < assistant.toolCalls.length && isParallelSafeReadOnly(assistant.toolCalls[i + batch.length]!)) {
            batch.push(assistant.toolCalls[i + batch.length]!);
          }
        }
        i += batch.length;

        let batchResults: Array<{ call: ToolCall; failed: boolean }>;
        if (batch.length > 1) {
          const perCallMessages: ChatMessage[][] = batch.map(() => []);
          const failures = await Promise.all(
            batch.map((call, idx) =>
              dispatchTool({
                grantbound,
                coder,
                workspace,
                session,
                secrets,
                messages: perCallMessages[idx]!,
                call,
                channel,
                onBehalfOf,
                sessionProvenance,
                authorizedCap: projectedView.byId.get(call.name),
                refreshView: ensureFreshView,
                checkpoints,
                signal,
                callbacks,
                hooks,
              }),
            ),
          );
          for (const msgs of perCallMessages) messages.push(...msgs);
          batchResults = batch.map((call, idx) => ({ call, failed: failures[idx]! }));
        } else {
          const call = batch[0]!;
          const failed = await dispatchTool({
            grantbound,
            coder,
            workspace,
            session,
            secrets,
            messages,
            call,
            channel,
            onBehalfOf,
            sessionProvenance,
            authorizedCap: projectedView.byId.get(call.name),
            refreshView: ensureFreshView,
            checkpoints,
            signal,
            callbacks,
            hooks,
          });
          batchResults = [{ call, failed }];
        }

        for (const { call, failed } of batchResults) {
          if (failed) {
            const sig = `${call.name}:${call.arguments}`;
            consecutiveFailures = sig === lastFailureSignature ? consecutiveFailures + 1 : 1;
            lastFailureSignature = sig;
            if (consecutiveFailures >= maxConsecutiveFailures) {
              await session.append({ kind: 'stop', at: nowIso(), reason: 'loop_circuit_breaker' });
              return {
                text: `${lastText}\n\n[Circuit breaker triggered after ${consecutiveFailures} repeated failing calls to ${call.name}]`,
                turns: turn,
                stopReason: 'loop_circuit_breaker',
                sessionId: session.id,
                usage,
                provenance: [...sessionProvenance],
              };
            }
          } else {
            consecutiveFailures = 0;
            lastFailureSignature = '';
          }
        }
      }
    }

    await session.append({ kind: 'stop', at: nowIso(), reason: 'max_turns' });
    return { text: lastText, turns: maxTurns, stopReason: 'max_turns', sessionId: session.id, usage, provenance: [...sessionProvenance] };
  } finally {
    if (registeredApprovalCallback) {
      activeApprovalCallbacks.get(grantbound)?.delete(session.id);
    }
  }
}

async function dispatchTool(options: {
  grantbound: Grantbound;
  coder: Subject;
  workspace: Workspace;
  session: SessionLog;
  secrets?: SecretManager;
  messages: ChatMessage[];
  call: ToolCall;
  channel: string;
  onBehalfOf?: { id: string; type: ActorType };
  sessionProvenance: Set<string>;
  authorizedCap?: AuthorizedCapability;
  refreshView: () => Promise<{ byId: Map<string, AuthorizedCapability> }>;
  checkpoints?: CheckpointManager;
  signal?: AbortSignal;
  callbacks?: LoopCallbacks;
  hooks?: LifecycleHooks;
}): Promise<boolean> {
  const {
    grantbound,
    coder,
    workspace,
    session,
    secrets,
    messages,
    call,
    channel,
    onBehalfOf,
    sessionProvenance,
    refreshView,
    checkpoints,
    signal,
    callbacks,
    hooks,
  } = options;
  let authorizedCap = options.authorizedCap;

  callbacks?.onToolStart?.(call);

  const input = parseArgs(call.arguments);
  if (input && typeof input === 'object' && '_invalid_json' in input) {
    const observation = 'Malformed tool arguments. Resend valid JSON.';
    messages.push({ role: 'tool', content: observation, toolCallId: call.id });
    await session.append({ kind: 'denied', at: nowIso(), name: call.name, reason: 'malformed_json' });
    return true;
  }

  if (hooks?.preTool) {
    const pre = await hooks.preTool(call, input);
    if (pre && !pre.allow) {
      const observation = `Blocked by pre-tool hook: ${pre.reason ?? 'policy'}`;
      messages.push({ role: 'tool', content: observation, toolCallId: call.id });
      await session.append({ kind: 'denied', at: nowIso(), name: call.name, reason: pre.reason ?? 'hook_blocked' });
      return true;
    }
  }

  const context = {
    purpose: 'coding',
    channel,
    workspace: workspace.root,
    sessionId: session.id,
    provenance: [...sessionProvenance],
    onBehalfOf,
  };

  // Check if confirmation is required via Grantbound prepare() + human approval callback
  let confirmation: Confirmation | undefined;
  let preparedRequestId: string | undefined;

  if (authorizedCap && needsConfirmation(authorizedCap) && callbacks?.onApprovalRequired) {
    try {
      const policyVersionBefore = grantbound.policy.version();
      const prepared = await grantbound.prepare({
        subject: coder,
        capability: call.name,
        input,
        purpose: 'coding',
        context,
      });
      const preparedNeedsConfirmation =
        authorizedCap.confirmation !== 'none'
        || prepared.obligations.some(
          o => o.type === 'require_confirmation' || o.type === 'preview_changes' || o.type === 'human_review',
        );
      if (preparedNeedsConfirmation) {
        preparedRequestId = prepared.request.requestId;
        const approval = await callbacks.onApprovalRequired({
          requestId: prepared.request.requestId ?? call.id,
          capability: authorizedCap,
          input,
          inputHash: prepared.inputHash,
          preview: prepared.preview,
          obligations: prepared.obligations,
        });
        if (!approval.approved) {
          const observation = `User denied ${call.name}: ${approval.reason ?? 'rejected'}`;
          messages.push({ role: 'tool', content: observation, toolCallId: call.id });
          await session.append({ kind: 'denied', at: nowIso(), name: call.name, reason: 'USER_DENIED' });
          return true;
        }
        confirmation = approval.confirmation;
        // If policyVersion changed during approval (e.g. "Always Allow" added a new allowlist policy),
        // refresh the AuthorizedView and re-bind preparedRequestId/confirmation to the current policyVersion.
        if (grantbound.policy.version() !== policyVersionBefore) {
          const refreshed = await refreshView();
          authorizedCap = refreshed.byId.get(call.name);
          const rePrepared = await grantbound.prepare({
            subject: coder,
            capability: call.name,
            input,
            purpose: 'coding',
            context,
          });
          preparedRequestId = rePrepared.request.requestId;
          confirmation = {
            ...approval.confirmation,
            inputHash: rePrepared.inputHash,
          };
        }
      }
    } catch {
      // Fall through to executeWithResult so Grantbound produces the authoritative denied receipt
    }
  }

  const { receipt, result } = await grantbound.executeWithResult({
    requestId: preparedRequestId,
    subject: coder,
    capability: call.name,
    input,
    purpose: 'coding',
    actionToken: authorizedCap?.actionToken,
    confirmation,
    onBehalfOf,
    signal,
    onProgress: chunk => {
      if (!callbacks?.onToolProgress) return;
      if (secrets && typeof chunk.text === 'string') {
        callbacks.onToolProgress(call.id, { ...chunk, text: secrets.redactText(chunk.text) });
      } else {
        callbacks.onToolProgress(call.id, chunk);
      }
    },
    context,
  });

  // Bind checkpoint to receiptId so grantbound.reverse(receiptId) can restore the file
  if (receipt.status === 'succeeded' && checkpoints) {
    checkpoints.bindReceipt(receipt.decision.requestId, receipt.id);
  }

  // Propagate any provenance tags from external MCP, restricted capabilities, or subagent return-path provenance
  const provenanceBefore = sessionProvenance.size;
  const capObj = grantbound.getResource(call.name);
  if (capObj?.provenanceTags) {
    for (const tag of capObj.provenanceTags) sessionProvenance.add(tag);
  }
  if (
    call.name === 'harness.subagent.run'
    && result
    && typeof result === 'object'
    && Array.isArray((result as { provenance?: unknown }).provenance)
  ) {
    for (const tag of (result as { provenance: unknown[] }).provenance) {
      if (typeof tag === 'string' && tag.trim()) sessionProvenance.add(tag);
    }
  }
  if (sessionProvenance.size > provenanceBefore && callbacks?.onProvenanceAdded) {
    await callbacks.onProvenanceAdded([...sessionProvenance]);
  }

  let observation = formatObservation(receipt, result);
  if (hooks?.postTool && receipt.status === 'succeeded') {
    const extra = await hooks.postTool(call, receipt, result);
    if (extra) observation = `${observation}\n\n[post-hook]\n${extra}`;
  }
  if (secrets) {
    observation = secrets.redactText(observation);
  }

  messages.push({ role: 'tool', content: observation, toolCallId: call.id });
  callbacks?.onToolEnd?.(call, receipt, observation);

  if (receipt.status === 'denied') {
    await session.append({ kind: 'denied', at: nowIso(), name: call.name, reason: receipt.decision.reasonCode });
    return true;
  }
  await session.append({
    kind: 'tool',
    at: nowIso(),
    name: call.name,
    input,
    observation,
    receiptId: receipt.id,
    status: receipt.status,
  });
  return receipt.status !== 'succeeded';
}
