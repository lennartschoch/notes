import assert from "node:assert/strict";
import { test } from "node:test";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { LiveSocket } from "./live.ts";
import {
  createYjsNoteSession,
  type LocalPersistence,
  type YjsSyncStatus,
} from "./yjsNote.ts";

interface SentSync {
  noteId: string;
  payload: Uint8Array;
  clientSeq: number;
}

function createFakeLive(online = true) {
  let isUp = online;
  const sentSync: SentSync[] = [];
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  const socket: LiveSocket = {
    setHandlers: () => {},
    start: () => {},
    stop: () => {},
    subscribe: (noteId) => subscribed.push(noteId),
    unsubscribe: (noteId) => unsubscribed.push(noteId),
    setPresence: () => {},
    sendYjsSync: (noteId, payload, clientSeq = 0) => {
      if (!isUp) return false;
      sentSync.push({ noteId, payload, clientSeq });
      return true;
    },
    sendYjsAwareness: () => isUp,
    isOnline: () => isUp,
    handleOffline: () => {},
    reconnectNow: () => {},
  };
  return {
    socket,
    sentSync,
    subscribed,
    unsubscribed,
    setOnline: (next: boolean) => {
      isUp = next;
    },
  };
}

function encodeServerSyncStep1(serverDoc: Y.Doc): Uint8Array {
  const enc = encoding.createEncoder();
  syncProtocol.writeSyncStep1(enc, serverDoc);
  return encoding.toUint8Array(enc);
}

function encodeServerSyncStep2(
  serverDoc: Y.Doc,
  remoteSV?: Uint8Array,
): Uint8Array {
  const enc = encoding.createEncoder();
  syncProtocol.writeSyncStep2(enc, serverDoc, remoteSV);
  return encoding.toUint8Array(enc);
}

function applyClientSyncFramesToServer(
  frames: SentSync[],
  serverDoc: Y.Doc,
): number[] {
  const ackedSeqs: number[] = [];
  for (const frame of frames) {
    const dec = decoding.createDecoder(frame.payload);
    const kind = decoding.readVarUint(dec);
    if (
      kind === syncProtocol.messageYjsSyncStep2 ||
      kind === syncProtocol.messageYjsUpdate
    ) {
      const update = decoding.readVarUint8Array(dec);
      if (update.byteLength > 2) Y.applyUpdate(serverDoc, update);
      if (frame.clientSeq > 0) ackedSeqs.push(frame.clientSeq);
    }
  }
  return ackedSeqs;
}

test("transitions from saving to saved only after server acks local Yjs updates", () => {
  const live = createFakeLive(true);
  const statuses: YjsSyncStatus[] = [];
  const versions: number[] = [];
  let readyCount = 0;

  const serverDoc = new Y.Doc();
  serverDoc.getText("t").insert(0, "initial");

  const session = createYjsNoteSession({
    noteId: "n1",
    email: "alice@test",
    live: live.socket,
    createPersistence: () => undefined,
    onReady: () => {
      readyCount += 1;
    },
    onStatus: (s) => statuses.push(s),
    onVersion: (v) => versions.push(v),
  });

  // Server sends SyncStep2 -> session becomes ready with server content.
  session.handleSync(encodeServerSyncStep2(serverDoc));
  assert.equal(readyCount, 1);
  assert.equal(session.ydoc.getText("t").toString(), "initial");

  // Local edit sends Update with clientSeq=1 and reports "saving".
  live.sentSync.length = 0;
  session.ydoc.getText("t").insert(7, " edit");
  assert.equal(statuses.at(-1), "saving");
  assert.equal(live.sentSync.length, 1);
  assert.equal(live.sentSync[0]!.clientSeq, 1);

  const acks = applyClientSyncFramesToServer(live.sentSync, serverDoc);
  assert.deepEqual(acks, [1]);
  assert.equal(serverDoc.getText("t").toString(), "initial edit");

  session.handleAck(1, 4);
  assert.equal(statuses.at(-1), "saved");
  assert.deepEqual(versions, [4]);

  session.destroy();
  serverDoc.destroy();
});

test("offline edits stay saved on device and merge with server edits on reconnect", () => {
  const live = createFakeLive(true);
  const statuses: YjsSyncStatus[] = [];

  const serverDoc = new Y.Doc();
  serverDoc.getText("t").insert(0, "hello");

  const session = createYjsNoteSession({
    noteId: "n1",
    email: "alice@test",
    live: live.socket,
    createPersistence: () => undefined,
    onStatus: (s) => statuses.push(s),
  });
  session.handleSync(encodeServerSyncStep2(serverDoc));

  // Go offline; both client and server diverge concurrently.
  live.setOnline(false);
  session.handleSocketOffline();
  session.ydoc.getText("t").insert(0, "hey ");
  assert.equal(statuses.at(-1), "offline");

  serverDoc.getText("t").insert(5, " world");

  // Reconnect: exchange SyncStep1 / SyncStep2 in both directions.
  live.sentSync.length = 0;
  live.setOnline(true);
  session.startSync();
  session.handleSync(encodeServerSyncStep1(serverDoc));
  session.handleSync(
    encodeServerSyncStep2(serverDoc, Y.encodeStateVector(session.ydoc)),
  );

  const acks = applyClientSyncFramesToServer(live.sentSync, serverDoc);
  assert.ok(acks.length >= 1);
  assert.equal(statuses.at(-1), "saving");

  session.handleAck(acks.at(-1)!, 2);
  assert.equal(statuses.at(-1), "saved");
  assert.equal(serverDoc.getText("t").toString(), "hey hello world");
  assert.equal(session.ydoc.getText("t").toString(), "hey hello world");

  session.destroy();
  serverDoc.destroy();
});

test("queues server SyncStep1 until IndexedDB finishes hydrating offline edits", async () => {
  const live = createFakeLive(true);
  const serverDoc = new Y.Doc();
  serverDoc.getText("t").insert(0, "base");

  // Simulate an IndexedDB store holding an offline edit from a previous page load.
  const cachedDoc = new Y.Doc();
  Y.applyUpdate(cachedDoc, Y.encodeStateAsUpdate(serverDoc));
  cachedDoc.getText("t").insert(4, " + offline");
  const cachedState = Y.encodeStateAsUpdate(cachedDoc);
  cachedDoc.destroy();

  let resolveIdb!: () => void;
  let cleared = false;
  const session = createYjsNoteSession({
    noteId: "n1",
    email: "alice@test",
    live: live.socket,
    createPersistence: (_name, ydoc): LocalPersistence => ({
      whenSynced: new Promise<void>((resolve) => {
        resolveIdb = () => {
          Y.applyUpdate(ydoc, cachedState, "idb");
          resolve();
        };
      }),
      destroy: () => {},
      clearData: () => {
        cleared = true;
      },
    }),
  });

  // Server SyncStep1 arrives BEFORE IndexedDB has finished loading.
  session.startSync();
  session.handleSync(encodeServerSyncStep1(serverDoc));
  assert.equal(live.sentSync.length, 0);

  // IndexedDB finishes hydrating -> queued SyncStep1 is answered with the offline diff!
  resolveIdb();
  await Promise.resolve();
  await Promise.resolve();

  const acks = applyClientSyncFramesToServer(live.sentSync, serverDoc);
  assert.ok(acks.length >= 1);
  assert.equal(serverDoc.getText("t").toString(), "base + offline");

  // Revocation/deletion purges the local IndexedDB store.
  session.destroyAndPurge();
  assert.equal(cleared, true);
  serverDoc.destroy();
});
