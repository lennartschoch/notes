import {
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Flag,
  Globe,
  Plus,
  Repeat,
  Star,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  addDays,
  DEFAULT_TASK_LIST,
  formatRecurrence,
  groupTasksForAgenda,
  listAccent,
  noteTitle,
  type Task,
  type TaskPriority,
} from "shared";
import type { Note, TaskInput } from "../../api";

interface TaskAgendaProps {
  tasks: Task[];
  notes: Note[];
  today: string;
  activeListFilter: string | null;
  onQuickCreate: (input: TaskInput) => Promise<void>;
  onToggleComplete: (task: Task) => Promise<void>;
  onToggleStar: (task: Task) => Promise<void>;
  onReschedule: (task: Task, dueDate: string | null) => Promise<void>;
  onSelectTask: (task: Task) => void;
  onOpenNote: (noteId: string) => void;
}

const PRIORITY_RING: Record<TaskPriority, string> = {
  high: "border-red-500 text-red-500",
  medium: "border-amber-500 text-amber-500",
  low: "border-blue-500 text-blue-500",
  none: "border-slate-300 text-slate-400 dark:border-slate-600",
};

function shortDateLabel(iso: string, today: string): string {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  if (iso === addDays(today, -1)) return "Yesterday";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export default function TaskAgenda({
  tasks,
  notes,
  today,
  activeListFilter,
  onQuickCreate,
  onToggleComplete,
  onToggleStar,
  onReschedule,
  onSelectTask,
  onOpenNote,
}: TaskAgendaProps) {
  const [quickTitle, setQuickTitle] = useState("");
  const [quickDate, setQuickDate] = useState<string>(today);
  const [quickTime, setQuickTime] = useState<string>("");
  const [showCompleted, setShowCompleted] = useState(false);
  const [creating, setCreating] = useState(false);

  const noteById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);

  const buckets = useMemo(
    () => groupTasksForAgenda(tasks, today),
    [tasks, today],
  );

  async function submitQuick(event: React.FormEvent) {
    event.preventDefault();
    const clean = quickTitle.trim();
    if (!clean || creating) return;
    setCreating(true);
    try {
      await onQuickCreate({
        title: clean,
        dueDate: quickDate || null,
        dueTime: quickDate && quickTime ? quickTime : null,
        durationMinutes: quickDate && quickTime ? 30 : null,
        list: activeListFilter ?? DEFAULT_TASK_LIST,
      });
      setQuickTitle("");
      setQuickTime("");
    } finally {
      setCreating(false);
    }
  }

  async function moveAllOverdueToToday() {
    for (const task of buckets.overdue) {
      await onReschedule(task, today);
    }
  }

  function renderTaskRow(task: Task, isOverdue = false) {
    const accent = listAccent(task.list);
    const completed = task.status === "completed";
    const linked = task.linkedNoteId
      ? noteById.get(task.linkedNoteId)
      : undefined;
    const doneSubs = task.subtasks.filter((s) => s.done).length;

    return (
      <li
        key={task.id}
        data-task-id={task.id}
        className="group flex items-start gap-3 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
      >
        <button
          type="button"
          aria-label={
            completed ? `Reopen ${task.title}` : `Complete ${task.title}`
          }
          onClick={() => void onToggleComplete(task)}
          className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border-2 transition-colors ${
            completed
              ? "border-emerald-500 bg-emerald-500 text-white"
              : `${PRIORITY_RING[task.priority]} hover:bg-slate-100 dark:hover:bg-slate-800`
          }`}
        >
          {completed && <Check size={12} strokeWidth={3} />}
        </button>

        <button
          type="button"
          onClick={() => onSelectTask(task)}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex items-center gap-1.5">
            <span
              className={`truncate text-[0.9375rem] font-medium ${
                completed
                  ? "text-slate-400 line-through dark:text-slate-500"
                  : "text-slate-900 dark:text-slate-100"
              }`}
            >
              {task.title}
            </span>
            {task.visibility === "public" && (
              <Globe
                size={13}
                className="flex-none text-slate-400"
                aria-label="Shared task"
              />
            )}
          </div>

          {task.notes.trim().length > 0 && (
            <p className="mt-0.5 mb-0 truncate text-xs text-slate-500 dark:text-slate-400">
              {task.notes.trim().split("\n")[0]}
            </p>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[0.75rem]">
            {task.dueDate && (
              <span
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium ${
                  isOverdue && !completed
                    ? "bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                <Calendar size={11} />
                {shortDateLabel(task.dueDate, today)}
                {task.dueTime && (
                  <>
                    <Clock size={11} className="ml-0.5" />
                    {task.dueTime}
                    {task.durationMinutes ? ` (${task.durationMinutes}m)` : ""}
                  </>
                )}
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium ${accent.bg} ${accent.text}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${accent.dot}`} />
              {task.list}
            </span>

            {task.recurrence && (
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <Repeat size={11} />
                {formatRecurrence(task.recurrence)}
              </span>
            )}

            {task.priority !== "none" && !completed && (
              <span
                className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-medium capitalize ${
                  task.priority === "high"
                    ? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                    : task.priority === "medium"
                      ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                      : "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                }`}
              >
                <Flag size={10} />
                {task.priority}
              </span>
            )}

            {task.subtasks.length > 0 && (
              <span className="text-slate-500 dark:text-slate-400">
                {doneSubs}/{task.subtasks.length} subtasks
              </span>
            )}
          </div>
        </button>

        <div className="flex flex-none items-center gap-1">
          {linked && (
            <button
              type="button"
              title={`Open linked note: ${noteTitle(linked.content)}`}
              aria-label={`Open linked note ${noteTitle(linked.content)}`}
              onClick={() => onOpenNote(linked.id)}
              className="flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <FileText size={12} />
              <span className="hidden max-w-24 truncate sm:inline">
                {noteTitle(linked.content)}
              </span>
            </button>
          )}
          {!completed && (isOverdue || !task.dueDate) && (
            <button
              type="button"
              title="Move to Today"
              onClick={() => void onReschedule(task, today)}
              className="hidden h-8 rounded-lg border border-slate-200 px-2 text-xs font-medium text-slate-600 hover:bg-slate-100 group-hover:inline-flex group-hover:items-center dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Today
            </button>
          )}
          <button
            type="button"
            aria-label={task.starred ? "Unstar task" : "Star task"}
            onClick={() => void onToggleStar(task)}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              task.starred
                ? "text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                : "text-slate-300 hover:bg-slate-100 hover:text-slate-500 dark:text-slate-600 dark:hover:bg-slate-800"
            }`}
          >
            <Star size={15} fill={task.starred ? "currentColor" : "none"} />
          </button>
        </div>
      </li>
    );
  }

  const sections: Array<{
    key: string;
    title: string;
    items: Task[];
    accentClass?: string;
    action?: React.ReactNode;
    isOverdue?: boolean;
  }> = [
    {
      key: "overdue",
      title: "Overdue",
      items: buckets.overdue,
      accentClass: "text-red-600 dark:text-red-400",
      isOverdue: true,
      action:
        buckets.overdue.length > 0 ? (
          <button
            type="button"
            onClick={() => void moveAllOverdueToToday()}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-sky-400"
          >
            Reschedule all to Today
          </button>
        ) : undefined,
    },
    { key: "today", title: "Today", items: buckets.today },
    { key: "tomorrow", title: "Tomorrow", items: buckets.tomorrow },
    { key: "thisWeek", title: "Next 7 days", items: buckets.thisWeek },
    { key: "later", title: "Later", items: buckets.later },
    { key: "unscheduled", title: "Unscheduled", items: buckets.unscheduled },
  ];

  const hasOpen = sections.some((s) => s.items.length > 0);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-8">
      <div className="mx-auto max-w-3xl space-y-6 pb-16">
        {/* Quick Add Bar */}
        <form
          onSubmit={(event) => void submitQuick(event)}
          className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center gap-2">
            <Plus size={18} className="ml-1 flex-none text-slate-400" />
            <input
              type="text"
              value={quickTitle}
              placeholder="Add a task…"
              aria-label="Quick add task"
              onChange={(event) => setQuickTitle(event.target.value)}
              className="h-9 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={!quickTitle.trim() || creating}
              className="h-9 flex-none rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-35 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
            >
              Add
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2 text-xs dark:border-slate-800">
            {[
              { label: "Today", value: today },
              { label: "Tomorrow", value: addDays(today, 1) },
              { label: "No date", value: "" },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => {
                  setQuickDate(chip.value);
                  if (!chip.value) setQuickTime("");
                }}
                className={`rounded-md px-2 py-1 font-medium ${
                  quickDate === chip.value
                    ? "bg-slate-900 text-white dark:bg-sky-400 dark:text-slate-950"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {chip.label}
              </button>
            ))}
            <input
              type="date"
              aria-label="Quick add date"
              value={quickDate}
              onChange={(event) => {
                setQuickDate(event.target.value);
                if (!event.target.value) setQuickTime("");
              }}
              className="h-7 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            />
            {quickDate && (
              <input
                type="time"
                aria-label="Quick add time"
                value={quickTime}
                onChange={(event) => setQuickTime(event.target.value)}
                className="h-7 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              />
            )}
          </div>
        </form>

        {!hasOpen && buckets.completed.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-14 text-center dark:border-slate-800">
            <p className="m-0 text-sm font-medium text-slate-600 dark:text-slate-300">
              All clear — no tasks yet
            </p>
            <p className="mt-1 mb-0 text-xs text-slate-400 dark:text-slate-500">
              Add one above, or switch to Day / Week to time-block directly on
              your calendar.
            </p>
          </div>
        ) : (
          <>
            {sections.map(
              (section) =>
                section.items.length > 0 && (
                  <section key={section.key}>
                    <div className="mb-2 flex items-center justify-between">
                      <h2
                        className={`m-0 text-xs font-semibold uppercase tracking-wide ${
                          section.accentClass ??
                          "text-slate-500 dark:text-slate-400"
                        }`}
                      >
                        {section.title}{" "}
                        <span className="font-normal opacity-75">
                          ({section.items.length})
                        </span>
                      </h2>
                      {section.action}
                    </div>
                    <ul className="m-0 list-none space-y-2 p-0">
                      {section.items.map((task) =>
                        renderTaskRow(task, section.isOverdue),
                      )}
                    </ul>
                  </section>
                ),
            )}

            {buckets.completed.length > 0 && (
              <section className="border-t border-slate-200/80 pt-4 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCompleted((v) => !v)}
                  className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  {showCompleted ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                  Completed ({buckets.completed.length})
                </button>
                {showCompleted && (
                  <ul className="m-0 list-none space-y-2 p-0">
                    {buckets.completed.map((task) => renderTaskRow(task))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
