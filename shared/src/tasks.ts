// Calendar-first task management domain shared between the server (REST API,
// MCP tools, live WebSocket broadcasts) and the web client (Agenda, Day, and
// Week views). Pure data shapes and deterministic calendar math live here so
// every surface agrees on ordering, recurrence rollovers, and agenda buckets.

export type TaskStatus = "open" | "completed";
export type TaskPriority = "none" | "low" | "medium" | "high";
export type TaskRecurrenceFreq = "daily" | "weekly" | "monthly" | "yearly";

export interface TaskRecurrence {
  freq: TaskRecurrenceFreq;
  /** Repeat every N units (>= 1). */
  interval: number;
  /** Optional weekdays (0 = Sun .. 6 = Sat) when freq === "weekly". */
  byWeekday?: number[];
  /** Optional inclusive end date (YYYY-MM-DD). */
  until?: string | null;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  completedAt: string | null;
  /** Local calendar date YYYY-MM-DD, or null for unscheduled backlog. */
  dueDate: string | null;
  /** Local 24h wall-clock time HH:mm, or null for all-day / date-only. */
  dueTime: string | null;
  /** Time-block length in minutes (null uses default slot height when timed). */
  durationMinutes: number | null;
  recurrence: TaskRecurrence | null;
  priority: TaskPriority;
  starred: boolean;
  /** Category / list label (e.g. "Inbox", "Personal", "Work"). */
  list: string;
  subtasks: Subtask[];
  /** Optional link back to a Note id. */
  linkedNoteId: string | null;
  owner: string;
  visibility: "private" | "public";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_TASK_LIST = "Inbox";
export const DEFAULT_TASK_DURATION_MINUTES = 30;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Validate YYYY-MM-DD and ensure it represents a real calendar date. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** Validate 24h HH:mm wall-clock time. */
export function isClockTime(value: string): boolean {
  return CLOCK_TIME_RE.test(value);
}

/** Local calendar date YYYY-MM-DD (matches what the user sees on their clock). */
export function localIsoDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseIsoUtc(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcIso(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDays(iso: string, days: number): string {
  const dt = parseIsoUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcIso(dt);
}

export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDayOfMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfMonth);
  return formatUtcIso(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function addYears(iso: string, years: number): string {
  return addMonths(iso, years * 12);
}

/** Day of week for an ISO date: 0 = Sun, 1 = Mon, ..., 6 = Sat. */
export function weekdayOf(iso: string): number {
  return parseIsoUtc(iso).getUTCDay();
}

/** Difference in whole calendar days: `b - a`. */
export function diffDays(a: string, b: string): number {
  const ms = parseIsoUtc(b).getTime() - parseIsoUtc(a).getTime();
  return Math.round(ms / 86_400_000);
}

/**
 * First day of the week containing `iso`.
 * `weekStartsOn`: 1 = Monday (default), 0 = Sunday.
 */
export function startOfWeek(iso: string, weekStartsOn = 1): string {
  const wd = weekdayOf(iso);
  const delta = (wd - weekStartsOn + 7) % 7;
  return addDays(iso, -delta);
}

/** Seven consecutive ISO dates starting at `startOfWeek(iso, weekStartsOn)`. */
export function weekDates(iso: string, weekStartsOn = 1): string[] {
  const start = startOfWeek(iso, weekStartsOn);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Convert HH:mm into minutes from midnight (0..1439). */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** Convert minutes from midnight (clamped to 0..1439) into HH:mm. */
export function minutesToTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const weekdayOrder = (d: number) => (d === 0 ? 7 : d);

/**
 * Compute the next due date strictly after `baseDate` for a recurrence rule.
 * Returns null if the computed date exceeds `recurrence.until`.
 */
export function nextOccurrenceDate(
  baseDate: string,
  recurrence: TaskRecurrence,
): string | null {
  const interval = Math.max(1, Math.trunc(recurrence.interval || 1));
  let next: string;

  if (recurrence.freq === "daily") {
    next = addDays(baseDate, interval);
  } else if (recurrence.freq === "weekly") {
    const days = [
      ...new Set(
        (recurrence.byWeekday ?? []).filter(
          (d) => Number.isInteger(d) && d >= 0 && d <= 6,
        ),
      ),
    ];
    if (days.length === 0) {
      next = addDays(baseDate, 7 * interval);
    } else {
      // Treat Monday (1) .. Sunday (0->7) as the natural week order so
      // "every 2 weeks on Mon, Fri" finishes the current week before jumping.
      const sorted = days.toSorted((a, b) => weekdayOrder(a) - weekdayOrder(b));
      const baseOrder = weekdayOrder(weekdayOf(baseDate));
      const laterThisWeek = sorted.find((d) => weekdayOrder(d) > baseOrder);
      if (laterThisWeek !== undefined) {
        next = addDays(baseDate, weekdayOrder(laterThisWeek) - baseOrder);
      } else {
        const weekStart = startOfWeek(baseDate, 1);
        const targetWeekStart = addDays(weekStart, 7 * interval);
        next = addDays(targetWeekStart, weekdayOrder(sorted[0]!) - 1);
      }
    }
  } else if (recurrence.freq === "monthly") {
    next = addMonths(baseDate, interval);
  } else {
    next = addYears(baseDate, interval);
  }

  if (
    recurrence.until &&
    isIsoDate(recurrence.until) &&
    next > recurrence.until
  ) {
    return null;
  }
  return next;
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatRecurrence(recurrence: TaskRecurrence | null): string {
  if (!recurrence) return "";
  const n = Math.max(1, Math.trunc(recurrence.interval || 1));
  if (recurrence.freq === "daily") {
    return n === 1 ? "Daily" : `Every ${n} days`;
  }
  if (recurrence.freq === "weekly") {
    const base = n === 1 ? "Weekly" : `Every ${n} weeks`;
    const days = recurrence.byWeekday?.length
      ? recurrence.byWeekday
          .filter((d) => d >= 0 && d <= 6)
          .toSorted((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b))
          .map((d) => WEEKDAY_SHORT[d])
          .join(", ")
      : "";
    return days ? `${base} (${days})` : base;
  }
  if (recurrence.freq === "monthly") {
    return n === 1 ? "Monthly" : `Every ${n} months`;
  }
  return n === 1 ? "Yearly" : `Every ${n} years`;
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
  none: 3,
};

/**
 * Canonical task ordering:
 * 1. Open before completed (completed sorted most-recently-completed first)
 * 2. Earlier due date first (scheduled before unscheduled)
 * 3. All-day before timed on the same date, then earlier time first
 * 4. Higher priority first, then starred first
 * 5. Most recently updated first
 */
export function compareTasks(a: Task, b: Task): number {
  if (a.status !== b.status) return a.status === "open" ? -1 : 1;
  if (a.status === "completed") {
    const aDone = a.completedAt ?? a.updatedAt;
    const bDone = b.completedAt ?? b.updatedAt;
    return aDone < bDone ? 1 : aDone > bDone ? -1 : 0;
  }
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  if (a.dueTime !== b.dueTime) {
    if (a.dueTime === null) return -1;
    if (b.dueTime === null) return 1;
    return a.dueTime < b.dueTime ? -1 : 1;
  }
  if (a.priority !== b.priority) {
    return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  }
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
}

export interface AgendaBuckets {
  overdue: Task[];
  today: Task[];
  tomorrow: Task[];
  thisWeek: Task[];
  later: Task[];
  unscheduled: Task[];
  completed: Task[];
}

export function groupTasksForAgenda(
  tasks: Task[],
  todayIso: string,
): AgendaBuckets {
  const tomorrowIso = addDays(todayIso, 1);
  const weekEndIso = addDays(todayIso, 7);
  const sorted = tasks.toSorted(compareTasks);

  const buckets: AgendaBuckets = {
    overdue: [],
    today: [],
    tomorrow: [],
    thisWeek: [],
    later: [],
    unscheduled: [],
    completed: [],
  };

  for (const task of sorted) {
    if (task.status === "completed") {
      buckets.completed.push(task);
    } else if (task.dueDate === null) {
      buckets.unscheduled.push(task);
    } else if (task.dueDate < todayIso) {
      buckets.overdue.push(task);
    } else if (task.dueDate === todayIso) {
      buckets.today.push(task);
    } else if (task.dueDate === tomorrowIso) {
      buckets.tomorrow.push(task);
    } else if (task.dueDate <= weekEndIso) {
      buckets.thisWeek.push(task);
    } else {
      buckets.later.push(task);
    }
  }

  return buckets;
}

export interface ListAccent {
  dot: string;
  bg: string;
  border: string;
  text: string;
}

const LIST_ACCENTS: ListAccent[] = [
  {
    dot: "bg-blue-500",
    bg: "bg-blue-50 dark:bg-blue-950/50",
    border: "border-blue-500",
    text: "text-blue-700 dark:text-blue-300",
  },
  {
    dot: "bg-emerald-500",
    bg: "bg-emerald-50 dark:bg-emerald-950/50",
    border: "border-emerald-500",
    text: "text-emerald-700 dark:text-emerald-300",
  },
  {
    dot: "bg-violet-500",
    bg: "bg-violet-50 dark:bg-violet-950/50",
    border: "border-violet-500",
    text: "text-violet-700 dark:text-violet-300",
  },
  {
    dot: "bg-amber-500",
    bg: "bg-amber-50 dark:bg-amber-950/50",
    border: "border-amber-500",
    text: "text-amber-700 dark:text-amber-300",
  },
  {
    dot: "bg-rose-500",
    bg: "bg-rose-50 dark:bg-rose-950/50",
    border: "border-rose-500",
    text: "text-rose-700 dark:text-rose-300",
  },
  {
    dot: "bg-cyan-500",
    bg: "bg-cyan-50 dark:bg-cyan-950/50",
    border: "border-cyan-500",
    text: "text-cyan-700 dark:text-cyan-300",
  },
];

/** Consistent visual accent per list name (Google Calendar color coding). */
export function listAccent(listName: string): ListAccent {
  const normalized = listName.trim().toLowerCase();
  if (normalized === "" || normalized === "inbox") return LIST_ACCENTS[0]!;
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) | 0;
  }
  return LIST_ACCENTS[Math.abs(hash) % LIST_ACCENTS.length]!;
}
