import {
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Globe,
  ListTodo,
  Plus,
  Star,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  addDays,
  DEFAULT_TASK_LIST,
  listAccent,
  localIsoDate,
  weekDates,
  type Task,
} from "shared";
import type { Note, TaskInput, TaskPatch } from "../../api";
import MiniCalendar from "./MiniCalendar";
import TaskAgenda from "./TaskAgenda";
import TaskCalendarGrid from "./TaskCalendarGrid";
import TaskEditorModal, { type TaskDraftDefaults } from "./TaskEditorModal";

export type TasksView = "agenda" | "day" | "week";
type SmartFilter = "all" | "starred" | "shared";

interface TasksWorkspaceProps {
  tasks: Task[];
  notes: Note[];
  view: TasksView;
  onChangeView: (view: TasksView) => void;
  currentUserEmail: string | null;
  editingTask: Task | null;
  creatingDefaults: TaskDraftDefaults | null;
  onOpenEditTask: (task: Task) => void;
  onOpenCreateTask: (defaults?: TaskDraftDefaults) => void;
  onCloseModal: () => void;
  onCreateTask: (input: TaskInput) => Promise<void>;
  onUpdateTask: (id: string, patch: TaskPatch) => Promise<void>;
  onToggleComplete: (task: Task) => Promise<void>;
  onDeleteTask: (task: Task) => Promise<void>;
  onOpenNote: (noteId: string) => void;
}

function formatRangeHeading(view: TasksView, selectedDate: string): string {
  const formatSingle = (iso: string, opts: Intl.DateTimeFormatOptions) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
      ...opts,
      timeZone: "UTC",
    });
  };
  if (view === "agenda") return "Agenda";
  if (view === "day") {
    return formatSingle(selectedDate, {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }
  const days = weekDates(selectedDate, 1);
  const first = days[0]!;
  const last = days[6]!;
  const sameMonth = first.slice(0, 7) === last.slice(0, 7);
  if (sameMonth) {
    return `${formatSingle(first, { month: "short", day: "numeric" })} – ${Number(last.slice(8, 10))}, ${first.slice(0, 4)}`;
  }
  return `${formatSingle(first, { month: "short", day: "numeric" })} – ${formatSingle(last, { month: "short", day: "numeric", year: "numeric" })}`;
}

export default function TasksWorkspace({
  tasks,
  notes,
  view,
  onChangeView,
  currentUserEmail,
  editingTask,
  creatingDefaults,
  onOpenEditTask,
  onOpenCreateTask,
  onCloseModal,
  onCreateTask,
  onUpdateTask,
  onToggleComplete,
  onDeleteTask,
  onOpenNote,
}: TasksWorkspaceProps) {
  const today = localIsoDate();
  const [selectedDate, setSelectedDate] = useState(today);
  const [smartFilter, setSmartFilter] = useState<SmartFilter>("all");
  const [listFilter, setListFilter] = useState<string | null>(null);

  const listStats = useMemo(() => {
    const counts = new Map<string, number>();
    counts.set(DEFAULT_TASK_LIST, 0);
    for (const task of tasks) {
      if (!counts.has(task.list)) counts.set(task.list, 0);
      if (task.status === "open") {
        counts.set(task.list, (counts.get(task.list) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => {
      if (a[0] === DEFAULT_TASK_LIST) return -1;
      if (b[0] === DEFAULT_TASK_LIST) return 1;
      return a[0].localeCompare(b[0]);
    });
  }, [tasks]);

  const availableLists = useMemo(
    () => listStats.map(([name]) => name),
    [listStats],
  );

  const filteredTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (smartFilter === "starred" && !task.starred) return false;
      if (smartFilter === "shared" && task.visibility !== "public")
        return false;
      if (listFilter && task.list !== listFilter) return false;
      return true;
    });
  }, [tasks, smartFilter, listFilter]);

  const openTotal = useMemo(
    () => tasks.filter((t) => t.status === "open").length,
    [tasks],
  );
  const starredOpen = useMemo(
    () => tasks.filter((t) => t.status === "open" && t.starred).length,
    [tasks],
  );
  const sharedOpen = useMemo(
    () =>
      tasks.filter((t) => t.status === "open" && t.visibility === "public")
        .length,
    [tasks],
  );

  function stepDate(direction: -1 | 1) {
    const delta = view === "week" ? 7 * direction : direction;
    setSelectedDate((prev) => addDays(prev, delta));
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {/* Desktop Left Sidebar: Mini Calendar + Smart Filters + Lists */}
      <aside className="hidden w-64 flex-none flex-col border-r border-slate-200 bg-white md:flex dark:border-slate-800 dark:bg-slate-950">
        <div className="border-b border-slate-200 p-4 dark:border-slate-800">
          <button
            type="button"
            onClick={() =>
              onOpenCreateTask({
                dueDate: view === "agenda" ? today : selectedDate,
                list: listFilter ?? DEFAULT_TASK_LIST,
              })
            }
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white shadow-xs hover:bg-slate-700 active:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            <Plus size={16} />
            New task
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          <MiniCalendar
            selectedDate={selectedDate}
            today={today}
            tasks={tasks}
            onSelectDate={(iso) => {
              setSelectedDate(iso);
              if (view === "agenda") onChangeView("day");
            }}
          />

          <div className="space-y-1 border-t border-slate-100 pt-4 dark:border-slate-800">
            <p className="m-0 mb-1.5 px-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400">
              Filters
            </p>
            {[
              {
                key: "all" as const,
                label: "All tasks",
                count: openTotal,
                icon: <ListTodo size={15} />,
              },
              {
                key: "starred" as const,
                label: "Starred",
                count: starredOpen,
                icon: <Star size={15} />,
              },
              {
                key: "shared" as const,
                label: "Shared",
                count: sharedOpen,
                icon: <Globe size={15} />,
              },
            ].map((item) => {
              const active = smartFilter === item.key && listFilter === null;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setSmartFilter(item.key);
                    setListFilter(null);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                    active
                      ? "bg-slate-100 font-semibold text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900"
                  }`}
                >
                  <span className="text-slate-400">{item.icon}</span>
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.count > 0 && (
                    <span className="text-xs text-slate-400">{item.count}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-1 border-t border-slate-100 pt-4 dark:border-slate-800">
            <p className="m-0 mb-1.5 px-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400">
              Lists
            </p>
            {listStats.map(([name, count]) => {
              const accent = listAccent(name);
              const active = listFilter === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    setSmartFilter("all");
                    setListFilter((prev) => (prev === name ? null : name));
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                    active
                      ? "bg-slate-100 font-semibold text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900"
                  }`}
                >
                  <span
                    className={`h-2.5 w-2.5 flex-none rounded-full ${accent.dot}`}
                  />
                  <span className="flex-1 truncate">{name}</span>
                  {count > 0 && (
                    <span className="text-xs text-slate-400">{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main Calendar / Agenda Column */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white dark:bg-slate-950">
        {/* Top Calendar Bar */}
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2.5 md:px-5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-1.5">
            {view !== "agenda" && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedDate(today)}
                  className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Today
                </button>
                <div className="flex items-center">
                  <button
                    type="button"
                    aria-label={
                      view === "week" ? "Previous week" : "Previous day"
                    }
                    onClick={() => stepDate(-1)}
                    className="flex h-9 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <ChevronLeft size={17} />
                  </button>
                  <button
                    type="button"
                    aria-label={view === "week" ? "Next week" : "Next day"}
                    onClick={() => stepDate(1)}
                    className="flex h-9 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <ChevronRight size={17} />
                  </button>
                </div>
              </>
            )}
            <h2 className="m-0 truncate text-base font-semibold text-slate-900 md:text-lg dark:text-slate-100">
              {formatRangeHeading(view, selectedDate)}
            </h2>
          </div>

          <div className="ml-auto flex items-center gap-2">
            {/* Agenda / Day / Week Segmented Switch */}
            <div
              role="tablist"
              aria-label="Tasks view"
              className="flex items-center rounded-lg bg-slate-100 p-0.5 dark:bg-slate-900"
            >
              {(
                [
                  { id: "agenda", label: "Agenda", icon: ListTodo },
                  { id: "day", label: "Day", icon: Calendar },
                  { id: "week", label: "Week", icon: CalendarDays },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={view === id}
                  onClick={() => onChangeView(id)}
                  className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                    view === id
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  <Icon size={13} className="hidden sm:inline" />
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() =>
                onOpenCreateTask({
                  dueDate: view === "agenda" ? today : selectedDate,
                  list: listFilter ?? DEFAULT_TASK_LIST,
                })
              }
              className="flex h-9 items-center gap-1 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-700 md:hidden dark:bg-slate-100 dark:text-slate-900"
            >
              <Plus size={15} /> Task
            </button>
          </div>
        </header>

        {/* Mobile List / Filter Chips Strip */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 px-3 py-2 md:hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => {
              setSmartFilter("all");
              setListFilter(null);
            }}
            className={`flex-none rounded-full px-2.5 py-1 text-xs font-medium ${
              smartFilter === "all" && listFilter === null
                ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            All ({openTotal})
          </button>
          <button
            type="button"
            onClick={() => {
              setSmartFilter((prev) =>
                prev === "starred" ? "all" : "starred",
              );
              setListFilter(null);
            }}
            className={`flex flex-none items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
              smartFilter === "starred"
                ? "bg-amber-500 text-white"
                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            <Star size={11} /> Starred
          </button>
          {listStats.map(([name, count]) => {
            const accent = listAccent(name);
            const active = listFilter === name;
            return (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setSmartFilter("all");
                  setListFilter((prev) => (prev === name ? null : name));
                }}
                className={`flex flex-none items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                  active
                    ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${accent.dot}`} />
                {name}
                {count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>

        {/* Active View */}
        {view === "agenda" ? (
          <TaskAgenda
            tasks={filteredTasks}
            notes={notes}
            today={today}
            activeListFilter={listFilter}
            onQuickCreate={onCreateTask}
            onToggleComplete={onToggleComplete}
            onToggleStar={(task) =>
              onUpdateTask(task.id, {
                starred: !task.starred,
                version: task.version,
              })
            }
            onReschedule={(task, dueDate) =>
              onUpdateTask(task.id, { dueDate, version: task.version })
            }
            onSelectTask={onOpenEditTask}
            onOpenNote={onOpenNote}
          />
        ) : (
          <TaskCalendarGrid
            mode={view}
            selectedDate={selectedDate}
            today={today}
            tasks={filteredTasks}
            onSelectDate={setSelectedDate}
            onSelectTask={onOpenEditTask}
            onCreateAt={(defaults) =>
              onOpenCreateTask({
                list: listFilter ?? DEFAULT_TASK_LIST,
                ...defaults,
              })
            }
            onToggleComplete={onToggleComplete}
            onScheduleToDate={(task, dueDate) =>
              onUpdateTask(task.id, { dueDate, version: task.version })
            }
          />
        )}
      </div>

      {/* Create / Edit Task Modal */}
      {(editingTask !== null || creatingDefaults !== null) && (
        <TaskEditorModal
          task={editingTask}
          defaults={creatingDefaults ?? undefined}
          today={today}
          availableLists={availableLists}
          notes={notes}
          currentUserEmail={currentUserEmail}
          onSaveCreate={onCreateTask}
          onSaveEdit={onUpdateTask}
          onToggleComplete={onToggleComplete}
          onDelete={onDeleteTask}
          onOpenNote={onOpenNote}
          onClose={onCloseModal}
        />
      )}
    </div>
  );
}
