import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isClockTime, isIsoDate, localIsoDate, type Task } from "shared";
import {
  completeTask,
  createTask,
  deleteTask,
  updateTask,
} from "../taskChanges.js";
import { getTask, listTasks } from "../taskStore.js";
import { fullTask, taskListLines, taskMetaLine } from "./taskFormat.js";
import type { Actor } from "../types.js";

type ToolOutput = { content: [{ type: "text"; text: string }]; isError?: true };

function ok(text: string): ToolOutput {
  return { content: [{ type: "text", text }] };
}

function fail(text: string): ToolOutput {
  return { content: [{ type: "text", text }], isError: true };
}

const isoDateString = z
  .string()
  .refine(isIsoDate, "Expected YYYY-MM-DD calendar date");

const clockTimeString = z
  .string()
  .refine(isClockTime, "Expected 24-hour HH:mm time");

const recurrenceInput = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(365).default(1),
  byWeekday: z
    .array(z.number().int().min(0).max(6))
    .optional()
    .describe("Weekdays for weekly rules: 0=Sun, 1=Mon, ..., 6=Sat."),
  until: isoDateString
    .nullable()
    .optional()
    .describe("Optional inclusive end date (YYYY-MM-DD)."),
});

const subtaskInput = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  done: z.boolean().optional(),
});

function notVisibleTask(id: string, email: string): ToolOutput {
  return fail(
    `No task with id "${id}" is visible to ${email}. Use list_tasks to see visible tasks.`,
  );
}

function conflictTask(task: Task, sentVersion: number): ToolOutput {
  return fail(
    `Conflict: task "${task.id}" is at version ${task.version}, your edit was based on version ${sentVersion}. Nothing was saved.\n\n${taskMetaLine(task)}`,
  );
}

export function registerTaskTools(server: McpServer, actor: Actor): void {
  const email = actor.email;

  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description:
        "List tasks visible to you (yours plus public tasks), sorted by due date/time and priority. Filter by status, list, date window, overdue, starred, or linkedNoteId.",
      inputSchema: {
        status: z
          .enum(["open", "completed", "all"])
          .optional()
          .describe("Filter by completion status (default open)."),
        list: z
          .string()
          .optional()
          .describe("Only tasks in this list/category (case-insensitive)."),
        visibility: z
          .enum(["private", "public"])
          .optional()
          .describe("Filter by visibility."),
        from: isoDateString
          .optional()
          .describe("Include scheduled tasks on or after YYYY-MM-DD."),
        to: isoDateString
          .optional()
          .describe("Include scheduled tasks on or before YYYY-MM-DD."),
        overdue: z
          .boolean()
          .optional()
          .describe("Only open tasks whose dueDate is before today."),
        starred: z.boolean().optional().describe("Only starred tasks."),
        linkedNoteId: z
          .string()
          .optional()
          .describe("Only tasks linked to this note id."),
        includeUnscheduled: z
          .boolean()
          .optional()
          .describe(
            "When filtering by from/to, also include tasks with no dueDate (default false).",
          ),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({
      status = "open",
      list,
      visibility,
      from,
      to,
      overdue,
      starred,
      linkedNoteId,
      includeUnscheduled = false,
      limit = 50,
      offset = 0,
    }): Promise<ToolOutput> => {
      const today = localIsoDate();
      const targetList = list?.trim().toLowerCase();
      const all = listTasks(email).filter((task) => {
        if (status !== "all" && task.status !== status) return false;
        if (visibility && task.visibility !== visibility) return false;
        if (targetList && task.list.toLowerCase() !== targetList) return false;
        if (starred !== undefined && task.starred !== starred) return false;
        if (linkedNoteId && task.linkedNoteId !== linkedNoteId) return false;
        if (overdue) {
          if (
            task.status !== "open" ||
            !task.dueDate ||
            task.dueDate >= today
          ) {
            return false;
          }
        }
        if (from || to) {
          if (!task.dueDate) return includeUnscheduled;
          if (from && task.dueDate < from) return false;
          if (to && task.dueDate > to) return false;
        }
        return true;
      });

      if (all.length === 0) {
        return ok("No matching tasks found.");
      }
      const page = all.slice(offset, offset + limit);
      if (page.length === 0) {
        return fail(
          `Offset ${offset} is past the end: ${all.length} matching task(s).`,
        );
      }
      return ok(
        `${all.length} task(s) matching (showing ${offset + 1}–${offset + page.length}):\n\n${taskListLines(page)}`,
      );
    },
  );

  server.registerTool(
    "read_task",
    {
      title: "Read task",
      description:
        "Read full details of one task: schedule, recurrence, subtasks, notes, linked note, and version.",
      inputSchema: {
        id: z.string().min(1).describe("Task id from list_tasks or task://…"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ id }): Promise<ToolOutput> => {
      const task = getTask(id, email);
      if (!task) return notVisibleTask(id, email);
      return ok(fullTask(task, email));
    },
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description:
        "Create a calendar task or unscheduled backlog item. Supports dueDate, optional dueTime + durationMinutes for time-blocking, recurrence, priority, starred, list/category, subtasks, linkedNoteId, and visibility.",
      inputSchema: {
        title: z.string().min(1).describe("Short actionable title."),
        notes: z.string().optional().describe("Optional details or context."),
        dueDate: isoDateString
          .nullable()
          .optional()
          .describe("Due calendar date YYYY-MM-DD (omit or null for backlog)."),
        dueTime: clockTimeString
          .nullable()
          .optional()
          .describe("Optional 24h start time HH:mm (requires dueDate)."),
        durationMinutes: z
          .number()
          .int()
          .min(5)
          .max(1440)
          .nullable()
          .optional()
          .describe("Optional time-block duration in minutes (default 30)."),
        recurrence: recurrenceInput.nullable().optional(),
        priority: z.enum(["none", "low", "medium", "high"]).optional(),
        starred: z.boolean().optional(),
        list: z
          .string()
          .optional()
          .describe('List/category name (default "Inbox").'),
        subtasks: z.array(subtaskInput).optional(),
        linkedNoteId: z
          .string()
          .nullable()
          .optional()
          .describe("Optional note id to link to this task."),
        visibility: z.enum(["private", "public"]).optional(),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async (args): Promise<ToolOutput> => {
      const created = await createTask(args, actor);
      return ok(`Created task:\n${fullTask(created, email)}`);
    },
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Update any fields of a task (title, notes, schedule, recurrence, priority, starred, list, subtasks, linkedNoteId, or visibility). Pass version for optimistic concurrency.",
      inputSchema: {
        id: z.string().min(1),
        title: z.string().min(1).optional(),
        notes: z.string().optional(),
        dueDate: isoDateString.nullable().optional(),
        dueTime: clockTimeString.nullable().optional(),
        durationMinutes: z
          .number()
          .int()
          .min(5)
          .max(1440)
          .nullable()
          .optional(),
        recurrence: recurrenceInput.nullable().optional(),
        priority: z.enum(["none", "low", "medium", "high"]).optional(),
        starred: z.boolean().optional(),
        list: z.string().optional(),
        subtasks: z.array(subtaskInput).optional(),
        linkedNoteId: z.string().nullable().optional(),
        visibility: z
          .enum(["private", "public"])
          .optional()
          .describe("Owner only."),
        version: z.number().int().min(0).optional(),
      },
      annotations: { destructiveHint: false },
    },
    async ({ id, version, ...patch }): Promise<ToolOutput> => {
      const result = await updateTask(id, patch, version, actor);
      if (result.status === "not_found") return notVisibleTask(id, email);
      if (result.status === "forbidden") {
        return fail("Only the owner of a task can change its visibility.");
      }
      if (result.status === "conflict") {
        return conflictTask(result.task, version!);
      }
      return ok(`Updated task:\n${fullTask(result.task, email)}`);
    },
  );

  server.registerTool(
    "reschedule_task",
    {
      title: "Reschedule task",
      description:
        "Quickly move a task to a new dueDate, dueTime, and/or durationMinutes, or pass dueDate: null to move it back to unscheduled backlog.",
      inputSchema: {
        id: z.string().min(1),
        dueDate: isoDateString
          .nullable()
          .optional()
          .describe("New YYYY-MM-DD date, or null to unschedule."),
        dueTime: clockTimeString
          .nullable()
          .optional()
          .describe("New HH:mm time, or null to make it all-day."),
        durationMinutes: z
          .number()
          .int()
          .min(5)
          .max(1440)
          .nullable()
          .optional(),
        version: z.number().int().min(0).optional(),
      },
      annotations: { destructiveHint: false },
    },
    async ({
      id,
      dueDate,
      dueTime,
      durationMinutes,
      version,
    }): Promise<ToolOutput> => {
      const result = await updateTask(
        id,
        { dueDate, dueTime, durationMinutes },
        version,
        actor,
      );
      if (result.status === "not_found") return notVisibleTask(id, email);
      if (result.status === "conflict") {
        return conflictTask(result.task, version!);
      }
      if (result.status === "forbidden") {
        return fail("Not permitted to reschedule this task.");
      }
      return ok(`Rescheduled task:\n${taskMetaLine(result.task)}`);
    },
  );

  server.registerTool(
    "complete_task",
    {
      title: "Complete or reopen task",
      description:
        "Mark a task completed (default) or reopen it (`completed: false`). Completing a recurring task automatically creates the next scheduled occurrence.",
      inputSchema: {
        id: z.string().min(1),
        completed: z
          .boolean()
          .optional()
          .describe("true to complete (default), false to reopen."),
        version: z.number().int().min(0).optional(),
      },
      annotations: { destructiveHint: false },
    },
    async ({ id, completed = true, version }): Promise<ToolOutput> => {
      const result = await completeTask(id, completed, version, actor);
      if (result.status === "not_found") return notVisibleTask(id, email);
      if (result.status === "conflict") {
        return conflictTask(result.task, version!);
      }
      const nextNote = result.nextTask
        ? `\nNext recurring occurrence created:\n${taskMetaLine(result.nextTask)}`
        : "";
      return ok(
        `${completed ? "Completed" : "Reopened"} "${result.task.title}":\n${taskMetaLine(result.task)}${nextNote}`,
      );
    },
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete task",
      description: "Permanently delete a task (owner only).",
      inputSchema: {
        id: z.string().min(1),
      },
      annotations: { destructiveHint: true },
    },
    async ({ id }): Promise<ToolOutput> => {
      const existing = getTask(id, email);
      if (!existing) return notVisibleTask(id, email);
      if (!(await deleteTask(id, actor))) {
        return fail(
          `Only the owner (${existing.owner}) can delete task "${id}".`,
        );
      }
      return ok(`Deleted task "${existing.title}" (${id}).`);
    },
  );
}
