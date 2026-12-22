import {
  CalendarPlus,
  Check,
  Clock,
  Globe,
  Plus,
  Repeat,
  Star,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_TASK_DURATION_MINUTES,
  listAccent,
  minutesToTime,
  timeToMinutes,
  weekDates,
  type Task,
} from "shared";
import type { TaskDraftDefaults } from "./TaskEditorModal";

interface TaskCalendarGridProps {
  mode: "day" | "week";
  selectedDate: string;
  today: string;
  tasks: Task[];
  onSelectDate: (isoDate: string) => void;
  onSelectTask: (task: Task) => void;
  onCreateAt: (defaults: TaskDraftDefaults) => void;
  onToggleComplete: (task: Task) => Promise<void>;
  onScheduleToDate: (task: Task, dueDate: string) => Promise<void>;
}

const HOUR_HEIGHT = 56; // px per hour -> 1344px total height
const HOURS = Array.from({ length: 24 }, (_, h) => h);

function dayHeaderParts(iso: string): { weekday: string; dayNum: string } {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    weekday: dt.toLocaleDateString(undefined, {
      weekday: "short",
      timeZone: "UTC",
    }),
    dayNum: String(d),
  };
}

interface PositionedBlock {
  task: Task;
  startMin: number;
  endMin: number;
  col: number;
  cols: number;
}

// Pack overlapping timed tasks into side-by-side columns (Google Calendar style).
function layoutTimedTasks(dayTasks: Task[]): PositionedBlock[] {
  const items = dayTasks
    .filter((t) => t.dueTime !== null)
    .map((task) => {
      const startMin = timeToMinutes(task.dueTime!);
      const dur = Math.max(
        15,
        task.durationMinutes ?? DEFAULT_TASK_DURATION_MINUTES,
      );
      const endMin = Math.min(24 * 60, startMin + dur);
      return { task, startMin, endMin };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  // Split into connected overlap clusters so non-overlapping hours stay full-width.
  const result: PositionedBlock[] = [];
  let cluster: typeof items = [];
  let clusterEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const placed: Array<{ item: (typeof items)[number]; col: number }> = [];
    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(item.endMin);
      } else {
        colEnds[col] = item.endMin;
      }
      placed.push({ item, col });
    }
    const cols = Math.max(1, colEnds.length);
    for (const { item, col } of placed) {
      result.push({
        task: item.task,
        startMin: item.startMin,
        endMin: item.endMin,
        col,
        cols,
      });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const item of items) {
    if (cluster.length > 0 && item.startMin >= clusterEnd) {
      flushCluster();
    }
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  flushCluster();
  return result;
}

export default function TaskCalendarGrid({
  mode,
  selectedDate,
  today,
  tasks,
  onSelectDate,
  onSelectTask,
  onCreateAt,
  onToggleComplete,
  onScheduleToDate,
}: TaskCalendarGridProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });

  useEffect(() => {
    const id = window.setInterval(() => {
      const now = new Date();
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Auto-scroll to 07:00 so morning, midday, and afternoon time blocks all sit
  // cleanly below the sticky all-day band when opening Day or Week view.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = 7 * HOUR_HEIGHT;
  }, [mode]);

  const days = useMemo(
    () => (mode === "day" ? [selectedDate] : weekDates(selectedDate, 1)),
    [mode, selectedDate],
  );

  const byDay = useMemo(() => {
    const map = new Map<string, { allDay: Task[]; timed: PositionedBlock[] }>();
    for (const iso of days) {
      const matching = tasks.filter((t) => t.dueDate === iso);
      map.set(iso, {
        allDay: matching.filter((t) => t.dueTime === null),
        timed: layoutTimedTasks(matching),
      });
    }
    return map;
  }, [days, tasks]);

  const backlogTasks = useMemo(
    () => tasks.filter((t) => t.status === "open" && t.dueDate === null),
    [tasks],
  );

  const isWeek = mode === "week";
  const gridMinWidth = isWeek ? "min-w-[680px]" : "min-w-0";

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollerRef}
          className="min-h-0 flex-1 overflow-auto overscroll-contain"
        >
          <div className={`flex flex-col ${gridMinWidth}`}>
            {/* Sticky Day Headers + All-Day Tasks Band */}
            <div className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-950/95">
              {/* Day titles */}
              <div className="flex">
                <div className="w-14 flex-none border-r border-slate-100 dark:border-slate-800/80" />
                <div
                  className={`grid min-w-0 flex-1 ${
                    isWeek ? "grid-cols-7" : "grid-cols-1"
                  }`}
                >
                  {days.map((iso) => {
                    const { weekday, dayNum } = dayHeaderParts(iso);
                    const isToday = iso === today;
                    const isSelected = iso === selectedDate;
                    return (
                      <div
                        key={iso}
                        className="flex flex-col items-center border-r border-slate-100 py-2 last:border-r-0 dark:border-slate-800/80"
                      >
                        <span
                          className={`text-[0.6875rem] font-semibold uppercase tracking-wide ${
                            isToday
                              ? "text-blue-600 dark:text-sky-400"
                              : "text-slate-500 dark:text-slate-400"
                          }`}
                        >
                          {weekday}
                        </span>
                        <button
                          type="button"
                          onClick={() => onSelectDate(iso)}
                          className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold transition-colors ${
                            isToday
                              ? "bg-blue-600 text-white dark:bg-sky-400 dark:text-slate-950"
                              : isSelected && isWeek
                                ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                                : "text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                          }`}
                        >
                          {dayNum}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* All-day / date-only tasks band */}
              <div className="flex border-t border-slate-100 dark:border-slate-800/80">
                <div className="flex w-14 flex-none items-start justify-end border-r border-slate-100 px-1.5 py-1.5 text-[0.625rem] font-medium text-slate-400 dark:border-slate-800/80 dark:text-slate-500">
                  All-day
                </div>
                <div
                  className={`grid min-w-0 flex-1 ${
                    isWeek ? "grid-cols-7" : "grid-cols-1"
                  }`}
                >
                  {days.map((iso) => {
                    const allDay = byDay.get(iso)?.allDay ?? [];
                    return (
                      <div
                        key={iso}
                        className="min-h-9 space-y-1 border-r border-slate-100 p-1 last:border-r-0 dark:border-slate-800/80"
                      >
                        {allDay.map((task) => {
                          const accent = listAccent(task.list);
                          const done = task.status === "completed";
                          return (
                            <div
                              key={task.id}
                              className={`flex items-center gap-1 rounded-md border-l-2 px-1.5 py-0.5 text-xs ${accent.border} ${accent.bg} ${
                                done ? "opacity-55" : ""
                              }`}
                            >
                              <button
                                type="button"
                                aria-label={
                                  done
                                    ? `Reopen ${task.title}`
                                    : `Complete ${task.title}`
                                }
                                onClick={() => void onToggleComplete(task)}
                                className={`flex h-3.5 w-3.5 flex-none items-center justify-center rounded-full border ${
                                  done
                                    ? "border-emerald-500 bg-emerald-500 text-white"
                                    : "border-slate-400 bg-white dark:border-slate-500 dark:bg-slate-900"
                                }`}
                              >
                                {done && <Check size={9} strokeWidth={3} />}
                              </button>
                              <button
                                type="button"
                                onClick={() => onSelectTask(task)}
                                className={`min-w-0 flex-1 truncate text-left font-medium ${accent.text} ${
                                  done ? "line-through" : ""
                                }`}
                              >
                                {task.title}
                              </button>
                              {task.recurrence && (
                                <Repeat
                                  size={10}
                                  className="flex-none opacity-70"
                                />
                              )}
                            </div>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() =>
                            onCreateAt({ dueDate: iso, dueTime: null })
                          }
                          className="flex h-6 w-full items-center justify-center rounded text-[0.6875rem] text-slate-400 opacity-70 hover:bg-slate-100 hover:text-slate-700 hover:opacity-100 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          title={`Add all-day task on ${iso}`}
                          aria-label={`Add all-day task on ${iso}`}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 24-Hour Time Grid */}
            <div className="relative flex" style={{ height: 24 * HOUR_HEIGHT }}>
              {/* Hour gutter */}
              <div className="w-14 flex-none select-none border-r border-slate-100 dark:border-slate-800/80">
                {HOURS.map((hour) => (
                  <div
                    key={hour}
                    style={{ height: HOUR_HEIGHT }}
                    className="relative pr-2 text-right text-[0.6875rem] text-slate-400 dark:text-slate-500"
                  >
                    {hour > 0 && (
                      <span className="relative -top-2">
                        {`${String(hour).padStart(2, "0")}:00`}
                      </span>
                    )}
                  </div>
                ))}
              </div>

              {/* Day columns */}
              <div
                className={`grid min-w-0 flex-1 ${
                  isWeek ? "grid-cols-7" : "grid-cols-1"
                }`}
              >
                {days.map((iso) => {
                  const timed = byDay.get(iso)?.timed ?? [];
                  const isToday = iso === today;
                  return (
                    <div
                      key={iso}
                      className="relative border-r border-slate-100 last:border-r-0 dark:border-slate-800/80"
                    >
                      {/* Clickable hourly slots */}
                      {HOURS.map((hour) => {
                        const slotTime = `${String(hour).padStart(2, "0")}:00`;
                        return (
                          <button
                            key={hour}
                            type="button"
                            onClick={() =>
                              onCreateAt({
                                dueDate: iso,
                                dueTime: slotTime,
                                durationMinutes: 30,
                              })
                            }
                            aria-label={`Create task on ${iso} at ${slotTime}`}
                            style={{ height: HOUR_HEIGHT }}
                            className="block w-full border-b border-slate-100 text-left transition-colors hover:bg-blue-50/40 dark:border-slate-800/70 dark:hover:bg-sky-950/25"
                          />
                        );
                      })}

                      {/* Live "Now" indicator line */}
                      {isToday && (
                        <div
                          aria-hidden="true"
                          style={{ top: (nowMinutes / 60) * HOUR_HEIGHT }}
                          className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                        >
                          <span className="-ml-1.5 h-2.5 w-2.5 rounded-full bg-red-500" />
                          <span className="h-[2px] flex-1 bg-red-500" />
                        </div>
                      )}

                      {/* Timed task blocks */}
                      {timed.map((block) => {
                        const { task, startMin, endMin, col, cols } = block;
                        const accent = listAccent(task.list);
                        const done = task.status === "completed";
                        const top = (startMin / 60) * HOUR_HEIGHT;
                        const height = Math.max(
                          24,
                          ((endMin - startMin) / 60) * HOUR_HEIGHT - 2,
                        );
                        const widthPct = 100 / cols;
                        const leftPct = col * widthPct;
                        const compact = height < 40;

                        return (
                          <div
                            key={task.id}
                            data-calendar-task={task.id}
                            style={{
                              top: `${top + 1}px`,
                              height: `${height}px`,
                              left: `calc(${leftPct}% + 2px)`,
                              width: `calc(${widthPct}% - 4px)`,
                            }}
                            className={`absolute z-10 flex flex-col overflow-hidden rounded-lg border-l-[3px] px-1.5 py-1 shadow-xs transition-shadow hover:shadow-md ${accent.border} ${accent.bg} ${
                              done ? "opacity-55" : ""
                            }`}
                          >
                            <div className="flex items-start gap-1">
                              <button
                                type="button"
                                aria-label={
                                  done
                                    ? `Reopen ${task.title}`
                                    : `Complete ${task.title}`
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void onToggleComplete(task);
                                }}
                                className={`mt-0.5 flex h-3.5 w-3.5 flex-none items-center justify-center rounded-full border ${
                                  done
                                    ? "border-emerald-500 bg-emerald-500 text-white"
                                    : "border-slate-400 bg-white dark:border-slate-500 dark:bg-slate-900"
                                }`}
                              >
                                {done && <Check size={9} strokeWidth={3} />}
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onSelectTask(task);
                                }}
                                className={`min-w-0 flex-1 text-left ${accent.text}`}
                              >
                                <div
                                  className={`truncate text-xs font-semibold leading-tight ${
                                    done ? "line-through" : ""
                                  }`}
                                >
                                  {task.title}
                                </div>
                                {!compact && (
                                  <div className="mt-0.5 flex items-center gap-1 text-[0.6875rem] opacity-80">
                                    <Clock size={10} />
                                    <span>
                                      {task.dueTime}–{minutesToTime(endMin)}
                                    </span>
                                    {task.recurrence && <Repeat size={10} />}
                                    {task.visibility === "public" && (
                                      <Globe size={10} />
                                    )}
                                    {task.starred && (
                                      <Star size={10} fill="currentColor" />
                                    )}
                                  </div>
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Unscheduled backlog drawer on desktop Day view so unscheduled tasks can
          be pulled directly onto the selected day in one click. */}
      {mode === "day" && (
        <aside className="hidden w-64 flex-none flex-col border-l border-slate-200 bg-slate-50/60 lg:flex dark:border-slate-800 dark:bg-slate-900/40">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Unscheduled ({backlogTasks.length})
            </span>
            <button
              type="button"
              onClick={() => onCreateAt({ dueDate: null, dueTime: null })}
              aria-label="Add unscheduled task"
              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <Plus size={14} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {backlogTasks.length === 0 ? (
              <p className="p-2 text-xs text-slate-400 dark:text-slate-500">
                No unscheduled tasks.
              </p>
            ) : (
              <ul className="m-0 list-none space-y-1.5 p-0">
                {backlogTasks.map((task) => {
                  const accent = listAccent(task.list);
                  return (
                    <li
                      key={task.id}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <span
                        className={`h-2 w-2 flex-none rounded-full ${accent.dot}`}
                      />
                      <button
                        type="button"
                        onClick={() => onSelectTask(task)}
                        className="min-w-0 flex-1 truncate text-left text-xs font-medium text-slate-800 dark:text-slate-200"
                      >
                        {task.title}
                      </button>
                      <button
                        type="button"
                        title={`Schedule on ${selectedDate}`}
                        aria-label={`Schedule ${task.title} on ${selectedDate}`}
                        onClick={() =>
                          void onScheduleToDate(task, selectedDate)
                        }
                        className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-slate-400 hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-sky-950/60 dark:hover:text-sky-400"
                      >
                        <CalendarPlus size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
