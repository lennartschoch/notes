import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import {
  YJS_MSG_ACK,
  YJS_MSG_AWARENESS,
  YJS_MSG_SYNC,
  type LiveClientMessage,
  type LiveCursor,
  type LiveEditor,
  type LiveNoteSnapshot,
  type LiveServerMessage,
  type PresenceState,
  type Task,
} from "shared";

// The client side of the live channel. One WebSocket per tab:
// - JSON text frames carry subscriptions, presence rosters, sidebar note/task
//   metadata pushes, and MCP agent carets.
// - Binary frames carry Yjs CRDT sync (`y-protocols/sync`), Yjs Awareness
//   (relative carets & selections), and SQLite persistence acks.
//
// Reconnects with exponential backoff and replays active subscriptions on every
// open so a dropped connection costs a blink rather than a lost keystroke.

export type LiveStatus = "connecting" | "online" | "offline";

export interface LiveHandlers {
  note(note: LiveNoteSnapshot): void;
  gone(noteId: string): void;
  presence(noteId: string, editors: LiveEditor[]): void;
  cursor(noteId: string, cursor: LiveCursor): void;
  yjsSync?(noteId: string, payload: Uint8Array): void;
  yjsAwareness?(noteId: string, payload: Uint8Array): void;
  yjsAck?(noteId: string, clientSeq: number, serverVersion: number): void;
  open?(): void;
  task?(task: Task): void;
  taskGone?(taskId: string): void;
  status(status: LiveStatus): void;
}

export const idleLiveHandlers: LiveHandlers = {
  note: () => {},
  gone: () => {},
  presence: () => {},
  cursor: () => {},
  status: () => {},
};

export interface LiveSocket {
  setHandlers(handlers: LiveHandlers): void;
  // `email` is only read by a DEV_USERS server (browsers cannot attach
  // headers to a WebSocket handshake); production ignores it.
  start(email: string): void;
  stop(): void;
  subscribe(noteId: string, options?: { yjs?: boolean }): void;
  unsubscribe(noteId: string): void;
  setPresence(noteId: string, state: PresenceState): void;
  sendYjsSync(
    noteId: string,
    syncPayload: Uint8Array,
    clientSeq?: number,
  ): boolean;
  sendYjsAwareness(noteId: string, awarenessPayload: Uint8Array): boolean;
  isOnline(): boolean;
  handleOffline(): void;
  reconnectNow(): void;
}

const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;

interface Subscription {
  state: PresenceState;
  yjs: boolean;
}

export function createLive(initialHandlers: LiveHandlers): LiveSocket {
  let handlers = initialHandlers;
  let socket: WebSocket | null = null;
  let email = "";
  let stopped = true;
  let backoffMs = MIN_BACKOFF_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const subscriptions = new Map<string, Subscription>();

  function sendJson(message: LiveClientMessage): boolean {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function sendBinary(payload: Uint8Array): boolean {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(new Uint8Array(payload));
    return true;
  }

  function handleBinary(buffer: ArrayBuffer): void {
    const dec = decoding.createDecoder(new Uint8Array(buffer));
    try {
      const msgType = decoding.readVarUint(dec);
      const noteId = decoding.readVarString(dec);
      if (msgType === YJS_MSG_SYNC) {
        const payload = decoding.readVarUint8Array(dec);
        handlers.yjsSync?.(noteId, payload);
      } else if (msgType === YJS_MSG_AWARENESS) {
        const payload = decoding.readVarUint8Array(dec);
        handlers.yjsAwareness?.(noteId, payload);
      } else if (msgType === YJS_MSG_ACK) {
        const clientSeq = decoding.readVarUint(dec);
        const serverVersion = decoding.readVarUint(dec);
        handlers.yjsAck?.(noteId, clientSeq, serverVersion);
      }
    } catch {
      // Ignore malformed binary frames.
    }
  }

  function connect(): void {
    if (stopped || socket) return;
    handlers.status("connecting");
    const url =
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}` +
      `/ws?email=${encodeURIComponent(email)}`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      backoffMs = MIN_BACKOFF_MS;
      handlers.status("online");
      for (const [noteId, sub] of subscriptions) {
        sendJson({
          type: "subscribe",
          noteId,
          ...(sub.yjs ? { yjs: true } : {}),
        });
        sendJson({ type: "presence", noteId, state: sub.state });
      }
      handlers.open?.();
    };
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        handleBinary(event.data);
        return;
      }
      let message: LiveServerMessage;
      try {
        message = JSON.parse(String(event.data)) as LiveServerMessage;
      } catch {
        return;
      }
      if (message.type === "note") handlers.note(message.note);
      else if (message.type === "gone") handlers.gone(message.noteId);
      else if (message.type === "presence")
        handlers.presence(message.noteId, message.editors);
      else if (message.type === "cursor")
        handlers.cursor(message.noteId, message.cursor);
      else if (message.type === "task") handlers.task?.(message.task);
      else if (message.type === "task_gone")
        handlers.taskGone?.(message.taskId);
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (stopped) return;
      handlers.status("offline");
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, backoffMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    };
    ws.onerror = () => {
      // onclose follows and carries the reconnect.
    };
  }

  return {
    setHandlers: (next) => {
      handlers = next;
    },
    start: (identity) => {
      email = identity;
      if (!stopped) return;
      stopped = false;
      connect();
    },
    stop: () => {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      socket?.close();
      socket = null;
    },
    subscribe: (noteId, options) => {
      const yjs = options?.yjs === true;
      const existing = subscriptions.get(noteId);
      if (existing) {
        if (yjs && !existing.yjs) {
          existing.yjs = true;
          sendJson({ type: "subscribe", noteId, yjs: true });
        }
        return;
      }
      subscriptions.set(noteId, { state: "viewing", yjs });
      sendJson({ type: "subscribe", noteId, ...(yjs ? { yjs: true } : {}) });
    },
    unsubscribe: (noteId) => {
      if (!subscriptions.delete(noteId)) return;
      sendJson({ type: "unsubscribe", noteId });
    },
    setPresence: (noteId, state) => {
      const existing = subscriptions.get(noteId);
      if (!existing || existing.state === state) return;
      existing.state = state;
      sendJson({ type: "presence", noteId, state });
    },
    sendYjsSync: (noteId, syncPayload, clientSeq = 0) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, YJS_MSG_SYNC);
      encoding.writeVarString(enc, noteId);
      encoding.writeVarUint8Array(enc, syncPayload);
      encoding.writeVarUint(enc, clientSeq);
      return sendBinary(encoding.toUint8Array(enc));
    },
    sendYjsAwareness: (noteId, awarenessPayload) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, YJS_MSG_AWARENESS);
      encoding.writeVarString(enc, noteId);
      encoding.writeVarUint8Array(enc, awarenessPayload);
      return sendBinary(encoding.toUint8Array(enc));
    },
    isOnline: () => socket?.readyState === WebSocket.OPEN,
    handleOffline: () => {
      if (stopped) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (socket) {
        const current = socket;
        socket = null;
        current.close();
      }
      handlers.status("offline");
    },
    reconnectNow: () => {
      if (stopped || socket) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      backoffMs = MIN_BACKOFF_MS;
      connect();
    },
  };
}
