import { unlink } from 'node:fs/promises';
import type { GrantboundStore } from './grantbound-store.js';
import type { Workspace } from './workspace.js';

export interface FileCheckpoint {
  id: string;
  receiptId?: string;
  path: string;
  existed: boolean;
  previousContent?: string;
  createdAt: string;
}

/**
 * Tracks pre-mutation file snapshots so workspace.write / workspace.edit
 * receipts can be reversed via `grantbound.reverse(receiptId)`.
 */
export class CheckpointManager {
  private readonly byKey = new Map<string, FileCheckpoint>();
  private readonly byReceipt = new Map<string, string>();

  constructor(private readonly store?: GrantboundStore) {}

  async captureBeforeWrite(workspace: Workspace, requestId: string, relPath: string): Promise<FileCheckpoint> {
    let existed = true;
    let previousContent: string | undefined;
    try {
      previousContent = await workspace.readText(relPath);
    } catch {
      existed = false;
    }
    const checkpoint: FileCheckpoint = {
      id: requestId,
      path: relPath,
      existed,
      previousContent,
      createdAt: new Date().toISOString(),
    };
    this.byKey.set(requestId, checkpoint);
    if (this.store) {
      await this.store.saveCheckpoint(checkpoint);
    }
    return checkpoint;
  }

  bindReceipt(requestId: string, receiptId: string): void {
    const cp = this.byKey.get(requestId);
    if (cp) {
      cp.receiptId = receiptId;
      this.byReceipt.set(receiptId, requestId);
      if (this.store) {
        void this.store.bindCheckpointReceipt(requestId, receiptId).catch(() => {});
      }
    }
  }

  async lookup(receiptOrRequestId: string): Promise<FileCheckpoint | undefined> {
    const mapped = this.byReceipt.get(receiptOrRequestId) ?? receiptOrRequestId;
    const mem = this.byKey.get(mapped);
    if (mem) return mem;
    if (this.store) return this.store.getCheckpoint(receiptOrRequestId);
    return undefined;
  }

  async revert(workspace: Workspace, receiptOrRequestId: string): Promise<{ reverted: boolean; path: string; action: 'restored' | 'deleted' }> {
    const cp = await this.lookup(receiptOrRequestId);
    if (!cp) throw new Error(`CHECKPOINT_NOT_FOUND:${receiptOrRequestId}`);
    if (cp.existed) {
      await workspace.writeText(cp.path, cp.previousContent ?? '');
      return { reverted: true, path: cp.path, action: 'restored' };
    }
    const abs = workspace.join(cp.path);
    await unlink(abs).catch(() => {});
    return { reverted: true, path: cp.path, action: 'deleted' };
  }
}
