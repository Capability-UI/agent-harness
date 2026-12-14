import { lstat, unlink } from 'node:fs/promises';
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
const MAX_MEMORY_CHECKPOINTS = 200;

export class CheckpointManager {
  private readonly byKey = new Map<string, FileCheckpoint>();
  private readonly byReceipt = new Map<string, string>();

  constructor(private readonly store?: GrantboundStore) {}

  private trimMemoryCache(): void {
    // Only evict from RAM when a durable SQLite store is attached so lookup() can still hydrate from disk
    if (!this.store || this.byKey.size <= MAX_MEMORY_CHECKPOINTS) return;
    const oldestKey = this.byKey.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = this.byKey.get(oldestKey);
      this.byKey.delete(oldestKey);
      if (oldest?.receiptId) {
        this.byReceipt.delete(oldest.receiptId);
      }
    }
  }

  async captureBeforeWrite(workspace: Workspace, requestId: string, relPath: string): Promise<FileCheckpoint> {
    // Validate workspace containment BEFORE attempting readText so traversal paths immediately throw
    workspace.resolvePath(relPath);
    let existed = true;
    let previousContent: string | undefined;
    try {
      previousContent = await workspace.readText(relPath);
    } catch (err) {
      if (err instanceof Error && (err.message === 'PATH_OUTSIDE_WORKSPACE' || err.message === 'PATH_SENSITIVE_HOST_DENIED')) {
        throw err;
      }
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
      this.trimMemoryCache();
    }
    return checkpoint;
  }

  async remove(requestId: string): Promise<void> {
    const cp = this.byKey.get(requestId);
    this.byKey.delete(requestId);
    if (cp?.receiptId) {
      this.byReceipt.delete(cp.receiptId);
    }
    if (this.store?.deleteCheckpoint) {
      await this.store.deleteCheckpoint(requestId).catch(() => {});
    }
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
    const candidate = workspace.resolvePath(cp.path);
    let linkInfo;
    try {
      linkInfo = await lstat(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return { reverted: true, path: cp.path, action: 'deleted' };
      }
      throw err;
    }
    if (linkInfo.isSymbolicLink()) {
      throw new Error('REFUSE_UNLINK_SYMLINK');
    }
    if (linkInfo.isDirectory()) {
      throw new Error('REFUSE_UNLINK_DIRECTORY');
    }
    const resolved = await workspace.resolveExisting(cp.path);
    await unlink(resolved);
    return { reverted: true, path: cp.path, action: 'deleted' };
  }
}
