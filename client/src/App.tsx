import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bell,
  BellOff,
  Bot,
  CalendarCheck2,
  CheckSquare,
  FileText,
  Globe,
  KeyRound,
  Lock,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  compareTasks,
  localIsoDate,
  noteTitle,
  presenceKey,
  type LiveCursor,
  type LiveEditor,
  type Task,
} from "shared";
import {
  api,
  type MeInfo,
  type Note,
  type TaskInput,
  type TaskPatch,
} from "./api";
import Account from "./components/Account";
import AgentKeys from "./components/AgentKeys";
import QuickSwitcher from "./components/QuickSwitcher";
import SignIn from "./components/SignIn";
import { type TaskDraftDefaults } from "./components/tasks/TaskEditorModal";
import TasksWorkspace, {
  type TasksView,
} from "./components/tasks/TasksWorkspace";
import { caretLabel } from "./carets";
import { usedAgo } from "./format";
import { useVisualViewport } from "./hooks/useVisualViewport";
import { createLive, idleLiveHandlers, type LiveStatus } from "./live";
import {
  createYjsNoteSession,
  type YjsNoteSession,
  type YjsSyncStatus,
} from "./yjsNote";
import {
  disablePush,
  enablePush,
  pushSupported,
  registerServiceWorker,
  resyncPushSubscription,
} from "./push";

const MarkdownEditor = lazy(() => import("./components/MarkdownEditor"));

const REFRESH_INTERVAL_MS = 15000;
const TYPING_IDLE_MS = 4000;

type SaveStatus = YjsSyncStatus | "error";
type Pane = "list" | "editor";
type Section = "notes" | "tasks";

interface RouteState {
  section: Section;
  noteId: string | null;
  pane: Pane;
  tasksView: TasksView;
}

function parseRoute(pathname: string): RouteState {
  if (pathname.startsWith("/tasks")) {
    const sub = pathname.slice("/tasks".length).replace(/^\/+/, "");
    const tasksView: TasksView =
      sub === "day" || sub === "week" || sub === "agenda" ? sub : "agenda";
    return { section: "tasks", noteId: null, pane: "list", tasksView };
  }
  const match = /^\/notes\/([^/]+)$/.exec(pathname);
  if (match) {
    return {
      section: "notes",
      noteId: decodeURIComponent(match[1]!),
      pane: "editor",
      tasksView: "agenda",
    };
  }
  return { section: "notes", noteId: null, pane: "list", tasksView: "agenda" };
}

function routePath(
  section: Section,
  noteId: string | null,
  pane: Pane,
  tasksView: TasksView,
): string {
  if (section === "tasks") return `/tasks/${tasksView}`;
  if (pane === "editor" && noteId) {
    return `/notes/${encodeURIComponent(noteId)}`;
  }
  return "/";
}

function stripMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s{0,3}>\s?/, "")
    .replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .trim();
}

function previewFor(content: string): string {
  const rest = content
    .split("\n")
    .slice(1)
    .map((line) => stripMarkdown(line))
    .filter((line) => line.length > 0)
    .join(" ");
  return rest.slice(0, 80);
}

function initialsFor(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local.slice(0, 2).toUpperCase();
}

function purgeLocalNoteDb(noteId: string): void {
  if (typeof indexedDB === "undefined") return;
  try {
    indexedDB.deleteDatabase(`notes-yjs-v1:${noteId}`);
  } catch {
    // Best-effort cleanup.
  }
}

export default function App() {
  const initialRoute = useMemo(
    () =>
      typeof window !== "undefined"
        ? parseRoute(window.location.pathname)
        : {
            section: "notes" as Section,
            noteId: null,
            pane: "list" as Pane,
            tasksView: "agenda" as TasksView,
          },
    [],
  );

  const { keyboardOpen } = useVisualViewport();

  const [section, setSection] = useState<Section>(initialRoute.section);
  const [tasksView, setTasksView] = useState<TasksView>(initialRoute.tasksView);

  const [notes, setNotes] = useState<Note[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialRoute.noteId,
  );
  const [statusForNote, setStatusForNote] = useState<{
    noteId: string | null;
    status: SaveStatus;
  }>({ noteId: null, status: "idle" });
  const [globalError, setGlobalError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pane, setPane] = useState<Pane>(initialRoute.pane);
  const [searchQuery, setSearchQuery] = useState("");
  const [quickOpen, setQuickOpen] = useState(false);
  const [autoFocusNoteId, setAutoFocusNoteId] = useState<string | null>(null);

  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [creatingTaskDefaults, setCreatingTaskDefaults] =
    useState<TaskDraftDefaults | null>(null);

  const [email, setEmail] = useState<string | null>(null);
  const [via, setVia] = useState<MeInfo["via"] | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [needSignIn, setNeedSignIn] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [liveEditors, setLiveEditors] = useState<Record<string, LiveEditor[]>>(
    {},
  );
  const [liveCarets, setLiveCarets] = useState<Record<string, LiveCursor[]>>(
    {},
  );
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("connecting");
  const [keysOpen, setKeysOpen] = useState(false);

  const [readySession, setReadySession] = useState<YjsNoteSession | null>(null);

  const refreshing = useRef(false);
  const typingIdle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialRouteNoteId = useRef(initialRoute.noteId);
  const activeSessionRef = useRef<YjsNoteSession | null>(null);
  const liveStatusRef = useRef<LiveStatus>(liveStatus);

  const notesRef = useRef(notes);
  const selectedIdRef = useRef(selectedId);

  const status: SaveStatus = globalError
    ? "error"
    : statusForNote.noteId === selectedId
      ? statusForNote.status
      : "idle";

  const statusRef = useRef<SaveStatus>(status);

  const setStatus = useCallback(
    (next: SaveStatus, forNoteId?: string | null) => {
      if (next === "error") {
        setGlobalError(true);
        return;
      }
      setGlobalError(false);
      setStatusForNote({
        noteId: forNoteId !== undefined ? forNoteId : selectedIdRef.current,
        status: next,
      });
    },
    [],
  );

  useEffect(() => {
    notesRef.current = notes;
    selectedIdRef.current = selectedId;
    liveStatusRef.current = liveStatus;
    statusRef.current = status;
  });

  const pushHistory = useCallback(
    (
      nextSection: Section,
      nextNoteId: string | null,
      nextPane: Pane,
      nextTasksView: TasksView,
    ) => {
      const target = routePath(
        nextSection,
        nextNoteId,
        nextPane,
        nextTasksView,
      );
      if (window.location.pathname !== target) {
        window.history.pushState(null, "", target);
      }
    },
    [],
  );

  // Mobile Back button & browser navigation support.
  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(window.location.pathname);
      setSection(next.section);
      setTasksView(next.tasksView);
      setPane(next.pane);
      if (next.section === "notes" && next.noteId) {
        const found = notesRef.current.find((n) => n.id === next.noteId);
        if (found) {
          setSelectedId(found.id);
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const live = useMemo(() => createLive(idleLiveHandlers), []);

  useEffect(() => {
    live.setHandlers({
      note: (remote) => {
        setNotes((prev) => {
          const isOpenOffline =
            selectedIdRef.current === remote.id &&
            statusRef.current === "offline";
          if (!prev.some((n) => n.id === remote.id)) {
            return [remote, ...prev];
          }
          return prev.map((n) => {
            if (n.id !== remote.id) return n;
            // Preserve the local sidebar preview while editing offline until
            // Yjs reconnects and reconciles.
            return isOpenOffline ? { ...remote, content: n.content } : remote;
          });
        });
      },
      gone: (id) => {
        if (activeSessionRef.current?.noteId === id) {
          activeSessionRef.current.destroyAndPurge();
          activeSessionRef.current = null;
          setReadySession((prev) => (prev?.noteId === id ? null : prev));
        } else {
          purgeLocalNoteDb(id);
        }
        setLiveEditors((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setLiveCarets((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setNotes((prev) => prev.filter((n) => n.id !== id));
        if (selectedIdRef.current === id) {
          setSelectedId(null);
          setStatus("idle");
          setPane("list");
        }
      },
      presence: (noteId, editors) => {
        const me = presenceKey(email ?? "", false);
        const peers = editors.filter(
          (editor) => presenceKey(editor.email, editor.agent) !== me,
        );
        setLiveEditors((prev) => ({
          ...prev,
          [noteId]: peers,
        }));
        const stillHere = new Set(
          peers.map((peer) => presenceKey(peer.email, peer.agent)),
        );
        setLiveCarets((prev) => {
          const inNote = prev[noteId];
          if (!inNote) return prev;
          const kept = inNote.filter((caret) =>
            stillHere.has(presenceKey(caret.email, caret.agent)),
          );
          if (kept.length === inNote.length) return prev;
          return { ...prev, [noteId]: kept };
        });
      },
      cursor: (noteId, cursor) => {
        const cursorKey = presenceKey(cursor.email, cursor.agent);
        setLiveCarets((prev) => {
          const others = (prev[noteId] ?? []).filter(
            (caret) => presenceKey(caret.email, caret.agent) !== cursorKey,
          );
          return {
            ...prev,
            [noteId]: cursor.position === null ? others : [...others, cursor],
          };
        });
      },
      yjsSync: (noteId, payload) => {
        if (activeSessionRef.current?.noteId === noteId) {
          activeSessionRef.current.handleSync(payload);
        }
      },
      yjsAwareness: (noteId, payload) => {
        if (activeSessionRef.current?.noteId === noteId) {
          activeSessionRef.current.handleAwareness(payload);
        }
      },
      yjsAck: (noteId, clientSeq, serverVersion) => {
        if (activeSessionRef.current?.noteId === noteId) {
          activeSessionRef.current.handleAck(clientSeq, serverVersion);
        }
      },
      open: () => {
        activeSessionRef.current?.startSync();
      },
      task: (remoteTask) => {
        setTasks((prev) => {
          const exists = prev.some((t) => t.id === remoteTask.id);
          const next = exists
            ? prev.map((t) => (t.id === remoteTask.id ? remoteTask : t))
            : [remoteTask, ...prev];
          return [...next].sort(compareTasks);
        });
      },
      taskGone: (taskId) => {
        setTasks((prev) => prev.filter((t) => t.id !== taskId));
      },
      status: (nextStatus) => {
        liveStatusRef.current = nextStatus;
        setLiveStatus(nextStatus);
        if (nextStatus === "offline") {
          activeSessionRef.current?.handleSocketOffline();
        }
      },
    });
  }, [live, email, setStatus]);

  useEffect(() => {
    if (!email) return;
    live.start(email);
  }, [live, email]);

  useEffect(() => {
    return () => {
      live.stop();
    };
  }, [live]);

  // Own one Yjs CRDT + IndexedDB session for the currently selected note.
  useEffect(() => {
    if (!selectedId || section !== "notes" || !email) {
      return;
    }
    const noteId = selectedId;
    const session = createYjsNoteSession({
      noteId,
      email,
      live,
      isOffline: () => liveStatusRef.current === "offline",
      onReady: () => {
        if (activeSessionRef.current === session) {
          setReadySession(session);
        }
      },
      onStatus: (nextStatus) => {
        if (activeSessionRef.current === session) {
          setStatus(nextStatus, noteId);
        }
      },
      onVersion: (version) => {
        setNotes((prev) =>
          prev.map((n) => (n.id === noteId ? { ...n, version } : n)),
        );
      },
      onLocalEdit: () => {
        live.setPresence(noteId, "editing");
        if (typingIdle.current) clearTimeout(typingIdle.current);
        typingIdle.current = setTimeout(() => {
          typingIdle.current = null;
          live.setPresence(noteId, "viewing");
        }, TYPING_IDLE_MS);
      },
    });

    activeSessionRef.current = session;
    session.startSync();
    if (session.isReady()) {
      queueMicrotask(() => {
        if (activeSessionRef.current === session) {
          setReadySession(session);
        }
      });
    }

    return () => {
      if (typingIdle.current) {
        clearTimeout(typingIdle.current);
        typingIdle.current = null;
      }
      if (activeSessionRef.current === session) {
        activeSessionRef.current = null;
      }
      session.destroy();
      setLiveCarets((prev) => {
        if (!(noteId in prev)) return prev;
        const next = { ...prev };
        delete next[noteId];
        return next;
      });
    };
  }, [selectedId, section, email, live, setStatus]);

  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const [list, taskList] = await Promise.all([
        api.list(),
        api.listTasks().catch(() => null),
      ]);
      const selected = selectedIdRef.current;
      const isOpenOffline = statusRef.current === "offline";
      setNotes((prev) => {
        const localSelected = selected
          ? prev.find((n) => n.id === selected)
          : undefined;
        return list.map((note) =>
          isOpenOffline && localSelected && note.id === selected
            ? { ...note, content: localSelected.content }
            : note,
        );
      });
      if (selected && !list.some((note) => note.id === selected)) {
        if (activeSessionRef.current?.noteId === selected) {
          activeSessionRef.current.destroyAndPurge();
          activeSessionRef.current = null;
          setReadySession((prev) => (prev?.noteId === selected ? null : prev));
        }
        setSelectedId(null);
        setStatus("idle", null);
        setPane("list");
      }
      if (taskList) setTasks([...taskList].sort(compareTasks));
    } catch {
      // Keep current state; the next focus or interval retries.
    } finally {
      refreshing.current = false;
    }
  }, [setStatus]);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((current) => {
        if (cancelled) return;
        setEmail(current.email);
        setVia(current.via);
      })
      .catch(() => {
        api.config().then(
          (config) => {
            if (!cancelled && config.accounts) setNeedSignIn(true);
          },
          () => {},
        );
      });
    Promise.all([api.list(), api.listTasks().catch(() => [] as Task[])])
      .then(([list, taskList]) => {
        if (cancelled) return;
        setNotes(list);
        setTasks([...taskList].sort(compareTasks));
        const wanted = initialRouteNoteId.current
          ? list.find((n) => n.id === initialRouteNoteId.current)
          : undefined;
        const first = wanted ?? list[0];
        if (first) {
          setSelectedId(first.id);
        }
      })
      .catch(() => setStatus("error"))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setStatus]);

  useEffect(() => {
    function handleOnline() {
      live.reconnectNow();
      void refresh();
    }
    function handleOffline() {
      live.handleOffline();
    }
    function handleWake() {
      if (document.visibilityState !== "visible") return;
      live.reconnectNow();
      void refresh();
    }
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", handleWake);
    document.addEventListener("visibilitychange", handleWake);
    const retry = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refresh();
    }, REFRESH_INTERVAL_MS);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", handleWake);
      document.removeEventListener("visibilitychange", handleWake);
      window.clearInterval(retry);
    };
  }, [live, refresh]);

  // Global Cmd/Ctrl+K quick switcher shortcut.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!pushSupported()) return;
    let cancelled = false;
    void registerServiceWorker()
      .then(() => resyncPushSubscription())
      .then((active) => {
        if (!cancelled) setPushEnabled(active);
      });
    return () => {
      cancelled = true;
    };
  }, [setStatus]);

  async function togglePush() {
    if (pushEnabled) {
      if (await disablePush()) setPushEnabled(false);
    } else {
      setPushEnabled(await enablePush());
    }
  }

  function switchSection(nextSection: Section, nextTasksView = tasksView) {
    setSection(nextSection);
    setTasksView(nextTasksView);
    pushHistory(nextSection, selectedId, pane, nextTasksView);
  }

  const handlePreviewChange = useCallback((noteId: string, content: string) => {
    const now = new Date().toISOString();
    setNotes((prev) =>
      prev.map((note) =>
        note.id === noteId ? { ...note, content, updatedAt: now } : note,
      ),
    );
  }, []);

  function selectNote(id: string) {
    const note = notes.find((n) => n.id === id);
    if (!note) return;
    setAutoFocusNoteId(null);
    if (id !== selectedId) {
      setSelectedId(id);
      setStatus("idle");
    }
    setSection("notes");
    setPane("editor");
    pushHistory("notes", id, "editor", tasksView);
  }

  async function createNote() {
    try {
      const note = await api.create("");
      setNotes((prev) =>
        prev.some((existing) => existing.id === note.id)
          ? prev
          : [note, ...prev],
      );
      setAutoFocusNoteId(note.id);
      setSelectedId(note.id);
      setStatus("idle", note.id);
      setSection("notes");
      setPane("editor");
      pushHistory("notes", note.id, "editor", tasksView);
    } catch {
      setStatus("error");
    }
  }

  async function removeNote(id: string) {
    if (!window.confirm("Delete this note?")) return;
    try {
      await api.remove(id);
    } catch {
      setStatus("error");
      return;
    }
    if (activeSessionRef.current?.noteId === id) {
      activeSessionRef.current.destroyAndPurge();
      activeSessionRef.current = null;
      setReadySession((prev) => (prev?.noteId === id ? null : prev));
    } else {
      purgeLocalNoteDb(id);
    }
    const next = notes.filter((note) => note.id !== id);
    if (selectedId === id) {
      const first = next[0];
      setSelectedId(first?.id ?? null);
      setStatus("idle");
      setPane("list");
      pushHistory("notes", null, "list", tasksView);
    }
    setNotes(next);
  }

  async function toggleVisibility() {
    const note = notes.find((n) => n.id === selectedId);
    if (!note) return;
    const visibility = note.visibility === "private" ? "public" : "private";
    try {
      const updated = await api.setVisibility(note.id, visibility);
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
    } catch {
      setStatus("error");
    }
  }

  // ---- Task mutations ------------------------------------------------
  const upsertTask = useCallback((saved: Task) => {
    setTasks((prev) => {
      const exists = prev.some((t) => t.id === saved.id);
      const next = exists
        ? prev.map((t) => (t.id === saved.id ? saved : t))
        : [saved, ...prev];
      return [...next].sort(compareTasks);
    });
  }, []);

  async function handleCreateTask(input: TaskInput) {
    const created = await api.createTask(input);
    upsertTask(created);
  }

  async function handleUpdateTask(id: string, patch: TaskPatch) {
    const updated = await api.updateTask(id, patch);
    upsertTask(updated);
  }

  async function handleToggleCompleteTask(task: Task) {
    const completed = task.status !== "completed";
    const result = await api.completeTask(
      task.id,
      completed,
      task.version,
      localIsoDate(),
    );
    upsertTask(result.task);
    if (result.nextTask) upsertTask(result.nextTask);
  }

  async function handleDeleteTask(task: Task) {
    await api.removeTask(task.id);
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
  }

  const today = localIsoDate();
  const openTasksDueTodayOrOverdue = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === "open" && t.dueDate !== null && t.dueDate <= today,
      ).length,
    [tasks, today],
  );

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter((note) => note.content.toLowerCase().includes(q));
  }, [notes, searchQuery]);

  const selectedNote = notes.find((note) => note.id === selectedId);
  const linkedTasksCount = useMemo(
    () =>
      selectedId
        ? tasks.filter(
            (t) => t.status === "open" && t.linkedNoteId === selectedId,
          ).length
        : 0,
    [tasks, selectedId],
  );
  const peers = selectedId ? (liveEditors[selectedId] ?? []) : [];
  const canToggle =
    selectedNote != null &&
    (selectedNote.owner === "" || selectedNote.owner === email);

  if (needSignIn) {
    return (
      <SignIn
        onSignedIn={() => {
          window.location.reload();
        }}
      />
    );
  }

  const liveDotClass =
    liveStatus === "online"
      ? "bg-emerald-500"
      : liveStatus === "connecting"
        ? "bg-amber-400"
        : "bg-slate-300 dark:bg-slate-600";
  const liveDotTitle =
    liveStatus === "online"
      ? "Live sync connected — changes merge as you type"
      : liveStatus === "connecting"
        ? "Connecting live sync…"
        : "Offline — edits stay saved on this device and merge on reconnect";

  return (
    <div
      className="app-viewport flex bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100"
      data-pane={pane}
      data-section={section}
    >
      {/* Desktop Slim Navigation Rail (Notes | Tasks + Utilities) */}
      <nav
        aria-label="Primary"
        className="hidden w-14 flex-none flex-col items-center border-r border-slate-200 bg-slate-50/70 py-3 md:flex dark:border-slate-800 dark:bg-slate-900/60"
      >
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            aria-label="Notes"
            aria-current={section === "notes" ? "page" : undefined}
            title="Notes"
            onClick={() => switchSection("notes")}
            className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
              section === "notes"
                ? "bg-slate-900 text-white shadow-xs dark:bg-slate-100 dark:text-slate-900"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            }`}
          >
            <FileText size={19} />
          </button>

          <button
            type="button"
            aria-label="Tasks"
            aria-current={section === "tasks" ? "page" : undefined}
            title="Tasks & Calendar"
            onClick={() => switchSection("tasks")}
            className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
              section === "tasks"
                ? "bg-slate-900 text-white shadow-xs dark:bg-slate-100 dark:text-slate-900"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            }`}
          >
            <CalendarCheck2 size={19} />
            {openTasksDueTodayOrOverdue > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[0.625rem] font-bold text-white dark:bg-sky-400 dark:text-slate-950">
                {openTasksDueTodayOrOverdue > 9
                  ? "9+"
                  : openTasksDueTodayOrOverdue}
              </span>
            )}
          </button>

          <button
            type="button"
            aria-label="Quick search"
            title="Quick switcher (Cmd/Ctrl+K)"
            onClick={() => setQuickOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <Search size={18} />
          </button>
        </div>

        <div className="mt-auto flex flex-col items-center gap-2">
          <span
            data-live-status={liveStatus}
            title={liveDotTitle}
            className={`mb-1 h-2 w-2 rounded-full ${liveDotClass}`}
          />
          {pushSupported() && (
            <button
              type="button"
              className={`flex h-10 w-10 items-center justify-center rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800 ${
                pushEnabled
                  ? "text-slate-900 dark:text-slate-100"
                  : "text-slate-500 dark:text-slate-400"
              }`}
              onClick={() => void togglePush()}
              aria-pressed={pushEnabled}
              aria-label="Note update notifications"
              title={
                pushEnabled
                  ? "You will be notified when a shared note changes"
                  : "Notify me when a shared note changes"
              }
            >
              {pushEnabled ? <Bell size={18} /> : <BellOff size={18} />}
            </button>
          )}
          <button
            type="button"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            onClick={() => setKeysOpen(true)}
            aria-label="Agent keys"
            title="Agent keys — let an AI agent work in your notes and tasks"
          >
            <KeyRound size={18} />
          </button>
          {via !== null && (
            <button
              type="button"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              onClick={() => setAccountOpen(true)}
              aria-label={`Account: ${email}`}
              title="Account — devices, password, sign out"
            >
              {initialsFor(email ?? "")}
            </button>
          )}
        </div>
      </nav>

      {/* Main Content Shell */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        {/* Mobile Top Navigation Header (shown in Notes list & Tasks view) */}
        {(section === "tasks" || pane === "list") && (
          <div className="flex flex-none items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))] md:hidden dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center gap-2">
              <div
                role="tablist"
                aria-label="Workspace section"
                className="flex items-center rounded-lg bg-slate-100 p-0.5 dark:bg-slate-900"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={section === "notes"}
                  onClick={() => switchSection("notes")}
                  className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold ${
                    section === "notes"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-500 dark:text-slate-400"
                  }`}
                >
                  <FileText size={13} />
                  Notes
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={section === "tasks"}
                  onClick={() => switchSection("tasks")}
                  className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold ${
                    section === "tasks"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-500 dark:text-slate-400"
                  }`}
                >
                  <CalendarCheck2 size={13} />
                  Tasks
                  {openTasksDueTodayOrOverdue > 0 && (
                    <span className="rounded-full bg-blue-600 px-1.5 text-[0.625rem] font-bold text-white dark:bg-sky-400 dark:text-slate-950">
                      {openTasksDueTodayOrOverdue}
                    </span>
                  )}
                </button>
              </div>
              <span
                title={liveDotTitle}
                className={`h-2 w-2 flex-none rounded-full ${liveDotClass}`}
              />
            </div>

            <div className="flex items-center gap-1.5">
              {pushSupported() && (
                <button
                  type="button"
                  className={`flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 ${
                    pushEnabled
                      ? "text-slate-900 dark:text-slate-100"
                      : "text-slate-500 dark:text-slate-400"
                  }`}
                  onClick={() => void togglePush()}
                  aria-pressed={pushEnabled}
                  aria-label="Note update notifications"
                >
                  {pushEnabled ? <Bell size={16} /> : <BellOff size={16} />}
                </button>
              )}
              <button
                type="button"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400"
                onClick={() => setKeysOpen(true)}
                aria-label="Agent keys"
              >
                <KeyRound size={16} />
              </button>
              {via !== null && (
                <button
                  type="button"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:text-slate-300"
                  onClick={() => setAccountOpen(true)}
                  aria-label={`Account: ${email}`}
                >
                  {initialsFor(email ?? "")}
                </button>
              )}
              {section === "notes" && (
                <button
                  type="button"
                  className="h-9 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
                  onClick={() => void createNote()}
                >
                  New
                </button>
              )}
            </div>
          </div>
        )}

        {section === "tasks" ? (
          <TasksWorkspace
            tasks={tasks}
            notes={notes}
            view={tasksView}
            onChangeView={(nextView) => switchSection("tasks", nextView)}
            currentUserEmail={email}
            editingTask={editingTask}
            creatingDefaults={creatingTaskDefaults}
            onOpenEditTask={(task) => {
              setCreatingTaskDefaults(null);
              setEditingTask(task);
            }}
            onOpenCreateTask={(defaults) => {
              setEditingTask(null);
              setCreatingTaskDefaults(defaults ?? {});
            }}
            onCloseModal={() => {
              setEditingTask(null);
              setCreatingTaskDefaults(null);
            }}
            onCreateTask={handleCreateTask}
            onUpdateTask={handleUpdateTask}
            onToggleComplete={handleToggleCompleteTask}
            onDeleteTask={handleDeleteTask}
            onOpenNote={(noteId) => selectNote(noteId)}
          />
        ) : (
          <>
            {/* Notes Sidebar */}
            <aside
              className={`flex min-h-0 min-w-0 flex-1 flex-col bg-white md:flex-none md:basis-[300px] md:border-r md:border-slate-200 dark:bg-slate-950 dark:md:border-slate-800 ${
                pane === "editor" ? "max-md:hidden" : ""
              }`}
            >
              {/* Desktop Notes Header */}
              <header className="hidden items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 md:flex dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <h1 className="m-0 text-lg font-semibold">Notes</h1>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    {notes.length}
                  </span>
                </div>
                <button
                  type="button"
                  className="flex h-9 items-center gap-1 rounded-lg bg-slate-900 px-3.5 text-sm font-medium text-white hover:bg-slate-700 active:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
                  onClick={() => void createNote()}
                >
                  <Plus size={15} />
                  New
                </button>
              </header>

              {/* Sidebar Search */}
              <div className="border-b border-slate-100 px-3 py-2 dark:border-slate-800/80">
                <div className="flex items-center gap-2 rounded-lg bg-slate-100/80 px-2.5 py-1.5 dark:bg-slate-900">
                  <Search size={14} className="flex-none text-slate-400" />
                  <input
                    type="search"
                    value={searchQuery}
                    placeholder="Filter notes…"
                    aria-label="Filter notes"
                    onChange={(event) => setSearchQuery(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400 dark:text-slate-200"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setSearchQuery("")}
                      className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {loading ? (
                <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                  Loading…
                </p>
              ) : notes.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="m-0 text-sm text-slate-500 dark:text-slate-400">
                    No notes yet
                  </p>
                  <button
                    type="button"
                    onClick={() => void createNote()}
                    className="flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
                  >
                    <Plus size={14} /> Create your first note
                  </button>
                </div>
              ) : filteredNotes.length === 0 ? (
                <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                  No notes match “{searchQuery}”
                </p>
              ) : (
                <ul className="m-0 flex-1 list-none overflow-y-auto p-0">
                  {filteredNotes.map((note) => {
                    const active = note.id === selectedId;
                    return (
                      <li
                        key={note.id}
                        data-note-id={note.id}
                        className="group relative border-b border-slate-100 dark:border-slate-800/80"
                      >
                        <button
                          type="button"
                          className={`flex min-h-16 w-full flex-col gap-0.5 py-3 pl-4 pr-12 text-left transition-colors ${
                            active
                              ? "bg-slate-100/90 dark:bg-slate-900"
                              : "hover:bg-slate-50 dark:hover:bg-slate-900/50"
                          }`}
                          onClick={() => selectNote(note.id)}
                        >
                          <span className="flex items-center gap-1.5 text-[0.9375rem] font-semibold">
                            {note.visibility === "public" && (
                              <Globe
                                size={13}
                                className="flex-none text-slate-400"
                                aria-hidden="true"
                              />
                            )}
                            <span className="truncate">
                              {noteTitle(note.content)}
                            </span>
                          </span>
                          <span className="truncate text-xs text-slate-500 dark:text-slate-400">
                            {previewFor(note.content) || "Empty note"}
                          </span>
                          <span className="mt-0.5 text-[0.6875rem] text-slate-400 dark:text-slate-500">
                            {usedAgo(note.updatedAt)}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-lg leading-none text-slate-400 transition-opacity hover:bg-red-50 hover:text-red-600 focus:opacity-100 md:opacity-0 md:group-hover:opacity-100 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                          aria-label="Delete note"
                          onClick={() => void removeNote(note.id)}
                        >
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </aside>

            {/* Notes Editor Pane */}
            <main
              className={`flex min-h-0 min-w-0 flex-1 flex-col bg-white dark:bg-slate-950 ${
                pane === "list" ? "max-md:hidden" : ""
              }`}
            >
              {selectedId ? (
                <>
                  <header className="flex min-h-12 flex-none items-center gap-2 border-b border-slate-100 px-3 pb-1.5 pt-[calc(0.375rem+env(safe-area-inset-top))] md:min-h-[61px] md:border-slate-200 md:px-5 md:py-2.5 dark:border-slate-800">
                    <button
                      type="button"
                      className="-ml-2 flex h-10 w-10 flex-none items-center justify-center rounded-lg text-xl leading-none hover:bg-slate-100 active:bg-slate-100 md:hidden dark:hover:bg-slate-800"
                      aria-label="Back to notes"
                      onClick={() => {
                        setPane("list");
                        pushHistory("notes", null, "list", tasksView);
                      }}
                    >
                      ←
                    </button>

                    {selectedNote && (
                      <span className="hidden truncate text-xs text-slate-400 md:inline dark:text-slate-500">
                        Edited {usedAgo(selectedNote.updatedAt)}
                      </span>
                    )}

                    <div className="ml-auto flex min-w-0 items-center gap-2">
                      {peers.length > 0 && (
                        <div
                          className="flex flex-none items-center -space-x-1.5"
                          aria-label="Other people in this note"
                        >
                          {peers.map((peer) => {
                            const label = caretLabel(peer.email, peer.agent);
                            return (
                              <span
                                key={presenceKey(peer.email, peer.agent)}
                                title={
                                  peer.state === "editing"
                                    ? `${label} is editing`
                                    : `${label} is viewing`
                                }
                                className={`flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-[0.625rem] font-semibold dark:border-slate-950 ${
                                  peer.agent
                                    ? "bg-indigo-500 text-white"
                                    : peer.state === "editing"
                                      ? "bg-amber-500 text-white"
                                      : "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                                }`}
                              >
                                {peer.agent ? (
                                  <Bot size={14} aria-hidden="true" />
                                ) : (
                                  initialsFor(peer.email)
                                )}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setEditingTask(null);
                          setCreatingTaskDefaults({
                            dueDate: today,
                            linkedNoteId: selectedId,
                          });
                          switchSection("tasks", tasksView);
                        }}
                        title="Create a task linked to this note"
                        className="hidden h-8 flex-none items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 sm:flex dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <CheckSquare size={14} />
                        {linkedTasksCount > 0
                          ? `${linkedTasksCount} task${linkedTasksCount === 1 ? "" : "s"}`
                          : "+ Task"}
                      </button>

                      <button
                        type="button"
                        className="flex h-8 flex-none items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 active:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        onClick={() => void toggleVisibility()}
                        disabled={!canToggle}
                        aria-pressed={selectedNote?.visibility === "public"}
                        title={
                          selectedNote?.visibility === "public"
                            ? "Public — visible to everyone with access"
                            : "Private — only you can see this note"
                        }
                      >
                        {selectedNote?.visibility === "public" ? (
                          <Globe size={14} />
                        ) : (
                          <Lock size={14} />
                        )}
                        {selectedNote?.visibility === "public"
                          ? "Public"
                          : "Private"}
                      </button>

                      <span
                        className={`truncate text-xs ${
                          status === "error"
                            ? "text-red-600 dark:text-red-400"
                            : status === "offline"
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-slate-500 dark:text-slate-400"
                        }`}
                        aria-live="polite"
                      >
                        {status === "saving"
                          ? "Saving…"
                          : status === "saved"
                            ? "Saved"
                            : status === "offline"
                              ? "Saved on device"
                              : status === "error"
                                ? "Save failed"
                                : ""}
                      </span>
                    </div>
                  </header>

                  <Suspense
                    fallback={
                      <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                        Loading editor…
                      </p>
                    }
                  >
                    {readySession && readySession.noteId === selectedId ? (
                      <MarkdownEditor
                        key={`${readySession.noteId}:${readySession.ydoc.clientID}`}
                        session={readySession}
                        autoFocus={autoFocusNoteId === readySession.noteId}
                        keyboardOpen={keyboardOpen}
                        version={selectedNote?.version ?? 0}
                        agentCarets={
                          selectedId ? (liveCarets[selectedId] ?? []) : []
                        }
                        onPreviewChange={(markdown) =>
                          handlePreviewChange(readySession.noteId, markdown)
                        }
                      />
                    ) : (
                      <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                        Syncing note…
                      </p>
                    )}
                  </Suspense>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                  <p className="m-0 text-sm text-slate-500 dark:text-slate-400">
                    Select a note or create a new one
                  </p>
                  <button
                    type="button"
                    onClick={() => void createNote()}
                    className="flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
                  >
                    <Plus size={14} /> Create note
                  </button>
                </div>
              )}
            </main>
          </>
        )}
      </div>

      {quickOpen && (
        <QuickSwitcher
          notes={notes}
          tasks={tasks}
          onSelectNote={(id) => selectNote(id)}
          onSelectTask={(task) => {
            setCreatingTaskDefaults(null);
            setEditingTask(task);
            switchSection("tasks", tasksView);
          }}
          onCreateNote={() => void createNote()}
          onCreateTask={() => {
            setEditingTask(null);
            setCreatingTaskDefaults({ dueDate: today });
            switchSection("tasks", tasksView);
          }}
          onClose={() => setQuickOpen(false)}
        />
      )}

      {keysOpen && <AgentKeys onClose={() => setKeysOpen(false)} />}

      {accountOpen && via !== null && email !== null && (
        <Account
          me={{ email, via }}
          onClose={() => setAccountOpen(false)}
          onNeedSignIn={() => window.location.reload()}
        />
      )}
    </div>
  );
}
