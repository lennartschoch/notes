import type { Task } from "./tasks.js";

// The live-editing protocol spoken on the /ws WebSocket between the server
// and the web client. Kept in `shared` so both ends agree on the shape of
// every frame:
// - JSON text frames carry room subscriptions, presence rosters, note/task
//   metadata pushes, and server-side agent carets.
// - Binary frames carry Yjs CRDT synchronization (`y-protocols/sync`),
//   Yjs Awareness (relative carets & selections), and persistence acks.

export type PresenceState = "viewing" | "editing";

// Outer message types for binary WebSocket frames:
//   [YJS_MSG_SYNC,      noteId (varString), syncPayload (varUint8Array), clientSeq (varUint)]
//   [YJS_MSG_AWARENESS, noteId (varString), awarenessPayload (varUint8Array)]
//   [YJS_MSG_ACK,       noteId (varString), clientSeq (varUint), serverVersion (varUint)]
export const YJS_MSG_SYNC = 0;
export const YJS_MSG_AWARENESS = 1;
export const YJS_MSG_ACK = 2;

// Name of the Y.XmlFragment bound by both Tiptap Collaboration and the server bridge.
export const YJS_FRAGMENT_NAME = "default";

// A note as the live channel carries it — the same fields the REST API
// returns, restated here so `shared` stays free of either app's Note type.
export interface LiveNoteSnapshot {
  id: string;
  content: string;
  owner: string;
  visibility: "private" | "public";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface LiveEditor {
  email: string;
  // True when an AI agent is driving this identity rather than the person
  // themselves (see MCP.md). Absent/false for a real user. A boolean rather
  // than a name on purpose: an account may hold many agent keys, they are one
  // peer to the room, and which key it was is its owner's own business. The UI
  // renders the label ("<email>'s agent"), never the agent.
  agent?: boolean;
  state: PresenceState;
}

// A peer is identified by the account *and* whether an agent is driving it: a
// person and an agent acting as that same person are distinct peers, so both the
// presence roster and the caret overlay key on this composite, not the bare
// email. `\u0000` cannot appear in an email.
export function presenceKey(email: string, agent?: boolean): string {
  return agent ? `${email}\u0000agent` : email;
}

// How much text travels with a caret so a receiver can find it again when
// the two copies of the note have drifted apart (used by MCP agents, which
// count markdown characters rather than ProseMirror/Yjs positions).
export const CARET_ANCHOR_CHARS = 24;

// The last line of a piece of text, at most CARET_ANCHOR_CHARS of it — an
// anchor is text the editor can find, and on screen block boundaries are not
// characters.
function lineTail(text: string): string {
  const clipped = text.slice(Math.max(0, text.length - CARET_ANCHOR_CHARS));
  return clipped.slice(clipped.lastIndexOf("\n") + 1);
}

// The text a caret sits behind, taken from a plain-text copy of the note — the
// shape an agent has: it holds markdown, not an editor document, so it has no
// positions to speak of. Receivers relocate an agent's caret with this text
// (see LiveCursor), so it must be findable: never reaching across a line break,
// and never merely whitespace. A caret at the start of a line sits at the end of
// the previous one, so it anchors there.
export function anchorFromText(text: string, caret: number): string {
  const at = Math.max(0, Math.min(Math.trunc(caret), text.length));
  const current = lineTail(text.slice(0, at));
  if (current.trim().length > 0) return current;
  return lineTail(text.slice(0, at - current.length).replace(/\s+$/, ""));
}

// Where one editor's caret sits. Used for MCP agent carets (and legacy/raw
// WebSocket caret clients); browser tabs use Yjs Awareness relative positions.
export interface LiveCursor {
  email: string;
  // Set when an agent is driving this caret (see LiveEditor.agent).
  agent?: boolean;
  position: number | null;
  anchor: string;
  version: number;
}

export type LiveClientMessage =
  | { type: "subscribe"; noteId: string; yjs?: boolean }
  | { type: "unsubscribe"; noteId: string }
  | { type: "presence"; noteId: string; state: PresenceState }
  // Where my caret just moved in this note (or that it is gone).
  | {
      type: "cursor";
      noteId: string;
      position: number | null;
      anchor: string;
      version: number;
    };

export type LiveServerMessage =
  // The note changed (content, visibility, or both). It is only sent to
  // connections allowed to see it.
  | { type: "note"; note: LiveNoteSnapshot }
  // The note was deleted, or became invisible to this reader.
  | { type: "gone"; noteId: string }
  // Who currently has this note open.
  | { type: "presence"; noteId: string; editors: LiveEditor[] }
  // A peer's caret moved in this note (agents & raw JSON clients).
  | { type: "cursor"; noteId: string; cursor: LiveCursor }
  // A task was created or updated (sent to connections allowed to view it).
  | { type: "task"; task: Task }
  // A task was deleted or became private to another owner.
  | { type: "task_gone"; taskId: string };
