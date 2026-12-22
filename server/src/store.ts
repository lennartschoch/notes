import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { z } from "zod";
import { merge3 } from "shared";
import { openNotesDb, type NotesDb } from "./db.js";
import {
  applyMarkdownDiffToYDoc,
  stateFromMarkdown,
  yDocToMarkdown,
} from "./yjsBridge.js";
import type { Note, Visibility } from "./types.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_JSON_FILE = join(currentDir, "..", "data", "notes.json");

// Compact a note's incremental `note_updates` rows back into `notes.yjs_state`
// after this many updates so reads stay fast and disk usage stays bounded.
const COMPACT_THRESHOLD = 50;
// Maximum number of idle (zero-subscriber) Y.Docs kept warm in memory.
const MAX_IDLE_DOCS = 32;

interface LiveDocEntry {
  id: string;
  ydoc: Y.Doc;
  refs: number;
  dirtyUpdates: number;
  lastUsed: number;
}

let db: NotesDb | null = null;
const liveDocs = new Map<string, LiveDocEntry>();

function requireDb(): NotesDb {
  if (!db) {
    throw new Error("Notes store has not been initialized; call init() first");
  }
  return db;
}

function resolvePaths(): { dbPath: string; legacyJsonPath: string } {
  const explicitDb = process.env.NOTES_DB_FILE?.trim();
  const dataFile = process.env.NOTES_DATA_FILE?.trim() || DEFAULT_JSON_FILE;
  if (explicitDb) {
    return { dbPath: explicitDb, legacyJsonPath: dataFile };
  }
  const ext = extname(dataFile).toLowerCase();
  if (ext === ".db" || ext === ".sqlite" || ext === ".sqlite3") {
    return { dbPath: dataFile, legacyJsonPath: "" };
  }
  const dir = dirname(dataFile);
  return {
    dbPath: join(dir, "notes.db"),
    legacyJsonPath: dataFile,
  };
}

// A note is visible to its owner, to everyone when public, and to everyone
// when unowned (notes written before ownership existed). Owners are emails
// taken from the verified identity chain. Exported so the live hub can filter
// pushes and Yjs rooms per reader exactly like the REST reads do.
export function canView(note: Note, email: string): boolean {
  return (
    note.visibility === "public" || note.owner === "" || note.owner === email
  );
}

// Content is collaborative: any authenticated user may edit a note they can
// view when it is public, and owners (or legacy unowned notes) can always edit.
// Kept as its own function so a future read-only sharing mode has a name to
// hang off of.
export function canEditContent(note: Note, email: string): boolean {
  return canView(note, email);
}

// Managing a note — changing its visibility or deleting it — stays with its
// owner. Public notes are shared for editing, not for ownership changes.
function canManage(note: Note, email: string): boolean {
  return note.owner === "" || note.owner === email;
}

// Lenient schema for one-time migration of legacy `notes.json` files.
const timestamp = () => new Date().toISOString();
const legacyNoteRecord = z.object({
  id: z.string().catch(() => randomUUID()),
  content: z.string().catch(""),
  owner: z.string().catch(""),
  visibility: z.enum(["private", "public"]).catch("private"),
  version: z.number().int().catch(0),
  createdAt: z.string().catch(timestamp),
  updatedAt: z.string().catch(timestamp),
});

async function migrateLegacyJson(
  database: NotesDb,
  legacyJsonPath: string,
): Promise<void> {
  if (!legacyJsonPath) return;
  if (database.getMeta("migrated_from_json") === "1") return;
  if (database.listNotes().length > 0) {
    database.setMeta("migrated_from_json", "1");
    return;
  }
  let raw: string;
  try {
    raw = await readFile(legacyJsonPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      database.setMeta("migrated_from_json", "1");
      return;
    }
    throw err;
  }
  const parsed: unknown = JSON.parse(raw);
  const items = Array.isArray(parsed) ? parsed : [];
  let migrated = 0;
  database.transaction(() => {
    for (const item of items) {
      const note = legacyNoteRecord.parse(item ?? {});
      if (
        item === null ||
        typeof item !== "object" ||
        typeof (item as { content?: unknown }).content !== "string" ||
        typeof (item as { version?: unknown }).version !== "number"
      ) {
        console.warn(
          `notes.json: record ${note.id} was corrupt; defaulted its missing fields`,
        );
      }
      const yjsState = stateFromMarkdown(note.content);
      database.insertNote({ ...note, yjsState });
      migrated += 1;
    }
    database.setMeta("migrated_from_json", "1");
  });
  if (migrated > 0) {
    console.log(
      `Migrated ${migrated} note${migrated === 1 ? "" : "s"} from ${legacyJsonPath} into SQLite (${database.path})`,
    );
  }
}

export async function init(options?: {
  dbPath?: string;
  legacyJsonPath?: string;
}): Promise<void> {
  if (db && !options) return;
  if (db) closeStore();
  const resolved = options?.dbPath
    ? {
        dbPath: options.dbPath,
        legacyJsonPath: options.legacyJsonPath ?? "",
      }
    : resolvePaths();
  db = openNotesDb(resolved.dbPath);
  await migrateLegacyJson(db, resolved.legacyJsonPath);
}

export function closeStore(): void {
  for (const entry of liveDocs.values()) {
    if (entry.dirtyUpdates > 0 && db) {
      try {
        db.compactNote(entry.id, Y.encodeStateAsUpdate(entry.ydoc));
      } catch {
        // Best-effort compaction on shutdown.
      }
    }
    entry.ydoc.destroy();
  }
  liveDocs.clear();
  if (db) {
    db.close();
    db = null;
  }
}

function evictIdleDocs(): void {
  const idle: LiveDocEntry[] = [];
  for (const entry of liveDocs.values()) {
    if (entry.refs <= 0) idle.push(entry);
  }
  if (idle.length <= MAX_IDLE_DOCS) return;
  idle.sort((a, b) => a.lastUsed - b.lastUsed);
  const toDrop = idle.length - MAX_IDLE_DOCS;
  const database = requireDb();
  for (let i = 0; i < toDrop; i += 1) {
    const victim = idle[i]!;
    if (victim.dirtyUpdates > 0) {
      database.compactNote(victim.id, Y.encodeStateAsUpdate(victim.ydoc));
    }
    victim.ydoc.destroy();
    liveDocs.delete(victim.id);
  }
}

function getOrLoadDoc(id: string): LiveDocEntry | undefined {
  const existing = liveDocs.get(id);
  if (existing) {
    existing.lastUsed = Date.now();
    return existing;
  }
  const database = requireDb();
  const state = database.getNoteState(id);
  if (!state) return undefined;

  const ydoc = new Y.Doc();
  if (state.yjsState.byteLength > 0) {
    Y.applyUpdate(ydoc, state.yjsState, "db-load");
  }
  for (const update of state.updates) {
    if (update.byteLength > 0) {
      Y.applyUpdate(ydoc, update, "db-load");
    }
  }
  const entry: LiveDocEntry = {
    id,
    ydoc,
    refs: 0,
    dirtyUpdates: state.updates.length,
    lastUsed: Date.now(),
  };
  liveDocs.set(id, entry);
  evictIdleDocs();
  return entry;
}

function maybeCompact(entry: LiveDocEntry, pendingCount: number): void {
  entry.dirtyUpdates = pendingCount;
  if (pendingCount < COMPACT_THRESHOLD) return;
  requireDb().compactNote(entry.id, Y.encodeStateAsUpdate(entry.ydoc));
  entry.dirtyUpdates = 0;
}

export function listNotes(email: string): Note[] {
  return requireDb()
    .listNotes()
    .filter((note) => canView(note, email));
}

export function getNote(id: string, email: string): Note | undefined {
  const note = requireDb().getNote(id);
  return note && canView(note, email) ? note : undefined;
}

// Bypasses the visibility check for system tasks (like notifications) that
// must see a note regardless of who they are running on behalf of.
export function peekNote(id: string): Note | undefined {
  return requireDb().getNote(id);
}

export async function createNote(content = "", owner: string): Promise<Note> {
  const now = new Date().toISOString();
  const note: Note = {
    id: randomUUID(),
    content,
    owner,
    visibility: "private",
    version: 0,
    createdAt: now,
    updatedAt: now,
  };
  const yjsState = stateFromMarkdown(content);
  requireDb().insertNote({ ...note, yjsState });
  return note;
}

// Acquire the canonical in-memory Y.Doc for a WebSocket room subscriber.
export function acquireLiveDoc(id: string, email: string): Y.Doc | undefined {
  const note = peekNote(id);
  if (!note || !canView(note, email)) return undefined;
  const entry = getOrLoadDoc(id);
  if (!entry) return undefined;
  entry.refs += 1;
  return entry.ydoc;
}

export function releaseLiveDoc(id: string): void {
  const entry = liveDocs.get(id);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  entry.lastUsed = Date.now();
  if (entry.refs === 0 && entry.dirtyUpdates > 0 && db) {
    db.compactNote(entry.id, Y.encodeStateAsUpdate(entry.ydoc));
    entry.dirtyUpdates = 0;
  }
  evictIdleDocs();
}

export type YjsUpdateResult =
  | { status: "forbidden" }
  | { status: "invalid" }
  | { status: "noop"; note: Note }
  | { status: "ok"; note: Note; delta: Uint8Array };

// Apply a binary Yjs update from an authenticated WebSocket client.
// Re-verifies permissions on every call so visibility revocations immediately
// block late or offline writes from non-owners.
export function applyClientYjsUpdate(
  id: string,
  update: Uint8Array,
  email: string,
): YjsUpdateResult {
  const existing = peekNote(id);
  if (!existing || !canEditContent(existing, email)) {
    return { status: "forbidden" };
  }
  const entry = getOrLoadDoc(id);
  if (!entry) return { status: "forbidden" };

  const chunks: Uint8Array[] = [];
  const capture = (chunk: Uint8Array) => {
    chunks.push(chunk);
  };
  entry.ydoc.on("update", capture);
  try {
    Y.applyUpdate(entry.ydoc, update, "client-ws");
  } catch {
    return { status: "invalid" };
  } finally {
    entry.ydoc.off("update", capture);
  }

  if (chunks.length === 0) {
    return { status: "noop", note: existing };
  }

  const delta = chunks.length === 1 ? chunks[0]! : Y.mergeUpdates(chunks);
  const content = yDocToMarkdown(entry.ydoc);
  const now = new Date().toISOString();
  const appended = requireDb().appendUpdate(id, delta, content, now);
  if (!appended) return { status: "forbidden" };
  maybeCompact(entry, appended.pendingCount);

  const note: Note = {
    ...existing,
    content,
    version: appended.version,
    updatedAt: now,
  };
  return { status: "ok", note, delta };
}

export type UpdateResult =
  | {
      status: "ok";
      note: Note;
      merged?: boolean;
      yjsDelta?: Uint8Array | null;
    }
  | { status: "not_found" }
  | { status: "conflict"; note: Note };

// Apply a Markdown write from REST or MCP as a minimal CRDT diff against the
// note's live Y.Doc. When `version` is stale and `baseContent` is provided,
// a hunk/sub-line 3-way merge reconciles concurrent edits before diffing into
// Yjs; when `version` is stale without `baseContent`, the write returns a
// conflict so explicit optimistic-concurrency callers never clobber blindly.
export async function updateNote(
  id: string,
  content: string,
  version: number,
  email: string,
  baseContent?: string,
): Promise<UpdateResult> {
  const existing = peekNote(id);
  if (!existing || !canEditContent(existing, email)) {
    return { status: "not_found" };
  }
  if (existing.content === content) {
    return { status: "ok", note: existing, yjsDelta: null };
  }

  let targetContent = content;
  let merged = false;

  if (existing.version !== version || baseContent !== undefined) {
    if (baseContent !== undefined && baseContent !== existing.content) {
      const result = merge3(baseContent, content, existing.content);
      if (result.status === "conflict") {
        return { status: "conflict", note: existing };
      }
      if (result.content === existing.content) {
        return { status: "ok", note: existing, yjsDelta: null };
      }
      targetContent = result.content;
      merged = true;
    } else if (existing.version !== version) {
      return { status: "conflict", note: existing };
    }
  }

  const entry = getOrLoadDoc(id);
  if (!entry) return { status: "not_found" };

  const delta = applyMarkdownDiffToYDoc(entry.ydoc, targetContent);
  const now = new Date().toISOString();
  const database = requireDb();

  if (delta) {
    const finalContent = yDocToMarkdown(entry.ydoc);
    const appended = database.appendUpdate(id, delta, finalContent, now);
    if (!appended) return { status: "not_found" };
    maybeCompact(entry, appended.pendingCount);
    const note: Note = {
      ...existing,
      content: finalContent,
      version: appended.version,
      updatedAt: now,
    };
    return { status: "ok", note, merged, yjsDelta: delta };
  }

  // ProseMirror AST was already equivalent (e.g., trailing newline change),
  // but raw markdown differed — keep version/content consistent without
  // emitting a no-op Yjs update.
  const nextVersion = database.updateContentOnly(id, targetContent, now);
  if (nextVersion === undefined) return { status: "not_found" };
  const note: Note = {
    ...existing,
    content: targetContent,
    version: nextVersion,
    updatedAt: now,
  };
  return { status: "ok", note, merged, yjsDelta: null };
}

export async function setNoteVisibility(
  id: string,
  visibility: Visibility,
  email: string,
): Promise<Note | undefined> {
  const existing = peekNote(id);
  if (!existing || !canManage(existing, email)) return undefined;
  const now = new Date().toISOString();
  const changed = requireDb().updateVisibility(id, visibility, now);
  if (!changed) return undefined;
  return { ...existing, visibility, updatedAt: now };
}

export async function deleteNote(id: string, email: string): Promise<boolean> {
  const existing = peekNote(id);
  if (!existing || !canManage(existing, email)) return false;
  const removed = requireDb().deleteNote(id);
  if (!removed) return false;
  const entry = liveDocs.get(id);
  if (entry) {
    entry.ydoc.destroy();
    liveDocs.delete(id);
  }
  return true;
}
