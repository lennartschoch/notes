import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { addDays, addMonths, startOfWeek, type Task } from "shared";

interface MiniCalendarProps {
  selectedDate: string;
  today: string;
  tasks: Task[];
  onSelectDate: (isoDate: string) => void;
}

const WEEKDAY_HEADERS = ["M", "T", "W", "T", "F", "S", "S"];

function monthLabel(isoMonthStart: string): string {
  const [y, m] = isoMonthStart.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function MiniCalendar({
  selectedDate,
  today,
  tasks,
  onSelectDate,
}: MiniCalendarProps) {
  const [viewMonth, setViewMonth] = useState(
    () => `${selectedDate.slice(0, 7)}-01`,
  );

  // Sync viewed month when user jumps to a date in another month.
  const selectedMonth = `${selectedDate.slice(0, 7)}-01`;
  const [lastSyncedMonth, setLastSyncedMonth] = useState(selectedMonth);
  if (selectedMonth !== lastSyncedMonth) {
    setLastSyncedMonth(selectedMonth);
    setViewMonth(selectedMonth);
  }

  const datesWithOpenTasks = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      if (task.status !== "open" || !task.dueDate) continue;
      counts.set(task.dueDate, (counts.get(task.dueDate) ?? 0) + 1);
    }
    return counts;
  }, [tasks]);

  const cells = useMemo(() => {
    const firstGridDay = startOfWeek(viewMonth, 1);
    return Array.from({ length: 42 }, (_, idx) => addDays(firstGridDay, idx));
  }, [viewMonth]);

  const activeMonthPrefix = viewMonth.slice(0, 7);

  return (
    <div className="select-none" aria-label="Mini calendar">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[0.8125rem] font-semibold text-slate-800 dark:text-slate-200">
          {monthLabel(viewMonth)}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="Previous month"
            onClick={() => setViewMonth((prev) => addMonths(prev, -1))}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            aria-label="Next month"
            onClick={() => setViewMonth((prev) => addMonths(prev, 1))}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-y-0.5 text-center text-[0.6875rem] font-medium text-slate-400 dark:text-slate-500">
        {WEEKDAY_HEADERS.map((label, idx) => (
          <span key={idx} className="py-1">
            {label}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-y-0.5 text-center">
        {cells.map((iso) => {
          const inMonth = iso.startsWith(activeMonthPrefix);
          const isSelected = iso === selectedDate;
          const isToday = iso === today;
          const count = datesWithOpenTasks.get(iso) ?? 0;
          const dayNum = Number(iso.slice(8, 10));
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDate(iso)}
              className={`relative mx-auto flex h-7 w-7 flex-col items-center justify-center rounded-full text-xs transition-colors ${
                isSelected
                  ? "bg-slate-900 font-semibold text-white dark:bg-sky-400 dark:text-slate-950"
                  : isToday
                    ? "bg-blue-50 font-semibold text-blue-700 ring-1 ring-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-700"
                    : inMonth
                      ? "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                      : "text-slate-300 hover:bg-slate-100 dark:text-slate-600 dark:hover:bg-slate-800"
              }`}
              title={
                count > 0
                  ? `${iso}: ${count} open task${count === 1 ? "" : "s"}`
                  : iso
              }
            >
              <span>{dayNum}</span>
              {count > 0 && (
                <span
                  className={`absolute bottom-0.5 h-1 w-1 rounded-full ${
                    isSelected
                      ? "bg-white dark:bg-slate-950"
                      : "bg-blue-500 dark:bg-sky-400"
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
