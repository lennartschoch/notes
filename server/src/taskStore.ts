import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  compareTasks,
  DEFAULT_TASK_LIST,
  isClockTime,
  isIsoDate,
  localIsoDate,
  nextOccurrenceDate,
  type Subtask,
  type Task,
  type TaskPriority,
  type TaskRecurrence,
} from "shared";
import {
  createWriter,
  readJsonFile,
  writeJsonAtomically,
} from "./fileStore.js";
import type { Visibility } from "./types.js";

// Persistent store for tasks, living beside notes.json (`tasks.json` in the
// same data directory, or overridden via TASKS_DATA_FILE). Shares the same
// atomic write + lenient Zod load + private/public visibility rules as notes.

const currentDir = dirname(fileURLToPath(import.meta.url));

function resolveDataFile(): string {
  if (process.env.TASKS_DATA_FILE) return process.env.TASKS_DATA_FILE;
  if (process.env.NOTES_DATA_FILE) {
    return join(dirname(process.env.NOTES_DATA_FILE), "tasks.json");
  }
  return join(currentDir, "..", "data", "tasks.json");
}

const DATA_FILE = resolveDataFile();

const timestamp = () => new Date().toISOString();

const recurrenceSchema = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(365).catch(1),
  byWeekday: z.array(z.number().int().min(0).max(6)).optional(),
  until: z.string().refine(isIsoDate).nullable().optional().catch(null),
});

const subtaskSchema = z.object({
  id: z
    .string()
    .min(1)
    .catch(() => randomUUID()),
  title: z.string().catch(""),
  done: z.boolean().catch(false),
});

const taskRecord = z.object({
  id: z.string().catch(() => randomUUID()),
  title: z.string().catch("Untitled task"),
  notes: z.string().catch(""),
  status: z.enum(["open", "completed"]).catch("open"),
  completedAt: z.string().nullable().catch(null),
  dueDate: z.string().refine(isIsoDate).nullable().catch(null),
  dueTime: z.string().refine(isClockTime).nullable().catch(null),
  durationMinutes: z.number().int().min(5).max(1440).nullable().catch(null),
  recurrence: recurrenceSchema.nullable().catch(null),
  priority: z.enum(["none", "low", "medium", "high"]).catch("none"),
  starred: z.boolean().catch(false),
  list: z.string().catch(DEFAULT_TASK_LIST),
  subtasks: z.array(subtaskSchema).catch([]),
  linkedNoteId: z.string().nullable().catch(null),
  owner: z.string().catch(""),
  visibility: z.enum(["private", "public"]).catch("private"),
  version: z.number().int().catch(0),
  createdAt: z.string().catch(timestamp),
  updatedAt: z.string().catch(timestamp),
});

let tasks: Task[] = [];
let loaded = false;
let dataFile = DATA_FILE;
const enqueueWrite = createWriter();

function persist(): Promise<void> {
  const target = dataFile;
  return enqueueWrite(() => writeJsonAtomically(target, tasks));
}

export function canViewTask(task: Task, email: string): boolean {
  return (
    task.visibility === "public" || task.owner === "" || task.owner === email
  );
}

function canEditTask(task: Task, email: string): boolean {
  return canViewTask(task, email);
}

function canManageTask(task: Task, email: string): boolean {
  return task.owner === "" || task.owner === email;
}

function normalizeList(value: string | undefined): string {
  const trimmed = (value ?? "").trim().slice(0, 48);
  return trimmed.length > 0 ? trimmed : DEFAULT_TASK_LIST;
}

function normalizeSubtasks(
  input: Array<{ id?: string; title: string; done?: boolean }>,
): Subtask[] {
  return input
    .map((item) => ({
      id: item.id && item.id.trim().length > 0 ? item.id.trim() : randomUUID(),
      title: item.title.trim().slice(0, 200),
      done: Boolean(item.done),
    }))
    .filter((item) => item.title.length > 0);
}

function normalizeRecurrence(
  input: TaskRecurrence | null | undefined,
): TaskRecurrence | null {
  if (!input) return null;
  const interval = Math.max(1, Math.min(365, Math.trunc(input.interval || 1)));
  const byWeekday =
    input.freq === "weekly" && input.byWeekday?.length
      ? [
          ...new Set(
            input.byWeekday.filter(
              (d) => Number.isInteger(d) && d >= 0 && d <= 6,
            ),
          ),
        ].toSorted((a, b) => a - b)
      : undefined;
  const until = input.until && isIsoDate(input.until) ? input.until : null;
  return {
    freq: input.freq,
    interval,
    ...(byWeekday && byWeekday.length > 0 ? { byWeekday } : {}),
    ...(until ? { until } : {}),
  };
}

export async function initTasks(overrideFile?: string): Promise<void> {
  if (overrideFile) {
    dataFile = overrideFile;
    loaded = false;
  }
  if (loaded) return;
  try {
    const parsed = await readJsonFile(dataFile);
    tasks = Array.isArray(parsed)
      ? parsed.map((entry: unknown) => {
          const parsedTask = taskRecord.parse(entry ?? {});
          // A timed task needs a date; drop orphan times rather than crashing.
          const dueTime = parsedTask.dueDate ? parsedTask.dueTime : null;
          const durationMinutes = dueTime ? parsedTask.durationMinutes : null;
          return {
            ...parsedTask,
            list: normalizeList(parsedTask.list),
            dueTime,
            durationMinutes,
            recurrence: normalizeRecurrence(parsedTask.recurrence),
          };
        })
      : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("Failed to read tasks file, starting empty:", err);
    }
    tasks = [];
  }
  loaded = true;
}

export function listTasks(email: string): Task[] {
  return tasks
    .filter((task) => canViewTask(task, email))
    .toSorted(compareTasks);
}

export function getTask(id: string, email: string): Task | undefined {
  const task = tasks.find((entry) => entry.id === id);
  return task && canViewTask(task, email) ? task : undefined;
}

export function peekTask(id: string): Task | undefined {
  return tasks.find((entry) => entry.id === id);
}

export interface CreateTaskInput {
  title: string;
  notes?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  durationMinutes?: number | null;
  recurrence?: TaskRecurrence | null;
  priority?: TaskPriority;
  starred?: boolean;
  list?: string;
  subtasks?: Array<{ id?: string; title: string; done?: boolean }>;
  linkedNoteId?: string | null;
  visibility?: Visibility;
}

export async function createTask(
  input: CreateTaskInput,
  owner: string,
): Promise<Task> {
  const now = timestamp();
  const dueDate =
    input.dueDate && isIsoDate(input.dueDate) ? input.dueDate : null;
  const dueTime =
    dueDate && input.dueTime && isClockTime(input.dueTime)
      ? input.dueTime
      : null;
  const durationMinutes =
    dueTime && typeof input.durationMinutes === "number"
      ? Math.max(5, Math.min(1440, Math.trunc(input.durationMinutes)))
      : null;

  const task: Task = {
    id: randomUUID(),
    title: input.title.trim().slice(0, 240) || "Untitled task",
    notes: (input.notes ?? "").slice(0, 20_000),
    status: "open",
    completedAt: null,
    dueDate,
    dueTime,
    durationMinutes,
    recurrence: normalizeRecurrence(input.recurrence),
    priority: input.priority ?? "none",
    starred: Boolean(input.starred),
    list: normalizeList(input.list),
    subtasks: normalizeSubtasks(input.subtasks ?? []),
    linkedNoteId:
      input.linkedNoteId && input.linkedNoteId.trim().length > 0
        ? input.linkedNoteId.trim()
        : null,
    owner,
    visibility: input.visibility === "public" ? "public" : "private",
    version: 0,
    createdAt: now,
    updatedAt: now,
  };
  tasks.push(task);
  await persist();
  return task;
}

export interface UpdateTaskPatch {
  title?: string;
  notes?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  durationMinutes?: number | null;
  recurrence?: TaskRecurrence | null;
  priority?: TaskPriority;
  starred?: boolean;
  list?: string;
  subtasks?: Array<{ id?: string; title: string; done?: boolean }>;
  linkedNoteId?: string | null;
  visibility?: Visibility;
}

export type TaskUpdateResult =
  | { status: "ok"; task: Task }
  | { status: "conflict"; task: Task }
  | { status: "not_found" }
  | { status: "forbidden" };

export async function updateTask(
  id: string,
  patch: UpdateTaskPatch,
  expectedVersion: number | undefined,
  email: string,
): Promise<TaskUpdateResult> {
  const task = tasks.find((entry) => entry.id === id);
  if (!task || !canEditTask(task, email)) return { status: "not_found" };
  if (
    patch.visibility !== undefined &&
    patch.visibility !== task.visibility &&
    !canManageTask(task, email)
  ) {
    return { status: "forbidden" };
  }
  if (expectedVersion !== undefined && task.version !== expectedVersion) {
    return { status: "conflict", task };
  }

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim().slice(0, 240);
    if (trimmed.length > 0) task.title = trimmed;
  }
  if (patch.notes !== undefined) task.notes = patch.notes.slice(0, 20_000);
  if (patch.dueDate !== undefined) {
    task.dueDate =
      patch.dueDate && isIsoDate(patch.dueDate) ? patch.dueDate : null;
    if (!task.dueDate) {
      task.dueTime = null;
      task.durationMinutes = null;
    }
  }
  if (patch.dueTime !== undefined) {
    task.dueTime =
      task.dueDate && patch.dueTime && isClockTime(patch.dueTime)
        ? patch.dueTime
        : null;
    if (!task.dueTime) task.durationMinutes = null;
  }
  if (patch.durationMinutes !== undefined) {
    task.durationMinutes =
      task.dueTime && typeof patch.durationMinutes === "number"
        ? Math.max(5, Math.min(1440, Math.trunc(patch.durationMinutes)))
        : null;
  }
  if (patch.recurrence !== undefined) {
    task.recurrence = normalizeRecurrence(patch.recurrence);
  }
  if (patch.priority !== undefined) task.priority = patch.priority;
  if (patch.starred !== undefined) task.starred = Boolean(patch.starred);
  if (patch.list !== undefined) task.list = normalizeList(patch.list);
  if (patch.subtasks !== undefined) {
    task.subtasks = normalizeSubtasks(patch.subtasks);
  }
  if (patch.linkedNoteId !== undefined) {
    task.linkedNoteId =
      patch.linkedNoteId && patch.linkedNoteId.trim().length > 0
        ? patch.linkedNoteId.trim()
        : null;
  }
  if (patch.visibility !== undefined) {
    task.visibility = patch.visibility;
  }

  task.version += 1;
  task.updatedAt = timestamp();
  await persist();
  return { status: "ok", task };
}

export type TaskCompleteResult =
  | { status: "ok"; task: Task; nextTask?: Task }
  | { status: "conflict"; task: Task }
  | { status: "not_found" };

export async function completeTask(
  id: string,
  completed: boolean,
  expectedVersion: number | undefined,
  email: string,
  todayIso?: string,
): Promise<TaskCompleteResult> {
  const task = tasks.find((entry) => entry.id === id);
  if (!task || !canEditTask(task, email)) return { status: "not_found" };
  if (expectedVersion !== undefined && task.version !== expectedVersion) {
    return { status: "conflict", task };
  }

  const now = timestamp();
  let nextTask: Task | undefined;

  if (completed && task.status !== "completed") {
    const recurrence = task.recurrence;
    task.status = "completed";
    task.completedAt = now;
    // Move the recurrence rule onto the newly spawned occurrence so reopening
    // a completed occurrence later doesn't spawn duplicates.
    task.recurrence = null;
    task.version += 1;
    task.updatedAt = now;

    if (recurrence) {
      const base =
        task.dueDate ??
        (todayIso && isIsoDate(todayIso) ? todayIso : localIsoDate());
      const nextDate = nextOccurrenceDate(base, recurrence);
      if (nextDate) {
        nextTask = {
          id: randomUUID(),
          title: task.title,
          notes: task.notes,
          status: "open",
          completedAt: null,
          dueDate: nextDate,
          dueTime: task.dueTime,
          durationMinutes: task.durationMinutes,
          recurrence,
          priority: task.priority,
          starred: task.starred,
          list: task.list,
          subtasks: task.subtasks.map((sub) => ({
            id: randomUUID(),
            title: sub.title,
            done: false,
          })),
          linkedNoteId: task.linkedNoteId,
          owner: task.owner,
          visibility: task.visibility,
          version: 0,
          createdAt: now,
          updatedAt: now,
        };
        tasks.push(nextTask);
      }
    }
    await persist();
    return { status: "ok", task, nextTask };
  }

  if (!completed && task.status === "completed") {
    task.status = "open";
    task.completedAt = null;
    task.version += 1;
    task.updatedAt = now;
    await persist();
    return { status: "ok", task };
  }

  return { status: "ok", task };
}

export async function setTaskVisibility(
  id: string,
  visibility: Visibility,
  email: string,
): Promise<Task | undefined> {
  const task = tasks.find((entry) => entry.id === id);
  if (!task || !canManageTask(task, email)) return undefined;
  task.visibility = visibility;
  task.version += 1;
  task.updatedAt = timestamp();
  await persist();
  return task;
}

export async function deleteTask(id: string, email: string): Promise<boolean> {
  const index = tasks.findIndex((entry) => entry.id === id);
  if (index === -1 || !canManageTask(tasks[index]!, email)) return false;
  tasks.splice(index, 1);
  await persist();
  return true;
}
