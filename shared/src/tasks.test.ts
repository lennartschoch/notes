import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  addMonths,
  compareTasks,
  DEFAULT_TASK_LIST,
  formatRecurrence,
  groupTasksForAgenda,
  isClockTime,
  isIsoDate,
  nextOccurrenceDate,
  startOfWeek,
  timeToMinutes,
  minutesToTime,
  weekDates,
  type Task,
} from "./tasks.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? "t1",
    title: overrides.title ?? "Task",
    notes: "",
    status: "open",
    completedAt: null,
    dueDate: null,
    dueTime: null,
    durationMinutes: null,
    recurrence: null,
    priority: "none",
    starred: false,
    list: DEFAULT_TASK_LIST,
    subtasks: [],
    linkedNoteId: null,
    owner: "alice@test",
    visibility: "private",
    version: 0,
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...overrides,
  };
}

test("validates ISO dates and 24h clock times strictly", () => {
  assert.equal(isIsoDate("2026-12-21"), true);
  assert.equal(isIsoDate("2024-02-29"), true);
  assert.equal(isIsoDate("2026-02-29"), false);
  assert.equal(isIsoDate("2026-13-01"), false);
  assert.equal(isIsoDate("21-12-2026"), false);

  assert.equal(isClockTime("00:00"), true);
  assert.equal(isClockTime("09:30"), true);
  assert.equal(isClockTime("23:59"), true);
  assert.equal(isClockTime("24:00"), false);
  assert.equal(isClockTime("9:30"), false);
});

test("date and week arithmetic handles month-ends and Monday starts", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  // 2026-12-21 is a Monday
  assert.equal(startOfWeek("2026-12-21", 1), "2026-12-21");
  assert.equal(startOfWeek("2026-12-27", 1), "2026-12-21");
  assert.deepEqual(weekDates("2026-12-23", 1), [
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
    "2026-12-24",
    "2026-12-25",
    "2026-12-26",
    "2026-12-27",
  ]);
  assert.equal(timeToMinutes("14:45"), 885);
  assert.equal(minutesToTime(885), "14:45");
});

test("recurrence computes daily, weekly with weekdays, monthly, yearly, and until", () => {
  assert.equal(
    nextOccurrenceDate("2026-12-21", { freq: "daily", interval: 2 }),
    "2026-12-23",
  );
  // 2026-12-21 is Mon (1). Repeating Mon (1) & Wed (3) every 2 weeks:
  // Next after Mon is Wed of the same week; next after Wed jumps 2 weeks to Mon.
  assert.equal(
    nextOccurrenceDate("2026-12-21", {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 3],
    }),
    "2026-12-23",
  );
  assert.equal(
    nextOccurrenceDate("2026-12-23", {
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 3],
    }),
    "2027-01-04",
  );
  assert.equal(
    nextOccurrenceDate("2026-01-31", { freq: "monthly", interval: 1 }),
    "2026-02-28",
  );
  assert.equal(
    nextOccurrenceDate("2026-12-21", {
      freq: "daily",
      interval: 5,
      until: "2026-12-24",
    }),
    null,
  );
  assert.equal(
    formatRecurrence({ freq: "weekly", interval: 2, byWeekday: [3, 1] }),
    "Every 2 weeks (Mon, Wed)",
  );
});

test("agenda grouping and task sorting bucket overdue, today, tomorrow, week, later, backlog, and completed", () => {
  const today = "2026-12-21";
  const tasks = [
    makeTask({ id: "done", status: "completed", dueDate: today }),
    makeTask({ id: "backlog", dueDate: null }),
    makeTask({ id: "later", dueDate: "2027-01-10" }),
    makeTask({ id: "week", dueDate: "2026-12-25" }),
    makeTask({ id: "tomorrow", dueDate: "2026-12-22" }),
    makeTask({ id: "today-late", dueDate: today, dueTime: "16:00" }),
    makeTask({ id: "today-early", dueDate: today, dueTime: "09:00" }),
    makeTask({ id: "today-allday", dueDate: today, dueTime: null }),
    makeTask({ id: "overdue", dueDate: "2026-12-19" }),
  ];

  const buckets = groupTasksForAgenda(tasks, today);
  assert.deepEqual(
    buckets.overdue.map((t) => t.id),
    ["overdue"],
  );
  assert.deepEqual(
    buckets.today.map((t) => t.id),
    ["today-allday", "today-early", "today-late"],
  );
  assert.deepEqual(
    buckets.tomorrow.map((t) => t.id),
    ["tomorrow"],
  );
  assert.deepEqual(
    buckets.thisWeek.map((t) => t.id),
    ["week"],
  );
  assert.deepEqual(
    buckets.later.map((t) => t.id),
    ["later"],
  );
  assert.deepEqual(
    buckets.unscheduled.map((t) => t.id),
    ["backlog"],
  );
  assert.deepEqual(
    buckets.completed.map((t) => t.id),
    ["done"],
  );

  // Priority breaks ties when date/time match
  const p = [
    makeTask({ id: "low", dueDate: today, priority: "low" }),
    makeTask({ id: "high", dueDate: today, priority: "high" }),
  ].toSorted(compareTasks);
  assert.deepEqual(
    p.map((t) => t.id),
    ["high", "low"],
  );
});
