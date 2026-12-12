import { randomUUID } from 'node:crypto';
import {
  conditions,
  type AuthorizedView,
  type Grantbound,
  type DelegationGrant,
  type Policy,
  type ProgressChunk,
  type Receipt,
  type Subject,
  type ViewInvalidationEvent,
} from '@grantbound/core';
import {
  addAllowlistRule,
  applyApprovalMode,
  buildSystemPrompt,
  createDefaultHooks,
  createHarnessCup,
  createModel,
  ensureHarnessLayout,
  listSubagents,
  loadAndMountWorkspaceMcp,
  loadHarnessState,
  openGrantboundStore,
  registerWorkspaceResources,
  runAgentLoop,
  SecretManager,
  SessionLog,
  Workspace,
  type AgentGeneratedView,
  type ApprovalMode,
  type ApprovalRequest,
  type ApprovalResponse,
  type ChatMessage,
  type GrantboundStore,
  type HarnessRuntime,
  type LanguageModel,
  type LoopResult,
  type SecretMetadata,
  type SecretScope,
  type SessionSummary,
} from '@grantbound/harness-engine';

export type HarnessStreamEvent =
  | { type: 'session_started'; sessionId: string; mode: ApprovalMode }
  | { type: 'text_delta'; sessionId: string; text: string }
  | { type: 'reasoning_delta'; sessionId: string; text: string }
  | { type: 'tool_start'; sessionId: string; callId: string; name: string; arguments: string }
  | { type: 'tool_progress'; sessionId: string; callId: string; chunk: ProgressChunk }
  | { type: 'tool_end'; sessionId: string; callId: string; name: string; receipt: Receipt; observation: string }
  | { type: 'approval_required'; sessionId: string; approval: ApprovalRequest }
  | { type: 'approval_resolved'; sessionId: string; requestId: string; approved: boolean }
  | { type: 'view_emitted'; view: AgentGeneratedView }
  | { type: 'view_invalidated'; event: ViewInvalidationEvent }
  | { type: 'run_finished'; sessionId: string; result: LoopResult }
  | { type: 'error'; sessionId?: string; message: string };

interface PendingApproval {
  sessionId: string;
  request: ApprovalRequest;
  resolve: (res: ApprovalResponse) => void;
}

export interface ControllerOptions {
  workspaceDir: string;
  approvalMode?: ApprovalMode;
  model?: LanguageModel;
  osSandbox?: 'auto' | 'off';
  postEditCommand?: string;
  verifyOnStopCommand?: string;
}

/**
 * Transport-agnostic headless controller (shared seam for HTTP/SSE, MCP, TUI, and future ACP).
 */
export class HarnessSessionController {
  readonly workspace: Workspace;
  readonly store: GrantboundStore;
  readonly grantbound: Grantbound;
  readonly coder: Subject;
  readonly human: Subject;
  readonly runtime: HarnessRuntime;

  private approvalMode: ApprovalMode;
  private model?: LanguageModel;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: HarnessStreamEvent) => void>();
  private readonly views: AgentGeneratedView[] = [];
  private readonly unsubView: () => void;

  private constructor(
    workspace: Workspace,
    store: GrantboundStore,
    grantbound: Grantbound,
    coder: Subject,
    human: Subject,
    runtime: HarnessRuntime,
    approvalMode: ApprovalMode,
    model?: LanguageModel,
    private readonly postEditCommand?: string,
    private readonly verifyOnStopCommand?: string,
  ) {
    this.workspace = workspace;
    this.store = store;
    this.grantbound = grantbound;
    this.coder = coder;
    this.human = human;
    this.runtime = runtime;
    this.approvalMode = approvalMode;
    this.model = model;
    this.runtime.model = model;
    this.runtime.onViewEmitted = view => {
      this.views.push(view);
      this.emit({ type: 'view_emitted', view });
    };
    this.unsubView = this.grantbound.subscribeView(event => {
      this.emit({ type: 'view_invalidated', event });
    });
  }

  static async create(options: ControllerOptions): Promise<HarnessSessionController> {
    const workspace = new Workspace(options.workspaceDir);
    await workspace.ensureRoot();
    await ensureHarnessLayout(workspace);
    const store = openGrantboundStore(workspace);
    await store.ready;
    const mode = options.approvalMode ?? 'ask';
    const { grantbound, coder, human, runtime } = createHarnessCup(workspace, {
      store,
      approvalMode: mode,
      osSandbox: options.osSandbox ?? 'off',
    });
    await grantbound.hydrate();
    await registerWorkspaceResources(grantbound, workspace, store);
    await loadAndMountWorkspaceMcp(workspace, grantbound, coder.id, runtime.secrets).catch(() => {});
    const model = options.model ?? createModel(undefined, workspace.root);
    return new HarnessSessionController(
      workspace,
      store,
      grantbound,
      coder,
      human,
      runtime,
      mode,
      model,
      options.postEditCommand,
      options.verifyOnStopCommand,
    );
  }

  private emit(event: HarnessStreamEvent): void {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* ignore listener failure */ }
    }
  }

  subscribe(listener: (event: HarnessStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  getMode(): ApprovalMode {
    return this.approvalMode;
  }

  setMode(mode: ApprovalMode): void {
    this.approvalMode = mode;
    this.runtime.approvalMode = mode;
    applyApprovalMode(this.grantbound, mode, this.coder.id);
  }

  async getAuthorizedView(subjectKind: 'coder' | 'human' = 'coder', goal?: string): Promise<AuthorizedView> {
    const sub = subjectKind === 'human' ? this.human : this.coder;
    return this.grantbound.project({
      subject: sub,
      goal,
      context: { purpose: 'coding', channel: 'gui', workspace: this.workspace.root },
    });
  }

  listPolicies(): Policy[] {
    return this.grantbound.policy.list();
  }

  async addPolicy(policy: Policy, persist = false): Promise<void> {
    if (
      !policy
      || typeof policy !== 'object'
      || typeof policy.id !== 'string'
      || !policy.id.trim()
      || (policy.effect !== 'allow' && policy.effect !== 'deny')
      || !policy.principal
      || typeof policy.principal !== 'object'
      || (!policy.operation || (typeof policy.operation !== 'string' && !Array.isArray(policy.operation)))
      || !policy.resource
      || typeof policy.resource.id !== 'string'
      || !policy.resource.id.trim()
      || typeof policy.priority !== 'number'
      || !Number.isFinite(policy.priority)
    ) {
      throw new Error('INVALID_POLICY: id, effect, principal, operation, resource.id, and finite priority are required');
    }
    this.grantbound.policy.replace(policy);
    if (persist && this.store.persistence.savePolicy) {
      await this.store.persistence.savePolicy(policy);
    }
  }

  async removePolicy(policyId: string): Promise<boolean> {
    const removed = this.grantbound.policy.remove(policyId);
    if (this.store.persistence.deletePolicy) {
      await this.store.persistence.deletePolicy(policyId);
    }
    return removed;
  }

  listReceipts(): Receipt[] {
    return this.store.receiptSink.all();
  }

  async reverseReceipt(receiptId: string): Promise<Receipt> {
    return this.grantbound.reverse(receiptId, {
      subject: this.human,
      context: { channel: 'gui', purpose: 'reverse' },
    });
  }

  listResources() {
    return this.grantbound.listResources().map(r => ({
      id: r.id,
      type: r.type,
      version: r.version,
      sensitivity: r.sensitivity,
      owner: r.owner,
      description: r.description,
      metadata: r.metadata,
    }));
  }

  listDelegations(): DelegationGrant[] {
    return this.grantbound.listDelegations();
  }

  revokeDelegation(grantId: string): void {
    this.grantbound.revokeGrant(grantId);
  }

  async listSubagents() {
    return listSubagents(this.workspace);
  }

  listViews(): AgentGeneratedView[] {
    return [...this.views];
  }

  private getSecrets(): SecretManager {
    if (!this.runtime.secrets) {
      this.runtime.secrets = new SecretManager(this.workspace.root);
    }
    return this.runtime.secrets;
  }

  listSecrets(): SecretMetadata[] {
    return this.getSecrets().listSecrets();
  }

  async setSecret(
    name: string,
    value: string,
    options?: { scope?: SecretScope; allow?: string[] },
  ): Promise<SecretMetadata> {
    const sm = this.getSecrets();
    const meta = await sm.setSecret(name, value, options);
    sm.registerSecretResources(this.grantbound);
    if (!this.model && (meta.name === 'OPENAI_API_KEY' || meta.name === 'ANTHROPIC_API_KEY')) {
      const nextModel = createModel(undefined, this.workspace.root);
      if (nextModel) {
        this.model = nextModel;
        this.runtime.model = nextModel;
      }
    }
    return meta;
  }

  async deleteSecret(name: string, scope?: SecretScope): Promise<boolean> {
    return this.getSecrets().deleteSecret(name, scope);
  }

  listVars(): Array<{ name: string; value: string; scope: SecretScope }> {
    return this.getSecrets().listVars();
  }

  async setVar(name: string, value: string, scope?: SecretScope): Promise<void> {
    await this.getSecrets().setVar(name, value, scope);
  }

  async deleteVar(name: string, scope?: SecretScope): Promise<boolean> {
    return this.getSecrets().deleteVar(name, scope);
  }

  listPendingApprovals(): Array<{ sessionId: string; approval: ApprovalRequest }> {
    return [...this.pendingApprovals.values()].map(p => ({ sessionId: p.sessionId, approval: p.request }));
  }

  async listSessions(): Promise<SessionSummary[]> {
    return this.store.listSessions();
  }

  async forkSession(sourceRunId: string): Promise<{ sessionId: string; copiedEvents: number }> {
    const newId = randomUUID();
    const copiedEvents = await this.store.forkSession(this.coder.id, sourceRunId, newId);
    return { sessionId: newId, copiedEvents };
  }

  /** Execute a capability directly from a Grantbound UI view using its actionToken (as the human owner). */
  async executeAction(options: { capability: string; input: unknown; actionToken?: string; confirmation?: { inputHash: string } }) {
    return this.grantbound.executeWithResult({
      subject: this.human,
      capability: options.capability,
      input: options.input,
      actionToken: options.actionToken,
      confirmation: options.confirmation
        ? { inputHash: options.confirmation.inputHash, confirmedBy: this.human.id, approverSubject: this.human }
        : undefined,
      purpose: 'ui_action',
      context: { channel: 'gui', workspace: this.workspace.root },
    });
  }

  async resolveApproval(
    requestId: string,
    decision: {
      approved: boolean;
      reason?: string;
      alwaysAllow?: 'session' | 'workspace';
      commandPrefix?: string;
    },
  ): Promise<boolean> {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    this.pendingApprovals.delete(requestId);

    if (decision.approved && decision.alwaysAllow) {
      const ruleId = `allowlist-${pending.request.capability.id}-${randomUUID().slice(0, 8)}`;
      const condition = decision.commandPrefix
        ? conditions.inputPrefix('command', decision.commandPrefix)
        : undefined;
      addAllowlistRule(this.grantbound, {
        id: ruleId,
        subjectId: this.coder.id,
        capabilityId: pending.request.capability.id,
        condition,
      });
      if (decision.alwaysAllow === 'workspace' && this.store.persistence.savePolicy) {
        const added = this.grantbound.policy.list().find(p => p.id === ruleId);
        if (added) await this.store.persistence.savePolicy(added);
      }
    }

    this.emit({ type: 'approval_resolved', sessionId: pending.sessionId, requestId, approved: decision.approved });

    if (decision.approved) {
      pending.resolve({
        approved: true,
        confirmation: {
          inputHash: pending.request.inputHash,
          confirmedBy: this.human.id,
          approverSubject: this.human,
        },
      });
    } else {
      pending.resolve({ approved: false, reason: decision.reason ?? 'User denied' });
    }
    return true;
  }

  cancelSession(sessionId: string): boolean {
    const ac = this.activeControllers.get(sessionId);
    if (!ac) return false;
    ac.abort();
    // Immediately unblock any pending approvals belonging to this session
    for (const [reqId, pending] of this.pendingApprovals) {
      if (pending.sessionId === sessionId) {
        this.pendingApprovals.delete(reqId);
        this.emit({ type: 'approval_resolved', sessionId, requestId: reqId, approved: false });
        pending.resolve({ approved: false, reason: 'Session cancelled' });
      }
    }
    return true;
  }

  startMessage(options: { sessionId?: string; prompt: string; maxTurns?: number }): { sessionId: string; promise: Promise<LoopResult> } {
    const sessionId = options.sessionId ?? randomUUID();
    const ac = new AbortController();
    this.activeControllers.set(sessionId, ac);
    this.emit({ type: 'session_started', sessionId, mode: this.approvalMode });

    const promise = (async (): Promise<LoopResult> => {
      try {
        if (!this.model) {
          const detected = createModel(undefined, this.workspace.root);
          if (detected) {
            this.model = detected;
            this.runtime.model = detected;
          }
        }
        if (!this.model) {
          throw new Error('MODEL_NOT_CONFIGURED: Set OPENAI_API_KEY or ANTHROPIC_API_KEY (or store in Secrets Vault)');
        }
        const state = await loadHarnessState(this.workspace, this.store, this.coder.id);
        const session = new SessionLog(this.workspace, sessionId, this.store, this.coder.id);
        const hooks = createDefaultHooks({
          workspace: this.workspace,
          postEditCommand: this.postEditCommand,
          verifyOnStopCommand: this.verifyOnStopCommand,
        });

        // Reconstruct prior conversation messages when continuing an existing sessionId
        let initialMessages: ChatMessage[] | undefined;
        if (options.sessionId) {
          const priorEvents = await this.store.readSessionRaw(this.coder.id, sessionId).catch(() => []);
          const history: ChatMessage[] = [];
          for (const ev of priorEvents as Array<{ kind?: string; text?: string; name?: string; observation?: string }>) {
            if (ev.kind === 'user' && ev.text) {
              history.push({ role: 'user', content: ev.text });
            } else if (ev.kind === 'assistant' && ev.text) {
              history.push({ role: 'assistant', content: ev.text });
            } else if (ev.kind === 'tool' && ev.name) {
              history.push({ role: 'assistant', content: `[prior tool ${ev.name}]: ${String(ev.observation ?? '').slice(0, 500)}` });
            }
          }
          if (history.length > 0) {
            initialMessages = [
              { role: 'system', content: buildSystemPrompt(state, this.workspace.root, options.prompt) },
              ...history,
            ];
          }
        }

        const result = await runAgentLoop({
          grantbound: this.grantbound,
          coder: this.coder,
          workspace: this.workspace,
          state,
          model: this.model,
          goal: options.prompt,
          maxTurns: options.maxTurns ?? 40,
          session,
          secrets: this.getSecrets(),
          initialMessages,
          channel: 'gui',
          onBehalfOf: { id: this.human.id, type: this.human.type },
          checkpoints: this.runtime.checkpoints,
          signal: ac.signal,
          hooks,
          callbacks: {
            onTextDelta: text => this.emit({ type: 'text_delta', sessionId, text }),
            onReasoningDelta: text => this.emit({ type: 'reasoning_delta', sessionId, text }),
            onToolStart: call => this.emit({ type: 'tool_start', sessionId, callId: call.id, name: call.name, arguments: call.arguments }),
            onToolProgress: (callId, chunk) => this.emit({ type: 'tool_progress', sessionId, callId, chunk }),
            onToolEnd: (call, receipt, observation) => this.emit({ type: 'tool_end', sessionId, callId: call.id, name: call.name, receipt, observation }),
            onApprovalRequired: req =>
              new Promise<ApprovalResponse>(resolve => {
                if (ac.signal.aborted) {
                  resolve({ approved: false, reason: 'Session cancelled' });
                  return;
                }
                const onAbort = () => {
                  if (this.pendingApprovals.delete(req.requestId)) {
                    this.emit({ type: 'approval_resolved', sessionId, requestId: req.requestId, approved: false });
                    resolve({ approved: false, reason: 'Session cancelled' });
                  }
                };
                ac.signal.addEventListener('abort', onAbort, { once: true });
                this.pendingApprovals.set(req.requestId, {
                  sessionId,
                  request: req,
                  resolve: res => {
                    ac.signal.removeEventListener('abort', onAbort);
                    resolve(res);
                  },
                });
                this.emit({ type: 'approval_required', sessionId, approval: req });
              }),
          },
        });
        this.emit({ type: 'run_finished', sessionId, result });
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.emit({ type: 'error', sessionId, message });
        throw err;
      } finally {
        this.activeControllers.delete(sessionId);
      }
    })();

    return { sessionId, promise };
  }

  close(): void {
    this.unsubView();
    for (const [reqId, pending] of this.pendingApprovals) {
      this.pendingApprovals.delete(reqId);
      pending.resolve({ approved: false, reason: 'Controller closed' });
    }
    for (const ac of this.activeControllers.values()) ac.abort();
    this.store.close();
  }
}
