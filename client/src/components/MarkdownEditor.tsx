import { Collaboration } from "@tiptap/extension-collaboration";
import { Placeholder } from "@tiptap/extensions";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { Check, ExternalLink, Link2Off, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { YJS_FRAGMENT_NAME, presenceKey, type LiveCursor } from "shared";
import {
  caretColor,
  caretLabel,
  resolveCaretPosition,
  type PeerCaret,
} from "../carets";
import type { YjsNoteSession } from "../yjsNote";
import { EditorToolbar } from "./EditorToolbar";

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

interface SelectionRect {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
  color: string;
}

interface AwarenessState {
  user?: { email?: string; agent?: boolean };
  cursor?: {
    anchor?: Record<string, unknown> | null;
    head?: Record<string, unknown> | null;
  } | null;
}

interface SyncPluginState {
  binding?: {
    mapping: Map<unknown, unknown>;
  };
}

interface MarkdownEditorProps {
  session: YjsNoteSession;
  /** Focus the editor at the end once mounted (e.g. newly created note). */
  autoFocus?: boolean;
  /** True when the on-screen mobile keyboard is occupying part of the viewport. */
  keyboardOpen?: boolean;
  version: number;
  /** Server-relayed carets for MCP agents (and raw JSON socket clients). */
  agentCarets: LiveCursor[];
  /** Called on document changes so sidebar title and preview update live. */
  onPreviewChange?: (markdown: string) => void;
}

function MarkdownEditor({
  session,
  autoFocus = false,
  keyboardOpen = false,
  version,
  agentCarets,
  onPreviewChange,
}: MarkdownEditorProps) {
  const onPreviewChangeRef = useRef(onPreviewChange);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const [focused, setFocused] = useState(false);
  const [linkBar, setLinkBar] = useState<{
    mode: "view" | "edit";
    href: string;
  } | null>(null);

  useEffect(() => {
    onPreviewChangeRef.current = onPreviewChange;
  });

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        undoRedo: false,
        trailingNode: false,
        link: { openOnClick: false },
      }),
      Collaboration.configure({
        document: session.ydoc,
        field: YJS_FRAGMENT_NAME,
      }),
      Markdown,
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: "Start typing…" }),
    ],
    [session.ydoc],
  );

  const editor = useEditor({
    extensions,
    onUpdate: ({ editor: current }) => {
      const md = current.getMarkdown();
      queueMicrotask(() => onPreviewChangeRef.current?.(md));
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

  // Auto-focus newly created notes once mounted.
  const didAutoFocus = useRef(false);
  useEffect(() => {
    if (!editor || editor.isDestroyed || !autoFocus || didAutoFocus.current) {
      return;
    }
    didAutoFocus.current = true;
    editor.commands.focus("end");
  }, [editor, autoFocus]);

  // Reset scroll to top on mount for a fresh note.
  useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, []);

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

  // Keyboard-avoiding caret keeper for mobile virtual keyboards.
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

  // Publish local caret & selection via Yjs Awareness relative positions so
  // peers see exact positions even during simultaneous edits.
  useEffect(() => {
    if (!editor) return;
    let lastKey = "";
    const fragment = session.ydoc.getXmlFragment(YJS_FRAGMENT_NAME);

    const publishSelection = (force = false) => {
      const syncState = ySyncPluginKey.getState(editor.state) as
        | SyncPluginState
        | undefined;
      const mapping = syncState?.binding?.mapping;
      if (!mapping) return;
      const { anchor, head } = editor.state.selection;
      const key = `${anchor}:${head}:${fragment.length}`;
      if (!force && key === lastKey) return;
      lastKey = key;
      try {
        const relAnchor =
          absolutePositionToRelativePosition(
            anchor,
            fragment,
            mapping as never,
          ) ?? Y.createRelativePositionFromTypeIndex(fragment, 0);
        const relHead =
          absolutePositionToRelativePosition(
            head,
            fragment,
            mapping as never,
          ) ?? Y.createRelativePositionFromTypeIndex(fragment, 0);
        session.awareness.setLocalStateField("cursor", {
          anchor: relAnchor,
          head: relHead,
        });
      } catch {
        // Ignore transient mapping gaps during rapid structural transitions.
      }
    };

    const onTxn = () => publishSelection(false);
    editor.on("selectionUpdate", onTxn);
    editor.on("transaction", onTxn);

    // Publish initial cursor immediately and again after the first frame so
    // late-bound Yjs plugins always announce where this tab sits on open.
    publishSelection(true);
    session.broadcastLocalAwareness();
    const raf = requestAnimationFrame(() => {
      publishSelection(true);
      session.broadcastLocalAwareness();
    });

    return () => {
      cancelAnimationFrame(raf);
      editor.off("selectionUpdate", onTxn);
      editor.off("transaction", onTxn);
    };
  }, [editor, session]);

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

  // ---- Remote carets & selections: Awareness (browsers) + MCP agents ---
  const [peerCarets, setPeerCarets] = useState<PeerCaret[]>([]);
  const [peerSelections, setPeerSelections] = useState<SelectionRect[]>([]);

  const redraw = useCallback(() => {
    const view = editor?.view;
    const wrap = wrapRef.current;
    if (!view || !wrap) {
      setPeerCarets([]);
      setPeerSelections([]);
      return;
    }
    const wrapRect = wrap.getBoundingClientRect();
    const nextCarets: PeerCaret[] = [];
    const nextSelections: SelectionRect[] = [];
    const docSize = view.state.doc.content.size;

    const syncState = ySyncPluginKey.getState(view.state) as
      | SyncPluginState
      | undefined;
    const mapping = syncState?.binding?.mapping;
    const fragment = session.ydoc.getXmlFragment(YJS_FRAGMENT_NAME);

    if (mapping) {
      for (const [clientId, rawState] of session.awareness.getStates()) {
        if (clientId === session.ydoc.clientID) continue;
        const state = rawState as AwarenessState | undefined;
        const peerEmail = state?.user?.email;
        if (!peerEmail) continue;
        const isAgent = state.user?.agent === true;

        let headPos: number | null = null;
        let anchorPos: number | null = null;

        if (state.cursor?.head) {
          try {
            const rel = Y.createRelativePositionFromJSON(state.cursor.head);
            headPos = relativePositionToAbsolutePosition(
              session.ydoc,
              fragment,
              rel,
              mapping as never,
            );
          } catch {
            headPos = null;
          }
        }
        if (headPos === null && state.cursor) {
          headPos = Math.min(1, docSize);
        }
        if (headPos === null) continue;
        const clampedHead = Math.max(0, Math.min(headPos, docSize));

        if (state.cursor?.anchor) {
          try {
            const rel = Y.createRelativePositionFromJSON(state.cursor.anchor);
            anchorPos = relativePositionToAbsolutePosition(
              session.ydoc,
              fragment,
              rel,
              mapping as never,
            );
          } catch {
            anchorPos = null;
          }
        }

        let coords: ReturnType<Editor["view"]["coordsAtPos"]>;
        try {
          coords = view.coordsAtPos(clampedHead);
        } catch {
          continue;
        }
        const identityKey = presenceKey(peerEmail, isAgent);
        const color = caretColor(identityKey);
        nextCarets.push({
          key: `yjs:${clientId}`,
          label: caretLabel(peerEmail, isAgent),
          agent: isAgent,
          left: coords.left - wrapRect.left,
          top: coords.top - wrapRect.top,
          height: Math.max(coords.bottom - coords.top, 16),
          color,
        });

        if (anchorPos !== null) {
          const clampedAnchor = Math.max(0, Math.min(anchorPos, docSize));
          if (clampedAnchor !== clampedHead) {
            const from = Math.min(clampedAnchor, clampedHead);
            const to = Math.max(clampedAnchor, clampedHead);
            try {
              const startDom = view.domAtPos(from);
              const endDom = view.domAtPos(to);
              const range = document.createRange();
              range.setStart(startDom.node, startDom.offset);
              range.setEnd(endDom.node, endDom.offset);
              const rects = Array.from(range.getClientRects());
              for (let idx = 0; idx < rects.length; idx += 1) {
                const rect = rects[idx]!;
                if (rect.width <= 0 || rect.height <= 0) continue;
                nextSelections.push({
                  key: `sel:${clientId}:${idx}`,
                  left: rect.left - wrapRect.left,
                  top: rect.top - wrapRect.top,
                  width: rect.width,
                  height: rect.height,
                  color,
                });
              }
            } catch {
              // Skip selection rects if DOM boundaries aren't range-addressable.
            }
          }
        }
      }
    }

    // MCP agents (and raw JSON cursor clients) use anchor-based positions.
    for (const caret of agentCarets) {
      const pos = resolveCaretPosition(caret, view.state.doc, version);
      if (pos === null) continue;
      let coords: ReturnType<Editor["view"]["coordsAtPos"]>;
      try {
        coords = view.coordsAtPos(pos);
      } catch {
        continue;
      }
      const key = presenceKey(caret.email, caret.agent);
      nextCarets.push({
        key: `cursor:${key}`,
        label: caretLabel(caret.email, caret.agent),
        agent: caret.agent === true,
        left: coords.left - wrapRect.left,
        top: coords.top - wrapRect.top,
        height: Math.max(coords.bottom - coords.top, 16),
        color: caretColor(key),
      });
    }

    setPeerCarets(nextCarets);
    setPeerSelections(nextSelections);
  }, [editor, session, agentCarets, version]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => redraw());
    return () => cancelAnimationFrame(frame);
  }, [redraw]);

  useEffect(() => {
    if (!editor) return;
    let frame: number | null = null;
    const scheduleRedraw = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        redraw();
      });
    };
    editor.on("transaction", scheduleRedraw);
    session.awareness.on("change", scheduleRedraw);
    window.addEventListener("resize", scheduleRedraw);
    window.visualViewport?.addEventListener("resize", scheduleRedraw);
    return () => {
      editor.off("transaction", scheduleRedraw);
      session.awareness.off("change", scheduleRedraw);
      window.removeEventListener("resize", scheduleRedraw);
      window.visualViewport?.removeEventListener("resize", scheduleRedraw);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [editor, session, redraw]);

  if (!editor) return null;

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
            {peerSelections.map((sel) => (
              <span
                key={sel.key}
                className="remote-selection"
                style={{
                  transform: `translate(${sel.left}px, ${sel.top}px)`,
                  width: `${sel.width}px`,
                  height: `${sel.height}px`,
                  backgroundColor: sel.color,
                }}
              />
            ))}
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
