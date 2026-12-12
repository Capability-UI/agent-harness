import type { CapabilityUI } from '@capability-ui/core';
import type { CheckpointManager } from './checkpoints.js';
import type { CupStore } from './cup-store.js';
import type { ApprovalMode } from './grants.js';
import type { LanguageModel } from './provider.js';
import type { AgentGeneratedView } from './resources.js';

/** Shared bag so capabilities registered at CUP construction can see the
 * live cup instance, checkpoints, approval mode, and model. */
export interface HarnessRuntime {
  store?: CupStore;
  model?: LanguageModel;
  cup?: CapabilityUI;
  checkpoints?: CheckpointManager;
  approvalMode?: ApprovalMode;
  osSandbox?: 'auto' | 'off';
  onViewEmitted?: (view: AgentGeneratedView) => void;
}
