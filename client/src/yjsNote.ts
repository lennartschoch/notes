import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { IndexeddbPersistence } from "y-indexeddb";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { YJS_FRAGMENT_NAME } from "shared";
import type { LiveSocket } from "./live";

// Per-note collaborative CRDT session, free of React.
//
// Owns one Y.Doc, one Yjs Awareness instance, and one IndexedDB backing store
// (`notes-yjs-v1:<noteId>`) for the currently open note. All live sync flows
// through the tab's shared WebSocket (`live`), with explicit persistence acks
// so the UI honestly reports:
//   - "idle"    (opened, no local edits yet)
//   - "saving"  (local updates in flight to SQLite)
//   - "saved"   (all local updates confirmed persisted by the server)
//   - "offline" (local edits persisted to IndexedDB, awaiting reconnect)

export type YjsSyncStatus = "idle" | "saving" | "saved" | "offline";

export interface LocalPersistence {
  readonly whenSynced: Promise<unknown>;
  destroy(): Promise<void> | void;
  clearData(): Promise<void> | void;
}

export interface YjsNoteSessionOptions {
  noteId: string;
  email: string;
  live: LiveSocket;
  isOffline?: () => boolean;
  createPersistence?: (
    name: string,
    ydoc: Y.Doc,
  ) => LocalPersistence | undefined;
  onReady?: () => void;
  onStatus?: (status: YjsSyncStatus) => void;
  onVersion?: (version: number) => void;
  onLocalEdit?: () => void;
}

export interface YjsNoteSession {
  readonly noteId: string;
  readonly ydoc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  isReady(): boolean;
  startSync(): void;
  handleSync(payload: Uint8Array): void;
  handleAwareness(payload: Uint8Array): void;
  handleAck(clientSeq: number, serverVersion: number): void;
  handleSocketOffline(): void;
  broadcastLocalAwareness(): void;
  destroy(): void;
  destroyAndPurge(): void;
}

function defaultPersistence(
  name: string,
  ydoc: Y.Doc,
): LocalPersistence | undefined {
  if (typeof indexedDB === "undefined") return undefined;
  try {
    return new IndexeddbPersistence(name, ydoc);
  } catch {
    return undefined;
  }
}

// Empty Yjs updates encode as `[0, 0]` (2 bytes).
function hasActualYjsOps(update: Uint8Array): boolean {
  return update.byteLength > 2;
}

export function createYjsNoteSession(
  options: YjsNoteSessionOptions,
): YjsNoteSession {
  const { noteId, email, live } = options;
  const ydoc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(ydoc);
  awareness.setLocalStateField("user", { email, agent: false });

  const idbName = `notes-yjs-v1:${noteId}`;
  const persistence = (options.createPersistence ?? defaultPersistence)(
    idbName,
    ydoc,
  );

  let destroyed = false;
  let idbSynced = persistence === undefined;
  let serverSynced = false;
  let ready = false;
  let pendingServerSV: Uint8Array | null = null;
  let sentSeq = 0;
  let ackedSeq = 0;
  let hasUnsyncedEdits = false;
  let currentStatus: YjsSyncStatus = "idle";
  let awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingAwarenessClients = new Set<number>();

  function emitStatus(next: YjsSyncStatus): void {
    if (destroyed || next === currentStatus) return;
    currentStatus = next;
    options.onStatus?.(next);
  }

  function markReady(): void {
    if (destroyed || ready) return;
    ready = true;
    options.onReady?.();
  }

  function sendSyncStep1(): void {
    if (destroyed) return;
    const enc = encoding.createEncoder();
    syncProtocol.writeSyncStep1(enc, ydoc);
    live.sendYjsSync(noteId, encoding.toUint8Array(enc), 0);
  }

  function replyToServerStateVector(serverSV: Uint8Array): void {
    const diff = Y.encodeStateAsUpdate(ydoc, serverSV);
    const needsUpload = hasActualYjsOps(diff) || hasUnsyncedEdits;
    if (!needsUpload) return;
    const replyEnc = encoding.createEncoder();
    encoding.writeVarUint(replyEnc, syncProtocol.messageYjsSyncStep2);
    encoding.writeVarUint8Array(replyEnc, diff);
    sentSeq += 1;
    const sent = live.sendYjsSync(
      noteId,
      encoding.toUint8Array(replyEnc),
      sentSeq,
    );
    emitStatus(sent ? "saving" : "offline");
  }

  function flushAwareness(): void {
    if (awarenessTimer) {
      clearTimeout(awarenessTimer);
      awarenessTimer = null;
    }
    if (destroyed || pendingAwarenessClients.size === 0) return;
    const ids = Array.from(pendingAwarenessClients);
    pendingAwarenessClients.clear();
    const update = awarenessProtocol.encodeAwarenessUpdate(awareness, ids);
    live.sendYjsAwareness(noteId, update);
  }

  function broadcastLocalAwareness(): void {
    if (destroyed) return;
    const update = awarenessProtocol.encodeAwarenessUpdate(awareness, [
      ydoc.clientID,
    ]);
    live.sendYjsAwareness(noteId, update);
  }

  const onAwarenessUpdate = (
    {
      added,
      updated,
      removed,
    }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (destroyed || origin === "remote") return;
    for (const id of added) pendingAwarenessClients.add(id);
    for (const id of updated) pendingAwarenessClients.add(id);
    for (const id of removed) pendingAwarenessClients.add(id);
    if (awarenessTimer) return;
    awarenessTimer = setTimeout(flushAwareness, 50);
  };
  awareness.on("update", onAwarenessUpdate);

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (destroyed) return;
    if (origin === "remote" || origin === persistence) return;
    hasUnsyncedEdits = true;
    options.onLocalEdit?.();
    const enc = encoding.createEncoder();
    syncProtocol.writeUpdate(enc, update);
    sentSeq += 1;
    const sent = live.sendYjsSync(noteId, encoding.toUint8Array(enc), sentSeq);
    emitStatus(sent ? "saving" : "offline");
  };
  ydoc.on("update", onDocUpdate);

  function startSync(): void {
    if (destroyed) return;
    live.subscribe(noteId, { yjs: true });
    // Wait for IndexedDB to hydrate before exchanging state vectors so offline
    // edits from a prior reload are included in SyncStep1 / SyncStep2.
    if (!idbSynced) return;
    if (live.isOnline()) {
      sendSyncStep1();
      broadcastLocalAwareness();
    }
  }

  if (persistence) {
    void persistence.whenSynced
      .then(() => {
        if (destroyed) return;
        idbSynced = true;
        // If IndexedDB already holds this note's content, open immediately
        // (essential for offline reloads) while server sync reconciles in the
        // background.
        if (ydoc.getXmlFragment(YJS_FRAGMENT_NAME).length > 0) {
          markReady();
        }
        if (pendingServerSV) {
          const sv = pendingServerSV;
          pendingServerSV = null;
          replyToServerStateVector(sv);
        }
        if (live.isOnline()) {
          sendSyncStep1();
          broadcastLocalAwareness();
        } else if (options.isOffline?.()) {
          // Offline on load: mount whatever IndexedDB has instead of hanging.
          markReady();
        }
      })
      .catch(() => {
        if (destroyed) return;
        idbSynced = true;
        if (pendingServerSV) {
          const sv = pendingServerSV;
          pendingServerSV = null;
          replyToServerStateVector(sv);
        }
        if (live.isOnline()) {
          sendSyncStep1();
          broadcastLocalAwareness();
        } else if (options.isOffline?.()) {
          markReady();
        }
      });
  } else if (live.isOnline()) {
    live.subscribe(noteId, { yjs: true });
    sendSyncStep1();
    broadcastLocalAwareness();
  } else if (options.isOffline?.()) {
    markReady();
  }

  function handleSync(payload: Uint8Array): void {
    if (destroyed) return;
    const dec = decoding.createDecoder(payload);
    let syncType: number;
    try {
      syncType = decoding.readVarUint(dec);
    } catch {
      return;
    }

    if (syncType === syncProtocol.messageYjsSyncStep1) {
      let serverSV: Uint8Array;
      try {
        serverSV = decoding.readVarUint8Array(dec);
      } catch {
        return;
      }
      // If IndexedDB is still loading, hold the server's state vector and reply
      // the moment local state finishes hydrating.
      if (!idbSynced) {
        pendingServerSV = serverSV;
        return;
      }
      replyToServerStateVector(serverSV);
      return;
    }

    if (
      syncType === syncProtocol.messageYjsSyncStep2 ||
      syncType === syncProtocol.messageYjsUpdate
    ) {
      let update: Uint8Array;
      try {
        update = decoding.readVarUint8Array(dec);
      } catch {
        return;
      }
      if (hasActualYjsOps(update)) {
        try {
          Y.applyUpdate(ydoc, update, "remote");
        } catch {
          return;
        }
      }
      if (syncType === syncProtocol.messageYjsSyncStep2 && !serverSynced) {
        serverSynced = true;
        markReady();
      }
    }
  }

  function handleAwareness(payload: Uint8Array): void {
    if (destroyed) return;
    try {
      awarenessProtocol.applyAwarenessUpdate(awareness, payload, "remote");
    } catch {
      // Ignore malformed awareness frames.
    }
  }

  function handleAck(clientSeq: number, serverVersion: number): void {
    if (destroyed) return;
    ackedSeq = Math.max(ackedSeq, clientSeq);
    options.onVersion?.(serverVersion);
    if (ackedSeq >= sentSeq) {
      hasUnsyncedEdits = false;
      emitStatus("saved");
    }
  }

  function handleSocketOffline(): void {
    if (destroyed) return;
    if (idbSynced && !ready) {
      markReady();
    }
    if (ackedSeq < sentSeq || hasUnsyncedEdits) {
      hasUnsyncedEdits = true;
      emitStatus("offline");
    }
  }

  function teardown(purge: boolean): void {
    if (destroyed) return;
    destroyed = true;
    if (awarenessTimer) {
      clearTimeout(awarenessTimer);
      awarenessTimer = null;
    }
    ydoc.off("update", onDocUpdate);
    awareness.off("update", onAwarenessUpdate);
    // Tell peers our caret left before unsubscribing.
    awarenessProtocol.removeAwarenessStates(
      awareness,
      [ydoc.clientID],
      "local",
    );
    const removal = awarenessProtocol.encodeAwarenessUpdate(awareness, [
      ydoc.clientID,
    ]);
    live.sendYjsAwareness(noteId, removal);
    live.unsubscribe(noteId);
    awareness.destroy();
    if (persistence) {
      if (purge) {
        void Promise.resolve(persistence.clearData()).catch(() => {});
      } else {
        void Promise.resolve(persistence.destroy()).catch(() => {});
      }
    }
    ydoc.destroy();
  }

  return {
    noteId,
    ydoc,
    awareness,
    isReady: () => ready,
    startSync,
    handleSync,
    handleAwareness,
    handleAck,
    handleSocketOffline,
    broadcastLocalAwareness,
    destroy: () => teardown(false),
    destroyAndPurge: () => teardown(true),
  };
}
