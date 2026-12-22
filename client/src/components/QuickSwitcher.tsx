import { Calendar, CheckCircle2, FileText, Plus, Search } from "lucide-react";
import { useState } from "react";
import { notePreview, noteTitle, type Task } from "shared";
import type { Note } from "../api";
import Dialog from "./Dialog";

interface QuickSwitcherProps {
  notes: Note[];
  tasks: Task[];
  onSelectNote: (id: string) => void;
  onSelectTask: (task: Task) => void;
  onCreateNote: () => void;
  onCreateTask: (title?: string) => void;
  onClose: () => void;
}

export default function QuickSwitcher({
  notes,
  tasks,
  onSelectNote,
  onSelectTask,
  onCreateNote,
  onCreateTask,
  onClose,
}: QuickSwitcherProps) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const matchingNotes = !needle
    ? notes.slice(0, 6)
    : notes
        .filter((note) => note.content.toLowerCase().includes(needle))
        .slice(0, 8);

  const matchingTasks = !needle
    ? tasks.filter((t) => t.status === "open").slice(0, 5)
    : tasks
        .filter(
          (task) =>
            task.title.toLowerCase().includes(needle) ||
            task.notes.toLowerCase().includes(needle) ||
            task.list.toLowerCase().includes(needle),
        )
        .slice(0, 8);

  return (
    <Dialog
      label="Quick switcher"
      title="Jump to note or task"
      onClose={onClose}
      maxWidthClass="max-w-lg"
    >
      <div className="mb-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 dark:border-slate-700 dark:bg-slate-800">
        <Search size={16} className="flex-none text-slate-400" />
        <input
          type="text"
          value={query}
          autoFocus
          placeholder="Search notes and tasks…"
          aria-label="Search notes and tasks"
          onChange={(event) => setQuery(event.target.value)}
          className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
      </div>

      {matchingNotes.length > 0 && (
        <div className="mb-3">
          <p className="m-0 mb-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400">
            Notes
          </p>
          <ul className="m-0 list-none space-y-0.5 p-0">
            {matchingNotes.map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectNote(note.id);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <FileText size={15} className="flex-none text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                      {noteTitle(note.content)}
                    </div>
                    <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {notePreview(note.content, 72)}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {matchingTasks.length > 0 && (
        <div className="mb-3">
          <p className="m-0 mb-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400">
            Tasks
          </p>
          <ul className="m-0 list-none space-y-0.5 p-0">
            {matchingTasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectTask(task);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <CheckCircle2
                    size={15}
                    className={`flex-none ${
                      task.status === "completed"
                        ? "text-emerald-500"
                        : "text-blue-500"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                      {task.title}
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <Calendar size={11} />
                      <span>
                        {task.dueDate
                          ? `${task.dueDate}${task.dueTime ? ` · ${task.dueTime}` : ""}`
                          : "Unscheduled"}
                      </span>
                      <span>· {task.list}</span>
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {matchingNotes.length === 0 && matchingTasks.length === 0 && (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">
          No matches for “{query}”
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={() => {
            onClose();
            onCreateNote();
          }}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Plus size={14} /> New note
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onCreateTask(query.trim() || undefined);
          }}
          className="flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Plus size={14} /> New task
        </button>
      </div>
    </Dialog>
  );
}
