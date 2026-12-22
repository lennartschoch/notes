import {
  CheckCircle2,
  Circle,
  ExternalLink,
  Globe,
  Lock,
  Plus,
  Repeat,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  addDays,
  DEFAULT_TASK_LIST,
  noteTitle,
  startOfWeek,
  type Subtask,
  type Task,
  type TaskPriority,
  type TaskRecurrence,
  type TaskRecurrenceFreq,
} from "shared";
import type { Note, TaskInput, TaskPatch, Visibility } from "../../api";
import Dialog from "../Dialog";

export interface TaskDraftDefaults {
  dueDate?: string | null;
  dueTime?: string | null;
  durationMinutes?: number | null;
  list?: string;
  linkedNoteId?: string | null;
}

interface TaskEditorModalProps {
  /** Existing task to edit, or null when creating a new task. */
  task: Task | null;
  defaults?: TaskDraftDefaults;
  today: string;
  availableLists: string[];
  notes: Note[];
  currentUserEmail: string | null;
  onSaveCreate: (input: TaskInput) => Promise<void>;
  onSaveEdit: (id: string, patch: TaskPatch) => Promise<void>;
  onToggleComplete?: (task: Task) => Promise<void>;
  onDelete?: (task: Task) => Promise<void>;
  onOpenNote?: (noteId: string) => void;
  onClose: () => void;
}

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120];
const WEEKDAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: "M" },
  { value: 2, label: "T" },
  { value: 3, label: "W" },
  { value: 4, label: "T" },
  { value: 5, label: "F" },
  { value: 6, label: "S" },
  { value: 0, label: "S" },
];

export default function TaskEditorModal({
  task,
  defaults,
  today,
  availableLists,
  notes,
  currentUserEmail,
  onSaveCreate,
  onSaveEdit,
  onToggleComplete,
  onDelete,
  onOpenNote,
  onClose,
}: TaskEditorModalProps) {
  const isEdit = task !== null;
  const canManage =
    !task || task.owner === "" || task.owner === currentUserEmail;

  const [title, setTitle] = useState(task?.title ?? "");
  const [notesText, setNotesText] = useState(task?.notes ?? "");
  const [dueDate, setDueDate] = useState<string>(
    task ? (task.dueDate ?? "") : (defaults?.dueDate ?? ""),
  );
  const [dueTime, setDueTime] = useState<string>(
    task ? (task.dueTime ?? "") : (defaults?.dueTime ?? ""),
  );
  const [durationMinutes, setDurationMinutes] = useState<number>(
    task?.durationMinutes ?? defaults?.durationMinutes ?? 30,
  );
  const [freq, setFreq] = useState<"" | TaskRecurrenceFreq>(
    task?.recurrence?.freq ?? "",
  );
  const [interval, setInterval] = useState<number>(
    task?.recurrence?.interval ?? 1,
  );
  const [byWeekday, setByWeekday] = useState<number[]>(
    task?.recurrence?.byWeekday ?? [],
  );
  const [until, setUntil] = useState<string>(task?.recurrence?.until ?? "");
  const [priority, setPriority] = useState<TaskPriority>(
    task?.priority ?? "none",
  );
  const [starred, setStarred] = useState<boolean>(task?.starred ?? false);
  const [list, setList] = useState<string>(
    task?.list ?? defaults?.list ?? DEFAULT_TASK_LIST,
  );
  const [customListMode, setCustomListMode] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>(
    task?.visibility ?? "private",
  );
  const [linkedNoteId, setLinkedNoteId] = useState<string>(
    task?.linkedNoteId ?? defaults?.linkedNoteId ?? "",
  );
  const [subtasks, setSubtasks] = useState<Subtask[]>(task?.subtasks ?? []);
  const [newSubtask, setNewSubtask] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listChoices = Array.from(
    new Set([DEFAULT_TASK_LIST, ...availableLists, list].filter(Boolean)),
  );

  function addSubtaskItem() {
    const trimmed = newSubtask.trim();
    if (!trimmed) return;
    setSubtasks((prev) => [
      ...prev,
      { id: crypto.randomUUID(), title: trimmed, done: false },
    ]);
    setNewSubtask("");
  }

  function toggleWeekday(day: number) {
    setByWeekday((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  }

  function buildRecurrence(): TaskRecurrence | null {
    if (!freq) return null;
    return {
      freq,
      interval: Math.max(1, interval || 1),
      ...(freq === "weekly" && byWeekday.length > 0 ? { byWeekday } : {}),
      ...(until ? { until } : {}),
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Please enter a task title.");
      return;
    }
    setBusy(true);
    setError(null);
    const payload: TaskInput = {
      title: cleanTitle,
      notes: notesText,
      dueDate: dueDate || null,
      dueTime: dueDate && dueTime ? dueTime : null,
      durationMinutes: dueDate && dueTime ? durationMinutes : null,
      recurrence: buildRecurrence(),
      priority,
      starred,
      list: list.trim() || DEFAULT_TASK_LIST,
      subtasks,
      linkedNoteId: linkedNoteId || null,
      ...(canManage ? { visibility } : {}),
    };
    try {
      if (isEdit) {
        await onSaveEdit(task.id, { ...payload, version: task.version });
      } else {
        await onSaveCreate(payload);
      }
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save task.");
    } finally {
      setBusy(false);
    }
  }

  const nextMonday = addDays(startOfWeek(today, 1), 7);

  return (
    <Dialog
      label={isEdit ? "Edit task" : "New task"}
      title={isEdit ? "Edit task" : "New task"}
      onClose={onClose}
      maxWidthClass="max-w-xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isEdit && onToggleComplete && (
              <button
                type="button"
                disabled={busy}
                className="flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-[0.8125rem] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onToggleComplete(task);
                    onClose();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {task.status === "completed" ? (
                  <>
                    <Circle size={15} /> Reopen
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={15} /> Complete
                  </>
                )}
              </button>
            )}
            {isEdit && canManage && onDelete && (
              <button
                type="button"
                disabled={busy}
                aria-label="Delete task"
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-600 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                onClick={async () => {
                  if (!window.confirm(`Delete "${task.title}"?`)) return;
                  setBusy(true);
                  try {
                    await onDelete(task);
                    onClose();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="h-10 rounded-lg border border-slate-200 px-3.5 text-[0.875rem] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="task-editor-form"
              disabled={busy || title.trim().length === 0}
              className="h-10 rounded-lg bg-slate-900 px-4 text-[0.875rem] font-medium text-white hover:bg-slate-700 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
            >
              {busy ? "Saving…" : isEdit ? "Save changes" : "Create task"}
            </button>
          </div>
        </div>
      }
    >
      <form
        id="task-editor-form"
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-4"
      >
        {/* Title + Star */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={title}
            autoFocus={!isEdit}
            placeholder="Task title"
            aria-label="Task title"
            required
            onChange={(event) => setTitle(event.target.value)}
            className="h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-[0.9375rem] font-medium outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:focus:border-slate-500"
          />
          <button
            type="button"
            aria-label={starred ? "Remove star" : "Star task"}
            aria-pressed={starred}
            onClick={() => setStarred((prev) => !prev)}
            className={`flex h-11 w-11 flex-none items-center justify-center rounded-lg border transition-colors ${
              starred
                ? "border-amber-300 bg-amber-50 text-amber-500 dark:border-amber-700 dark:bg-amber-950/50"
                : "border-slate-200 text-slate-400 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            }`}
          >
            <Star size={18} fill={starred ? "currentColor" : "none"} />
          </button>
        </div>

        {/* Schedule: Date + Quick presets + Time + Duration */}
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
              Schedule
            </span>
            {[
              { label: "Today", value: today },
              { label: "Tomorrow", value: addDays(today, 1) },
              { label: "Next Mon", value: nextMonday },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => setDueDate(chip.value)}
                className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                  dueDate === chip.value
                    ? "bg-slate-900 text-white dark:bg-sky-400 dark:text-slate-950"
                    : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800"
                }`}
              >
                {chip.label}
              </button>
            ))}
            {dueDate && (
              <button
                type="button"
                onClick={() => {
                  setDueDate("");
                  setDueTime("");
                }}
                className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-700"
              >
                Unschedule
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block text-xs text-slate-600 dark:text-slate-400">
              Date
              <input
                type="date"
                aria-label="Due date"
                value={dueDate}
                onChange={(event) => {
                  const val = event.target.value;
                  setDueDate(val);
                  if (!val) setDueTime("");
                }}
                className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="block text-xs text-slate-600 dark:text-slate-400">
              Time (leave blank for all-day)
              <input
                type="time"
                aria-label="Due time"
                disabled={!dueDate}
                value={dueTime}
                onChange={(event) => setDueTime(event.target.value)}
                className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-slate-400 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
          </div>

          {dueDate && dueTime && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-slate-500 dark:text-slate-400">
                Duration:
              </span>
              {DURATION_OPTIONS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setDurationMinutes(mins)}
                  className={`rounded-md px-2 py-1 text-xs font-medium ${
                    durationMinutes === mins
                      ? "bg-slate-900 text-white dark:bg-sky-400 dark:text-slate-950"
                      : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                </button>
              ))}
            </div>
          )}

          {/* Recurrence */}
          <div className="mt-3 border-t border-slate-200/80 pt-3 dark:border-slate-700/70">
            <div className="flex flex-wrap items-center gap-2">
              <Repeat size={14} className="text-slate-500" />
              <select
                aria-label="Recurrence"
                value={freq}
                onChange={(event) =>
                  setFreq(event.target.value as "" | TaskRecurrenceFreq)
                }
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="">Does not repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>

              {freq && (
                <>
                  <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                    Every
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={interval}
                      onChange={(event) =>
                        setInterval(
                          Math.max(1, Number(event.target.value) || 1),
                        )
                      }
                      className="h-9 w-16 rounded-lg border border-slate-200 bg-white px-2 text-center text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                    Until
                    <input
                      type="date"
                      value={until}
                      onChange={(event) => setUntil(event.target.value)}
                      className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                </>
              )}
            </div>

            {freq === "weekly" && (
              <div className="mt-2 flex items-center gap-1">
                {WEEKDAYS.map((wd) => {
                  const active = byWeekday.includes(wd.value);
                  return (
                    <button
                      key={wd.value}
                      type="button"
                      onClick={() => toggleWeekday(wd.value)}
                      className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ${
                        active
                          ? "bg-slate-900 text-white dark:bg-sky-400 dark:text-slate-950"
                          : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                      }`}
                    >
                      {wd.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* List, Priority, Visibility */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="task-list-control"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              List
            </label>
            {customListMode ? (
              <div className="mt-1 flex items-center gap-1">
                <input
                  id="task-list-control"
                  type="text"
                  value={list}
                  placeholder="New list name"
                  autoFocus
                  onChange={(event) => setList(event.target.value)}
                  className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none dark:border-slate-700 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={() => setCustomListMode(false)}
                  className="flex h-10 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Choose existing list"
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <select
                id="task-list-control"
                aria-label="Task list"
                value={list}
                onChange={(event) => {
                  if (event.target.value === "__new__") {
                    setCustomListMode(true);
                    setList("");
                  } else {
                    setList(event.target.value);
                  }
                }}
                className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none dark:border-slate-700 dark:bg-slate-800"
              >
                {listChoices.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
                <option value="__new__">+ New list…</option>
              </select>
            )}
          </div>

          <div>
            <label
              htmlFor="task-priority-control"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Priority
            </label>
            <select
              id="task-priority-control"
              aria-label="Priority"
              value={priority}
              onChange={(event) =>
                setPriority(event.target.value as TaskPriority)
              }
              className="mt-1 block h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none dark:border-slate-700 dark:bg-slate-800"
            >
              <option value="none">None</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Sharing
            </span>
            <button
              type="button"
              disabled={!canManage}
              onClick={() =>
                setVisibility((v) => (v === "private" ? "public" : "private"))
              }
              className="mt-1 flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {visibility === "public" ? (
                <Globe size={15} />
              ) : (
                <Lock size={15} />
              )}
              {visibility === "public" ? "Public" : "Private"}
            </button>
          </div>
        </div>

        {/* Linked note */}
        <div>
          <label
            htmlFor="task-linked-note-control"
            className="block text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            Linked note
          </label>
          <div className="mt-1 flex items-center gap-2">
            <select
              id="task-linked-note-control"
              aria-label="Linked note"
              value={linkedNoteId}
              onChange={(event) => setLinkedNoteId(event.target.value)}
              className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none dark:border-slate-700 dark:bg-slate-800"
            >
              <option value="">None</option>
              {notes.map((note) => (
                <option key={note.id} value={note.id}>
                  {noteTitle(note.content)}
                </option>
              ))}
            </select>
            {linkedNoteId && onOpenNote && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenNote(linkedNoteId);
                }}
                className="flex h-10 flex-none items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ExternalLink size={14} /> Open
              </button>
            )}
          </div>
        </div>

        {/* Subtasks */}
        <div>
          <span className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Subtasks
          </span>
          {subtasks.length > 0 && (
            <ul className="mt-1.5 mb-2 list-none space-y-1.5 p-0">
              {subtasks.map((sub) => (
                <li key={sub.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={sub.done}
                    onChange={() =>
                      setSubtasks((prev) =>
                        prev.map((item) =>
                          item.id === sub.id
                            ? { ...item, done: !item.done }
                            : item,
                        ),
                      )
                    }
                    className="h-4 w-4 accent-slate-900 dark:accent-sky-400"
                  />
                  <span
                    className={`min-w-0 flex-1 truncate ${
                      sub.done
                        ? "text-slate-400 line-through dark:text-slate-500"
                        : ""
                    }`}
                  >
                    {sub.title}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove subtask"
                    onClick={() =>
                      setSubtasks((prev) =>
                        prev.filter((item) => item.id !== sub.id),
                      )
                    }
                    className="flex h-7 w-7 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-red-500 dark:hover:bg-slate-800"
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-1 flex items-center gap-2">
            <input
              type="text"
              value={newSubtask}
              placeholder="Add a subtask…"
              aria-label="New subtask"
              onChange={(event) => setNewSubtask(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addSubtaskItem();
                }
              }}
              className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-sm outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="button"
              onClick={addSubtaskItem}
              disabled={!newSubtask.trim()}
              className="flex h-9 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Plus size={14} /> Add
            </button>
          </div>
        </div>

        {/* Notes / details */}
        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
          Notes
          <textarea
            rows={3}
            value={notesText}
            placeholder="Details, links, context…"
            aria-label="Task notes"
            onChange={(event) => setNotesText(event.target.value)}
            className="mt-1 block w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
        </label>

        {error && (
          <p
            className="m-0 text-xs text-red-600 dark:text-red-400"
            role="alert"
          >
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
