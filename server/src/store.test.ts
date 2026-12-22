import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import * as Y from "yjs";
import {
  acquireLiveDoc,
  applyClientYjsUpdate,
  closeStore,
  createNote,
  deleteNote,
  getNote,
  init,
  listNotes,
  releaseLiveDoc,
  setNoteVisibility,
  updateNote,
} from "./store.js";
import { applyMarkdownDiffToYDoc, yDocToMarkdown } from "./yjsBridge.js";

let tempDir: string | null = null;

function freshDir(): string {
  tempDir = mkdtempSync(join(tmpdir(), "notes-store-test-"));
  return tempDir;
}

afterEach(() => {
  closeStore();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

test("migrates legacy notes.json into SQLite once and does not re-import after deletion", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  const jsonPath = join(dir, "notes.json");
  writeFileSync(
    jsonPath,
    JSON.stringify([
      {
        id: "legacy-1",
        content: "# Imported\n\n- buy milk",
        owner: "alice@test",
        visibility: "private",
        version: 3,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    ]),
  );

  await init({ dbPath, legacyJsonPath: jsonPath });
  const loaded = getNote("legacy-1", "alice@test");
  assert.ok(loaded);
  assert.equal(loaded.version, 3);
  assert.equal(loaded.content, "# Imported\n\n- buy milk");

  // Yjs doc was initialized from the migrated Markdown too.
  const ydoc = acquireLiveDoc("legacy-1", "alice@test");
  assert.ok(ydoc);
  assert.equal(yDocToMarkdown(ydoc), "# Imported\n\n- buy milk");
  releaseLiveDoc("legacy-1");

  // Deleting the migrated note and reopening must not re-import from notes.json.
  assert.equal(await deleteNote("legacy-1", "alice@test"), true);
  closeStore();
  await init({ dbPath, legacyJsonPath: jsonPath });
  assert.equal(listNotes("alice@test").length, 0);
});

test("concurrent Yjs updates on the exact same paragraph merge cleanly and persist across restarts", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  await init({ dbPath });

  const created = await createNote("Hello world", "alice@test");
  await setNoteVisibility(created.id, "public", "alice@test");

  const serverDoc = acquireLiveDoc(created.id, "alice@test");
  assert.ok(serverDoc);
  const initialState = Y.encodeStateAsUpdate(serverDoc);
  releaseLiveDoc(created.id);

  // Two clients diverge offline on the exact same paragraph.
  const aliceClient = new Y.Doc();
  const bobClient = new Y.Doc();
  Y.applyUpdate(aliceClient, initialState);
  Y.applyUpdate(bobClient, initialState);

  const aliceDelta = applyMarkdownDiffToYDoc(aliceClient, "Hey! Hello world");
  const bobDelta = applyMarkdownDiffToYDoc(bobClient, "Hello world from Bob");
  assert.ok(aliceDelta);
  assert.ok(bobDelta);

  const r1 = applyClientYjsUpdate(created.id, aliceDelta, "alice@test");
  assert.equal(r1.status, "ok");
  assert.equal(r1.note.content, "Hey! Hello world");

  const r2 = applyClientYjsUpdate(created.id, bobDelta, "bob@test");
  assert.equal(r2.status, "ok");
  assert.equal(r2.note.content, "Hey! Hello world from Bob");

  // Re-applying an already-synced update is a no-op that does not bump version.
  const dup = applyClientYjsUpdate(created.id, bobDelta, "bob@test");
  assert.equal(dup.status, "noop");
  assert.equal(dup.note.version, r2.note.version);

  // Survives full SQLite close & reopen.
  closeStore();
  await init({ dbPath });
  const reloaded = getNote(created.id, "alice@test");
  assert.equal(reloaded?.content, "Hey! Hello world from Bob");
  assert.equal(reloaded?.version, r2.note.version);

  aliceClient.destroy();
  bobClient.destroy();
});

test("visibility revocation immediately rejects late or offline Yjs updates from non-owners", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  await init({ dbPath });

  const created = await createNote("Shared draft", "alice@test");
  await setNoteVisibility(created.id, "public", "alice@test");

  const serverDoc = acquireLiveDoc(created.id, "bob@test");
  assert.ok(serverDoc);
  const bobDoc = new Y.Doc();
  Y.applyUpdate(bobDoc, Y.encodeStateAsUpdate(serverDoc));
  releaseLiveDoc(created.id);

  // Owner makes the note private again while Bob edits offline.
  await setNoteVisibility(created.id, "private", "alice@test");

  const bobOfflineDelta = applyMarkdownDiffToYDoc(
    bobDoc,
    "Shared draft + unauthorized offline edit",
  );
  assert.ok(bobOfflineDelta);

  const rejected = applyClientYjsUpdate(
    created.id,
    bobOfflineDelta,
    "bob@test",
  );
  assert.equal(rejected.status, "forbidden");
  assert.equal(acquireLiveDoc(created.id, "bob@test"), undefined);
  assert.equal(getNote(created.id, "alice@test")?.content, "Shared draft");

  bobDoc.destroy();
});

test("REST/MCP diff update produces a minimal Yjs delta that merges with concurrent browser edits", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  await init({ dbPath });

  const created = await createNote(
    "# Plan\n\nParagraph one\n\nParagraph two",
    "alice@test",
  );
  const live = acquireLiveDoc(created.id, "alice@test");
  assert.ok(live);
  const browserDoc = new Y.Doc();
  Y.applyUpdate(browserDoc, Y.encodeStateAsUpdate(live));
  releaseLiveDoc(created.id);

  // Browser edits paragraph 1 offline while MCP/REST updates paragraph 2.
  const browserDelta = applyMarkdownDiffToYDoc(
    browserDoc,
    "# Plan\n\nParagraph one (browser)\n\nParagraph two",
  );
  assert.ok(browserDelta);

  const restResult = await updateNote(
    created.id,
    "# Plan\n\nParagraph one\n\nParagraph two (agent)",
    created.version,
    "alice@test",
  );
  assert.equal(restResult.status, "ok");
  assert.ok(restResult.yjsDelta);

  // Browser's offline update arrives afterwards and merges without losing either edit.
  const merged = applyClientYjsUpdate(created.id, browserDelta, "alice@test");
  assert.equal(merged.status, "ok");
  assert.equal(
    merged.note.content,
    "# Plan\n\nParagraph one (browser)\n\nParagraph two (agent)",
  );

  // Applying the REST delta onto the browser doc converges to the exact same text.
  Y.applyUpdate(browserDoc, restResult.yjsDelta);
  assert.equal(yDocToMarkdown(browserDoc), merged.note.content);

  browserDoc.destroy();
});

test("REST/MCP update honors optimistic version conflicts and sub-line baseContent merges", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  await init({ dbPath });

  const created = await createNote("Hello world", "alice@test");
  const first = await updateNote(
    created.id,
    "Hello world!",
    created.version,
    "alice@test",
  );
  assert.equal(first.status, "ok");

  // Stale version without baseContent -> 409 conflict.
  const stale = await updateNote(
    created.id,
    "Overwrite everything",
    0,
    "alice@test",
  );
  assert.equal(stale.status, "conflict");

  // Stale version WITH baseContent on disjoint parts of the same line -> merged!
  const merged = await updateNote(
    created.id,
    "Hey! Hello world",
    0,
    "alice@test",
    "Hello world",
  );
  assert.equal(merged.status, "ok");
  assert.equal(merged.merged, true);
  assert.equal(merged.note.content, "Hey! Hello world!");
});

test("compacts incremental updates cleanly across threshold and handles malformed binary frames", async () => {
  const dir = freshDir();
  const dbPath = join(dir, "notes.db");
  await init({ dbPath });

  const created = await createNote("v0", "alice@test");

  // Malformed binary update returns invalid without throwing or mutating.
  const bad = applyClientYjsUpdate(
    created.id,
    new Uint8Array([255, 255, 255, 1, 2, 3]),
    "alice@test",
  );
  assert.equal(bad.status, "invalid");
  assert.equal(getNote(created.id, "alice@test")?.content, "v0");

  // Push >50 incremental updates to trigger compaction, then close & reopen.
  const client = new Y.Doc();
  const live = acquireLiveDoc(created.id, "alice@test");
  assert.ok(live);
  Y.applyUpdate(client, Y.encodeStateAsUpdate(live));
  releaseLiveDoc(created.id);

  for (let i = 1; i <= 55; i += 1) {
    const delta = applyMarkdownDiffToYDoc(client, `v${i}`);
    assert.ok(delta);
    const res = applyClientYjsUpdate(created.id, delta, "alice@test");
    assert.equal(res.status, "ok");
  }

  closeStore();
  await init({ dbPath });
  assert.equal(getNote(created.id, "alice@test")?.content, "v55");
  const reopened = acquireLiveDoc(created.id, "alice@test");
  assert.ok(reopened);
  assert.equal(yDocToMarkdown(reopened), "v55");
  releaseLiveDoc(created.id);
  client.destroy();
});
