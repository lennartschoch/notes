import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Note, Visibility } from "./types.js";

// Persistent SQLite backing for collaborative notes.
//
// Each note stores both its latest compacted Yjs document state (`yjs_state`)
// and its materialized Markdown (`content`) plus monotonic `version`. Live
// keystrokes append small binary rows to `note_updates` inside an atomic WAL
// transaction, and periodically compact back into `notes.yjs_state` so reads
// stay fast and disk usage stays bounded without ever rewriting the whole
// database on a keystroke.

export interface StoredNoteRow extends Note {
  yjsState: Uint8Array;
}

export interface LoadedNoteState {
  note: Note;
  yjsState: Uint8Array;
  updates: Uint8Array[];
}

export interface AppendUpdateResult {
  version: number;
  pendingCount: number;
}

export interface NotesDb {
  readonly path: string;
  listNotes(): Note[];
  getNote(id: string): Note | undefined;
  getNoteState(id: string): LoadedNoteState | undefined;
  insertNote(row: StoredNoteRow): void;
  appendUpdate(
    id: string,
    update: Uint8Array,
    content: string,
    updatedAt: string,
  ): AppendUpdateResult | undefined;
  updateContentOnly(
    id: string,
    content: string,
    updatedAt: string,
  ): number | undefined;
  compactNote(id: string, yjsState: Uint8Array, upToSeq?: number): void;
  updateVisibility(
    id: string,
    visibility: Visibility,
    updatedAt: string,
  ): boolean;
  deleteNote(id: string): boolean;
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  transaction<T>(fn: () => T): T;
  close(): void;
}

interface RawNoteRow {
  id: string;
  owner: string;
  visibility: string;
  content: string;
  version: number;
  created_at: string;
  updated_at: string;
}

interface RawNoteStateRow extends RawNoteRow {
  yjs_state: Uint8Array;
}

function toNote(row: RawNoteRow): Note {
  return {
    id: row.id,
    owner: row.owner,
    visibility: row.visibility === "public" ? "public" : "private",
    content: row.content,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    // Copy out of any shared SQLite buffer view so callers can keep the bytes.
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(0);
}

export function openNotesDb(dbPath: string): NotesDb {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL DEFAULT 'private',
      content TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 0,
      yjs_state BLOB NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS note_updates (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      update_blob BLOB NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_note_updates_note_id
      ON note_updates(note_id, seq);
  `);

  const stmtList = db.prepare(
    "SELECT id, owner, visibility, content, version, created_at, updated_at FROM notes ORDER BY updated_at DESC",
  );
  const stmtGet = db.prepare(
    "SELECT id, owner, visibility, content, version, created_at, updated_at FROM notes WHERE id = ?",
  );
  const stmtGetState = db.prepare(
    "SELECT id, owner, visibility, content, version, yjs_state, created_at, updated_at FROM notes WHERE id = ?",
  );
  const stmtGetUpdates = db.prepare(
    "SELECT update_blob FROM note_updates WHERE note_id = ? ORDER BY seq ASC",
  );
  const stmtInsertNote = db.prepare(
    `INSERT INTO notes (id, owner, visibility, content, version, yjs_state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtInsertUpdate = db.prepare(
    "INSERT INTO note_updates (note_id, update_blob, created_at) VALUES (?, ?, ?)",
  );
  const stmtBumpNote = db.prepare(
    "UPDATE notes SET content = ?, version = version + 1, updated_at = ? WHERE id = ?",
  );
  const stmtGetVersion = db.prepare("SELECT version FROM notes WHERE id = ?");
  const stmtCountUpdates = db.prepare(
    "SELECT COUNT(*) AS cnt FROM note_updates WHERE note_id = ?",
  );
  const stmtCompactState = db.prepare(
    "UPDATE notes SET yjs_state = ? WHERE id = ?",
  );
  const stmtDeleteAllUpdates = db.prepare(
    "DELETE FROM note_updates WHERE note_id = ?",
  );
  const stmtDeleteUpdatesUpTo = db.prepare(
    "DELETE FROM note_updates WHERE note_id = ? AND seq <= ?",
  );
  const stmtVisibility = db.prepare(
    "UPDATE notes SET visibility = ?, updated_at = ? WHERE id = ?",
  );
  const stmtDeleteNote = db.prepare("DELETE FROM notes WHERE id = ?");
  const stmtGetMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const stmtSetMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  let inTx = false;

  function transaction<T>(fn: () => T): T {
    if (inTx) return fn();
    inTx = true;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure if SQLite already aborted the transaction.
      }
      throw err;
    } finally {
      inTx = false;
    }
  }

  return {
    path: dbPath,

    listNotes(): Note[] {
      const rows = stmtList.all() as unknown as RawNoteRow[];
      return rows.map(toNote);
    },

    getNote(id: string): Note | undefined {
      const row = stmtGet.get(id) as unknown as RawNoteRow | undefined;
      return row ? toNote(row) : undefined;
    },

    getNoteState(id: string): LoadedNoteState | undefined {
      return transaction(() => {
        const row = stmtGetState.get(id) as unknown as
          | RawNoteStateRow
          | undefined;
        if (!row) return undefined;
        const updateRows = stmtGetUpdates.all(id) as unknown as Array<{
          update_blob: Uint8Array;
        }>;
        return {
          note: toNote(row),
          yjsState: toBytes(row.yjs_state),
          updates: updateRows.map((entry) => toBytes(entry.update_blob)),
        };
      });
    },

    insertNote(row: StoredNoteRow): void {
      stmtInsertNote.run(
        row.id,
        row.owner,
        row.visibility,
        row.content,
        row.version,
        row.yjsState,
        row.createdAt,
        row.updatedAt,
      );
    },

    appendUpdate(
      id: string,
      update: Uint8Array,
      content: string,
      updatedAt: string,
    ): AppendUpdateResult | undefined {
      return transaction(() => {
        const bumped = stmtBumpNote.run(content, updatedAt, id);
        if (bumped.changes === 0) return undefined;
        stmtInsertUpdate.run(id, update, updatedAt);
        const ver = stmtGetVersion.get(id) as unknown as
          | { version: number }
          | undefined;
        const cnt = stmtCountUpdates.get(id) as unknown as
          | { cnt: number }
          | undefined;
        return {
          version: ver?.version ?? 0,
          pendingCount: cnt?.cnt ?? 0,
        };
      });
    },

    updateContentOnly(
      id: string,
      content: string,
      updatedAt: string,
    ): number | undefined {
      return transaction(() => {
        const bumped = stmtBumpNote.run(content, updatedAt, id);
        if (bumped.changes === 0) return undefined;
        const ver = stmtGetVersion.get(id) as unknown as
          | { version: number }
          | undefined;
        return ver?.version ?? 0;
      });
    },

    compactNote(id: string, yjsState: Uint8Array, upToSeq?: number): void {
      transaction(() => {
        stmtCompactState.run(yjsState, id);
        if (upToSeq !== undefined) {
          stmtDeleteUpdatesUpTo.run(id, upToSeq);
        } else {
          stmtDeleteAllUpdates.run(id);
        }
      });
    },

    updateVisibility(
      id: string,
      visibility: Visibility,
      updatedAt: string,
    ): boolean {
      const result = stmtVisibility.run(visibility, updatedAt, id);
      return result.changes > 0;
    },

    deleteNote(id: string): boolean {
      const result = stmtDeleteNote.run(id);
      return result.changes > 0;
    },

    getMeta(key: string): string | undefined {
      const row = stmtGetMeta.get(key) as unknown as
        | { value: string }
        | undefined;
      return row?.value;
    },

    setMeta(key: string, value: string): void {
      stmtSetMeta.run(key, value);
    },

    transaction,

    close(): void {
      db.close();
    },
  };
}
