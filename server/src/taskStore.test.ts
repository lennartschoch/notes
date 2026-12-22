import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  completeTask,
  createTask,
  deleteTask,
  getTask,
  initTasks,
  listTasks,
  setTaskVisibility,
  updateTask,
} from "./taskStore.js";

test("taskStore CRUD, visibility, optimistic concurrency, and recurring rollovers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "notes-tasks-test-"));
  const file = join(dir, "tasks.json");
  try {
    await initTasks(file);
    assert.deepEqual(listTasks("alice@test"), []);

    const created = await createTask(
      {
        title: "Pay electricity bill",
        dueDate: "2026-12-21",
        dueTime: "09:30",
        durationMinutes: 45,
        recurrence: { freq: "monthly", interval: 1 },
        priority: "high",
        starred: true,
        list: "Home",
        subtasks: [{ title: "Download invoice" }, { title: "Transfer IBAN" }],
      },
      "alice@test",
    );

    // Private by default: Bob cannot see it.
    assert.equal(getTask(created.id, "bob@test"), undefined);
    assert.equal(listTasks("alice@test").length, 1);

    // Owner makes it public -> Bob can edit/complete, but cannot delete or flip visibility.
    const shared = await setTaskVisibility(created.id, "public", "alice@test");
    assert.equal(shared?.visibility, "public");
    assert.equal(getTask(created.id, "bob@test")?.id, created.id);
    assert.equal(await deleteTask(created.id, "bob@test"), false);

    // Stale version conflicts cleanly.
    const stale = await updateTask(
      created.id,
      { title: "Stale edit" },
      0,
      "bob@test",
    );
    assert.equal(stale.status, "conflict");

    // Bob updates with current version -> succeeds.
    const updated = await updateTask(
      created.id,
      { notes: "Check bank receipt" },
      shared!.version,
      "bob@test",
    );
    assert.equal(updated.status, "ok");

    // Completing a recurring task marks this one done and spawns next month's open task.
    const done = await completeTask(
      created.id,
      true,
      undefined,
      "bob@test",
      "2026-12-21",
    );
    assert.equal(done.status, "ok");
    if (done.status === "ok") {
      assert.equal(done.task.status, "completed");
      assert.equal(done.task.recurrence, null);
      assert.ok(done.nextTask);
      assert.equal(done.nextTask.dueDate, "2027-01-21");
      assert.equal(done.nextTask.dueTime, "09:30");
      assert.equal(done.nextTask.status, "open");
      assert.equal(done.nextTask.subtasks.length, 2);
      assert.equal(done.nextTask.subtasks[0]?.done, false);
      assert.equal(done.nextTask.owner, "alice@test");
    }

    // Reopening completed instance does not re-spawn.
    const reopened = await completeTask(
      created.id,
      false,
      undefined,
      "alice@test",
    );
    assert.equal(reopened.status, "ok");
    assert.equal(listTasks("alice@test").length, 2);

    // Owner can delete.
    assert.equal(await deleteTask(created.id, "alice@test"), true);
    assert.equal(listTasks("alice@test").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
