import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { WebSocket, WebSocketServer } from "ws";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import {
  CARET_ANCHOR_CHARS,
  YJS_MSG_ACK,
  YJS_MSG_AWARENESS,
  YJS_MSG_SYNC,
  presenceKey,
  type LiveClientMessage,
  type LiveCursor,
  type LiveEditor,
  type LiveNoteSnapshot,
  type LiveServerMessage,
  type PresenceState,
} from "shared";
import { identityFromHandshake } from "./auth.js";
import {
  acquireLiveDoc,
  applyClientYjsUpdate,
  canView,
  peekNote,
  releaseLiveDoc,
} from "./store.js";
import { canViewTask, peekTask } from "./taskStore.js";
import type { Actor, Note } from "./types.js";

// The live channel: one WebSocket per open tab.
//
// Two frame types share `/ws`:
// 1. JSON text frames carry room subscriptions, presence rosters, note/task
//    metadata pushes, and server-side MCP agent carets.
// 2. Binary frames carry Yjs CRDT synchronization (`y-protocols/sync`),
//    Yjs Awareness (relative carets & selections), and persistence acks.
//
// Every binary write re-verifies `canView` / `canEditContent` on the server so
// visibility revocations (`public` -> `private`) take effect immediately and
// reject late or offline updates from non-owners.

const MAX_BINARY_FRAME_BYTES = 4 * 1024 * 1024;
const META_BROADCAST_THROTTLE_MS = 350;

export interface LiveHubCallbacks {
  onYjsNoteSaved?: (note: Note, actor: Actor) => void;
}

interface Client {
  socket: WebSocket;
  email: string;
  notes: Set<string>;
  // Notes for which this tab opted into binary Yjs sync + awareness frames.
  yjsNotes: Set<string>;
  // Yjs awareness clientIDs published by this socket per note, so disconnect,
  // unsubscribe, or visibility revocation clears them immediately.
  awarenessIds: Map<string, Set<number>>;
  // Legacy/raw JSON carets (kept for raw socket clients).
  carets: Map<string, Omit<LiveCursor, "email">>;
  alive: boolean;
}

interface AgentPresence {
  actor: Actor;
  sessionId: string;
  caret: Omit<LiveCursor, "email" | "agent">;
  state: PresenceState;
  settlesTo: PresenceState | null;
  timer: ReturnType<typeof setTimeout> | null;
}

let callbacks: LiveHubCallbacks = {};

const clients = new Set<Client>();
const rooms = new Map<string, Set<Client>>();
const presence = new Map<string, Map<Client, PresenceState>>();
const roomAwareness = new Map<string, awarenessProtocol.Awareness>();
// noteId -> awareness clientID -> owning Client (prevents spoofing another
// socket's awareness state).
const awarenessOwners = new Map<string, Map<number, Client>>();
const agentPresence = new Map<string, Map<string, AgentPresence>>();
const metaThrottleTimers = new Map<string, ReturnType<typeof setTimeout>>();

const AGENT_IDLE_MS: Record<PresenceState, number> = {
  editing: 12_000,
  viewing: 180_000,
};

function sendJson(client: Client, message: LiveServerMessage): void {
  if (client.socket.readyState !== WebSocket.OPEN) return;
  try {
    client.socket.send(JSON.stringify(message));
  } catch {
    // A socket that dies mid-send is reaped by its close event.
  }
}

function sendBinary(client: Client, payload: Uint8Array): void {
  if (client.socket.readyState !== WebSocket.OPEN) return;
  try {
    client.socket.send(payload, { binary: true });
  } catch {
    // Reaped on close.
  }
}

function snapshot(note: LiveNoteSnapshot): LiveNoteSnapshot {
  return {
    id: note.id,
    content: note.content,
    owner: note.owner,
    visibility: note.visibility,
    version: note.version,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function encodeSyncFrame(
  noteId: string,
  syncPayload: Uint8Array,
  clientSeq = 0,
): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, YJS_MSG_SYNC);
  encoding.writeVarString(enc, noteId);
  encoding.writeVarUint8Array(enc, syncPayload);
  encoding.writeVarUint(enc, clientSeq);
  return encoding.toUint8Array(enc);
}

function encodeAwarenessFrame(
  noteId: string,
  awarenessPayload: Uint8Array,
): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, YJS_MSG_AWARENESS);
  encoding.writeVarString(enc, noteId);
  encoding.writeVarUint8Array(enc, awarenessPayload);
  return encoding.toUint8Array(enc);
}

function encodeAckFrame(
  noteId: string,
  clientSeq: number,
  serverVersion: number,
): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, YJS_MSG_ACK);
  encoding.writeVarString(enc, noteId);
  encoding.writeVarUint(enc, clientSeq);
  encoding.writeVarUint(enc, serverVersion);
  return encoding.toUint8Array(enc);
}

function presenceRoster(noteId: string): LiveEditor[] {
  const roster: LiveEditor[] = [];
  const inRoom = presence.get(noteId);
  if (inRoom) {
    // Collapse multiple tabs of the same person into one chip, preferring
    // "editing" if any tab is actively typing.
    const byEmail = new Map<string, PresenceState>();
    for (const [client, state] of inRoom) {
      const prev = byEmail.get(client.email);
      if (!prev || state === "editing") byEmail.set(client.email, state);
    }
    for (const [email, state] of byEmail) {
      roster.push({ email, state });
    }
  }
  for (const agent of agentPresence.get(noteId)?.values() ?? []) {
    roster.push({ email: agent.actor.email, agent: true, state: agent.state });
  }
  return roster;
}

function broadcastPresence(noteId: string): void {
  const roster = presenceRoster(noteId);
  for (const client of rooms.get(noteId) ?? []) {
    sendJson(client, { type: "presence", noteId, editors: roster });
  }
}

function setPresence(client: Client, noteId: string, state: PresenceState) {
  if (!client.notes.has(noteId)) return;
  let inRoom = presence.get(noteId);
  if (!inRoom) {
    inRoom = new Map();
    presence.set(noteId, inRoom);
  }
  if (inRoom.get(client) === state) return;
  inRoom.set(client, state);
  broadcastPresence(noteId);
}

function broadcastYjsBinary(
  noteId: string,
  frame: Uint8Array,
  exclude: Client | null,
): void {
  const note = peekNote(noteId);
  for (const peer of rooms.get(noteId) ?? []) {
    if (peer === exclude || !peer.yjsNotes.has(noteId)) continue;
    if (!note || !canView(note, peer.email)) continue;
    sendBinary(peer, frame);
  }
}

function clearClientAwareness(client: Client, noteId: string): void {
  const owned = client.awarenessIds.get(noteId);
  if (!owned || owned.size === 0) return;
  client.awarenessIds.delete(noteId);

  const ids = Array.from(owned);
  const owners = awarenessOwners.get(noteId);
  if (owners) {
    for (const id of ids) {
      if (owners.get(id) === client) owners.delete(id);
    }
    if (owners.size === 0) awarenessOwners.delete(noteId);
  }

  const awareness = roomAwareness.get(noteId);
  if (!awareness) return;
  awarenessProtocol.removeAwarenessStates(awareness, ids, "leave");
  const removal = awarenessProtocol.encodeAwarenessUpdate(awareness, ids);
  broadcastYjsBinary(noteId, encodeAwarenessFrame(noteId, removal), client);
}

function forget(client: Client, noteId: string): void {
  const wasSubscribed = client.notes.delete(noteId);
  const wasYjs = client.yjsNotes.delete(noteId);
  clearClientAwareness(client, noteId);

  const inRoom = presence.get(noteId);
  if (inRoom?.delete(client)) {
    if (inRoom.size === 0) presence.delete(noteId);
    broadcastPresence(noteId);
  }

  const room = rooms.get(noteId);
  if (room) {
    room.delete(client);
    if (room.size === 0) {
      rooms.delete(noteId);
      const awareness = roomAwareness.get(noteId);
      if (awareness) {
        awareness.destroy();
        roomAwareness.delete(noteId);
      }
      awarenessOwners.delete(noteId);
    }
  }

  if (wasYjs) {
    releaseLiveDoc(noteId);
  }

  if (wasSubscribed && client.carets.delete(noteId)) {
    broadcastCursor(noteId, null, client.email, {
      position: null,
      anchor: "",
      version: 0,
    });
  }
}

function broadcastCursor(
  noteId: string,
  sender: Client | null,
  email: string,
  cursor: Omit<LiveCursor, "email">,
): void {
  for (const peer of rooms.get(noteId) ?? []) {
    if (peer === sender) continue;
    sendJson(peer, { type: "cursor", noteId, cursor: { email, ...cursor } });
  }
}

function handleCursor(
  client: Client,
  message: Extract<LiveClientMessage, { type: "cursor" }>,
): void {
  if (!client.notes.has(message.noteId)) return;
  const position =
    typeof message.position === "number" &&
    Number.isInteger(message.position) &&
    message.position >= 0
      ? message.position
      : null;
  const cursor: Omit<LiveCursor, "email"> =
    position === null
      ? { position: null, anchor: "", version: 0 }
      : {
          position,
          anchor: String(message.anchor ?? "").slice(0, CARET_ANCHOR_CHARS),
          version: Number.isFinite(message.version)
            ? Math.max(0, Math.trunc(message.version))
            : 0,
        };
  if (position === null) client.carets.delete(message.noteId);
  else client.carets.set(message.noteId, cursor);
  broadcastCursor(message.noteId, client, client.email, cursor);
}

// Sanitize an incoming Yjs Awareness update so a browser can never spoof
// another user's email, impersonate an AI agent, or overwrite another socket's
// awareness clientID. Returns the re-encoded sanitized payload, or null if
// nothing valid remained.
function sanitizeAwarenessPayload(
  client: Client,
  noteId: string,
  payload: Uint8Array,
): Uint8Array | null {
  let owners = awarenessOwners.get(noteId);
  if (!owners) {
    owners = new Map();
    awarenessOwners.set(noteId, owners);
  }
  let ownedByClient = client.awarenessIds.get(noteId);
  if (!ownedByClient) {
    ownedByClient = new Set();
    client.awarenessIds.set(noteId, ownedByClient);
  }

  let dec: decoding.Decoder;
  try {
    dec = decoding.createDecoder(payload);
    const len = decoding.readVarUint(dec);
    const entries: Array<{
      clientID: number;
      clock: number;
      stateStr: string;
    }> = [];

    for (let i = 0; i < len; i += 1) {
      const clientID = decoding.readVarUint(dec);
      const clock = decoding.readVarUint(dec);
      const rawStr = decoding.readVarString(dec);

      const currentOwner = owners.get(clientID);
      if (currentOwner && currentOwner !== client) {
        // Refuse hijacking another connection's awareness entry.
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawStr);
      } catch {
        continue;
      }

      if (parsed === null) {
        owners.delete(clientID);
        ownedByClient.delete(clientID);
        entries.push({ clientID, clock, stateStr: "null" });
        continue;
      }

      if (typeof parsed !== "object" || Array.isArray(parsed)) continue;
      owners.set(clientID, client);
      ownedByClient.add(clientID);

      const obj = parsed as Record<string, unknown>;
      const sanitized: Record<string, unknown> = {
        user: { email: client.email, agent: false },
      };
      if (
        obj.cursor !== undefined &&
        obj.cursor !== null &&
        typeof obj.cursor === "object"
      ) {
        const cur = obj.cursor as Record<string, unknown>;
        sanitized.cursor = {
          anchor: cur.anchor ?? null,
          head: cur.head ?? null,
        };
      }
      entries.push({
        clientID,
        clock,
        stateStr: JSON.stringify(sanitized),
      });
    }

    if (entries.length === 0) return null;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, entries.length);
    for (const entry of entries) {
      encoding.writeVarUint(enc, entry.clientID);
      encoding.writeVarUint(enc, entry.clock);
      encoding.writeVarString(enc, entry.stateStr);
    }
    return encoding.toUint8Array(enc);
  } catch {
    return null;
  }
}

function sendInitialYjsSync(client: Client, noteId: string): boolean {
  const ydoc = acquireLiveDoc(noteId, client.email);
  if (!ydoc) {
    sendJson(client, { type: "gone", noteId });
    return false;
  }
  if (!client.yjsNotes.has(noteId)) {
    client.yjsNotes.add(noteId);
  } else {
    // Already held a ref for this client; release the duplicate acquisition.
    releaseLiveDoc(noteId);
  }

  let awareness = roomAwareness.get(noteId);
  if (!awareness) {
    awareness = new awarenessProtocol.Awareness(ydoc);
    roomAwareness.set(noteId, awareness);
  }

  // Send server's SyncStep1 so the client can reply with any offline edits
  // the server hasn't seen yet.
  const syncEnc = encoding.createEncoder();
  syncProtocol.writeSyncStep1(syncEnc, ydoc);
  sendBinary(client, encodeSyncFrame(noteId, encoding.toUint8Array(syncEnc)));

  // Replay existing browser peers' awareness (carets & selections) to the joiner.
  const activeIds = Array.from(awareness.getStates().keys());
  if (activeIds.length > 0) {
    const update = awarenessProtocol.encodeAwarenessUpdate(
      awareness,
      activeIds,
    );
    sendBinary(client, encodeAwarenessFrame(noteId, update));
  }
  return true;
}

function scheduleThrottledMetaBroadcast(noteId: string): void {
  if (metaThrottleTimers.has(noteId)) return;
  const timer = setTimeout(() => {
    metaThrottleTimers.delete(noteId);
    const note = peekNote(noteId);
    if (!note) return;
    const snap = snapshot(note);
    for (const peer of clients) {
      if (canView(note, peer.email)) {
        sendJson(peer, { type: "note", note: snap });
      }
    }
  }, META_BROADCAST_THROTTLE_MS);
  timer.unref?.();
  metaThrottleTimers.set(noteId, timer);
}

function handleBinaryMessage(client: Client, raw: Buffer): void {
  if (raw.byteLength === 0 || raw.byteLength > MAX_BINARY_FRAME_BYTES) return;
  const data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  let msgType: number;
  let noteId: string;
  let payload: Uint8Array;
  let clientSeq = 0;

  const dec = decoding.createDecoder(data);
  try {
    msgType = decoding.readVarUint(dec);
    noteId = decoding.readVarString(dec);
    payload = decoding.readVarUint8Array(dec);
    if (msgType === YJS_MSG_SYNC && decoding.hasContent(dec)) {
      clientSeq = decoding.readVarUint(dec);
    }
  } catch {
    return;
  }

  if (!client.notes.has(noteId)) return;

  const note = peekNote(noteId);
  if (!note || !canView(note, client.email)) {
    forget(client, noteId);
    sendJson(client, { type: "gone", noteId });
    return;
  }

  if (msgType === YJS_MSG_AWARENESS) {
    if (!client.yjsNotes.has(noteId)) return;
    const awareness = roomAwareness.get(noteId);
    if (!awareness) return;
    const sanitized = sanitizeAwarenessPayload(client, noteId, payload);
    if (!sanitized) return;
    try {
      awarenessProtocol.applyAwarenessUpdate(awareness, sanitized, client);
    } catch {
      return;
    }
    broadcastYjsBinary(noteId, encodeAwarenessFrame(noteId, sanitized), client);
    return;
  }

  if (msgType !== YJS_MSG_SYNC) return;

  if (!client.yjsNotes.has(noteId)) {
    if (!sendInitialYjsSync(client, noteId)) return;
  }

  let syncType: number;
  const syncDec = decoding.createDecoder(payload);
  try {
    syncType = decoding.readVarUint(syncDec);
  } catch {
    return;
  }

  if (syncType === syncProtocol.messageYjsSyncStep1) {
    let remoteStateVector: Uint8Array;
    try {
      remoteStateVector = decoding.readVarUint8Array(syncDec);
    } catch {
      return;
    }
    const ydoc = acquireLiveDoc(noteId, client.email);
    if (!ydoc) {
      forget(client, noteId);
      sendJson(client, { type: "gone", noteId });
      return;
    }
    try {
      const replyEnc = encoding.createEncoder();
      syncProtocol.writeSyncStep2(replyEnc, ydoc, remoteStateVector);
      sendBinary(
        client,
        encodeSyncFrame(noteId, encoding.toUint8Array(replyEnc)),
      );
      if (clientSeq > 0) {
        sendBinary(client, encodeAckFrame(noteId, clientSeq, note.version));
      }
    } finally {
      releaseLiveDoc(noteId);
    }
    return;
  }

  if (
    syncType === syncProtocol.messageYjsSyncStep2 ||
    syncType === syncProtocol.messageYjsUpdate
  ) {
    let update: Uint8Array;
    try {
      update = decoding.readVarUint8Array(syncDec);
    } catch {
      return;
    }
    const result = applyClientYjsUpdate(noteId, update, client.email);
    if (result.status === "forbidden") {
      forget(client, noteId);
      sendJson(client, { type: "gone", noteId });
      return;
    }
    if (result.status === "invalid") {
      return;
    }
    if (result.status === "noop") {
      if (clientSeq > 0) {
        sendBinary(
          client,
          encodeAckFrame(noteId, clientSeq, result.note.version),
        );
      }
      return;
    }
    if (clientSeq > 0) {
      sendBinary(
        client,
        encodeAckFrame(noteId, clientSeq, result.note.version),
      );
    }
    const updateEnc = encoding.createEncoder();
    syncProtocol.writeUpdate(updateEnc, result.delta);
    broadcastYjsBinary(
      noteId,
      encodeSyncFrame(noteId, encoding.toUint8Array(updateEnc)),
      client,
    );
    callbacks.onYjsNoteSaved?.(result.note, { email: client.email });
    scheduleThrottledMetaBroadcast(noteId);
  }
}

// Broadcast a Yjs delta produced by a server-side REST or MCP write to every
// browser tab currently subscribed to `noteId`.
export function liveNoteYjsDelta(noteId: string, delta: Uint8Array): void {
  const room = rooms.get(noteId);
  if (!room || room.size === 0 || delta.byteLength === 0) return;
  const enc = encoding.createEncoder();
  syncProtocol.writeUpdate(enc, delta);
  const frame = encodeSyncFrame(noteId, encoding.toUint8Array(enc));
  broadcastYjsBinary(noteId, frame, null);
}

// Push the note's current metadata snapshot to every connected browser allowed
// to see it, and immediately evict any room subscriber that lost visibility
// (e.g. `public` -> `private` or deleted).
export function liveNoteChanged(noteId: string): void {
  const note = peekNote(noteId);
  const room = rooms.get(noteId);
  if (room) {
    for (const member of Array.from(room)) {
      if (!note || !canView(note, member.email)) {
        forget(member, noteId);
        sendJson(member, { type: "gone", noteId });
      }
    }
  }
  const snap = note ? snapshot(note) : null;
  for (const client of clients) {
    if (note && snap && canView(note, client.email)) {
      sendJson(client, { type: "note", note: snap });
    } else if (!note) {
      sendJson(client, { type: "gone", noteId });
    } else {
      // A note made private must vanish from non-owners' sidebars even if they
      // did not currently have it open in the editor pane.
      sendJson(client, { type: "gone", noteId });
    }
  }
}

export function liveNoteGone(noteId: string): void {
  const timer = metaThrottleTimers.get(noteId);
  if (timer) {
    clearTimeout(timer);
    metaThrottleTimers.delete(noteId);
  }
  liveNoteChanged(noteId);
  presence.delete(noteId);
  clearAllAgentPresence(noteId);
}

// Push a task snapshot to every connected browser tab allowed to view it,
// and tell tabs that just lost access (deleted or made private) to drop it.
export function liveTaskChanged(taskId: string): void {
  if (clients.size === 0) return;
  const task = peekTask(taskId);
  for (const client of clients) {
    if (task && canViewTask(task, client.email)) {
      sendJson(client, { type: "task", task });
    } else {
      sendJson(client, { type: "task_gone", taskId });
    }
  }
}

export function liveTaskGone(taskId: string): void {
  if (clients.size === 0) return;
  for (const client of clients) {
    sendJson(client, { type: "task_gone", taskId });
  }
}

export interface AgentCursorOptions {
  noteId: string;
  actor: Actor;
  sessionId?: string;
  position: number | null;
  anchor: string;
  version: number;
  state?: PresenceState;
}

function sameCaret(
  a: Omit<LiveCursor, "email" | "agent">,
  b: Omit<LiveCursor, "email" | "agent">,
): boolean {
  return (
    a.position === b.position &&
    a.anchor === b.anchor &&
    a.version === b.version
  );
}

export function liveAgentCursor(options: AgentCursorOptions): void {
  const { actor, noteId } = options;
  if (!actor.agent) return;
  const key = presenceKey(actor.email, true);
  if (options.position === null) {
    clearAgentPresence(noteId, key);
    return;
  }
  const caret: Omit<LiveCursor, "email" | "agent"> = {
    position: options.position,
    anchor: options.anchor,
    version: options.version,
  };
  let agents = agentPresence.get(noteId);
  if (!agents) {
    agents = new Map();
    agentPresence.set(noteId, agents);
  }
  const state: PresenceState = options.state ?? "editing";
  const existing = agents.get(key);
  if (
    existing &&
    existing.state === state &&
    sameCaret(existing.caret, caret)
  ) {
    setAgentTimer(existing, noteId, key);
    return;
  }
  const entry: AgentPresence = existing ?? {
    actor,
    sessionId: "",
    caret,
    state,
    settlesTo: null,
    timer: null,
  };
  entry.actor = actor;
  entry.sessionId = options.sessionId ?? "";
  entry.caret = caret;
  entry.state = state;
  entry.settlesTo = state === "editing" ? "viewing" : null;
  agents.set(key, entry);
  setAgentTimer(entry, noteId, key);
  broadcastPresence(noteId);
  broadcastCursor(noteId, null, actor.email, { agent: true, ...caret });
}

function setAgentTimer(
  entry: AgentPresence,
  noteId: string,
  key: string,
): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(
    () => decayAgentPresence(noteId, key),
    AGENT_IDLE_MS[entry.state],
  );
  entry.timer.unref?.();
}

function decayAgentPresence(noteId: string, key: string): void {
  const entry = agentPresence.get(noteId)?.get(key);
  if (!entry) return;
  const settlesTo = entry.settlesTo;
  if (!settlesTo || settlesTo === entry.state) {
    clearAgentPresence(noteId, key);
    return;
  }
  entry.state = settlesTo;
  entry.settlesTo = null;
  setAgentTimer(entry, noteId, key);
  broadcastPresence(noteId);
}

export function liveAgentLeaveSession(sessionId: string): void {
  if (sessionId.length === 0) return;
  for (const [noteId, agents] of agentPresence) {
    for (const [key, entry] of agents) {
      if (entry.sessionId === sessionId) clearAgentPresence(noteId, key);
    }
  }
}

function clearAgentPresence(noteId: string, key: string): void {
  const agents = agentPresence.get(noteId);
  const entry = agents?.get(key);
  if (!agents || !entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  agents.delete(key);
  if (agents.size === 0) agentPresence.delete(noteId);
  broadcastPresence(noteId);
  broadcastCursor(noteId, null, entry.actor.email, {
    agent: true,
    position: null,
    anchor: "",
    version: 0,
  });
}

function clearAllAgentPresence(noteId: string): void {
  const agents = agentPresence.get(noteId);
  if (!agents) return;
  for (const entry of agents.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  agentPresence.delete(noteId);
}

function attach(client: Client): void {
  client.socket.on("pong", () => {
    client.alive = true;
  });
  client.socket.on("message", (raw: Buffer, isBinary: boolean) => {
    if (isBinary) {
      handleBinaryMessage(client, raw);
      return;
    }
    let message: LiveClientMessage;
    try {
      message = JSON.parse(String(raw)) as LiveClientMessage;
    } catch {
      return;
    }
    if (message.type === "subscribe") {
      const note = peekNote(message.noteId);
      if (!note || !canView(note, client.email)) {
        sendJson(client, { type: "gone", noteId: message.noteId });
        return;
      }
      client.notes.add(message.noteId);
      let room = rooms.get(message.noteId);
      if (!room) {
        room = new Set();
        rooms.set(message.noteId, room);
      }
      room.add(client);
      setPresence(client, message.noteId, "viewing");
      if (message.yjs) {
        if (!sendInitialYjsSync(client, message.noteId)) {
          forget(client, message.noteId);
          return;
        }
      }
      // Replay raw JSON carets & live agent carets to the joiner.
      for (const peer of room) {
        const caret = peer.carets.get(message.noteId);
        if (caret) {
          sendJson(client, {
            type: "cursor",
            noteId: message.noteId,
            cursor: { email: peer.email, ...caret },
          });
        }
      }
      for (const agent of agentPresence.get(message.noteId)?.values() ?? []) {
        sendJson(client, {
          type: "cursor",
          noteId: message.noteId,
          cursor: { email: agent.actor.email, agent: true, ...agent.caret },
        });
      }
    } else if (message.type === "unsubscribe") {
      forget(client, message.noteId);
    } else if (message.type === "presence") {
      setPresence(client, message.noteId, message.state);
    } else if (message.type === "cursor") {
      handleCursor(client, message);
    }
  });
  client.socket.on("close", () => {
    clients.delete(client);
    for (const noteId of Array.from(client.notes)) forget(client, noteId);
  });
  client.socket.on("error", () => {
    client.socket.terminate();
  });
}

export function initLive(
  server: HttpServer,
  hubCallbacks: LiveHubCallbacks = {},
): void {
  callbacks = hubCallbacks;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_BINARY_FRAME_BYTES,
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let path = "";
    let queryEmail: string | null = null;
    try {
      const url = new URL(req.url ?? "", "http://localhost");
      path = url.pathname;
      queryEmail = url.searchParams.get("email");
    } catch {
      // Malformed request URL: fall through to the rejection below.
    }
    if (path !== "/ws") return;
    void identityFromHandshake({ headers: req.headers, queryEmail }).then(
      (identity) => {
        if (!identity) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          const client: Client = {
            socket: ws,
            email: identity.email,
            notes: new Set(),
            yjsNotes: new Set(),
            awarenessIds: new Map(),
            carets: new Map(),
            alive: true,
          };
          clients.add(client);
          attach(client);
        });
      },
    );
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }, 30_000);
  heartbeat.unref();
}
