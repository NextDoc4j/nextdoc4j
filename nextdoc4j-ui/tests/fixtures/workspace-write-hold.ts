import { openWorkspaceDatabase } from '../../src/features/workspace/storage/database';

/** Control handle of one deliberately stalled IndexedDB write transaction. */
export interface WorkspaceWriteHold {
  /** Resolves once the blocking transaction is actively holding the write stores. */
  started: Promise<void>;
  /** Stops the keep-alive chain so the blocking transaction and queued writes can commit. */
  release: () => void;
  /** Resolves after the blocking transaction commits; rejects when it aborts or fails. */
  done: Promise<void>;
}

/** Holds one IndexedDB write transaction open so overlapping repository writes queue behind it.
 *
 * The keep-alive chain re-issues one metadata read inside every success callback, which is the
 * only way to keep a real IndexedDB transaction active without violating its inactivity rules;
 * the chain itself spins no timers because every step is one database task. Repository writes
 * created meanwhile are still real transactions: fake-indexeddb and browsers both serialize them
 * behind this one because every repository write transaction covers the metadata store.
 * @param None; the transaction spans the draft and metadata stores every repository write shares.
 * @returns Control handle; release() ends the chain so blocked writes can commit in order.
 */
export const holdWorkspaceWrites = async (): Promise<WorkspaceWriteHold> => {
  const db = await openWorkspaceDatabase();
  const transaction = db.transaction(['debugDrafts', 'metadata'], 'readwrite');
  let markStarted: () => void = () => undefined;
  let releaseHeldTransaction: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('写入阻塞事务已中止'));
    transaction.onerror = () => reject(transaction.error ?? new Error('写入阻塞事务失败'));
    let held = true;
    let first = true;
    releaseHeldTransaction = () => {
      held = false;
    };
    /** Re-issues one metadata read per success callback to keep the transaction active.
     * @param None; reads a dedicated metadata key that no repository write uses.
     * @returns Nothing; the chain ends once release() ran, letting the transaction commit.
     */
    const keepAlive = () => {
      if (!held) return;
      const request = transaction.objectStore('metadata').get(['hold', 'write-order']);
      request.onsuccess = () => {
        if (first) {
          first = false;
          markStarted();
        }
        keepAlive();
      };
    };
    keepAlive();
  });
  return { started, release: () => releaseHeldTransaction(), done };
};
