import type { Grantbound } from '@grantbound/core';
import type { CheckpointManager } from './checkpoints.js';
import type { GrantboundStore } from './grantbound-store.js';
import type { ApprovalMode } from './grants.js';
import type { LanguageModel } from './provider.js';
import type { AgentGeneratedView } from './resources.js';

/** Shared bag so capabilities registered at Grantbound construction can see the
 * live grantbound instance, checkpoints, approval mode, and model. */
export interface HarnessRuntime {
  store?: GrantboundStore;
  model?: LanguageModel;
  grantbound?: Grantbound;
  checkpoints?: CheckpointManager;
  approvalMode?: ApprovalMode;
  osSandbox?: 'auto' | 'off';
  onViewEmitted?: (view: AgentGeneratedView) => void;
}
