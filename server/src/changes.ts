import { noteRemoved, scheduleNoteChange } from "./notifier.js";
import { noteChanged } from "./mcp/hub.js";
import {
  createNote as storeCreateNote,
  deleteNote as storeDeleteNote,
  setNoteVisibility as storeSetNoteVisibility,
  updateNote as storeUpdateNote,
  type UpdateResult,
} from "./store.js";
import { liveNoteChanged, liveNoteGone, liveNoteYjsDelta } from "./ws.js";
import type { Actor, Note, Visibility } from "./types.js";

// The single write path for notes. REST, MCP, and live Yjs edits all flow
// through here for side effects so every surface triggers the same push
// notifications, MCP resource staleness updates, and live broadcasts.

function announceSaved(
  note: Note,
  actor: Actor,
  yjsDelta?: Uint8Array | null,
): void {
  if (note.visibility === "public") scheduleNoteChange(note, actor);
  noteChanged(note.id);
  if (yjsDelta && yjsDelta.byteLength > 0) {
    liveNoteYjsDelta(note.id, yjsDelta);
  }
  liveNoteChanged(note.id);
}

// Side effects for live Yjs edits persisted directly by the WebSocket hub
// (binary delta broadcast and throttled sidebar snapshots happen in ws.ts).
export function announceYjsEdit(note: Note, actor: Actor): void {
  if (note.visibility === "public") scheduleNoteChange(note, actor);
  noteChanged(note.id);
}

export async function createNote(
  content: string,
  actor: Actor,
  visibility?: Visibility,
): Promise<Note> {
  const note = await storeCreateNote(content, actor.email);
  const finalNote =
    visibility && visibility !== note.visibility
      ? ((await storeSetNoteVisibility(note.id, visibility, actor.email)) ??
        note)
      : note;
  noteChanged(finalNote.id);
  liveNoteChanged(finalNote.id);
  return finalNote;
}

export async function updateNote(
  id: string,
  content: string,
  version: number,
  actor: Actor,
  baseContent?: string,
): Promise<UpdateResult> {
  const result = await storeUpdateNote(
    id,
    content,
    version,
    actor.email,
    baseContent,
  );
  if (result.status === "ok") {
    announceSaved(result.note, actor, result.yjsDelta);
  }
  return result;
}

export async function setNoteVisibility(
  id: string,
  visibility: Visibility,
  actor: Actor,
): Promise<Note | undefined> {
  const note = await storeSetNoteVisibility(id, visibility, actor.email);
  if (note) {
    noteChanged(id);
    // Subscribers who just lost sight of the note are evicted from its Yjs
    // room and receive `gone` immediately.
    liveNoteChanged(id);
  }
  return note;
}

export async function deleteNote(id: string, actor: Actor): Promise<boolean> {
  const removed = await storeDeleteNote(id, actor.email);
  if (removed) {
    noteRemoved(id);
    noteChanged(id);
    liveNoteGone(id);
  }
  return removed;
}
