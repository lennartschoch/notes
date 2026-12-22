import { Placeholder } from "@tiptap/extensions";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Check, ExternalLink, Link2Off, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { presenceKey, type LiveCursor } from "shared";
import {
  caretAnchor,
  caretColor,
  caretLabel,
  positionOfText,
  resolveCaretPosition,
  type PeerCaret,
} from "../carets";
import { EditorToolbar } from "./EditorToolbar";

const extensions = [
  StarterKit.configure({ link: { openOnClick: false } }),
  Markdown,
  TaskList,
  TaskItem.configure({ nested: true }),
  Placeholder.configure({ placeholder: "Start typing…" }),
];

// Swap the whole document for rewritten markdown, keeping the caret where
// it belongs: the content rewrite throws the selection away, so it is put
// back after the same text it was sitting behind.
function swapMarkdownKeepingCaret(editor: Editor, markdown: string) {
  const anchor = caretAnchor(editor.state.doc, editor.state.selection.from);
  editor.commands.setContent(markdown, {
    contentType: "markdown",
    emitUpdate: false,
  });
  const position = positionOfText(editor.state.doc, anchor);
  if (position !== null) editor.commands.setTextSelection(position);
}

// Keep the active selection comfortably visible inside the scroll container —
// especially when a mobile virtual keyboard shrinks the viewport after a tap.
function scrollSelectionIntoView(
  editor: Editor,
  scroller: HTMLElement,
  behavior: ScrollBehavior = "auto",
) {
  if (!editor.isFocused) return;
  let coords: ReturnType<Editor["view"]["coordsAtPos"]>;
  try {
    coords = editor.view.coordsAtPos(editor.state.selection.head);
  } catch {
    return;
  }
  const rect = scroller.getBoundingClientRect();
  if (rect.height <= 0) return;

  const topPad = Math.min(48, rect.height * 0.15);
  const bottomPad = Math.min(88, rect.height * 0.3);

  if (coords.bottom > rect.bottom - bottomPad) {
    const delta = coords.bottom - (rect.bottom - bottomPad);
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior });
  } else if (coords.top < rect.top + topPad) {
    const delta = rect.top + topPad - coords.top;
    scroller.scrollTo({
      top: Math.max(0, scroller.scrollTop - delta),
      behavior,
    });
  }
}

function shortCaretBadge(email: string, agent?: boolean): string {
  if (agent) return "Agent";
  const local = email.split("@")[0] ?? email;
  return local.slice(0, 2).toUpperCase();
}

interface MarkdownEditorProps {
  noteId: string;
  initialMarkdown: string;
  revision: number;
  /** Increment to auto-focus the editor (e.g. right after creating a new note). */
  autoFocusTrigger?: number;
  /** True when the on-screen mobile keyboard is occupying part of the viewport. */
  keyboardOpen?: boolean;
  version: number;
  carets: LiveCursor[];
  onChange: (markdown: string) => void;
  onCursor: (
    cursor: { position: number; anchor: string; version: number } | null,
  ) => void;
}

function MarkdownEditor({
  noteId,
  initialMarkdown,
  revision,
  autoFocusTrigger = 0,
  keyboardOpen = false,
  version,
  carets,
  onChange,
  onCursor,
}: MarkdownEditorProps) {
  const onChangeRef = useRef(onChange);
  const initialMarkdownRef = useRef(initialMarkdown);
  const onCursorRef = useRef(onCursor);
  const versionRef = useRef(version);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [focused, setFocused] = useState(false);
  const [linkBar, setLinkBar] = useState<{
    mode: "view" | "edit";
    href: string;
  } | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
    initialMarkdownRef.current = initialMarkdown;
    onCursorRef.current = onCursor;
    versionRef.current = version;
  });

  const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCursorSent = useRef("");

  const editor = useEditor({
    extensions,
    content: initialMarkdown,
    contentType: "markdown",
    onUpdate: ({ editor: current }) => {
      onChangeRef.current(current.getMarkdown());
    },
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    editorProps: {
      // Give ProseMirror comfortable breathing room above mobile keyboards
      // instead of hugging the bottom edge with a 5px default margin.
      scrollThreshold: { top: 56, bottom: 84, left: 0, right: 0 },
      scrollMargin: { top: 56, bottom: 84, left: 0, right: 0 },
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest("a");
        if (anchor instanceof HTMLAnchorElement && anchor.href) {
          if (event.metaKey || event.ctrlKey) {
            window.open(anchor.href, "_blank", "noopener,noreferrer");
            return true;
          }
          setLinkBar({
            mode: "view",
            href: anchor.getAttribute("href") ?? anchor.href,
          });
        }
        return false;
      },
      attributes: {
        class:
          "note-content prose prose-slate dark:prose-invert max-w-3xl mx-auto w-full min-h-full px-4 md:px-10 pt-4 md:pt-6",
        "aria-label": "Note content",
      },
    },
  });

  // Track whether the caret currently sits inside a link so the inline bar
  // appears on click/selection and dismisses as soon as the caret leaves it.
  useEffect(() => {
    if (!editor) return;
    const onSelection = () => {
      const href = editor.getAttributes("link").href as string | undefined;
      if (href) {
        setLinkBar((prev) =>
          prev?.mode === "edit" ? prev : { mode: "view", href },
        );
      } else {
        setLinkBar((prev) => (prev?.mode === "edit" ? prev : null));
      }
    };
    editor.on("selectionUpdate", onSelection);
    return () => {
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor]);

  // Keyboard-avoiding caret keeper: whenever the scroll container shrinks
  // (virtual keyboard opening under either `resizes-content` or iOS
  // `visualViewport` shrink) or the selection changes while compact, smoothly
  // scroll the active line back into the comfortable visible band.
  useEffect(() => {
    if (!editor) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;

    let lastHeight = scroller.clientHeight;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let rafId: number | null = null;

    const scheduleKeepVisible = (smooth: boolean) => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        scrollSelectionIntoView(editor, scroller, smooth ? "smooth" : "auto");
      });
      if (settleTimer !== null) clearTimeout(settleTimer);
      // Mobile keyboards animate over ~150-250ms; re-verify once settled.
      settleTimer = setTimeout(() => {
        settleTimer = null;
        scrollSelectionIntoView(editor, scroller, "auto");
      }, 180);
    };

    const onContainerResize = () => {
      const nextHeight = scroller.clientHeight;
      const shrank = nextHeight < lastHeight - 20;
      lastHeight = nextHeight;
      if (shrank && editor.isFocused) {
        scheduleKeepVisible(false);
      }
    };

    const ro = new ResizeObserver(onContainerResize);
    ro.observe(scroller);

    const onViewportResize = () => {
      if (editor.isFocused) scheduleKeepVisible(false);
    };
    window.visualViewport?.addEventListener("resize", onViewportResize);

    const onFocusOrSelect = () => {
      if (keyboardOpen || scroller.clientHeight < 560) {
        scheduleKeepVisible(false);
      }
    };
    editor.on("focus", onFocusOrSelect);
    editor.on("selectionUpdate", onFocusOrSelect);

    return () => {
      ro.disconnect();
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      editor.off("focus", onFocusOrSelect);
      editor.off("selectionUpdate", onFocusOrSelect);
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (settleTimer !== null) clearTimeout(settleTimer);
    };
  }, [editor, keyboardOpen]);

  // Every edit and caret move is a transaction, so the editor's own events
  // drive reporting — including the first report when a note is opened.
  useEffect(() => {
    if (!editor) return;
    const broadcast = () => {
      const position = editor.state.selection.from;
      const anchor = caretAnchor(editor.state.doc, position);
      const key = `${position}\u0000${versionRef.current}`;
      if (key === lastCursorSent.current) return;
      lastCursorSent.current = key;
      onCursorRef.current({ position, anchor, version: versionRef.current });
    };
    const schedule = () => {
      if (cursorTimer.current) return;
      cursorTimer.current = setTimeout(() => {
        cursorTimer.current = null;
        broadcast();
      }, 100);
    };
    editor.on("transaction", schedule);
    schedule();
    return () => {
      editor.off("transaction", schedule);
      if (cursorTimer.current) {
        clearTimeout(cursorTimer.current);
        cursorTimer.current = null;
      }
    };
  }, [editor, noteId]);

  const lastNoteId = useRef(noteId);
  useEffect(() => {
    if (!editor || lastNoteId.current === noteId) return;
    lastNoteId.current = noteId;
    setLinkBar(null);
    editor.commands.setContent(initialMarkdownRef.current, {
      contentType: "markdown",
      emitUpdate: false,
    });
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [editor, noteId]);

  // Auto-focus newly created notes after setContent has run.
  const lastAutoFocus = useRef(autoFocusTrigger);
  useEffect(() => {
    if (
      !editor ||
      autoFocusTrigger === 0 ||
      lastAutoFocus.current === autoFocusTrigger
    ) {
      return;
    }
    lastAutoFocus.current = autoFocusTrigger;
    editor.commands.focus("end");
  }, [editor, autoFocusTrigger]);

  const lastRevision = useRef(revision);
  useEffect(() => {
    if (!editor || lastRevision.current === revision) return;
    lastRevision.current = revision;
    if (editor.getMarkdown() === initialMarkdownRef.current) return;
    swapMarkdownKeepingCaret(editor, initialMarkdownRef.current);
  }, [editor, revision]);

  const openLinkEditor = useCallback(() => {
    if (!editor) return;
    const previous =
      (editor.getAttributes("link").href as string | undefined) ?? "https://";
    setLinkBar({ mode: "edit", href: previous });
  }, [editor]);

  const applyLink = useCallback(
    (raw: string) => {
      if (!editor) return;
      const trimmed = raw.trim();
      if (trimmed === "") {
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
      } else {
        editor
          .chain()
          .focus()
          .extendMarkRange("link")
          .setLink({ href: trimmed })
          .run();
      }
      setLinkBar(null);
    },
    [editor],
  );

  // ---- Remote carets: resolve, measure, draw -------------------------
  const [peerCarets, setPeerCarets] = useState<PeerCaret[]>([]);
  const caretsRef = useRef(carets);
  useEffect(() => {
    caretsRef.current = carets;
  });

  const redraw = useCallback(() => {
    const view = editor?.view;
    const wrap = wrapRef.current;
    if (!view || !wrap) {
      setPeerCarets([]);
      return;
    }
    const wrapRect = wrap.getBoundingClientRect();
    const next: PeerCaret[] = [];
    for (const caret of caretsRef.current) {
      const pos = resolveCaretPosition(
        caret,
        view.state.doc,
        versionRef.current,
      );
      if (pos === null) continue;
      let coords: ReturnType<Editor["view"]["coordsAtPos"]>;
      try {
        coords = view.coordsAtPos(pos);
      } catch {
        continue;
      }
      const key = presenceKey(caret.email, caret.agent);
      next.push({
        key,
        label: caretLabel(caret.email, caret.agent),
        agent: caret.agent === true,
        left: coords.left - wrapRect.left,
        top: coords.top - wrapRect.top,
        height: Math.max(coords.bottom - coords.top, 16),
        color: caretColor(key),
      });
    }
    setPeerCarets(next);
  }, [editor]);

  useEffect(() => {
    redraw();
  }, [redraw, carets, revision, noteId]);

  useEffect(() => {
    if (!editor) return;
    let frame: number | null = null;
    const onTransaction = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        redraw();
      });
    };
    editor.on("transaction", onTransaction);
    window.addEventListener("resize", onTransaction);
    window.visualViewport?.addEventListener("resize", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      window.removeEventListener("resize", onTransaction);
      window.visualViewport?.removeEventListener("resize", onTransaction);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [editor, redraw]);

  if (!editor) return null;

  // On mobile viewports when editing with the keyboard open, dock the toolbar
  // right above the keyboard (Apple Notes / Obsidian style) for thumb reach.
  const dockMobileToolbar = keyboardOpen && focused;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!dockMobileToolbar && (
        <div className="flex-none">
          <EditorToolbar editor={editor} onEditLink={openLinkEditor} />
        </div>
      )}

      {linkBar !== null && (
        <div
          className="flex flex-none items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[0.8125rem] dark:border-slate-800 dark:bg-slate-900"
          data-link-bar
        >
          {linkBar.mode === "view" ? (
            <>
              <a
                href={linkBar.href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-w-0 flex-1 items-center gap-1.5 truncate font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                <ExternalLink size={14} className="flex-none" />
                <span className="truncate">{linkBar.href}</span>
              </a>
              <button
                type="button"
                className="h-8 flex-none rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                onClick={() => setLinkBar({ mode: "edit", href: linkBar.href })}
              >
                Edit
              </button>
              <button
                type="button"
                className="flex h-8 w-8 flex-none items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-red-600 dark:text-slate-400 dark:hover:bg-slate-800"
                aria-label="Remove link"
                title="Remove link"
                onClick={() => applyLink("")}
              >
                <Link2Off size={15} />
              </button>
              <button
                type="button"
                className="flex h-8 w-8 flex-none items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                aria-label="Dismiss link bar"
                onClick={() => setLinkBar(null)}
              >
                <X size={15} />
              </button>
            </>
          ) : (
            <form
              className="flex min-w-0 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                applyLink(linkBar.href);
              }}
            >
              <input
                type="url"
                value={linkBar.href}
                autoFocus
                placeholder="https://example.com"
                aria-label="Link URL"
                onChange={(event) =>
                  setLinkBar({ mode: "edit", href: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setLinkBar(null);
                    editor.commands.focus();
                  }
                }}
                className="h-8 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
              />
              <button
                type="submit"
                className="flex h-8 flex-none items-center gap-1 rounded-md bg-slate-900 px-2.5 text-xs font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
              >
                <Check size={14} />
                Apply
              </button>
              <button
                type="button"
                className="flex h-8 w-8 flex-none items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                aria-label="Cancel link edit"
                onClick={() => {
                  setLinkBar(null);
                  editor.commands.focus();
                }}
              >
                <X size={15} />
              </button>
            </form>
          )}
        </div>
      )}

      <div
        ref={scrollerRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]"
      >
        <div ref={wrapRef} className="relative min-h-full">
          <EditorContent editor={editor} />
          <div
            className="pointer-events-none absolute inset-0"
            aria-hidden="true"
          >
            {peerCarets.map((caret) => (
              <span
                key={caret.key}
                className="remote-caret"
                data-agent={caret.agent ? "true" : undefined}
                style={{
                  transform: `translate(${caret.left}px, ${caret.top}px)`,
                  height: `${caret.height}px`,
                  backgroundColor: caret.color,
                }}
                title={`${caret.label} is here`}
              >
                <span
                  className="remote-caret-tag"
                  style={{ backgroundColor: caret.color }}
                >
                  {shortCaretBadge(caret.label, caret.agent)}
                </span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {dockMobileToolbar && (
        <div className="flex-none">
          <EditorToolbar
            editor={editor}
            onEditLink={openLinkEditor}
            dockedBottom
          />
        </div>
      )}
    </div>
  );
}

export default MarkdownEditor;
