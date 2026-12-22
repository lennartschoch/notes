import { formatRecurrence, noteTitle, type Task } from "shared";
import { getNote } from "../store.js";
import { stamp } from "./format.js";

export function taskScheduleLabel(task: Task): string {
  if (!task.dueDate) return "unscheduled";
  if (!task.dueTime) return `${task.dueDate} (all-day)`;
  const dur = task.durationMinutes ? ` (${task.durationMinutes}m)` : "";
  return `${task.dueDate} ${task.dueTime}${dur}`;
}

export function taskMetaLine(task: Task): string {
  const parts = [
    `id: ${task.id}`,
    `status: ${task.status}`,
    `schedule: ${taskScheduleLabel(task)}`,
    `list: ${task.list}`,
    `visibility: ${task.visibility}`,
    `v${task.version}`,
  ];
  if (task.priority !== "none") parts.push(`priority: ${task.priority}`);
  if (task.starred) parts.push("starred");
  if (task.recurrence)
    parts.push(`repeats: ${formatRecurrence(task.recurrence)}`);
  if (task.owner) parts.push(`owner: ${task.owner}`);
  parts.push(`updated: ${stamp(task.updatedAt)}`);
  return parts.join(" | ");
}

export function taskListLines(tasks: Task[]): string {
  return tasks
    .map((task) => {
      const box = task.status === "completed" ? "[x]" : "[ ]";
      const star = task.starred ? " ★" : "";
      const prio = task.priority !== "none" ? ` !${task.priority}` : "";
      const recur = task.recurrence
        ? ` ↻ ${formatRecurrence(task.recurrence)}`
        : "";
      const subs =
        task.subtasks.length > 0
          ? ` (${task.subtasks.filter((s) => s.done).length}/${task.subtasks.length} subtasks)`
          : "";
      return `- ${box} ${task.title}${star}${prio}${subs} — ${taskScheduleLabel(task)} · ${task.list}${recur} | ${task.visibility} | v${task.version} | id: ${task.id}`;
    })
    .join("\n");
}

export function fullTask(task: Task, viewerEmail: string): string {
  const lines: string[] = [
    `${task.status === "completed" ? "[x]" : "[ ]"} ${task.title}`,
    taskMetaLine(task),
  ];
  if (task.completedAt) {
    lines.push(`completed: ${stamp(task.completedAt)}`);
  }
  if (task.linkedNoteId) {
    const linked = getNote(task.linkedNoteId, viewerEmail);
    lines.push(
      linked
        ? `linked note: "${noteTitle(linked.content)}" (id: ${linked.id})`
        : `linked note: id ${task.linkedNoteId}`,
    );
  }
  if (task.notes.trim().length > 0) {
    lines.push("", "Notes:", task.notes);
  }
  if (task.subtasks.length > 0) {
    lines.push("", "Subtasks:");
    task.subtasks.forEach((sub, idx) => {
      lines.push(
        `  ${idx + 1}. [${sub.done ? "x" : " "}] ${sub.title} (id: ${sub.id})`,
      );
    });
  }
  return lines.join("\n");
}
